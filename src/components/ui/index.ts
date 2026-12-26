/**
 * A superfície pública dos primitivos (o mesmo desenho de outro app nosso).
 *
 * Uma tela importa daqui — `import { Icon, Empty } from '@/components/ui'` — ou do arquivo da
 * peça (`ui/pill`, `ui/segmented`, `ui/toggle`, `ui/tick-box`, `ui/menu`, `ui/monogram`,
 * `ui/inline-popover`, `ui/classes`, `ui/app-mark`).
 *
 * De onde veio cada um: de outro app nosso, o diálogo, o ícone, o toast, a pílula, o segmentado, a chave,
 * a caixa de marcar, o menu, o avatar, os popovers e as frases de classe; do Planner, a tabela, o
 * chip e o estado vazio. A marca (`app-mark`, o ícone do app) também veio de outro app nosso.
 *
 * O CONTRATO DE TODOS ELES, EM UMA LINHA: props entram, JSX sai. Nenhum componente desta pasta
 * consulta, calcula data, conhece `Ctx` ou sabe o que é um job. A regra mora em `src/lib`.
 */

export { Chip } from './chip';
export type { ChipProps, ChipSize, ChipTone } from './chip';

export { Dialog } from './dialog';
export type { DialogProps, DialogSize } from './dialog';

export { Empty } from './empty';
export type { EmptyProps } from './empty';

export { Icon, iconSize } from './icon';
export type { IconName, IconProps, IconSize } from './icon';

export { Progress } from './progress';
export type { ProgressProps, ProgressTone } from './progress';

export { Table, TableBody, TableCell, TableGroupRow, TableHead, TableHeaderCell, TableRow, TableScroll, CellInput } from './table';
export type { CellAlign, CellInputProps, TableCellProps, TableGroupRowProps, TableHeaderCellProps, TableProps, TableRowProps, TableScrollProps } from './table';

export { TOAST_DESTRUCTIVE_DURATION_MS, TOAST_DURATION_MS, ToastProvider, useToast } from './toast';
export type { ToastApi, ToastInput, ToastRecord, ToastTone } from './toast';
