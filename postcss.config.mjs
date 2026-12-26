/**
 * PostCSS — um plugin só (igual em outro app nosso).
 *
 * Tailwind 4 não tem mais `tailwind.config.js` nem precisa de `autoprefixer`:
 * o tema mora em CSS (`@theme`, em `src/app/globals.css`) e o prefixo é resolvido
 * pelo Lightning CSS de dentro do próprio `@tailwindcss/postcss`. Plugin a mais
 * aqui é etapa a mais em todo build, por nada.
 */
const config = {
  plugins: {
    '@tailwindcss/postcss': {},
  },
};

export default config;
