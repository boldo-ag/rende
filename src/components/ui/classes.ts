/**
 * As frases de classe que o redesenho de 10/10/2026 (Claude Design)
 * repete em toda tela. Cada uma é UMA decisão do desenho, escrita uma vez: o sobretítulo em
 * caixa alta, os dois títulos em Barlow, o cartão `papel`. Mudar o desenho é mudar aqui.
 *
 * Os tamanhos são os px do handoff ("Fidelity: Alta… medidas em px de handoff") e as cores são
 * os tokens de `docs/design/tokens.css` — nenhuma cor nasce aqui.
 */

/** O sobretítulo: 9,5px, caixa alta, tracking .12em, `tinta-3` ("FILES", "New project"). */
export const OVERLINE = 'fs-9.5 font-semibold uppercase tracking-[.12em] text-fg-tertiary';

/** O título da página: Barlow 600 a 25,5px ("Projects", o nome do projeto). */
export const PAGE_TITLE = 'm-0 font-display fs-25.5 font-semibold tracking-[-0.015em]';

/** O título de seção, de painel e de cartão de projeto: Barlow 600 a 18px. */
export const SECTION_TITLE = 'm-0 font-display fs-18 font-semibold tracking-[-0.01em]';

/** O título das seções da página do job, 15% maior (o time, 15/10/2026: Tasks, Scene, Activity, Drive). */
export const SECTION_TITLE_LG = 'm-0 font-display fs-20.75 font-semibold tracking-[-0.01em]';

/** O mesmo título, sem o aperto: as seções das páginas da equipe (Files, People, Activity, Settings). */
export const SECTION_HEADING = 'm-0 font-display fs-18 font-semibold';

/** O número grande (contadores, "1 of 2"): Barlow Condensed 700. O tamanho vem de quem usa. */
export const BIG_NUMBER = 'font-rail font-bold leading-none tabular-nums';

/**
 * O campo do desenho: pílula `afundado`, sem borda. A altura e o tamanho do texto vêm de quem usa
 * (`h-[36px] fs-12` é o comum; o nome do novo projeto é `h-[38px] fs-12.5`).
 */
export const FIELD = 'min-w-0 rounded-full border-0 bg-sunken px-[14px] text-fg outline-none placeholder:text-fg-muted';

/** A caixa de texto de várias linhas: canto 14, `afundado`, entrelinha 1,5. */
export const TEXTAREA = 'min-w-0 resize-y rounded-r14 border-0 bg-sunken px-[14px] py-[10px] fs-12 leading-[1.5] text-fg outline-none placeholder:text-fg-muted';

/** O rótulo de campo: 11px 600 ("Link name"). O "optional" ao lado é `OPTIONAL`. */
export const FIELD_LABEL = 'fs-11 font-semibold text-fg';

/** O "optional" depois do rótulo: peso normal, `tinta-4`. */
export const OPTIONAL = 'font-normal text-fg-muted';

/** A dica sob um campo: 10,5px `tinta-3`, na entrelinha normal ("The MP4 they watch."). */
export const HINT = 'fs-10.5 text-fg-tertiary';

/** A dica que costuma quebrar linha, com entrelinha 1,45 ("They type their name to come in…"). */
export const HINT_LOOSE = 'fs-10.5 leading-[1.45] text-fg-tertiary';

/** O chip de versão ao lado do nome ("v3"): canto 6, `afundado`, 9,5px 600 `tinta-2`. */
export const VERSION_CHIP = 'flex-none rounded-r6 bg-sunken px-[6px] py-[2px] fs-9.5 font-semibold leading-[1.2] text-fg-secondary';

/** As pílulas pretas sobre o thumb (status, duração): 22px, preto translúcido, texto branco 10,5. */
export const THUMB_PILL = 'absolute bottom-[8px] flex h-[22px] items-center rounded-full bg-scrim-pill fs-10.5 text-on-solid';

/** O "1 new" roxo cheio no canto do thumb (e o "1 new from client" do projeto). */
export const NEW_PILL = 'rounded-full bg-brand font-semibold text-on-brand';
