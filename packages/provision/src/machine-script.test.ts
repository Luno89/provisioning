import { describe, expect, it } from 'vitest';
import { machineScript } from './machine-script.js';

const TEMPLATE = '#!/bin/sh\nKOALA_URL="__KOALA_URL__"\n__FETCHED__\nfetched "$KOALA_URL/a" "$out"\n';
const FETCHED = 'fetched() {\n  curl "$1"\n}\n';

describe('machineScript', () => {
  it('puts the shared fetch in where the template asks for it and names the Koala it is served from', () => {
    expect(machineScript(TEMPLATE, FETCHED, 'https://app.koala.example')).toBe(
      '#!/bin/sh\nKOALA_URL="https://app.koala.example"\nfetched() {\n  curl "$1"\n}\n\nfetched "$KOALA_URL/a" "$out"\n',
    );
  });

  it('refuses a template that does not ask for the shared fetch, since it would call a function that is not there', () => {
    expect(() => machineScript('#!/bin/sh\ncurl x\n', FETCHED, 'https://k')).toThrow('the machine script does not ask for the shared fetch');
  });
});
