'use client';

/**
 * O TOKEN DA MÁQUINA, mostrado UMA vez: o valor num campo de leitura, o botão de copiar e o aviso.
 * Fechou a janela, ele some — o banco só tem o hash. Perdeu: "New token".
 *
 * Embaixo (marco 6), o comando que instala o agente numa torre Windows, e (17/11/2026) o da torre Linux: os
 * dois pedem este token. Numa torre que já tem o agente, o mesmo comando pede o token novo quando o antigo é
 * recusado.
 */

import { useState } from 'react';

import { Icon } from '@/components/ui';
import { FIELD, HINT_LOOSE } from '@/components/ui/classes';
import { PillButton } from '@/components/ui/pill';

/** Um valor de leitura com o botão de copiar (também na tela do MCP, `/connections`). */
export function CopyField({ label, value }: { readonly label: string; readonly value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="flex items-center gap-[6px]">
      <input aria-label={label} className={`${FIELD} h-[36px] flex-1 font-mono fs-11.5`} onFocus={(event) => event.currentTarget.select()} readOnly spellCheck={false} value={value} />
      <PillButton
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => setCopied(true));
        }}
        tone={copied ? 'raised' : 'soft'}
      >
        <Icon name={copied ? 'done' : 'copy'} size={13} />
        {copied ? 'Copied' : 'Copy'}
      </PillButton>
    </span>
  );
}

export function TokenReveal({ name, token }: { readonly name: string; readonly token: string }) {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const install = `irm ${origin}/install/windows | iex`;
  const installLinux = `wget -qO- ${origin}/install/linux | sudo bash`;
  return (
    <div className="flex flex-col gap-[10px]">
      <p className="m-0 fs-12 leading-[1.5] text-fg">
        The agent on <strong>{name}</strong> signs in with this token. Copy it now: it is shown only once.
      </p>
      <CopyField label="Machine token" value={token} />
      <p className={`m-0 ${HINT_LOOSE}`}>A new token stops the old one.</p>
      <p className="m-0 mt-[6px] fs-12 leading-[1.5] text-fg">
        On a Windows tower, open PowerShell <strong>as administrator</strong> and run this. It asks for the token above, installs the agent and makes it start with Windows. Run it again later to update.
      </p>
      <CopyField label="Install command" value={install} />
      <p className="m-0 mt-[6px] fs-12 leading-[1.5] text-fg">
        On a Linux tower (Ubuntu 22.04 with the NVIDIA driver), run this in the terminal. It asks for the token above and which renderers to install (only Cinema 4D asks for a Maxon account).
      </p>
      <CopyField label="Linux install command" value={installLinux} />
    </div>
  );
}
