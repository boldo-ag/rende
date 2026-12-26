/**
 * O INSTALADOR DA TORRE LINUX (17/11/2026, `src/lib/agent/install-linux.ts`): os passos testados das VMs, o
 * token e o login da Maxon pelo teclado, o serviço do systemd, e o bash válido.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { installLinuxScript } from '@/lib/agent/install-linux';

describe('the Linux tower installer', () => {
  const script = installLinuxScript('https://render.example.com');

  it('installs Cinema 4D, the towers Redshift and the agent as a service', () => {
    expect(script).toContain('wget -qO- https://render.example.com/install/linux | sudo bash');
    expect(script).toContain("SERVER='https://render.example.com'");
    expect(script).toContain("RS_RUN='redshift_2026.9.0_2810739899_linux_x64.run'");
    expect(script).toContain('cp -R "$RS_DIR/redshift4c4d/R2026/Redshift" "$C4D_DIR/bin/plugins/Redshift"');
    expect(script).toContain("LICENSE='net.maxon.license.app.bundle_cinema4d_rs-release~commercial'");
    expect(script).toContain('RS_ENV="RENDE_REDSHIFT_VERSION=$RS_VERSION REDSHIFT_COREDATAPATH=$RS_DIR"');
    expect(script).toContain('"$EXE" --check');
    // O que a pessoa digita vem do teclado: o script chega pelo cano do curl.
    expect(script).toContain('read -r "$@" answer </dev/tty');
    expect(script).not.toContain('${');
  });

  // A TOWER-02, 20/11/2026: o Ubuntu Desktop limpo tropeçou em três coisas.
  it('installs curl itself, since Ubuntu Desktop comes without it', () => {
    const curlInstall = script.indexOf('command -v curl >/dev/null || apt-get');
    expect(curlInstall).toBeGreaterThan(0);
    // Antes do primeiro uso do curl (baixar o agente com o token).
    expect(curlInstall).toBeLessThan(script.indexOf('download_agent() {'));
  });

  it('is read whole before it runs, so the Maxon login cannot eat the rest of it', () => {
    const lines = script.trimEnd().split('\n');
    expect(lines.at(-1)).toBe('main "$@"');
    expect(lines.at(-2)).toBe('}');
    expect(script.indexOf('main() {')).toBeLessThan(script.indexOf('set -E -o pipefail'));
    expect(script).toContain('script -qec "$LOGIN" /dev/null </dev/null');
  });

  it('waits for a real Ubuntu update, not for the shutdown helper that is always on', () => {
    const pattern = /pgrep -f '([^']+)'/u.exec(script)?.[1];
    expect(pattern).toBeDefined();
    const busy = (cmdline: string) => {
      try {
        execFileSync('grep', ['-qE', pattern as string], { input: cmdline });
        return true;
      } catch {
        return false;
      }
    };
    expect(busy('/usr/bin/python3 /usr/bin/unattended-upgrade')).toBe(true);
    expect(busy('/usr/bin/python3 /usr/bin/unattended-upgrade --download-only')).toBe(true);
    expect(busy('/usr/bin/python3 /usr/share/unattended-upgrades/unattended-upgrade-shutdown --wait-for-signal')).toBe(false);
    expect(busy('bash -c sudo systemctl stop unattended-upgrades.service')).toBe(false);
  });

  // A prova da etapa 8c (22/12/2026): uma farm só de Blender não tem o que fazer com o Cinema 4D nem com a Maxon.
  it('installs Cinema 4D and asks for the Maxon account only when it was chosen', () => {
    const gate = script.indexOf('if [ "$WITH_C4D" = 1 ]; then\n# ── 2a.');
    expect(gate).toBeGreaterThan(script.indexOf('/api/agent/renderers"'));
    expect(gate).toBeLessThan(script.indexOf('step "Cinema 4D 2026.4'));
    expect(script.indexOf('  Maxon password: ')).toBeLessThan(script.indexOf('# ── 3b.'));
    expect(script.slice(script.indexOf('# ── 4.'))).not.toContain('Environment=RENDE_REDSHIFT_VERSION');
  });

  // Etapa 9b (23/12/2026): os instaladores da Maxon rodam com `--accept`; quem aceita é a pessoa, antes.
  it('asks to accept the Maxon terms before it downloads anything of Maxon', () => {
    const terms = script.indexOf('https://www.maxon.net/en/legal/eula');
    expect(terms).toBeGreaterThan(script.indexOf('# ── 2a.'));
    expect(terms).toBeLessThan(script.indexOf('installer.maxon.net'));
    expect(terms).toBeLessThan(script.indexOf('--accept'));
  });

  it('asks for the terms of Maxon also when only Redshift is missing or old (26/12/2026)', () => {
    const start = script.indexOf('RS_MARK=$RS_DIR');
    const block = script.slice(start, script.indexOf('RS_PID=', start));
    const run = (mark: string | null, answer: string) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'rende-terms-'));
      for (const file of ['c4d/bin/Commandline', 'mx1/mx1']) {
        mkdirSync(path.join(dir, file, '..'), { recursive: true });
        writeFileSync(path.join(dir, file), '', { mode: 0o755 });
      }
      if (mark !== null) writeFileSync(path.join(dir, '.rende-version'), mark);
      const head = `RS_VERSION=2026.9.0; RS_DIR=${dir}; C4D_DIR=${dir}/c4d; MX1_DIR=${dir}/mx1; say() { :; }; ask() { echo asked >&2; echo ${answer}; }; fail() { echo "$1"; exit 1; }\n`;
      return spawnSync('bash', ['-c', `${head}${block}\necho done`], { encoding: 'utf8' });
    };
    expect(run('2026.9.0', 'n')).toMatchObject({ stdout: 'done\n', stderr: '' });
    for (const mark of [null, '2026.7.0']) {
      expect(run(mark, 'y')).toMatchObject({ stdout: 'done\n', stderr: 'asked\n' });
      expect(run(mark, 'n').status).toBe(1);
    }
  });

  it('is valid bash', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rende-install-'));
    const file = path.join(dir, 'install.sh');
    writeFileSync(file, script);
    expect(() => execFileSync('bash', ['-n', file])).not.toThrow();
  });

  it('refuses a server address that is not plain', () => {
    expect(() => installLinuxScript("https://evil.example'; rm -rf /; '")).toThrow();
  });
});
