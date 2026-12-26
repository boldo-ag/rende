/**
 * O DRIVE DE MENTIRA, como servidor de dev (o teste de ponta a ponta da entrega, 0.9.0) — a mesma
 * implementação dos testes (`tests/support/fake-drive.ts`), escutando só em 127.0.0.1.
 *
 *   npm run dev:drive -- --port 9200 --data /caminho/drive --secrets /caminho/secrets
 *
 * Com `--secrets`, grava ali um `credentials.json` (o app "installed") e um `token.json` (o formato
 * do Python), 0600, que batem com este Drive. O worker roda
 * com:
 *
 *   DRIVE_API_URL=http://127.0.0.1:9200 DRIVE_ROOT_FOLDER_ID=RendersRootFolder \
 *   DRIVE_CREDENTIALS_FILE=/caminho/secrets/credentials.json DRIVE_TOKEN_FILE=/caminho/secrets/token.json \
 *   npm run worker
 *
 * As falhas, a qualquer hora: `curl -X POST localhost:9200/__fake/control -d '{"dropAfterBytes":300000000}'`
 * (`fail503`, `partial`, `expireSessions`, `rejectRefresh`). `GET /__fake/files` lista o que existe.
 *
 * Opções: --port 9200 · --data <pasta> (padrão: uma temporária) · --secrets <pasta> ·
 * --token-ttl 3600 · --drop-after-mb 300 (a primeira queda já armada).
 */

import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { startFakeDrive } from '../tests/support/fake-drive';

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? undefined : process.argv[index + 1];
}

async function main(): Promise<void> {
  const port = Number(option('port') ?? 9200);
  const dataDir = option('data');
  const secrets = option('secrets');
  const ttl = option('token-ttl');
  const drive = await startFakeDrive({
    port,
    ...(dataDir === undefined ? {} : { dataDir }),
    ...(ttl === undefined ? {} : { tokenTtlSeconds: Number(ttl) }),
    log: (line) => console.log(`[fake-drive] ${line}`),
  });
  const dropMb = option('drop-after-mb');
  if (dropMb !== undefined) drive.control.dropAfterBytes = Math.round(Number(dropMb) * 1024 * 1024);

  if (secrets !== undefined) {
    mkdirSync(secrets, { recursive: true, mode: 0o700 });
    const credentials = { installed: { client_id: 'fake-client.apps.googleusercontent.com', project_id: 'rende-fake', auth_uri: 'https://accounts.google.com/o/oauth2/auth', token_uri: 'https://oauth2.googleapis.com/token', client_secret: 'fake-secret', redirect_uris: ['http://localhost'] } };
    const token = { token: 'ya29.stale', refresh_token: 'fake-refresh-token', token_uri: 'https://oauth2.googleapis.com/token', client_id: 'fake-client.apps.googleusercontent.com', client_secret: 'fake-secret', scopes: ['https://www.googleapis.com/auth/drive'], universe_domain: 'googleapis.com', account: '', expiry: '2026-10-12T00:00:00Z' };
    for (const [name, body] of [['credentials.json', credentials], ['token.json', token]] as const) {
      const path = join(secrets, name);
      writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
    }
    console.log(`[fake-drive] wrote credentials.json and token.json to ${secrets}`);
  }
  console.log(`[fake-drive] listening on ${drive.url} · root folder ${drive.rootFolderId} · data ${drive.dataDir}`);

  const stop = (): void => {
    void drive.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main();
