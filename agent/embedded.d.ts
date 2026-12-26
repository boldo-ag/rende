/**
 * O Bun embute arquivos de texto no executável: `import probe from '../c4d/probe.py' with { type:
 * 'text' }` vira uma string dentro do binário. Esta declaração ensina isso ao TypeScript.
 */
declare module '*.py' {
  const text: string;
  export default text;
}

/** Os avisos de terceiros, que `scripts/build-agent.ts` escreve antes de compilar (`--licenses`). */
declare module '*.txt' {
  const text: string;
  export default text;
}

/** As receitas de renderizador (`recipes/*.yaml`), embutidas do mesmo jeito (20/12/2026). */
declare module '*.yaml' {
  const text: string;
  export default text;
}
