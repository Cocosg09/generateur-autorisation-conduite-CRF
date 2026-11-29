// Envoi des e-mails par SMTP. Sans SMTP_HOST : en développement, les messages s'affichent dans la
// console ; en production, l'envoi échoue (ENOCONFIG) et l'échec est gardé dans la file d'envoi.
import { createTransport } from 'nodemailer';

// Délais courts : un serveur injoignable ne fait pas attendre une demande deux minutes.
const DELAIS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 };

export class ErreurEnvoi extends Error {
  constructor(message, { code, permanent = false } = {}) {
    super(message);
    this.code = code;
    this.permanent = permanent;
  }
}

/**
 * Chiffrement selon le port quand il est sans ambiguïté : 465 est toujours en TLS direct, 587 toujours
 * en STARTTLS. Un SMTP_SECURE contraire (cause classique de connexion bloquée ou d'erreur TLS) est ignoré.
 */
export function chiffrement(smtp, journal = console) {
  const attendu = smtp.port === 465 ? true : smtp.port === 587 ? false : undefined;
  if (attendu === undefined) return Boolean(smtp.secure);
  if (smtp.secure !== undefined && smtp.secure !== attendu) {
    journal.warn(`SMTP_SECURE=${smtp.secure} ignoré : le port ${smtp.port} est en ${attendu ? 'TLS direct' : 'STARTTLS'}`);
  }
  return attendu;
}

/** Description d'un échec, pour la fiche et la page Paramètres (jamais le mot de passe). */
export function decrireErreur(e) {
  const code = [e?.code, e?.responseCode].filter(Boolean).join(' ');
  const detail = String(e?.response ?? e?.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (code && detail) return `${code} : ${detail}`;
  return code || detail || 'Erreur inconnue';
}

export function creerMessagerie(smtp, { production, journal = console } = {}) {
  const secure = smtp.host ? chiffrement(smtp, journal) : false;
  const transport = smtp.host
    ? createTransport({
        host: smtp.host,
        port: smtp.port,
        secure,
        auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
        ...DELAIS,
      })
    : null;

  return {
    configuree: Boolean(transport),
    // Ce qui s'affiche dans Paramètres : serveur et expéditeur, sans le mot de passe.
    description: transport
      ? { serveur: `${smtp.host}:${smtp.port}`, chiffrement: secure ? 'TLS' : 'STARTTLS', utilisateur: smtp.user ?? null, expediteur: smtp.expediteur }
      : null,

    async envoyer({ a, cc, sujet, texte, pieceJointe }) {
      if (!transport) {
        if (production) {
          throw new ErreurEnvoi("Serveur d'envoi non configuré (SMTP_HOST vide dans infra/.env)", { code: 'ENOCONFIG' });
        }
        journal.warn(`[SMTP absent] À ${a}${cc ? ` (copie ${cc})` : ''} : ${sujet}\n${texte}`);
        return { simule: true };
      }
      const info = await transport.sendMail({
        from: smtp.expediteur,
        to: a,
        cc: cc || undefined,
        subject: sujet,
        text: texte,
        attachments: pieceJointe
          ? [{ filename: pieceJointe.nom, content: Buffer.from(pieceJointe.contenu), contentType: 'application/pdf' }]
          : undefined,
      });
      // Destinataire refusé sans erreur levée (serveur qui accepte d'autres destinataires du même message).
      // Seule la copie refusée : le bénévole a reçu l'e-mail, l'envoi reste réussi.
      const refuses = (info.rejected ?? []).map((x) => String(x.address ?? x).toLowerCase());
      if (refuses.includes(String(a).toLowerCase())) {
        throw new ErreurEnvoi(`Destinataire refusé par le serveur : ${info.response ?? ''}`.trim(), { code: 'EENVELOPE', permanent: true });
      }
      if (refuses.length) journal.warn(`Copie refusée par le serveur pour « ${sujet} » : ${refuses.join(', ')}`);
      return { id: info.messageId };
    },
  };
}
