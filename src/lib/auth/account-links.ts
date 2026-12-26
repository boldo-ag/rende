/**
 * Os links que dependem de quem é e de como se entra neste Rende (etapa 8b): os do menu do avatar e os do menu
 * principal. No login próprio, o admin tem "Renderers" e "People" ao lado de Jobs e Machines (o time, na prova da
 * instalação, 25/12/2026); com a Conta, "Renderers" segue no avatar, e quem cuida das pessoas é a Conta.
 */

import type { Ctx } from '@/lib/ctx';
import { canManagePeople } from '@/lib/people/people';
import { canManageRecipes } from '@/lib/recipes/settings';

import { loginMode } from './mode';

export interface AccountLink {
  readonly href: '/welcome' | '/settings/renderers' | '/settings/people' | '/settings/password';
  readonly label: string;
}

/** No menu principal, depois de Jobs e Machines. */
export function sectionLinks(ctx: Ctx): AccountLink[] {
  if (loginMode() !== 'password') return [];
  return [
    ...(canManageRecipes(ctx) ? [{ href: '/settings/renderers', label: 'Renderers' } as const] : []),
    ...(canManagePeople(ctx) ? [{ href: '/settings/people', label: 'People' } as const] : []),
  ];
}

/** No menu do avatar. */
export function accountLinks(ctx: Ctx): AccountLink[] {
  if (loginMode() !== 'password') return canManageRecipes(ctx) ? [{ href: '/settings/renderers', label: 'Renderers' }] : [];
  return [...(canManagePeople(ctx) ? [{ href: '/welcome', label: 'Getting started' } as const] : []), { href: '/settings/password', label: 'Change password' }];
}
