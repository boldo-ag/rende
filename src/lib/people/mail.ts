/**
 * Os dois emails do login próprio (etapa 8b): o convite e a senha nova. Sem `SMTP_URL`, ninguém manda nada, e o admin
 * copia o link da tela.
 */

import { companyName, farmOf } from '@/lib/farm';
import { mailerFromEnv, type OutgoingMail } from '@/lib/notify/mailer';

const escapeHtml = (text: string): string => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');

export function linkMail(kind: 'invite' | 'reset', to: string, url: string): OutgoingMail {
  const farm = farmOf();
  const where = farm.company === null ? 'Rende, a render farm' : `Rende, the ${companyName(farm)} render farm`;
  const [subject, line, button, after] =
    kind === 'invite'
      ? ['You are invited to Rende', `You are invited to ${where}. Choose a password to come in.`, 'Accept the invite', 'The link works once, for 7 days.']
      : ['Your new Rende password', `Someone asked for a new password for this email on ${where}.`, 'Choose a new password', 'The link works once, for 1 hour. If it was not you, ignore this email: nothing changes.'];
  return {
    to: [to],
    subject,
    text: [line, '', url, '', after].join('\n'),
    html: [`<p style="margin:0 0 12px">${escapeHtml(line)}</p>`, `<p style="margin:0 0 12px"><a href="${escapeHtml(url)}">${button}</a></p>`, `<p style="margin:0;color:#555">${escapeHtml(after)}</p>`].join('\n'),
  };
}

/** Este servidor sabe mandar email? */
export function canSendMail(): boolean {
  return mailerFromEnv() !== null;
}

/** Manda e diz se foi. A falha não derruba o convite: o link continua na tela do admin. */
export async function sendLink(kind: 'invite' | 'reset', to: string, url: string): Promise<boolean> {
  const mailer = mailerFromEnv();
  if (mailer === null) return false;
  try {
    await mailer.send(linkMail(kind, to, url));
    return true;
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', svc: 'auth', msg: 'could not send the email', kind, error: error instanceof Error ? error.message : String(error) }));
    return false;
  }
}
