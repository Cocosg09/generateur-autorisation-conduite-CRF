// File d'envoi des e-mails. Chaque message est enregistré avant d'être envoyé : son résultat reste
// visible (fiche de la demande, page Paramètres), un échec passager est retenté automatiquement
// (5, 10, 20 puis 40 minutes plus tard) et le RTPA peut forcer un nouvel envoi.
import { decrireErreur } from './mail.js';

export const MAX_TENTATIVES = 5;
const DELAI_MS = 5 * 60_000;
// « Relancer les envois en échec » ne reprend que les messages récents.
const FENETRE_RELANCE_MS = 30 * 86_400_000;

const COLONNES = `id, reference, cree_le AS creeLe, demande_par AS demandePar, destinataire, copie, sujet,
  piece_jointe AS pieceJointe, statut, tentatives, essai_le AS essaiLe, prochain_essai AS prochainEssai,
  envoye_le AS envoyeLe, erreur`;

export function creerEnvois({ db, messagerie, maintenant = () => new Date(), journal = console }) {
  const enCours = new Map(); // id → promesse : un même message n'est jamais envoyé deux fois à la fois

  const lireEnvoi = (id) => db.prepare(`SELECT ${COLONNES} FROM envois WHERE id = ?`).get(id);

  async function tenter(id) {
    const l = db.prepare('SELECT * FROM envois WHERE id = ?').get(id);
    if (!l || l.statut === 'envoye' || l.statut === 'remplace') return;
    const tentatives = l.tentatives + 1;
    const date = maintenant();
    try {
      let pieceJointe;
      if (l.piece_jointe) {
        const pdf = db.prepare('SELECT pdf FROM demandes WHERE reference = ?').get(l.reference)?.pdf;
        if (!pdf) throw Object.assign(new Error('Document signé introuvable'), { permanent: true });
        pieceJointe = { nom: l.piece_jointe, contenu: pdf };
      }
      await messagerie.envoyer({ a: l.destinataire, cc: l.copie ?? undefined, sujet: l.sujet, texte: l.texte, pieceJointe });
      db.prepare(
        `UPDATE envois SET statut = 'envoye', tentatives = ?, essai_le = ?, envoye_le = ?, prochain_essai = NULL, erreur = NULL
         WHERE id = ?`,
      ).run(tentatives, date.toISOString(), date.toISOString(), id);
    } catch (e) {
      const erreur = decrireErreur(e);
      // Refus définitif du serveur (5xx : authentification, expéditeur, destinataire) ou essais épuisés.
      const definitif = e?.permanent === true || tentatives >= MAX_TENTATIVES;
      const prochain = definitif ? null : new Date(date.getTime() + DELAI_MS * 2 ** (tentatives - 1)).toISOString();
      db.prepare(
        'UPDATE envois SET statut = ?, tentatives = ?, essai_le = ?, prochain_essai = ?, erreur = ? WHERE id = ?',
      ).run(definitif ? 'echec' : 'a_envoyer', tentatives, date.toISOString(), prochain, erreur, id);
      journal.error(`E-mail n° ${id} « ${l.sujet} » non envoyé (essai ${tentatives}${definitif ? ', abandonné' : ''}) : ${erreur}`);
    }
  }

  const envoyerUn = (id) => {
    if (!enCours.has(id)) enCours.set(id, tenter(id).finally(() => enCours.delete(id)));
    return enCours.get(id);
  };

  const envois = {
    /** Enregistre puis envoie aussitôt ; rend l'état de chaque message (jamais d'exception). */
    async envoyer(messages, { reference = null, par = null } = {}) {
      const inserer = db.prepare(
        `INSERT INTO envois (reference, cree_le, demande_par, destinataire, copie, sujet, texte, piece_jointe, statut, prochain_essai)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'a_envoyer', ?)`,
      );
      const date = maintenant().toISOString();
      // Un message non parti n'est plus retenté quand un plus récent de la même demande part au même destinataire.
      const remplacer = db.prepare(
        `UPDATE envois SET statut = 'remplace', prochain_essai = NULL
         WHERE reference = ? AND destinataire IN (?, ?) AND statut IN ('a_envoyer', 'echec')`,
      );
      if (reference) for (const m of messages) remplacer.run(reference, m.a, m.cc ?? m.a);
      const ids = messages.map((m) => Number(
        inserer.run(reference, date, par, m.a, m.cc ?? null, m.sujet, m.texte, m.pieceJointe ?? null, date).lastInsertRowid,
      ));
      await Promise.all(ids.map(envoyerUn));
      return ids.map(lireEnvoi);
    },

    /** Nouvel essai des messages dont l'heure est venue (minuterie du serveur, et au démarrage). */
    async relancer() {
      const ids = db
        .prepare("SELECT id FROM envois WHERE statut = 'a_envoyer' AND prochain_essai <= ? ORDER BY id LIMIT 50")
        .all(maintenant().toISOString())
        .map((l) => l.id);
      for (const id of ids) await envoyerUn(id);
      return ids.length;
    },

    /** Le RTPA relance les échecs définitifs récents, après avoir corrigé la configuration par exemple. */
    async relancerEchecs() {
      const depuis = new Date(maintenant().getTime() - FENETRE_RELANCE_MS).toISOString();
      const { changes } = db
        .prepare(
          `UPDATE envois SET statut = 'a_envoyer', tentatives = 0, prochain_essai = ?
           WHERE statut = 'echec' AND cree_le >= ?`,
        )
        .run(maintenant().toISOString(), depuis);
      await envois.relancer();
      return changes;
    },

    pourDemande(reference) {
      return db.prepare(`SELECT ${COLONNES} FROM envois WHERE reference = ? ORDER BY id DESC LIMIT 30`).all(reference);
    },

    etat() {
      const compter = (statut) => db.prepare('SELECT COUNT(*) AS n FROM envois WHERE statut = ?').get(statut).n;
      return {
        configuree: messagerie.configuree ?? true,
        serveur: messagerie.description ?? null,
        aEnvoyer: compter('a_envoyer'),
        echecs: compter('echec'),
        dernierEnvoi: db.prepare("SELECT MAX(envoye_le) AS le FROM envois WHERE statut = 'envoye'").get().le,
        derniersEchecs: db
          .prepare(`SELECT ${COLONNES} FROM envois WHERE statut IN ('a_envoyer', 'echec') AND erreur IS NOT NULL ORDER BY essai_le DESC LIMIT 5`)
          .all(),
      };
    },
  };
  return envois;
}
