/**
 * A VERSÃO DO REDSHIFT NO AGENTE (13/11/2026, `agent/redshift-version.ts`): do ambiente da VM, do Redshift
 * do Maxon App e do console de cada render; e os tempos da tarefa levam a versão ao servidor.
 */
import { describe, expect, it } from 'vitest';

import { detectRedshiftVersion, redshiftVersionOf, RedshiftVersion, versionFromInstall } from '../agent/redshift-version';
import { FrameTimer } from '../agent/timings';

describe('the Redshift version', () => {
  it('comes from the console line the Commandline writes when it opens', () => {
    expect(redshiftVersionOf('21:27:46   1586MB INFO:         Redshift Version: 2026.7.0, Jun  2 2026')).toBe('2026.7.0');
    expect(redshiftVersionOf('Redshift for Cinema 4D 2026.3.0 running on 2026.4.0')).toBeNull();
    const known = new RedshiftVersion(null);
    expect([known.see('Redshift Version: 2026.9.0, Sep  1 2026'), known.see('Redshift Version: 2026.9.0, Sep  1 2026'), known.value]).toEqual(['2026.9.0', null, '2026.9.0']);
  });

  it('comes from the VM or from the Maxon App install when the agent starts', () => {
    const files: Record<string, string> = {
      '/C4D/plugins/Redshift/redshift_pathconfig.xml': '<path name="REDSHIFT_DEFAULT_COREDATAPATH" value="/Applications/Maxon Redshift 2026" />',
      '/Applications/Maxon Redshift 2026/release_notes.txt': '2026.9.0 (2026.09)\n* [C4D] Fixed …',
    };
    const read = (file: string) => files[file] ?? null;
    expect(versionFromInstall('/C4D', read)).toBe('2026.9.0');
    expect(detectRedshiftVersion({ RENDE_REDSHIFT_VERSION: '2026.9.0' }, null, read)).toBe('2026.9.0');
    expect(detectRedshiftVersion({ RENDE_REDSHIFT_VERSION: 'latest' }, '/elsewhere', read)).toBeNull();
    expect(detectRedshiftVersion({}, '/C4D', read)).toBe('2026.9.0');
  });

  it('goes to the server with the task timings', () => {
    const timer = new FrameTimer(0, 'Info');
    timer.line('Redshift Version: 2026.7.0, Jun  2 2026', 1000);
    expect(timer.timings().redshiftVersion).toBe('2026.7.0');
    expect('redshiftVersion' in new FrameTimer(0, 'Info').timings()).toBe(false);
  });
});
