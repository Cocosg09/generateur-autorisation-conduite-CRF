// Base SQLite (module node:sqlite intégré à Node, aucune dépendance native).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// À part : la table est recréée sous un autre nom quand sa contrainte de statut change.
const TABLE_DEMANDES = (nom) => `
  CREATE TABLE IF NOT EXISTS ${nom} (
    reference      TEXT PRIMARY KEY,
    annee          INTEGER NOT NULL,
    numero         INTEGER NOT NULL,
    cree_le        TEXT NOT NULL,
    statut         TEXT NOT NULL CHECK (statut IN ('en_attente', 'signee', 'refusee', 'annulee')),
    benevole       TEXT NOT NULL,          -- JSON : identité, permis, véhicules demandés, signature
    vehicules      TEXT,                   -- JSON : véhicules autorisés par le RTPA
    rtpa           TEXT,                   -- JSON : { id, nom, email } du signataire
    signature_rtpa TEXT,                   -- JSON : traits de la signature
    motif_refus    TEXT,
    traite_le      TEXT,
    pdf            BLOB,
    prefectorale   BLOB,                   -- autorisation préfectorale jointe à une demande de VPSP
    prefectorale_type TEXT,                -- application/pdf, image/jpeg ou image/png
    annulation     TEXT,                   -- JSON : { rtpa, le, motif } d'une autorisation signée puis annulée
    renouvellement_de TEXT,                -- référence de l'autorisation renouvelée par le RTPA
    UNIQUE (annee, numero)
  );`;

const SCHEMA = `
  ${TABLE_DEMANDES('demandes')}
  CREATE INDEX IF NOT EXISTS demandes_statut ON demandes (statut, cree_le);

  CREATE TABLE IF NOT EXISTS sessions (
    empreinte  TEXT PRIMARY KEY,
    compte     TEXT NOT NULL,              -- JSON : identité Gestion des DPS
    expire_le  INTEGER NOT NULL
  );

  -- Comptes Gestion des DPS autorisés dans l'espace gestion, modifiables depuis le site.
  CREATE TABLE IF NOT EXISTS gestionnaires (
    email      TEXT PRIMARY KEY,
    ajoute_le  TEXT NOT NULL,
    ajoute_par TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS parametres (
    cle    TEXT PRIMARY KEY,
    valeur TEXT NOT NULL
  );

  -- Pièces des autorisations signées déposées sur le Google Drive par le script du RTPA.
  CREATE TABLE IF NOT EXISTS depots_drive (
    reference  TEXT NOT NULL REFERENCES demandes (reference) ON DELETE CASCADE,
    piece      TEXT NOT NULL,              -- autorisation (PDF signé) ou prefectorale (jointe au VPSP)
    version    TEXT NOT NULL,              -- version déposée : traite_le change à chaque modification
    fichier    TEXT NOT NULL,              -- identifiant du fichier sur le Drive
    depose_le  TEXT NOT NULL,
    PRIMARY KEY (reference, piece)
  );

  -- File d'envoi des e-mails : chaque message, son état et la dernière erreur du serveur d'envoi.
  CREATE TABLE IF NOT EXISTS envois (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    reference      TEXT REFERENCES demandes (reference) ON DELETE CASCADE, -- NULL : e-mail de test
    cree_le        TEXT NOT NULL,
    demande_par    TEXT,                   -- compte qui a forcé l'envoi ; NULL pour un envoi automatique
    destinataire   TEXT NOT NULL,
    copie          TEXT,                   -- adresse en copie (Cc) : la boîte du RTPA
    sujet          TEXT NOT NULL,
    texte          TEXT NOT NULL,
    piece_jointe   TEXT,                   -- nom du PDF signé de la demande, joint au moment de l'envoi
    -- remplace : plus envoyé, un message plus récent de la même demande part au même destinataire
    statut         TEXT NOT NULL CHECK (statut IN ('a_envoyer', 'envoye', 'echec', 'remplace')),
    tentatives     INTEGER NOT NULL DEFAULT 0,
    essai_le       TEXT,
    prochain_essai TEXT,
    envoye_le      TEXT,
    erreur         TEXT
  );
  CREATE INDEX IF NOT EXISTS envois_reference ON envois (reference, id);
  CREATE INDEX IF NOT EXISTS envois_statut ON envois (statut, prochain_essai);

  CREATE TABLE IF NOT EXISTS journal (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    date      TEXT NOT NULL,
    acteur    TEXT NOT NULL,
    action    TEXT NOT NULL,
    reference TEXT
  );
  -- Le journal est en ajout seul.
  CREATE TRIGGER IF NOT EXISTS journal_sans_modification BEFORE UPDATE ON journal
    BEGIN SELECT RAISE(ABORT, 'journal non modifiable'); END;
`;

export function ouvrirBase(fichier) {
  if (fichier !== ':memory:') mkdirSync(dirname(fichier), { recursive: true });
  const db = new DatabaseSync(fichier);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Colonnes ajoutées après la création des premières bases.
  const colonnes = new Set(db.prepare('PRAGMA table_info(demandes)').all().map((c) => c.name));
  for (const [nom, type] of [['prefectorale', 'BLOB'], ['prefectorale_type', 'TEXT'], ['annulation', 'TEXT'], ['renouvellement_de', 'TEXT']]) {
    if (!colonnes.has(nom)) db.exec(`ALTER TABLE demandes ADD COLUMN ${nom} ${type}`);
  }
  // Statut « annulee » ajouté après coup : SQLite ne change pas une contrainte CHECK, la table est recréée.
  // Clés étrangères suspendues, sans quoi les dépôts Drive partiraient avec l'ancienne table.
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'demandes'").get();
  if (!sql.includes("'annulee'")) {
    const noms = db.prepare('PRAGMA table_info(demandes)').all().map((c) => c.name).join(', ');
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`BEGIN;
      ${TABLE_DEMANDES('demandes_nouvelle')}
      INSERT INTO demandes_nouvelle (${noms}) SELECT ${noms} FROM demandes;
      DROP TABLE demandes;
      ALTER TABLE demandes_nouvelle RENAME TO demandes;
      COMMIT;`);
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(SCHEMA); // index de la table recréée
  }
  const colonnesEnvois = new Set(db.prepare('PRAGMA table_info(envois)').all().map((c) => c.name));
  if (!colonnesEnvois.has('copie')) db.exec('ALTER TABLE envois ADD COLUMN copie TEXT');
  return db;
}

export function journaliser(db, acteur, action, reference = null) {
  db.prepare('INSERT INTO journal (date, acteur, action, reference) VALUES (?, ?, ?, ?)')
    .run(new Date().toISOString(), acteur, action, reference);
}
