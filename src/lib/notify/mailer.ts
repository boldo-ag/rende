/**
 * O REMETENTE — a única porta por onde o Rende manda email (cópia do `src/lib/notify/mailer.ts` do
 * outro app nosso). Hoje só o worker manda, e só um email: o de "máquina caiu" (marco 6,
 * `src/lib/machines/down-alert.ts`). Nada de "chegou no Drive": o time não quer lotar a caixa de
 * entrada de ninguém.
 *
 * SMTP, e não uma API de provedor: a empresa vive no Google Workspace, e um `SMTP_URL` com senha de
 * app do Google é o que se configura em dez minutos sem DNS. Trocar de provedor é trocar a URL.
 *
 * O `memoryMailer` é o dos testes: guarda o que mandaria.
 */

import { createTransport } from 'nodemailer';

export interface OutgoingMail {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface Mailer {
  send(mail: OutgoingMail): Promise<void>;
}

export interface MemoryMailer extends Mailer {
  readonly sent: OutgoingMail[];
}

export function memoryMailer(): MemoryMailer {
  const sent: OutgoingMail[] = [];
  return {
    sent,
    send: (mail) => {
      sent.push(mail);
      return Promise.resolve();
    },
  };
}

/** `smtps://user:app-password@smtp.gmail.com:465` e o `From` que a pessoa vê. */
export function smtpMailer(url: string, from: string): Mailer {
  const transport = createTransport(url);
  return {
    send: async (mail) => {
      await transport.sendMail({ from, to: [...mail.to], subject: mail.subject, text: mail.text, html: mail.html });
    },
  };
}

/** `null` quando o ambiente não tem remetente: o chamador decide se isso é erro ou silêncio. */
export function mailerFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): Mailer | null {
  const url = env['SMTP_URL']?.trim();
  const from = env['EMAIL_FROM']?.trim();
  if (url === undefined || url === '' || from === undefined || from === '') return null;
  return smtpMailer(url, from);
}

/**
 * Sem SMTP no dev, o email vira ARQUIVO em `dir` (`.dev-outbox/`) e uma linha no log. Nunca em
 * produção: lá, sem `SMTP_URL`, não existe remetente (`mailerFromEnv`).
 */
export function outboxMailer(dir: string): Mailer {
  return {
    send: async (mail) => {
      const { mkdir, writeFile } = await import('node:fs/promises');
      await mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      await writeFile(`${dir}/${stamp}.txt`, `To: ${mail.to.join(', ')}\nSubject: ${mail.subject}\n\n${mail.text}\n`);
      console.warn(`[mail] NOT sent (no SMTP_URL) — "${mail.subject}" → ${mail.to.join(', ')}, written to ${dir}`);
    },
  };
}

/** Os endereços de uma lista separada por vírgula (`ALERT_EMAILS`), sem vazios nem repetidos. */
export function emailList(raw: string | undefined): string[] {
  return [...new Set((raw ?? '').split(',').map((part) => part.trim().toLowerCase()).filter((part) => /^[^\s@]+@[^\s@]+$/u.test(part)))];
}
