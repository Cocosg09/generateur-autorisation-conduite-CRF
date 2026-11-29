// Messagerie : vrai échange SMTP avec un petit serveur local (sans dépendance).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { chiffrement, creerMessagerie, decrireErreur } from '../src/mail.js';

/**
 * Serveur SMTP minimal : accepte tout, ou refuse l'authentification (535) avec refuserAuth, ou les
 * destinataires listés dans refuserA (550). Garde les destinataires de l'enveloppe (RCPT TO).
 */
async function serveurSmtp({ refuserAuth = false, refuserA = [] } = {}) {
  const recus = [];
  const enveloppe = [];
  const serveur = createServer((socket) => {
    let donnees = null;
    let tampon = '';
    const repondre = (ligne) => socket.write(`${ligne}\r\n`);
    repondre('220 test ESMTP');
    socket.on('data', (morceau) => {
      tampon += morceau.toString('latin1');
      let fin;
      while ((fin = tampon.indexOf('\r\n')) >= 0) {
        const ligne = tampon.slice(0, fin);
        tampon = tampon.slice(fin + 2);
        if (donnees !== null) {
          if (ligne === '.') {
            recus.push(donnees);
            donnees = null;
            repondre('250 2.0.0 Ok: queued as TEST1');
          } else donnees += `${ligne}\n`;
          continue;
        }
        const commande = ligne.slice(0, 4).toUpperCase();
        if (commande === 'EHLO') socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (commande === 'AUTH') repondre(refuserAuth ? '535 5.7.8 Authentication failed' : '235 2.7.0 Authentication successful');
        else if (commande === 'RCPT') {
          const adresse = ligne.match(/<([^>]+)>/)?.[1];
          if (refuserA.includes(adresse)) repondre('550 5.1.1 Mailbox unavailable');
          else { enveloppe.push(adresse); repondre('250 Ok'); }
        } else if (commande === 'DATA') { donnees = ''; repondre('354 End data with <CR><LF>.<CR><LF>'); }
        else if (commande === 'QUIT') { repondre('221 Bye'); socket.end(); }
        else repondre('250 Ok');
      }
    });
  });
  await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
  return { port: serveur.address().port, recus, enveloppe, fermer: () => new Promise((ok) => serveur.close(ok)) };
}

const smtp = (port, autres = {}) => ({
  host: '127.0.0.1', port, secure: false, user: 'envoi@example.org', password: 'secret',
  expediteur: 'Autorisation de conduite <no-reply@example.org>', ...autres,
});
const silencieux = { warn() {}, error() {} };

test('SMTP : message envoyé avec sa pièce jointe PDF', async () => {
  const s = await serveurSmtp();
  try {
    const m = creerMessagerie(smtp(s.port), { production: true, journal: silencieux });
    assert.equal(m.configuree, true);
    assert.deepEqual(m.description, {
      serveur: `127.0.0.1:${s.port}`, chiffrement: 'STARTTLS', utilisateur: 'envoi@example.org',
      expediteur: 'Autorisation de conduite <no-reply@example.org>',
    });
    const r = await m.envoyer({
      a: 'camille@example.org', sujet: 'Votre autorisation', texte: 'Bonjour',
      pieceJointe: { nom: 'Autorisation.pdf', contenu: new Uint8Array(Buffer.from('%PDF-1.4')) },
    });
    assert.ok(r.id);
    assert.equal(s.recus.length, 1);
    assert.match(s.recus[0], /^To: camille@example\.org$/m);
    assert.match(s.recus[0], /filename=Autorisation\.pdf/);
  } finally {
    await s.fermer();
  }
});

test('SMTP : la boîte du RTPA en copie (Cc) du même message', async () => {
  const s = await serveurSmtp();
  try {
    const m = creerMessagerie(smtp(s.port), { production: true, journal: silencieux });
    await m.envoyer({ a: 'camille@example.org', cc: 'rtpa@example.org', sujet: 'Votre autorisation', texte: 'Bonjour' });
    assert.equal(s.recus.length, 1, 'un seul message');
    assert.deepEqual(s.enveloppe, ['camille@example.org', 'rtpa@example.org']);
    assert.match(s.recus[0], /^To: camille@example\.org$/m);
    assert.match(s.recus[0], /^Cc: rtpa@example\.org$/m);
  } finally {
    await s.fermer();
  }
});

test('SMTP : copie refusée, le message au bénévole reste envoyé ; bénévole refusé, échec définitif', async () => {
  const s = await serveurSmtp({ refuserA: ['rtpa@example.org'] });
  try {
    const m = creerMessagerie(smtp(s.port), { production: true, journal: silencieux });
    assert.ok((await m.envoyer({ a: 'camille@example.org', cc: 'rtpa@example.org', sujet: 's', texte: 't' })).id);
    assert.deepEqual(s.enveloppe, ['camille@example.org']);
    const erreur = await m.envoyer({ a: 'rtpa@example.org', cc: 'camille@example.org', sujet: 's', texte: 't' }).catch((e) => e);
    assert.equal(erreur.code, 'EENVELOPE');
    assert.equal(erreur.permanent, true);
  } finally {
    await s.fermer();
  }
});

test('SMTP : authentification refusée, erreur définitive et lisible', async () => {
  const s = await serveurSmtp({ refuserAuth: true });
  try {
    const m = creerMessagerie(smtp(s.port), { production: true, journal: silencieux });
    const erreur = await m.envoyer({ a: 'camille@example.org', sujet: 's', texte: 't' }).catch((e) => e);
    assert.equal(erreur.code, 'EAUTH');
    assert.equal(erreur.permanent, true);
    assert.match(decrireErreur(erreur), /^EAUTH 535 : .*Authentication failed/);
    assert.doesNotMatch(decrireErreur(erreur), /secret/);
  } finally {
    await s.fermer();
  }
});

test('SMTP absent : erreur en production, console en développement', async () => {
  const prod = creerMessagerie({ expediteur: 'x' }, { production: true, journal: silencieux });
  assert.equal(prod.configuree, false);
  await assert.rejects(prod.envoyer({ a: 'a@example.org', sujet: 's', texte: 't' }), { code: 'ENOCONFIG' });
  const dev = creerMessagerie({ expediteur: 'x' }, { production: false, journal: silencieux });
  assert.deepEqual(await dev.envoyer({ a: 'a@example.org', sujet: 's', texte: 't' }), { simule: true });
});

test('SMTP : chiffrement déduit du port, SMTP_SECURE contraire ignoré', () => {
  assert.equal(chiffrement({ port: 465 }, silencieux), true);
  assert.equal(chiffrement({ port: 465, secure: false }, silencieux), true);
  assert.equal(chiffrement({ port: 587, secure: true }, silencieux), false);
  assert.equal(chiffrement({ port: 25 }, silencieux), false);
  assert.equal(chiffrement({ port: 2525, secure: true }, silencieux), true);
});
