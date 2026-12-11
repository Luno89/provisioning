import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IRREPLACEABLE_ROOT_SETTINGS, ROOT_SECRETS } from './settings.js';

const SCRIPTS = ['bootstrap.sh', 'root-settings.sh', 'update.sh'].map((name) => ({
  name,
  text: readFileSync(new URL(`../../../../../scripts/root-node/${name}`, import.meta.url), 'utf8'),
}));

const MADE_BY = /\$\((?:openssl (?:rand|genpkey)|od [^)]*\/dev\/urandom)/;

function generatedIn(text: string): string[] {
  const names = new Set<string>();
  for (const line of text.split('\n')) {
    if (!MADE_BY.test(line)) continue;
    const named = /\b([A-Z][A-Z0-9_]+)=\$\(/.exec(line)?.[1] ?? /ensure_root_setting "\$\w+" ([A-Z][A-Z0-9_]+) "\$\(/.exec(line)?.[1];
    if (named) names.add(named);
  }
  for (const loop of text.matchAll(/for (\w+) in ([A-Z0-9_ ]+); do\n([\s\S]*?)\n\s*done/g)) {
    if (new RegExp(`\\$\\{${loop[1]}\\}=\\$\\(openssl`).test(loop[3]!)) for (const name of loop[2]!.trim().split(/\s+/)) names.add(name);
  }
  names.delete('KEY_NAME');
  return [...names];
}

describe('which of root\'s secrets a dead server takes with it', () => {
  const generated = [...new Set(SCRIPTS.flatMap((script) => generatedIn(script.text)))].sort();

  it('finds the secrets root\'s install makes, so a new one cannot slip past the declaration', () => {
    expect(generated).toEqual(expect.arrayContaining(['DATA_KEY', 'SESSION_KEY', 'ROOT_IDENTITY_KEY', 'ROOT_APP_SIGNING_KEY', 'ADMIN_SETUP_CODE', 'METRICS_TOKEN', 'MONGO_ROOT_PASSWORD']));
  });

  it('declares every secret the install makes as irreplaceable or re-creatable, and nothing it does not make', () => {
    expect(Object.keys(ROOT_SECRETS).sort()).toEqual(generated);
  });

  it('says what is lost with each irreplaceable one, and how each other one is made again', () => {
    for (const [name, kept] of Object.entries(ROOT_SECRETS)) {
      expect(kept.kept === 'irreplaceable' ? kept.lost : kept.remade, name).toMatch(/\w{3,}/);
    }
  });

  it('puts in the recovery kit exactly the irreplaceable ones', () => {
    expect([...IRREPLACEABLE_ROOT_SETTINGS].sort()).toEqual(Object.entries(ROOT_SECRETS).filter(([, kept]) => kept.kept === 'irreplaceable').map(([name]) => name).sort());
    expect(IRREPLACEABLE_ROOT_SETTINGS).toEqual(expect.arrayContaining(['DATA_KEY', 'PAYLOAD_KEY', 'ROOT_IDENTITY_KEY']));
  });
});
