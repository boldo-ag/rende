/**
 * OS NOMES NO DRIVE (0.9.0, `src/lib/delivery/naming.ts`): a pasta da pessoa (o começo do email, o
 * nome das pastas que a farm antiga já criou), a do job e o zip, sem o que o Windows recusa — e a
 * busca do Drive com as aspas ESCAPADAS (a farm antiga colava o nome cru entre aspas).
 */
import { describe, expect, it } from 'vitest';

import { deliveryPath, driveFolderUrl, driveQueryString, isDriveId, jobFolderName, safeJobName, userFolderName, zipFileName } from '@/lib/delivery/naming';

import { parseDriveQuery, type FakeFile } from './support/fake-drive';

describe('the Drive names', () => {
  it('the person folder is the local part of the email, like the folders the old farm made', () => {
    expect(userFolderName('leo@example.com')).toBe('leo');
    expect(userFolderName('Leo.Martins@example.com')).toBe('leo.martins');
    expect(userFolderName('leo+teste@example.com')).toBe('leo');
    expect(userFolderName('joão@example.com')).toBe('joao');
    expect(userFolderName("o'brien@example.com")).toBe('obrien');
    expect(userFolderName('@example.com')).toBe('unknown');
    expect(userFolderName('...@example.com')).toBe('unknown');
  });

  it('the job folder and the zip keep the name as typed, without what Windows refuses', () => {
    expect(jobFolderName('OPERA TEASER CENA04', 8)).toBe('OPERA TEASER CENA04_8');
    expect(zipFileName('OPERA TEASER CENA04', 8)).toBe('OPERA TEASER CENA04_8_renders.zip');
    expect(safeJobName('Client: cut 1/2 "final"?')).toBe('Client_ cut 1_2 _final__');
    expect(safeJobName('  spaced   out  ')).toBe('spaced out');
    expect(safeJobName('ends with dots...')).toBe('ends with dots');
    expect(safeJobName('Cena\u0000\u0007 02')).toBe('Cena__ 02');
    expect(safeJobName('')).toBe('job');
    expect(safeJobName('x'.repeat(300))).toHaveLength(120);
    expect(deliveryPath('leo@example.com', "Client's cut", 12)).toBe("Renders/leo/Client's cut_12/Client's cut_12_renders.zip");
  });

  it('takes sent together (22/10/2026) share the folder of the first job, each with its own zip', () => {
    expect(deliveryPath('ana@example.com', 'Shot · Wide', 1, false, jobFolderName('Shot', 1))).toBe('Renders/ana/Shot_1/Shot · Wide_1_renders.zip');
    expect(deliveryPath('ana@example.com', 'Shot · Close', 2, false, jobFolderName('Shot', 1))).toBe('Renders/ana/Shot_1/Shot · Close_2_renders.zip');
  });

  it('the folder link is the one the old farm wrote on the job', () => {
    expect(driveFolderUrl('1aBcD_eFGhIjKLm2NoPQ3RsTUvWxYzAbC')).toBe('https://drive.google.com/drive/folders/1aBcD_eFGhIjKLm2NoPQ3RsTUvWxYzAbC');
    expect(isDriveId('1aBcD_eFGhIjKLm2NoPQ3RsTUvWxYzAbC')).toBe(true);
    expect(isDriveId("x' or name != '")).toBe(false);
  });

  it('a name with quotes and backslashes is escaped in the Drive query, and finds exactly itself', () => {
    expect(driveQueryString("Client's cut")).toBe("'Client\\'s cut'");
    expect(driveQueryString('a\\b')).toBe("'a\\\\b'");
    expect(driveQueryString("x\\'y")).toBe("'x\\\\\\'y'");
    const folder = (name: string): FakeFile => ({ id: name, name, mimeType: 'application/vnd.google-apps.folder', parents: ['P'], trashed: false, size: null, md5: null, createdTime: '', revisions: 0 });
    const names = ["Client's cut", 'a\\b', "x' or name != '", 'plain'];
    for (const name of names) {
      const match = parseDriveQuery(`mimeType = 'application/vnd.google-apps.folder' and name = ${driveQueryString(name)} and 'P' in parents and trashed = false`);
      expect(names.filter((other) => match(folder(other)))).toEqual([name]);
    }
    // O código antigo (sem escapar) quebra a busca: o Drive responde 400.
    expect(() => parseDriveQuery("name = 'Client's cut'")).toThrow();
  });
});
