/**
 * PARA QUEM É O JOB (marco 7, notas internas).
 *
 *   COMPANY     o de sempre: roda em qualquer máquina com "Acme available" (as da empresa e as dos
 *             locadores que deixaram), e a empresa paga a hora de placa nas máquinas dos locadores.
 *   PERSONAL  o render de quem aluga máquinas para a empresa: roda só nas máquinas dessa pessoa, de
 *             graça, e só ela e os admins o veem.
 *
 * Só com a locação ligada (`RENDE_RENTALS`, `src/lib/farm.ts`, etapa 8a): sem ela, todo job é da empresa (o `COMPANY` do
 * banco, um nome interno), e o seletor não aparece.
 *
 * QUEM ESCOLHE (`BillingChoice`, sempre pelo DONO do job, não por quem clica):
 *   - `company`    quem não tem máquina: só Acme.
 *   - `personal` o locador de fora (papel LESSOR): só pessoal.
 *   - `choose`   quem é da empresa e tem máquina (o Luiz): escolhe, sem padrão, no "Render".
 */

import { z } from 'zod';

import { can } from '@/lib/auth/permissions';
import type { Ctx } from '@/lib/ctx';
import type { Role } from '@/lib/db/types';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import { companyName, farmOf } from '@/lib/farm';

export const BILLINGS = ['COMPANY', 'PERSONAL'] as const;
export const Billing = z.enum(BILLINGS);
export type Billing = z.infer<typeof Billing>;

export type BillingChoice = 'company' | 'personal' | 'choose';

/** A pessoa aluga alguma máquina para a empresa? */
export async function ownsMachines(ctx: Ctx, userId: string): Promise<boolean> {
  return (await ctx.db.machine.count({ where: { ownerId: userId, removedAt: null } })) > 0;
}

/** O que o dono do job pode escolher. */
export async function billingChoiceFor(ctx: Ctx, owner: { readonly id: string; readonly role: Role }): Promise<BillingChoice> {
  if (!farmOf().rentals) return 'company';
  if (!can(owner.role, 'job:read')) return 'personal';
  return (await ownsMachines(ctx, owner.id)) ? 'choose' : 'company';
}

/**
 * O "para quem" que vale. `required`: quem escolhe TEM que escolher (o "Render" do formulário); fora
 * dele (o rascunho que nasce do upload), o padrão de quem escolhe é Acme até ele escolher.
 */
export function resolveBilling(choice: BillingChoice, requested: Billing | null, required: boolean): Billing {
  if (choice === 'company') {
    if (requested === 'PERSONAL') throw new ForbiddenError(`Personal jobs are for people who rent machines to ${companyName(farmOf())}.`, { hint: 'Send it without that choice.' });
    return 'COMPANY';
  }
  if (choice === 'personal') {
    if (requested === 'COMPANY') throw new ForbiddenError('Your jobs are personal: they run on your machines only.', { hint: 'Send it for yourself.' });
    return 'PERSONAL';
  }
  if (requested !== null) return requested;
  if (!required) return 'COMPANY';
  const message = `Choose who this job is for: ${companyName(farmOf())}, or you (it runs on your machines only).`;
  throw new ValidationError(message, [{ path: 'billing', message, code: 'required' }]);
}
