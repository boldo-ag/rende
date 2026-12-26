import { describe, expect, it } from 'vitest';

import { isLocalDatabaseUrl } from '@/lib/dev/local-database';
import { monogram } from '@/lib/monogram';

describe('isLocalDatabaseUrl — the dev-session guard', () => {
  it.each([
    'postgresql://rende:rende@localhost:5435/rende?schema=public',
    'postgresql://rende:rende@127.0.0.1:5435/rende',
    'postgres://rende:rende@[::1]:5435/rende',
    'postgresql://rende@LOCALHOST/rende',
  ])('lets %s through', (url) => {
    expect(isLocalDatabaseUrl(url)).toBe(true);
  });

  it.each([
    undefined,
    '',
    'not a url',
    'postgresql://rende:secret@203.0.113.10:5432/rende',
    'postgresql://rende:secret@postgres:5432/rende',
    'postgresql://rende:secret@localhost.example.com:5432/rende',
    'postgresql://rende:secret@db.example.com:5432/rende?note=localhost',
    'postgresql://rende:secret@localhost:5435/rende?host=db.example.com',
    'mysql://root@localhost/rende',
  ])('stops %s', (url) => {
    expect(isLocalDatabaseUrl(url)).toBe(false);
  });
});

describe('monogram — the letters in the avatar', () => {
  it('takes the first and the last name, skipping the small words', () => {
    expect(monogram('Leo martins', 'leo@example.com')).toBe('LM');
    expect(monogram('Ana de Souza', 'ana@example.com')).toBe('AS');
    expect(monogram('admin', 'admin@example.com')).toBe('AD');
  });

  it('falls back to the email', () => {
    expect(monogram(null, 'leo.martins@example.com')).toBe('LM');
    expect(monogram('', 'x@example.com')).toBe('X');
  });
});
