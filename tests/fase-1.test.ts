/**
 * O MARCO 6 SEM BANCO: as regras do "Delete", o email de "máquina caiu", o script de instalação da
 * torre, o download do agente e o log do agente que gira.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { rotatedName, rotateIfBig } from '../agent/logger';
import { agentFile } from '@/lib/agent/download';
import { installWindowsScript } from '@/lib/agent/install-windows';
import { canDeleteJob, requireDeletable } from '@/lib/jobs/status';
import { downAlertMail, silentFor } from '@/lib/machines/down-alert';
import { emailList } from '@/lib/notify/mailer';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rende-fase1-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Delete: which jobs', () => {
  const stopped = { runningTasks: 0, delivering: false };
  it('a paused, canceled or done job only (14/10/2026)', () => {
    for (const status of ['PAUSED', 'CANCELED', 'DONE'] as const) expect(canDeleteJob({ status, ...stopped })).toBe(true);
    for (const status of ['DRAFT', 'QUEUED', 'RENDERING', 'FAILED'] as const) expect(canDeleteJob({ status, ...stopped })).toBe(false);
  });
  it('not while a machine works on it or Drive reads its frames', () => {
    expect(canDeleteJob({ status: 'PAUSED', runningTasks: 1, delivering: false })).toBe(false);
    expect(canDeleteJob({ status: 'CANCELED', runningTasks: 0, delivering: true })).toBe(false);
    expect(() => requireDeletable({ status: 'PAUSED', runningTasks: 1, delivering: false })).toThrow('A machine is still working on this job.');
  });
});

describe('machine-down email', () => {
  const now = new Date('2026-10-14T09:05:00Z');
  const tower = { id: '1', name: 'TOWER-01', lastSeenAt: new Date('2026-10-14T08:51:00Z') };
  const cloud = { id: '2', name: 'CLOUD-10', lastSeenAt: new Date('2026-10-14T08:52:30Z') };

  it('one machine: its name in the subject, the São Paulo time and the minutes', () => {
    const mail = downAlertMail([tower], ['leo@example.com'], now, 'https://render.example.com/');
    expect(mail.subject).toBe('Rende: TOWER-01 is offline');
    expect(mail.to).toEqual(['leo@example.com']);
    expect(mail.text).toContain('TOWER-01: last heard Oct 14, 5:51 AM (America/Sao_Paulo time), 14 min ago.');
    expect(mail.text).toContain('https://render.example.com/machines');
    expect(mail.html).toContain('<strong>TOWER-01</strong>');
  });

  it('several machines at once: one email', () => {
    const mail = downAlertMail([tower, cloud], ['a@example.com'], now, 'https://render.example.com');
    expect(mail.subject).toBe('Rende: 2 machines are offline');
    expect(mail.text.split('\n').filter((line) => line.includes('last heard'))).toHaveLength(2);
  });

  it('how long it has been silent, in words', () => {
    expect(silentFor(30_000)).toBe('1 min');
    expect(silentFor(119 * 60_000)).toBe('119 min');
    expect(silentFor(20 * 3_600_000)).toBe('20 h');
    expect(silentFor(3 * 86_400_000)).toBe('3 days');
  });

  it('the list of who gets it', () => {
    expect(emailList(' Leo@example.com, marta@example.com,,rita@example.com, leo@example.com, not-an-email ')).toEqual(['leo@example.com', 'marta@example.com', 'rita@example.com']);
    expect(emailList(undefined)).toEqual([]);
  });
});

describe('the install script of the tower', () => {
  it('points at the server, with Windows line ends and nothing left to fill', () => {
    const script = installWindowsScript('https://render.example.com');
    expect(script).toContain("$Server = 'https://render.example.com'");
    expect(script).toContain('irm https://render.example.com/install/windows | iex');
    expect(script).not.toContain('{{');
    expect(script).not.toContain('`');
    expect(script.split('\r\n').length).toBeGreaterThan(100);
    expect(script.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it('downloads the agent with the token, and registers the task as this user', () => {
    const script = installWindowsScript('https://render.example.com');
    expect(script).toContain("'/api/agent/download/windows'");
    expect(script).toContain("Authorization = ('Bearer ' + $token)");
    expect(script).toContain('-RunLevel Highest');
    expect(script).toContain('-Priority 4');
  });

  it('refuses a server address that would break out of the PowerShell string', () => {
    expect(() => installWindowsScript("https://evil.example'; Remove-Item C:\\ -Recurse; '")).toThrow();
    expect(() => installWindowsScript('https://render.example.com/path')).toThrow();
    expect(() => installWindowsScript('http://localhost:3005')).not.toThrow();
  });
});

describe('agent download', () => {
  it('finds the file of each system, or says it is not there', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'rende-agent-windows-x64.exe'), 'MZ');
    await expect(agentFile('windows', { AGENT_DIST_DIR: dir })).resolves.toMatchObject({ name: 'rende-agent-windows-x64.exe', bytes: 2 });
    await expect(agentFile('linux', { AGENT_DIST_DIR: dir })).rejects.toMatchObject({ status: 404 });
    await expect(agentFile('../etc', { AGENT_DIST_DIR: dir })).rejects.toMatchObject({ status: 404 });
  });
});

describe('the agent log turns over', () => {
  it('names', () => {
    expect(rotatedName('C:\\ProgramData\\Rende\\agent\\logs\\agent.log', 1)).toBe('C:\\ProgramData\\Rende\\agent\\logs\\agent.1.log');
    expect(rotatedName('/tmp/agent', 2)).toBe('/tmp/agent.2');
  });

  it('a big log moves to .1, the old ones shift, the oldest goes', () => {
    const dir = tempDir();
    const log = join(dir, 'agent.log');
    for (const [name, text] of [['agent.log', 'new-big'], ['agent.1.log', 'one'], ['agent.2.log', 'two'], ['agent.3.log', 'three']] as const) writeFileSync(join(dir, name), text);
    rotateIfBig(log, 5, 3);
    expect(readdirSync(dir).sort()).toEqual(['agent.1.log', 'agent.2.log', 'agent.3.log']);
    expect(readFileSync(join(dir, 'agent.1.log'), 'utf8')).toBe('new-big');
    expect(readFileSync(join(dir, 'agent.3.log'), 'utf8')).toBe('two');
  });

  it('a small log stays', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'agent.log'), 'tiny');
    rotateIfBig(join(dir, 'agent.log'), 1000, 3);
    expect(readdirSync(dir)).toEqual(['agent.log']);
  });
});
