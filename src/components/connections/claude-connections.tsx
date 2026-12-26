'use client';

/**
 * A TELA "USE RENDE IN CLAUDE" (`/connections`, 16/10/2026): os dois jeitos de ligar o Claude no Rende.
 *
 *   Claude Code    um token pessoal (aparece uma vez) e o `claude mcp add` pronto para copiar; os tokens que
 *                  existem, com "Revoke"
 *   o app Claude   o endereço do `/api/mcp`, que entra pela Conta (Settings › Connectors)
 *
 * E o que perguntar. O estado mora em `use-api-tokens.ts`; a lista vem pronta do servidor.
 */

import { Icon } from '@/components/ui';
import { FIELD, FIELD_LABEL, HINT_LOOSE, SECTION_TITLE } from '@/components/ui/classes';
import { pill, PillButton } from '@/components/ui/pill';

import { CopyField } from '../machines/token-reveal';

import { useApiTokens } from './use-api-tokens';

export interface TokenListRow {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly created: string;
  readonly lastUsed: string;
}

const CARD = 'flex flex-col gap-[12px] rounded-surface bg-card px-[20px] py-[18px]';

export const TRY_ASKING: readonly string[] = [
  'How is job 34 doing? Which frames failed?',
  'What are the machines rendering right now?',
  'Pause job 25, and raise job 34 to priority 80',
  'Render again the frames 120-130 of job 34',
  'Turn on a 4× RTX 6000 Ada in the cloud',
  'Shut down CLOUD-03',
];

export function ClaudeConnections({ url, tokens, connector }: { readonly url: string; /** Este servidor aceita o app do Claude (alguém faz o OAuth: hoje, a Conta). */ readonly connector: boolean; readonly tokens: readonly TokenListRow[] }) {
  const state = useApiTokens();
  return (
    <div className="flex flex-col gap-[16px]">
      <section className={CARD}>
        <h2 className={SECTION_TITLE}>Claude Code</h2>
        <p className={`m-0 ${HINT_LOOSE}`}>In a terminal, or in the Code tab of the Claude app. The token acts as you: it can do what you can do in Rende.</p>
        {state.created === null ? (
          <div className="flex flex-wrap items-end gap-[8px]">
            <label className="flex min-w-[220px] flex-1 flex-col gap-[6px]">
              <span className={FIELD_LABEL}>Token name</span>
              <input className={`${FIELD} h-[36px] fs-12`} maxLength={80} onChange={(event) => state.setName(event.currentTarget.value)} value={state.name} />
            </label>
            <PillButton disabled={state.busy || state.name.trim() === ''} onClick={state.create} tone="filled">
              <Icon name="add" size={13} />
              Create token
            </PillButton>
          </div>
        ) : (
          <div className="flex flex-col gap-[10px]">
            <p className="m-0 fs-12 leading-[1.5] text-fg">Copy it now: it is shown only once. Then run the command in a terminal.</p>
            <CopyField label="Token" value={state.created} />
            <CopyField label="Claude Code command" value={`claude mcp add --scope user --transport http rende ${url} --header "Authorization: Bearer ${state.created}"`} />
            <span>
              <PillButton onClick={state.forget} tone="filled">
                Done
              </PillButton>
            </span>
          </div>
        )}
        {state.error === null ? null : (
          <p className="m-0 fs-11.5 text-destructive" role="alert">
            {state.error}
          </p>
        )}
        {tokens.length === 0 ? null : (
          <ul aria-label="Your tokens" className="m-0 flex list-none flex-col gap-[6px] p-0">
            {tokens.map((token) => (
              <li className="flex flex-wrap items-center gap-x-[12px] gap-y-[4px] rounded-r10 bg-sunken px-[12px] py-[8px] fs-12" key={token.id}>
                <span className="font-semibold text-fg">{token.name}</span>
                <span className="font-mono fs-11 text-fg-tertiary">{token.prefix}…</span>
                <span className="fs-11 text-fg-tertiary">
                  created {token.created} · used {token.lastUsed}
                </span>
                <button className={`${pill('paperDanger', 'xs')} ml-auto`} disabled={state.busy} onClick={() => state.revoke(token.id)} type="button">
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {!connector ? null : (
      <section className={CARD}>
        <h2 className={SECTION_TITLE}>The Claude app</h2>
        <p className={`m-0 ${HINT_LOOSE}`}>On claude.ai, the Mac and Windows app or the phone: Settings › Connectors › Add custom connector, paste this address, then sign in.</p>
        <CopyField label="Connector address" value={url} />
      </section>
      )}

      <section className={CARD}>
        <h2 className={SECTION_TITLE}>Try asking</h2>
        <ul className="m-0 flex list-none flex-col gap-[6px] p-0 fs-12 text-fg-secondary">
          {TRY_ASKING.map((line) => (
            <li key={line}>“{line}”</li>
          ))}
        </ul>
        <p className={`m-0 ${HINT_LOOSE}`}>Turning cloud machines on and off is for admins. Sending a new scene, canceling and deleting jobs stay in the panel.</p>
      </section>
    </div>
  );
}
