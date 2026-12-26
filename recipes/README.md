# Receitas de renderizador

Cada arquivo aqui ensina o Rende a usar um programa de render. O formato está em
`src/lib/recipes/schema.ts` (cada campo comentado) e o porquê em notas internas.

- `c4d-redshift.yaml`: Cinema 4D + Redshift, o de hoje.
- `blender-cycles.yaml`: Blender + Cycles, testado em máquinas com Linux.

Para conferir uma receita sem salvar nada, use a ferramenta `validate_recipe` do MCP do Rende (o Claude
faz isso sozinho) ou rode os testes (`npx vitest run tests/recipes.test.ts`), que conferem todas as
receitas desta pasta.

O nome do arquivo é o `id` da receita.
