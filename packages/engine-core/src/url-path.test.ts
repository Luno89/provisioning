import { describe, expect, it } from 'vitest';
import { apiPath, nestedPath } from './url-path.js';

describe('a URL path built from its parts', () => {
  it('keeps the literal path as written', () => {
    expect(apiPath`/machines`).toBe('/machines');
  });

  it('puts each part in as one segment, whatever characters it carries', () => {
    expect(apiPath`/projects/${'a/b?c#d e%f'}/runs`).toBe('/projects/a%2Fb%3Fc%23d%20e%25f/runs');
  });

  it('encodes every part, not only the first', () => {
    expect(apiPath`/projects/${'p/1'}/releases/${'r 2'}/${'roll#back'}`).toBe('/projects/p%2F1/releases/r%202/roll%23back');
  });

  it('takes a number as its digits', () => {
    expect(apiPath`/turns/${7}`).toBe('/turns/7');
  });

  it('encodes a value put after a query name, so it cannot start another', () => {
    expect(apiPath`/provider/${'google'}?invite=${'a&b=c'}`).toBe('/provider/google?invite=a%26b%3Dc');
  });

  it('keeps the folders of a file path, encoding each name in it', () => {
    expect(apiPath`/repos/${'acme'}/${'shop'}/contents/${nestedPath('dir with space/notes #1.md')}`).toBe('/repos/acme/shop/contents/dir%20with%20space/notes%20%231.md');
    expect(apiPath`/raw/${nestedPath('a%b?c.txt')}`).toBe('/raw/a%25b%3Fc.txt');
  });
});
