/**
 * `GET /third-party-notices.txt` — os programas de outras pessoas que vão dentro do Rende, com as licenças (26/12/2026).
 * Público: quem usa o painel tem direito de ler. O arquivo é escrito ao montar a imagem (`scripts/third-party-notices.ts`).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = { 'Content-Type': 'text/plain; charset=utf-8' };

export async function GET(): Promise<Response> {
  try {
    const text = await readFile(join(/* turbopackIgnore: true */ process.cwd(), 'THIRD-PARTY-NOTICES.txt'));
    return new Response(new Uint8Array(text), { headers: { ...HEADERS, 'Cache-Control': 'public, max-age=3600' } });
  } catch {
    return new Response('There is no notices file here: it is written when the image is built (scripts/third-party-notices.ts).\n', { status: 404, headers: HEADERS });
  }
}
