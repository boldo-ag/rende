/**
 * OS NOMES NO DRIVE — o mesmo desenho da farm antiga, em funções puras:
 *
 *   Renders/<pessoa>/<job>_<número>/<job>_<número>_renders.zip
 *
 * `Renders` é a pasta de `DRIVE_ROOT_FOLDER_ID` (na conta
 * do Drive da farm). `<pessoa>` é o começo do email do dono (`leo@example.com` → `leo`), o nome
 * das pastas que já existem lá; `<job>` é o nome do job, com espaço e caixa como a pessoa escreveu.
 *
 * O QUE MUDA DA FARM ANTIGA: os nomes entram na busca do Drive ESCAPADOS (`driveQueryString`). O
 * código antigo colava o nome entre aspas, e um job chamado `Client's cut` quebrava a busca (o Drive
 * responde 400) — ou, pior, um nome com `' or name = '` achava outra pasta. E os caracteres que o
 * Windows não aceita em nome de arquivo (`\ / : * ? " < > |`) viram `_`: o zip baixa na torre.
 */

/** O link da pasta no Drive (o "Download do Drive" da farm antiga). */
export function driveFolderUrl(folderId: string): string {
  return `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
}

/** Um id do Drive: letras, números, `-` e `_` (o que entra cru numa busca, entre aspas). */
export function isDriveId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,200}$/u.test(id);
}

/**
 * Um texto entre aspas simples numa busca do Drive (`q`): a barra invertida e a aspa simples são
 * escapadas com uma barra invertida (a regra da API v3, "Search for files and folders").
 */
export function driveQueryString(text: string): string {
  return `'${text.replace(/\\/gu, '\\\\').replace(/'/gu, "\\'")}'`;
}

function stripAccents(text: string): string {
  return text.normalize('NFKD').replace(/[̀-ͯ]/gu, '');
}

/**
 * A pasta da pessoa: o começo do email do dono, como as pastas que a farm antiga criou com o nome
 * do Deadline (`leo`). Sem o `+etiqueta`, em minúsculas, sem acento, só `a-z0-9._-`; vazio vira
 * `unknown` (o mesmo da farm antiga).
 */
export function userFolderName(email: string): string {
  const local = (email.split('@')[0] ?? '').split('+')[0] ?? '';
  const clean = stripAccents(local)
    .toLowerCase()
    .replace(/[^a-z0-9._-]/gu, '')
    .replace(/^[._-]+|[._-]+$/gu, '')
    .slice(0, 64);
  return clean === '' ? 'unknown' : clean;
}

/** O que o Windows não aceita num nome de arquivo, e os caracteres de controle. */
const WINDOWS_FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f]/gu;

/**
 * O nome do job num nome de pasta e de arquivo: como a pessoa escreveu (espaço, caixa, acento), sem
 * os caracteres que o Windows recusa, sem espaço repetido e sem ponto ou espaço no fim (o Windows
 * corta). Até 120 caracteres; vazio vira `job`.
 */
export function safeJobName(name: string): string {
  const clean = name
    .normalize('NFC')
    .replace(WINDOWS_FORBIDDEN, '_')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 120)
    .replace(/[. ]+$/u, '');
  return clean === '' ? 'job' : clean;
}

/** A pasta do job: `<job>_<número>` (`OPERA TEASER CENA04_8`). */
export function jobFolderName(jobName: string, jobNumber: number): string {
  return `${safeJobName(jobName)}_${jobNumber}`;
}

/** O zip: `<job>_<número>_renders.zip`, dentro da pasta do job. */
export function zipFileName(jobName: string, jobNumber: number): string {
  return `${jobFolderName(jobName, jobNumber)}_renders.zip`;
}

/** A pasta dos jobs pessoais de um locador (marco 7), dentro da pasta dele. */
export const PERSONAL_FOLDER = 'Pessoal';

/**
 * O caminho inteiro, para o log e a linha do tempo: `Renders/leo/CENA04_12/CENA04_12_renders.zip`;
 * o job pessoal (marco 7) vai um nível abaixo, em `Renders/luiz/Pessoal/CENA04_12/…`.
 */
export function deliveryPath(email: string, jobName: string, jobNumber: number, personal = false, folder: string | null = null): string {
  return `Renders/${userFolderName(email)}/${personal ? `${PERSONAL_FOLDER}/` : ''}${folder ?? jobFolderName(jobName, jobNumber)}/${zipFileName(jobName, jobNumber)}`;
}
