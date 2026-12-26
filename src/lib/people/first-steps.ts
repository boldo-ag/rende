/**
 * OS PRIMEIROS PASSOS de uma farm nova (25/12/2026): os quatro do `/welcome`, com o que já está feito de verdade no
 * banco. Até aqui a tela abria uma vez só, depois do Setup, e nada levava de volta: o time se perdeu nela na prova da
 * instalação. Só para quem cuida das pessoas (o admin, no login próprio); com a Conta, nem pergunta ao banco.
 *
 * O passo não guarda "feito" em lugar nenhum: ele olha a farm. Quem apaga a única máquina volta a ver o passo dela.
 */

import type { Ctx } from '@/lib/ctx';

import { canManagePeople } from './people';

export interface FirstStep {
  readonly href: '/settings/renderers' | '/machines' | '/settings/people' | '/jobs/new';
  readonly title: string;
  readonly text: string;
  readonly done: boolean;
}

export interface FirstSteps {
  readonly steps: readonly FirstStep[];
  readonly done: number;
  /** O primeiro que falta, ou `null`: está tudo feito. */
  readonly next: FirstStep | null;
}

export async function firstSteps(ctx: Ctx): Promise<FirstSteps | null> {
  if (!canManagePeople(ctx)) return null;
  const [renderers, machine, people, invite, job] = await Promise.all([
    ctx.db.recipe.findMany({ where: { access: { not: 'OFF' } }, orderBy: { name: 'asc' }, select: { name: true } }),
    ctx.db.machine.findFirst({ where: { lastSeenAt: { not: null } }, select: { id: true } }),
    ctx.db.user.count({ where: { disabledAt: null } }),
    ctx.db.accessLink.findFirst({ where: { kind: 'INVITE', usedAt: null }, select: { id: true } }),
    ctx.db.job.findFirst({ where: { status: { not: 'DRAFT' } }, select: { id: true } }),
  ]);
  const on = renderers.map((recipe) => recipe.name).join(', ');
  const steps: FirstStep[] = [
    { href: '/settings/renderers', title: 'Choose the renderers', text: on === '' ? 'Turn on the programs your farm renders with, like Blender or Cinema 4D with Redshift.' : `On now: ${on}. Open it to change.`, done: on !== '' },
    { href: '/machines', title: 'Add a machine', text: 'Install the agent on a computer with a graphics card. It asks Rende for frames to render.', done: machine !== null },
    { href: '/settings/people', title: 'Invite people', text: 'Artists send jobs. Admins also take care of the machines and the renderers.', done: people > 1 || invite !== null },
    { href: '/jobs/new', title: 'Send the first job', text: 'Upload a scene. Rende reads it, and you choose the frames.', done: job !== null },
  ];
  return { steps, done: steps.filter((step) => step.done).length, next: steps.find((step) => !step.done) ?? null };
}
