/**
 * O papel, em palavra para a tela. Um lugar só: a barra do topo hoje, a lista de pessoas depois.
 * A política (quem pode o quê) nasce junto com a primeira ação que ela decide.
 */
import type { Role } from '@/lib/db/types';

const LABEL: Readonly<Record<Role, string>> = { ADMIN: 'Admin', ARTIST: 'Artist', LESSOR: 'Lessor' };

export function roleLabel(role: Role): string {
  return LABEL[role];
}
