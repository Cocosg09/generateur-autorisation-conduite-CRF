// Application HTTP : site statique, dépôt des demandes (public) et espace gestion (RTPA connecté).
import express from 'express';
import { join } from 'node:path';
import { creerAuth } from './auth.js';
import { journaliser } from './base.js';
import { creerDepotDrive } from './drive.js';
import {
  creerServiceDemandes, DemandeDejaTraitee, DemandeIntrouvable, DemandeNonRefusee, DemandeNonSignee, ErreurValidation,
  RenouvellementImpossible,
} from './demandes.js';
import { creerEnvois } from './envois.js';
import { creerIntegrationStockSecours } from './integrations.js';
import { creerParametres, ErreurParametre } from './parametres.js';

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const REFERENCE = /^AC-\d{4}-\d{4,}$/;
const STATUTS = new Set(['en_attente', 'signee', 'refusee', 'annulee']);

/** Limiteur de débit en mémoire (une seule instance du serveur). */
function limiteur(max, fenetreMs) {
  const compteurs = new Map();
  return (req, res, suivant) => {
    const maintenant = Date.now();
    const cle = req.ip;
    const entree = compteurs.get(cle);
    if (!entree || entree.fin < maintenant) {
      compteurs.set(cle, { n: 1, fin: maintenant + fenetreMs });
      if (compteurs.size > 10_000) compteurs.clear();
      return suivant();
    }
    if (++entree.n > max) {
      return res.status(429).json({ erreur: 'Trop de demandes depuis cette adresse, réessayez plus tard.' });
    }
    suivant();
  };
}

export function creerApp({ db, config, messagerie, genererPdf, fetch }) {
  const parametres = creerParametres({ db, config });
  parametres.initialiser();
  const envois = creerEnvois({ db, messagerie });
  const demandes = creerServiceDemandes({ db, config, parametres, envois, genererPdf });
  const auth = creerAuth({ db, config, parametres, fetch });
  const drive = creerDepotDrive({ db, config });
  const app = express();

  app.disable('x-powered-by');
  // Seul le proxy HTTPS du VPS (réseau Docker privé) est cru pour l'adresse du client.
  app.set('trust proxy', 'loopback, uniquelocal');

  app.use((req, res, suivant) => {
    res.set({
      'Content-Security-Policy': CSP,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    suivant();
  });

  // Dépôt sur le Google Drive par le script du RTPA : clé en Bearer, sans cookie, donc hors contrôle d'origine.
  app.use('/api/integrations/drive', limiteur(300, 60_000), drive.routeur());

  // Écritures : uniquement depuis le site lui-même (protection CSRF, en plus des cookies SameSite).
  app.use('/api', (req, res, suivant) => {
    if (req.method === 'GET' || req.method === 'HEAD') return suivant();
    if (req.get('origin') !== config.urlPublique) return res.status(403).json({ erreur: 'Origine refusée' });
    suivant();
  });

  // Le dépôt peut porter l'autorisation préfectorale du VPSP (5 Mo, en base64) : corps lu après le limiteur.
  app.post('/api/demandes', limiteur(10, 3600_000), express.json({ limit: '8mb' }), async (req, res, suivant) => {
    try {
      res.status(201).json(await demandes.deposer(req.body));
    } catch (e) {
      suivant(e);
    }
  });

  app.use('/api', express.json({ limit: '200kb' }));

  app.get('/healthz', (req, res) => res.type('text').send('ok'));

  app.get('/api/config', (req, res) => {
    res.set('Cache-Control', 'no-cache').json({
      fonction: config.structure.fonction,
      structure: config.structure.structure,
      annee: new Date().getFullYear(),
    });
  });

  // --- Connexion ---
  app.get('/api/auth/connexion', (req, res) => auth.demarrer(req, res));
  app.get('/api/auth/retour', (req, res, suivant) => auth.retour(req, res).catch(suivant));
  app.post('/api/auth/deconnexion', (req, res) => auth.deconnecter(req, res));
  app.get('/api/auth/moi', (req, res) => {
    const compte = auth.compte(req);
    if (!compte) return res.status(401).json({ erreur: 'Non connecté', connexion: config.connexionConfiguree });
    res.json(compte);
  });

  // --- Espace gestion ---
  const gestion = express.Router();
  gestion.use((req, res, suivant) => {
    req.compte = auth.compte(req);
    if (!req.compte) return res.status(401).json({ erreur: 'Non connecté' });
    res.set('Cache-Control', 'no-store');
    suivant();
  });
  gestion.param('reference', (req, res, suivant, reference) => {
    if (!REFERENCE.test(reference)) return res.status(404).json({ erreur: 'Demande introuvable' });
    suivant();
  });
  gestion.get('/demandes', (req, res) => {
    const statut = STATUTS.has(req.query.statut) ? req.query.statut : undefined;
    res.json(demandes.lister(statut));
  });
  gestion.get('/demandes/:reference', (req, res) => {
    const d = demandes.obtenir(req.params.reference);
    res.json({
      demande: d,
      document: demandes.apercu(req.params.reference, req.compte),
      drive: drive.pourDemande(d.reference),
      renouvellement: demandes.renouvellement(d),
      emails: { envois: envois.pourDemande(d.reference), destinataires: demandes.destinatairesEmails(d) },
    });
  });
  // Envoi forcé par le RTPA des e-mails de l'état actuel de la demande.
  gestion.post('/demandes/:reference/emails', async (req, res, suivant) => {
    try {
      const resultat = await demandes.renvoyerEmails(req.params.reference, req.compte);
      res.json({ envois: resultat, historique: envois.pourDemande(req.params.reference) });
    } catch (e) {
      suivant(e);
    }
  });
  gestion.get('/demandes/:reference/pdf', (req, res) => {
    const { contenu, nom } = demandes.pdfSigne(req.params.reference);
    res.type('application/pdf').attachment(nom).send(Buffer.from(contenu));
  });
  // Fichier déposé par le public, de type reconnu à son contenu (PDF, JPEG, PNG) et servi en nosniff.
  // Avec ?affichage=1, il s'affiche dans la fiche de la demande (seul cadre permis : l'espace gestion).
  gestion.get('/demandes/:reference/autorisation-prefectorale', (req, res) => {
    const { contenu, type, nom } = demandes.autorisationPrefectorale(req.params.reference);
    res.type(type);
    if (req.query.affichage === '1') {
      res.set({
        'Content-Security-Policy': "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
        'Content-Disposition': `inline; filename="${nom}"`,
      });
    } else {
      res.attachment(nom);
    }
    res.send(Buffer.from(contenu));
  });
  gestion.post('/demandes/:reference/signer', async (req, res, suivant) => {
    try {
      res.json(await demandes.signer(req.params.reference, req.body, req.compte));
    } catch (e) {
      suivant(e);
    }
  });
  gestion.post('/demandes/:reference/modifier', async (req, res, suivant) => {
    try {
      res.json(await demandes.modifier(req.params.reference, req.body, req.compte));
    } catch (e) {
      suivant(e);
    }
  });
  gestion.post('/demandes/:reference/renouveler', async (req, res, suivant) => {
    try {
      res.json(await demandes.renouveler(req.params.reference, req.body, req.compte));
    } catch (e) {
      suivant(e);
    }
  });
  gestion.post('/demandes/:reference/refuser', async (req, res, suivant) => {
    try {
      res.json(await demandes.refuser(req.params.reference, req.body, req.compte));
    } catch (e) {
      suivant(e);
    }
  });
  gestion.post('/demandes/:reference/annuler', async (req, res, suivant) => {
    try {
      res.json(await demandes.annuler(req.params.reference, req.body, req.compte));
    } catch (e) {
      suivant(e);
    }
  });
  gestion.post('/demandes/:reference/rouvrir', (req, res) => {
    res.json(demandes.rouvrir(req.params.reference, req.compte));
  });
  gestion.delete('/demandes/:reference', (req, res) => {
    res.json(demandes.supprimer(req.params.reference, req.compte));
  });
  // Paramètres : administrateurs, boîte du RTPA et dépôt sur le Google Drive.
  const etatParametres = () => ({
    gestionnaires: parametres.gestionnaires(),
    emailRtpa: parametres.emailRtpa(),
    connexionsRefusees: parametres.connexionsRefusees(),
    drive: drive.etat(),
    emails: envois.etat(),
  });
  gestion.get('/parametres', (req, res) => res.json(etatParametres()));
  gestion.post('/gestionnaires', (req, res) => {
    parametres.ajouterGestionnaire(req.body?.email, req.compte);
    res.json(etatParametres());
  });
  gestion.delete('/gestionnaires/:email', (req, res) => {
    parametres.retirerGestionnaire(req.params.email, req.compte);
    res.json(etatParametres());
  });
  gestion.put('/parametres/email-rtpa', (req, res) => {
    parametres.changerEmailRtpa(req.body?.email, req.compte);
    res.json(etatParametres());
  });
  // E-mail de test au compte connecté : montre tout de suite l'erreur du serveur d'envoi, s'il y en a une.
  gestion.post('/parametres/email-test', async (req, res) => {
    const [envoi] = await envois.envoyer([{
      a: req.compte.email,
      sujet: "Test d'envoi – générateur d'autorisation de conduite",
      texte: [
        `Bonjour ${req.compte.prenom},`,
        '',
        "Cet e-mail de test confirme que le générateur d'autorisation de conduite peut envoyer des messages.",
        '',
        'Message automatique, merci de ne pas y répondre.',
      ].join('\n'),
    }], { par: req.compte.email });
    journaliser(db, req.compte.email, 'emails.test');
    res.json({ ...etatParametres(), test: envoi });
  });
  gestion.post('/parametres/emails-relance', async (req, res) => {
    const relances = await envois.relancerEchecs();
    journaliser(db, req.compte.email, `emails.relance ${relances}`);
    res.json({ ...etatParametres(), relances });
  });
  gestion.put('/parametres/drive-dossier', (req, res) => {
    drive.changerDossier(req.body?.dossier, req.compte);
    res.json(etatParametres());
  });
  // Le script n'est renvoyé qu'ici, avec sa clé : elle n'est plus lisible ensuite.
  gestion.post('/parametres/drive-cle', (req, res) => {
    const script = drive.genererCle(req.compte);
    res.json({ ...etatParametres(), script });
  });
  gestion.post('/parametres/drive-redepot', (req, res) => {
    drive.toutRedeposer(req.compte);
    res.json(etatParametres());
  });
  gestion.delete('/parametres/drive-cle', (req, res) => {
    drive.supprimerCle(req.compte);
    res.json(etatParametres());
  });
  app.use('/api/gestion', gestion);
  // Lecture des autorisations signées par Stock Secours (jeton de service, 100 appels par minute).
  app.use('/api/integrations/stock-secours', limiteur(100, 60_000), creerIntegrationStockSecours({ db, config, demandes }));
  app.use('/api', (req, res) => res.status(404).json({ erreur: 'Introuvable' }));

  // --- Site statique : uniquement les fichiers publics, jamais le code du serveur ---
  const statique = (dossier, longue) =>
    express.static(dossier, {
      index: false,
      dotfiles: 'deny',
      setHeaders: (res) => res.set('Cache-Control', longue ? 'public, max-age=604800' : 'no-cache'),
    });
  for (const sous of ['fonts', 'img', 'vendor']) {
    app.use(`/assets/${sous}`, statique(join(config.dossierSite, 'assets', sous), true));
  }
  for (const sous of ['css', 'js']) {
    app.use(`/assets/${sous}`, statique(join(config.dossierSite, 'assets', sous), false));
  }
  const page = (fichier) => (req, res) =>
    res.set('Cache-Control', 'no-cache').sendFile(join(config.dossierSite, fichier));
  app.get(['/', '/index.html'], page('index.html'));
  app.get(['/gestion', '/gestion.html'], page('gestion.html'));

  // --- Erreurs ---
  app.use((err, req, res, suivant) => {
    if (err instanceof ErreurValidation || err instanceof ErreurParametre) {
      return res.status(400).json({ erreur: err.message });
    }
    if (err instanceof DemandeIntrouvable) return res.status(404).json({ erreur: 'Demande introuvable' });
    if (err instanceof DemandeDejaTraitee) return res.status(409).json({ erreur: 'Demande déjà traitée' });
    if (err instanceof DemandeNonSignee) return res.status(409).json({ erreur: 'Demande non signée' });
    if (err instanceof DemandeNonRefusee) return res.status(409).json({ erreur: 'Demande non refusée' });
    if (err instanceof RenouvellementImpossible) return res.status(409).json({ erreur: err.message });
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
      return res.status(400).json({ erreur: 'Requête invalide' });
    }
    console.error(err);
    res.status(500).json({ erreur: 'Erreur interne' });
  });

  return { app, demandes, auth, envois };
}
