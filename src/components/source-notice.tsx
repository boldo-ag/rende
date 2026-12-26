/**
 * O AVISO DA LICENÇA, no login e no menu do avatar: a AGPL pede que quem usa o Rende pela rede possa pegar o código da
 * versão que está usando. O `/source` leva a ele (`src/app/source/route.ts`). Se você mudar o Rende, aponte
 * `RENDE_SOURCE_URL` para o código da sua versão.
 */
export function SourceNotice() {
  return (
    <p className="m-0 px-[2px] text-center fs-10.5 leading-[1.5] text-fg-muted">
      Free software (AGPL-3.0-only), with no warranty.
      <br />
      <a className="text-fg-tertiary hover:text-fg" href="/source" rel="noreferrer" target="_blank">
        Source code
      </a>
      {' · '}
      <a className="text-fg-tertiary hover:text-fg" href="/third-party-notices.txt" rel="noreferrer" target="_blank">
        Third-party licenses
      </a>
    </p>
  );
}
