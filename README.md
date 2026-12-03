# Générateur d'autorisation de conduite – Croix-Rouge française (DT Ariège)

Les bénévoles remplissent et signent en ligne leur **Charte du conducteur / Autorisation de conduite**
(même document, même mise en page que le modèle papier). Le **Référent Territorial du Parc Automobile
(RTPA)** la traite ensuite dans un **espace gestion**, auquel il se connecte avec son compte
**Gestion des DPS**.

🌐 https://autorisation-conduite.croix-rouge-ariege.fr · espace gestion : `/gestion`

## Fonctionnement

1. **Le bénévole** saisit son identité, son e-mail et son permis, choisit les véhicules (VL, VPSP
   *« sous couvert d'autorisation préalable du RTPA »*, VLTT, VLTC, LOG, Remorque, Quad), accepte la
   charte et signe à l'écran. Pour le **VPSP**, il doit joindre son **autorisation préfectorale** (PDF, JPEG
   ou PNG, 5 Mo au plus), sans quoi la demande est refusée. Il reçoit une **référence** (`AC-2026-0001`) et
   peut télécharger son exemplaire.
2. **Un e-mail automatique** d'accusé de réception part au bénévole, avec la boîte du RTPA (`RTPA_EMAIL`)
   en copie : un seul message, avec la seule référence et aucun lien (la messagerie de la Croix-Rouge les bloque).
   Chaque e-mail au bénévole met de même la boîte du RTPA en copie, sauf le refus.
3. **Le RTPA** se connecte à l'espace gestion avec son compte Gestion des DPS, ouvre la demande, vérifie
   l'autorisation préfectorale affichée dans la fiche (demande de VPSP), ajuste la sélection de véhicules
   (cocher ou décocher), signe ou refuse (avec un motif). L'autorisation préfectorale n'est jamais envoyée
   par e-mail : elle reste dans l'espace gestion.
4. **À la signature**, le serveur génère le PDF et l'envoie en pièce jointe au bénévole, avec une copie
   dans la boîte du RTPA. Le nom du RTPA inscrit sur le document est celui de son compte Gestion des DPS.
5. **Sur une autorisation déjà signée**, le RTPA peut **modifier les véhicules autorisés** : il signe une
   nouvelle version, qui remplace le PDF conservé et est renvoyée au bénévole (copie au RTPA). La demande
   initiale du bénévole reste visible, et l'action est inscrite au journal (`demande.modifiee`).
6. **Sur une demande refusée**, le RTPA peut la **rouvrir** (elle repasse en attente, sans e-mail, pour être
   signée ou refusée à nouveau) ou la **supprimer** définitivement ; seul le journal en garde la trace
   (`demande.rouverte`, `demande.supprimee`).
7. **Sur une autorisation signée**, le RTPA peut aussi l'**annuler**, avec un motif transmis au bénévole par
   e-mail (copie au RTPA). C'est définitif : elle n'est plus valable, n'est plus transmise à Stock Secours ni
   déposée sur le Google Drive. La fiche, le PDF signé et le motif restent consultables jusqu'à la purge ; les
   documents déjà déposés sur le Drive sont mis à la corbeille au passage suivant du script (`demande.annulee`).
8. **Sur une autorisation signée**, le RTPA peut aussi la **renouveler pour l'année suivante** (pour 2027 dès
   l'automne 2026, par exemple) sans nouvelle demande du bénévole : il ajuste les véhicules et signe. Une
   nouvelle autorisation (`AC-2027-…`) reprend l'identité, le permis, la signature de la charte et
   l'autorisation préfectorale de la précédente ; elle part au bénévole par e-mail (copie au RTPA). L'autorisation
   renouvelée reste valable, ne se renouvelle qu'une fois, et les deux fiches se renvoient l'une à l'autre
   (`demande.renouvelee` au journal).

### Accès et données personnelles

- L'espace gestion n'est ouvert qu'à ses **administrateurs**, gérés depuis la page **Paramètres** de
  l'espace : ajout, retrait, et autorisation en un clic des comptes qui ont tenté de se connecter.
  On ne peut retirer ni son propre accès ni le dernier administrateur.
- Les comptes de la variable `GESTIONNAIRES` (`infra/.env`) sont permanents et redonnés à chaque
  démarrage : c'est le moyen de retrouver l'accès si plus personne ne peut se connecter.
- La boîte qui reçoit les avis de nouvelles demandes se change aussi depuis **Paramètres**.
- Connexion selon le contrat `CONTRAT_API_AUTORISATION_CONDUITE.md` du dépôt gestion-dps-ariege :
  code à usage unique échangé de serveur à serveur, aucun mot de passe ne transite par ce site.
- Les demandes (identité, permis, signatures, autorisation préfectorale, PDF) sont gardées `RETENTION_JOURS` jours (400 par défaut,
  environ 13 mois), puis supprimées automatiquement ; un renouvellement est gardé au moins jusqu'à la fin de son année. Chaque action est inscrite dans un journal en ajout seul.

### E-mails

Chaque e-mail (avis de nouvelle demande, accusé de réception, autorisation signée, refus, annulation,
renouvellement) est enregistré dans une file d'envoi avant de partir par le serveur SMTP (`SMTP_*`). Un échec
n'interrompt jamais l'action du bénévole ou du RTPA : il est gardé avec la réponse du serveur d'envoi, et
retenté automatiquement 5, 10, 20 puis 40 minutes plus tard (sauf refus définitif du serveur, 5xx :
identifiants, expéditeur ou destinataire refusés). Chaque échec est aussi écrit dans les journaux du conteneur.

- **La fiche d'une demande** montre ses e-mails (envoyé, nouvel essai prévu, non envoyé et pourquoi) et un
  bouton **Renvoyer les e-mails**, qui envoie aussitôt ceux de son état actuel : accusé de réception (copie au RTPA) pour
  une demande en attente, autorisation signée (PDF joint) au bénévole avec copie au RTPA, refus, annulation.
  Un renvoi réussi remplace les messages qui n'étaient pas partis (`emails.renvoyes` au journal).
- **La page Paramètres** montre le serveur utilisé (sans le mot de passe), le dernier envoi et les derniers
  échecs, avec **M'envoyer un e-mail de test** (au compte connecté) et **Relancer les envois en échec**.
- Le chiffrement suit le port : 465 en TLS direct, 587 en STARTTLS, quel que soit `SMTP_SECURE` ; il ne
  compte que pour un autre port. Sans `SMTP_HOST` en production, rien ne part et la fiche le dit.

### Lien avec Stock Secours

Le logiciel de logistique **Stock Secours** lit les autorisations **signées** (e-mail du bénévole, véhicules
autorisés par le RTPA, date de signature) pour ne proposer, dans son carnet de bord, que les conducteurs
habilités pour chaque type de véhicule. Interface de serveur à serveur
`GET /api/integrations/stock-secours/autorisations`, protégée par le jeton `STOCK_SECOURS_TOKEN`
(`AUTORISATION_CONDUITE_TOKEN` côté Stock Secours), fermée tant qu'il n'est pas renseigné, 100 appels par
minute, chaque appel au journal. Une demande en attente, refusée, annulée, supprimée ou purgée n'y figure pas :
Stock Secours retire alors l'habilitation. Contrat : [`CONTRAT_API_STOCK_SECOURS.md`](CONTRAT_API_STOCK_SECOURS.md).

### Dépôt sur le Google Drive de la Croix-Rouge

Les autorisations signées (PDF) et les autorisations préfectorales jointes pour le VPSP sont déposées
automatiquement dans un dossier du Google Drive de la Croix-Rouge, **par le biais du RTPA** : un script
Google Apps Script, installé une fois avec son compte Google Croix-Rouge, vient les chercher ici tous les
quarts d'heure et les range dans le dossier choisi, avec un sous-dossier par année d'autorisation (« 2026 »,
celle de la référence `AC-2026-…`), puis un par bénévole (« NOM Prénom ») qui réunit son autorisation signée de
l'année et son autorisation préfectorale. Le dossier choisi est donc celui qui réunit toutes les années. Aucun projet Google Cloud, aucune validation de la DSI
et aucun identifiant Google ne sont nécessaires sur ce serveur ; les fichiers appartiennent au compte du RTPA.

1. Dans **Paramètres → Dépôt sur le Google Drive**, le RTPA colle le lien du dossier, puis clique sur
   **Générer le script** : le code affiché contient l'adresse du serveur et une clé personnelle, montrée une
   seule fois (seule son empreinte est gardée).
2. Sur [script.google.com](https://script.google.com/home), avec son compte Croix-Rouge : *Nouveau projet*,
   coller le code, enregistrer, puis exécuter la fonction `installer` et accepter les autorisations.
3. Les autorisations déjà signées sont déposées au premier passage ; ensuite, chaque signature et chaque
   modification (la nouvelle version remplace l'ancienne, mise à la corbeille du Drive). Les pièces d'une
   autorisation annulée partent aussi à la corbeille du Drive : un script généré avant cette fonction les laisse en
   place, il faut en générer un nouveau et remplacer son code dans Google Apps Script. La fiche d'une
   demande indique si ses pièces sont déposées, avec un lien vers le fichier ; Paramètres montre le dernier
   passage du script et ses erreurs. Google prévient aussi le RTPA par e-mail si un passage échoue.

Générer un nouveau script révoque l'ancien ; **Arrêter le dépôt** ferme l'interface (les fichiers restent
sur le Drive, au-delà de la durée de conservation de ce site). Après des suppressions ou des déplacements à la main sur le Drive,
ou un changement de dossier, **Tout redéposer** fait redéposer toutes les autorisations signées au passage
suivant, à leur place, et met à la corbeille les copies déposées auparavant. Un script généré avant le
rangement par année range tout à plat dans le dossier choisi : il faut en générer un nouveau. Interface du script :
`/api/integrations/drive/*` (clé en `Bearer`, 300 appels par minute), modèle du script :
[`server/src/depot-drive.gs`](server/src/depot-drive.gs).

## Architecture

| Dossier | Rôle |
| --- | --- |
| `index.html`, `gestion.html`, `assets/` | Interface (page bénévole, espace gestion) |
| `assets/js/pdf.js` | Mise en page du PDF, utilisée par le navigateur **et** par le serveur |
| `server/` | API Node 24 (Express, SQLite intégré à Node, nodemailer) |
| `infra/` | Image et déploiement sur le VPS |
| `tests/`, `server/test/` | Tests (génération du PDF, API) |

Principales routes : `POST /api/demandes` (public, limité à 10 dépôts par heure et par adresse, 8 Mo au plus
avec l'autorisation préfectorale),
`/api/auth/*` (connexion), `/api/gestion/*` (session du RTPA requise),
`/api/integrations/stock-secours/*` (lecture par Stock Secours, jeton de service),
`/api/integrations/drive/*` (script de dépôt sur le Google Drive, clé générée dans Paramètres).

## Développement

```bash
cd server && npm install
```

```bash
node server/src/index.js
```

Le site répond sur http://localhost:8080. Sans `SMTP_HOST`, les e-mails s'affichent dans la console.
Tests :

```bash
node --test tests/*.test.mjs && (cd server && npm test)
```

## Déploiement

À chaque push sur `main`, le workflow [`deploy.yml`](.github/workflows/deploy.yml) lance les tests,
construit l'image, puis demande au VPS de déployer le commit testé.

Sur le VPS :

- `/opt/autorisation-conduite/depot` : clone du dépôt ; `infra/.env` : réglages (modèle
  [`infra/.env.example`](infra/.env.example)).
- `/opt/autorisation-conduite/deployer.sh` : copie de [`infra/deployer.sh`](infra/deployer.sh), seule
  commande permise à la clé SSH de déploiement (`command=…,restrict` dans `authorized_keys`).
- Conteneur `autorisation_conduite_web` sur le réseau `infra_interne`, derrière le Caddy de Gestion des
  DPS ; base SQLite dans le volume `autorisation_conduite_donnees`.
- Côté Gestion des DPS (`/opt/gestion-dps/backend/.env`) : `INTEGRATION_AUTORISATION_CONDUITE_TOKEN`
  (même valeur que `GESTION_DPS_TOKEN` ici) et
  `AUTORISATION_CONDUITE_RETOURS=https://autorisation-conduite.croix-rouge-ariege.fr/api/auth/retour`.
- Côté Stock Secours (`backend/.env`) : `AUTORISATION_CONDUITE_TOKEN` (même valeur que
  `STOCK_SECOURS_TOKEN` ici) et
  `AUTORISATION_CONDUITE_URL=http://autorisation_conduite_web:80/api/integrations/stock-secours`.

Secrets GitHub : `VPS_HOST`, `VPS_PORT`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`.

## Licences

Polices : Anton (SIL OFL 1.1), Liberation Sans (SIL OFL 1.1). Bibliothèques : pdf-lib et fontkit (MIT),
Express et nodemailer (MIT).
