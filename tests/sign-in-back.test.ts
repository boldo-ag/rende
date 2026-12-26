/**
 * A porta, com a volta inteira (16/10/2026): o login do app desktop (`/auth/desktop`) manda para `/signin` com a
 * query do app intacta, na ordem, e a volta da Conta traz a pessoa de novo para a tela de consentimento.
 */
import { describe, expect, it } from 'vitest';

import { pathWithSearch, signInBackTo, signInReason } from '@/lib/auth/sign-in-back';

describe('the whole way back', () => {
  it('keeps the app query intact, in order, with repeats', () => {
    expect(pathWithSearch('/auth/desktop', { challenge: 'abc', state: 'xyz' })).toBe('/auth/desktop?challenge=abc&state=xyz');
    expect(pathWithSearch('/desktop', {})).toBe('/desktop');
    expect(pathWithSearch('/x', { a: ['1', '2'], b: undefined })).toBe('/x?a=1&a=2');
  });

  it('the door says who is waiting: the Rende app, app da casa (`client=lite`, 23/10/2026), or nobody', () => {
    expect(signInReason('/auth/desktop?challenge=abc&state=xyz')).toBe('desktop');
    expect(signInReason('/auth/desktop?challenge=abc&state=xyz&client=lite')).toBe('lite');
    expect(signInReason('/jobs')).toBeNull();
    expect(signInReason('')).toBeNull();
  });

  it('goes to the door the way the proxy does', () => {
    expect(signInBackTo('/auth/desktop', { challenge: 'abc', state: 'xyz' })).toBe(`/signin?callbackUrl=${encodeURIComponent('/auth/desktop?challenge=abc&state=xyz')}`);
  });
});
