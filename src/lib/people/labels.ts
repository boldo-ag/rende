/** As frases dos diálogos de Settings › People (etapa 8b) — puro. */

export type PersonAction = 'ADMIN' | 'ARTIST' | 'LESSOR' | 'off' | 'on' | 'password' | 'master';

export interface PersonDialog {
  readonly title: string;
  readonly body: string;
  readonly button: string;
  readonly danger: boolean;
}

export function personDialog(action: PersonAction, name: string): PersonDialog {
  switch (action) {
    case 'ADMIN':
      return { title: `Make ${name} an admin?`, body: 'Admins manage every job, the machines, the renderers and the people. They can also spend money on cloud machines.', button: 'Make admin', danger: false };
    case 'ARTIST':
      return { title: `Make ${name} an artist?`, body: 'Artists send jobs and take care of their own. It takes effect right away.', button: 'Make artist', danger: false };
    case 'LESSOR':
      return { title: `Make ${name} a lessor?`, body: 'Lessors see only their own machines and their personal jobs.', button: 'Make lessor', danger: false };
    case 'off':
      return { title: `Turn off ${name}?`, body: 'They are signed out everywhere right away, and cannot sign in. Their jobs stay, and keep rendering. You can turn the account on again.', button: 'Turn off', danger: true };
    case 'on':
      return { title: `Turn on ${name}?`, body: 'They can sign in again with the same password.', button: 'Turn on', danger: false };
    case 'password':
      return { title: `New password for ${name}?`, body: 'You get a link to send them. The current password works until they use it.', button: 'Create link', danger: false };
    case 'master':
      return { title: `Hand the master account to ${name}?`, body: 'From then on only they can hand it over, and you become a regular admin. You cannot undo this yourself.', button: 'Hand over', danger: true };
  }
}
