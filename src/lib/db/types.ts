/**
 * A fronteira de tipos do banco (copiada de outro app nosso).
 *
 * `src/lib/db/**` é o único lugar que importa `@prisma/client`. Todo o resto do domínio pega
 * enum e tipo de linha DAQUI — é o que deixa o worker e o agente importarem `src/lib` sem
 * arrastar o Prisma para onde ele não precisa estar.
 */
import { Prisma, type PrismaClient } from '@prisma/client';

// ─────────────────────────── Cliente e transação ───────────────────────────

/**
 * Aceita tanto o cliente raiz quanto o cliente de dentro de um `$transaction`. Toda regra tipa
 * `ctx.db` assim, e por isso a mesma regra roda solta ou dentro de uma transação maior sem
 * nenhuma mudança.
 */
export type Db = PrismaClient | Prisma.TransactionClient;

/** O cliente de dentro de um `$transaction` — sem `$connect`, `$transaction` etc. */
export type TransactionClient = Prisma.TransactionClient;

// ─────────────────── Re-export dos enums e das linhas ───────────────────
// Assinatura de regra fala `Role`, `User` — nunca `import { Role } from '@prisma/client'` fora
// desta pasta.

export { AccessLinkKind, AlertLevel, AlertStatus, AttemptOutcome, CloudVmStatus, DeliveryStatus, JobStatus, MachineKind, RecipeAccess, RecipeTestStatus, Role, SceneUploadStatus, TaskKind, TaskSlot, TaskStatus } from '@prisma/client';

/**
 * O NULL de uma coluna JSON (o Prisma não aceita `null` nela: é o `Prisma.DbNull`). A regra limpa o
 * ponto de retomada da entrega com isto, sem importar `@prisma/client`.
 */
export const JSON_NULL = Prisma.DbNull;

export type { AccessLink, Alert, Delivery, Job, JobEvent, Machine, MachineToken, OutputFile, Prisma, PrismaClient, SceneUpload, SessaoConta, Task, TaskAttempt, User } from '@prisma/client';
