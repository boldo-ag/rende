/**
 * O C4D DE CADA SISTEMA (`agent/c4d.ts`): achar a instalação, a versão e as linhas de comando do
 * render e do probe no macOS, no Windows e no Linux — conferidas aqui, em qualquer máquina.
 */
import { describe, expect, it } from 'vitest';

import { c4dpyArgs, commandlineArgs, compareVersions, describeLaunch, findC4d, installAt, parseBuildTxt, probeLaunch, renderLaunch, versionFromFolder, type C4dInstall, type InstallFs } from '../agent/c4d';

/** Um disco de mentira: os caminhos que existem, e o texto de cada arquivo. */
function fakeFs(files: Record<string, string>, dirs: readonly string[] = []): InstallFs {
  const all = new Set([...Object.keys(files), ...dirs]);
  const sep = (path: string): string => (path.includes('\\') ? '\\' : '/');
  return {
    exists: (path) => all.has(path),
    isDirectory: (path) => dirs.includes(path),
    list: (path) => [...new Set([...all].filter((item) => item.startsWith(`${path}${sep(path)}`)).map((item) => item.slice(path.length + 1).split(/[\\/]/u)[0] ?? ''))].filter((name) => name !== ''),
    readText: (path) => files[path] ?? null,
  };
}

const MAC_DIR = '/Applications/Maxon Cinema 4D 2026';
const MAC: C4dInstall = {
  platform: 'darwin',
  dir: MAC_DIR,
  binDir: MAC_DIR,
  commandline: `${MAC_DIR}/Commandline.app/Contents/MacOS/Commandline`,
  c4dpy: `${MAC_DIR}/c4dpy.app/Contents/MacOS/c4dpy`,
  version: '2026.4',
};
const WIN: C4dInstall = {
  platform: 'win32',
  dir: 'C:\\Program Files\\Maxon Cinema 4D 2026',
  binDir: 'C:\\Program Files\\Maxon Cinema 4D 2026',
  commandline: 'C:\\Program Files\\Maxon Cinema 4D 2026\\Commandline.exe',
  c4dpy: 'C:\\Program Files\\Maxon Cinema 4D 2026\\c4dpy.exe',
  version: '2026.4',
};
const LINUX: C4dInstall = {
  platform: 'linux',
  dir: '/opt/maxon/cinema4dr2026.400',
  binDir: '/opt/maxon/cinema4dr2026.400/bin',
  commandline: '/opt/maxon/cinema4dr2026.400/bin/Commandline',
  c4dpy: '/opt/maxon/cinema4dr2026.400/bin/c4dpy',
  version: '2026.4',
};

const LICENSE = { g_licenseModel: 'LICENSEMODEL::MAXONAPP' };

describe('the version', () => {
  it('comes from resource/build.txt, or from the folder name', () => {
    expect(parseBuildTxt('2026_4_0_061d550da2a6_2875090037\n')).toBe('2026.4');
    expect(parseBuildTxt('2026_4_1_abc_1')).toBe('2026.4.1');
    expect(parseBuildTxt('nonsense')).toBeNull();
    expect(versionFromFolder('cinema4dr2026.400')).toBe('2026.4');
    expect(versionFromFolder('cinema4dr2026.401')).toBe('2026.4.1');
    expect(versionFromFolder('Maxon Cinema 4D 2026')).toBe('2026');
    expect(versionFromFolder('Redshift')).toBeNull();
    expect(compareVersions('2026.4', '2026.10')).toBeLessThan(0);
    expect(compareVersions('2026.4.1', '2026.4')).toBeGreaterThan(0);
  });
});

describe('finding Cinema 4D', () => {
  it('reads the macOS install in /Applications, with the version from build.txt', () => {
    const fs = fakeFs({ [MAC.commandline]: '', [`${MAC_DIR}/resource/build.txt`]: '2026_4_0_061d550da2a6_2875090037' }, ['/Applications', MAC_DIR]);
    expect(findC4d('darwin', {}, null, fs)).toMatchObject({ install: MAC, warning: null });
  });

  it('takes the newest 2026 and leaves a newer major for later (with a warning when 2026 is missing)', () => {
    const a = 'C:\\Program Files\\Maxon Cinema 4D 2026';
    const b = 'C:\\Program Files\\Maxon Cinema 4D 2027';
    const files = { [`${a}\\Commandline.exe`]: '', [`${a}\\resource\\build.txt`]: '2026_4_0_x', [`${b}\\Commandline.exe`]: '', [`${b}\\resource\\build.txt`]: '2027_0_0_x' };
    const both = findC4d('win32', { ProgramFiles: 'C:\\Program Files' }, null, fakeFs(files, [a, b]));
    expect(both.install?.dir).toBe(a);
    expect(both.found.map((install) => install.version)).toEqual(['2027.0', '2026.4']);

    const onlyNew = findC4d('win32', { ProgramFiles: 'C:\\Program Files' }, null, fakeFs({ [`${b}\\Commandline.exe`]: '', [`${b}\\resource\\build.txt`]: '2027_0_0_x' }, [b]));
    expect(onlyNew.install?.dir).toBe(b);
    expect(onlyNew.warning).toMatch(/Cinema 4D 2026 not found/u);
  });

  it('finds the Linux install in /opt/maxon, with the executables in bin/', () => {
    const older = '/opt/maxon/cinema4dr2026.300';
    const fs = fakeFs({ [LINUX.commandline]: '', [`${older}/bin/Commandline`]: '' }, [LINUX.dir, older]);
    const found = findC4d('linux', {}, null, fs);
    expect(found.install).toEqual(LINUX);
    expect(found.found).toHaveLength(2);
  });

  it('uses c4dDir when it is set, and finds nothing where there is no Commandline', () => {
    expect(installAt('linux', LINUX.binDir, fakeFs({ [LINUX.commandline]: '' }))?.binDir).toBe(LINUX.binDir);
    const missing = findC4d('darwin', {}, '/Applications/Nope', fakeFs({}));
    expect(missing).toMatchObject({ install: null, searched: ['/Applications/Nope'] });
  });
});

describe('the Commandline of each system', () => {
  const target = { scene: '/work/scenes/abc/shot.c4d', start: 1, end: 4, step: 1, take: null, outDir: '/work/out/job-12', base: 'shot' };

  it('macOS (Apple Silicon): arch -arm64, no -noopengl, the license from the Maxon App', () => {
    expect(renderLaunch(MAC, target, 'arm64')).toEqual({
      command: '/usr/bin/arch',
      args: ['-arm64', MAC.commandline, '-nogui', '-render', target.scene, '-frame', '1', '4', '1', '-oimage', '/work/out/job-12/shot', '-omultipass', '/work/out/job-12/AOV/shot_AOV', '-redshift-log-console', 'Info'],
      cwd: MAC_DIR,
      env: LICENSE,
    });
    // Um Mac Intel roda o Commandline direto.
    expect(renderLaunch(MAC, target, 'x64').command).toBe(MAC.commandline);
  });

  it('Windows: Commandline.exe with -noopengl, Windows paths and the take', () => {
    const windows = { ...target, scene: 'C:\\ProgramData\\Rende\\agent\\scenes\\abc\\shot.c4d', outDir: 'C:\\ProgramData\\Rende\\agent\\out\\job-12', take: 'Wide', step: 2 };
    expect(renderLaunch(WIN, windows, 'x64')).toEqual({
      command: WIN.commandline,
      args: ['-nogui', '-noopengl', '-render', windows.scene, '-frame', '1', '4', '2', '-take', 'Wide', '-oimage', 'C:\\ProgramData\\Rende\\agent\\out\\job-12\\shot', '-omultipass', 'C:\\ProgramData\\Rende\\agent\\out\\job-12\\AOV\\shot_AOV', '-redshift-log-console', 'Info'],
      cwd: WIN.binDir,
      env: LICENSE,
    });
  });

  it('Linux: bash loads setup_c4d_env, then execs Commandline with the arguments as "$@", in English UTF-8', () => {
    const spec = renderLaunch(LINUX, target, 'x64');
    expect(spec.command).toBe('/bin/bash');
    expect(spec.args.slice(0, 3)).toEqual(['-c', '. ./setup_c4d_env && exec ./Commandline "$@"', 'rende-agent']);
    expect(spec.args.slice(3)).toEqual(commandlineArgs('linux', target));
    expect(spec.args).toContain('-noopengl');
    expect(spec).toMatchObject({ cwd: LINUX.binDir, env: { ...LICENSE, LC_ALL: 'en_US.UTF-8' } });
  });
});

describe('the probe (c4dpy) of each system', () => {
  const probe = { script: '/work/c4d/probe.py', scene: '/work/scenes/abc/shot.c4d', out: '/work/probe/job-12/probe.json', thumb: '/work/probe/job-12/preview.jpg' };

  it('runs probe.py on the cached scene, with -noopengl before the script outside the Mac', () => {
    expect(probeLaunch(MAC, probe, 'arm64')).toEqual({
      command: '/usr/bin/arch',
      args: ['-arm64', MAC.c4dpy, probe.script, probe.scene, '--out', probe.out, '--thumb', probe.thumb],
      cwd: MAC_DIR,
      env: LICENSE,
    });
    expect(c4dpyArgs('win32', probe)).toEqual(['-noopengl', probe.script, probe.scene, '--out', probe.out, '--thumb', probe.thumb]);
    expect(probeLaunch(LINUX, probe, 'x64').args.slice(0, 4)).toEqual(['-c', '. ./setup_c4d_env && exec ./c4dpy "$@"', 'rende-agent', '-noopengl']);
  });

  it('prints a command line someone could paste, quoting what has spaces', () => {
    expect(describeLaunch(probeLaunch(MAC, probe, 'arm64'))).toBe(
      'g_licenseModel=LICENSEMODEL::MAXONAPP /usr/bin/arch -arm64 "/Applications/Maxon Cinema 4D 2026/c4dpy.app/Contents/MacOS/c4dpy" /work/c4d/probe.py /work/scenes/abc/shot.c4d --out /work/probe/job-12/probe.json --thumb /work/probe/job-12/preview.jpg',
    );
  });
});
