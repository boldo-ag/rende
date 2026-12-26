/**
 * O ÍCONE. Um lugar só decide qual desenho significa o quê.
 *
 * Emoji e caractere solto (`⚠`, `▾`) não são ícone: mudam de desenho entre o Mac e o Windows, não herdam a cor do texto
 * e ignoram o tema escuro. Por isso o `check-design-tokens` os recusa.
 *
 * Os desenhos são os do Lucide (https://lucide.dev, licença ISC). O NOME é vocabulário do produto, não da biblioteca: uma
 * tela pede `<Icon name="locked">`, e trocar de biblioteca é mexer só neste arquivo.
 *
 * TAMANHO É PAR COM O TEXTO: `sm` 14px num rótulo de 11–12px, `md` 16px ao lado do texto de 13px, `lg` 20px em vazio e
 * cabeçalho — vezes `--font-scale`, como a letra. A cor é a do texto.
 *
 * ACESSIBILIDADE: `aria-hidden` por padrão. Ícone SOZINHO num botão precisa de `label`.
 *
 * rende-layering-allow: ui-line-budget — este arquivo É um mapa, não lógica: uma tabela de nomes.
 */

import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  ArrowUpToLine,
  Ban,
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clapperboard,
  Clock,
  Cloud,
  CloudCheck,
  CloudUpload,
  Copy,
  Ellipsis,
  Eye,
  FileText,
  Film,
  Folder,
  Globe,
  History,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  Link,
  List,
  Lock,
  Mail,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Server,
  Settings,
  Share,
  SquareArrowOutUpRight,
  Sun,
  Trash2,
  TriangleAlert,
  Upload,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';

/**
 * O vocabulário. A chave diz o QUE É, nunca como se parece — `locked`, não `padlock`.
 * Um nome de forma envelhece no dia em que o desenho muda; um nome de significado, não.
 */
const ICONS = {
  // Estado e sinal
  locked: Lock,
  late: CircleDot,
  warning: TriangleAlert,
  info: Info,
  // Os alertas da farm (marco 12): o sininho do topo.
  alerts: Bell,
  // O tema: os nomes dizem a ESCOLHA, e não o desenho.
  light: Sun,
  dark: Moon,
  system: Monitor,
  blocked: Ban,
  done: Check,
  clock: Clock,

  // O Rende: o job (uma cena mandada para a farm) e a máquina que renderiza.
  jobs: Clapperboard,
  machines: Server,
  // O que se faz com um job: pausar, retomar (ou mandar), repetir o que falhou.
  pause: Pause,
  resume: Play,
  retry: RotateCcw,
  // A entrega no Drive (0.9.0): pedir, e o job entregue.
  cloud: Cloud,
  deliver: CloudUpload,
  delivered: CloudCheck,

  // Objetos
  people: Users,
  calendar: Calendar,
  link: Link,
  copy: Copy,
  share: Share,
  globe: Globe,
  external: SquareArrowOutUpRight,
  preview: Eye,
  mail: Mail,
  settings: Settings,
  versions: History,
  folder: Folder,
  video: Film,
  image: ImageIcon,
  document: FileText,

  // Vistas
  list: List,
  grid: LayoutGrid,
  hideSidebar: PanelLeftClose,
  showSidebar: PanelLeftOpen,

  // Gestos
  close: X,
  add: Plus,
  edit: Pencil,
  remove: Trash2,
  search: Search,
  expand: ChevronDown,
  previous: ChevronLeft,
  next: ChevronRight,
  up: ArrowUp,
  down: ArrowDown,
  forward: ArrowRight,
  back: ArrowLeft,
  jump: ArrowUpRight,
  sort: ArrowUpDown,
  upload: ArrowUpToLine,
  uploadTray: Upload,
  download: ArrowDownToLine,
  more: Ellipsis,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** Os nomes, em runtime (para o teste que conferir um nome guardado como `string`). */
export const ICON_NAMES: readonly IconName[] = Object.keys(ICONS) as IconName[];

/** `sm` num rótulo de 11–12px · `md` ao lado do texto de 13px · `lg` em vazio e header. */
export type IconSize = 'sm' | 'md' | 'lg';

const PX: Readonly<Record<IconSize, number>> = { sm: 14, md: 16, lg: 20 };

export interface IconProps {
  readonly name: IconName;
  /** Um dos três degraus, ou os px exatos que o desenho pede (12, 13, 14…): o lado da caixa de 24. */
  readonly size?: IconSize | number;
  /**
   * Só quando o ícone está SOZINHO e é a única coisa que diz o que o controle faz.
   * Com rótulo ao lado, deixe vazio: o leitor de tela já leu a palavra.
   */
  readonly label?: string;
  readonly className?: string;
}

/**
 * O tamanho de um ícone: o px do protótipo vezes a escala do produto (`--font-scale`, tokens.css),
 * como a letra — o ícone continua do tamanho da palavra ao lado.
 */
export function iconSize(px: number): { readonly width: string; readonly height: string } {
  const side = `calc(${px}px * var(--font-scale))`;
  return { width: side, height: side };
}

export function Icon({ name, size = 'md', label, className }: IconProps) {
  const px = typeof size === 'number' ? size : PX[size];
  const Drawing = ICONS[name];
  return (
    <Drawing
      aria-hidden={label === undefined ? true : undefined}
      aria-label={label}
      className={`shrink-0${className === undefined ? '' : ` ${className}`}`}
      role={label === undefined ? undefined : 'img'}
      size={px}
      strokeWidth={2}
      style={iconSize(px)}
    />
  );
}
