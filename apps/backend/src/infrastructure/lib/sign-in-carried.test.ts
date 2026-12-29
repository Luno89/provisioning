import { describe, expect, it } from 'vitest';
import { carriesSignIn, needsNothingInThePod } from './sign-in-carried.js';
import type { SignInBundle } from './sign-in-spec.js';

const BUNDLE: SignInBundle = {
  secretName: 'odoo-sign-in',
  secretData: { KOALA_APP_URL: 'https://shop.me.example', 'client.json': '{"id":"app-sso-1"}' },
  env: [{ name: 'KOALA_APP_URL', secretKey: 'KOALA_APP_URL' }, { name: 'ND_AUTHREQUESTLIMIT', value: '100' }],
  mounts: [{ secretKey: 'client.json', path: '/etc/koala/client.json', mode: 'mount' }],
  afterReady: [{ kind: 'exec', container: 'odoo', command: ['koala-sign-in-setup'] }],
};

const secretOf = (data: Record<string, string>): string =>
  JSON.stringify({ data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Buffer.from(value).toString('base64')])) });

const ENV = [
  { name: 'HOST', value: 'odoo-pg' },
  { name: 'KOALA_APP_URL', valueFrom: { secretKeyRef: { name: 'odoo-sign-in', key: 'KOALA_APP_URL' } } },
  { name: 'ND_AUTHREQUESTLIMIT', value: '100' },
];
const VOLUMES = [{ name: 'data', persistentVolumeClaim: { claimName: 'odoo-data' } }, { name: 'sign-in-0', secret: { secretName: 'odoo-sign-in', items: [{ key: 'client.json', path: 'client.json' }] } }];

const deploymentsWith = (env: unknown[], volumes: unknown[] = VOLUMES): string => JSON.stringify({ items: [
  { metadata: { name: 'odoo-pg' }, spec: { template: { spec: { containers: [{ name: 'db' }] } } } },
  { metadata: { name: 'odoo' }, spec: { template: { spec: { containers: [{ name: 'odoo', env }], volumes } } } },
] });

const HELD = secretOf(BUNDLE.secretData);

describe('whether a running app already carries the sign-in Koala would give it', () => {
  it('is so when its Secret holds the same values and its pod already reads each of them', () => {
    expect(carriesSignIn(BUNDLE, HELD, deploymentsWith(ENV))).toBe(true);
  });

  it('is not when its address moved, its Secret is missing, or its pod lacks a setting or a file it needs', () => {
    expect(carriesSignIn(BUNDLE, secretOf({ ...BUNDLE.secretData, KOALA_APP_URL: 'https://old.me.example' }), deploymentsWith(ENV))).toBe(false);
    expect(carriesSignIn(BUNDLE, '', deploymentsWith(ENV))).toBe(false);
    expect(carriesSignIn(BUNDLE, HELD, deploymentsWith(ENV.slice(0, 2)))).toBe(false);
    expect(carriesSignIn(BUNDLE, HELD, deploymentsWith([ENV[0], { name: 'KOALA_APP_URL', valueFrom: { secretKeyRef: { name: 'another', key: 'KOALA_APP_URL' } } }, ENV[2]]))).toBe(false);
    expect(carriesSignIn(BUNDLE, HELD, deploymentsWith([ENV[0], ENV[1], { name: 'ND_AUTHREQUESTLIMIT', value: '5' }]))).toBe(false);
    expect(carriesSignIn(BUNDLE, HELD, deploymentsWith(ENV, VOLUMES.slice(0, 1)))).toBe(false);
    expect(carriesSignIn(BUNDLE, HELD, JSON.stringify({ items: [] }))).toBe(false);
  });

  it('is not while the app runs an image from before the one its sign-in is made for, whose commands end the sessions of whoever is removed', () => {
    const image = 'ghcr.io/koala/odoo:20.0-new@sha256:aa';
    const running = (from: string): string => JSON.stringify({ items: [{ spec: { template: { spec: { containers: [{ name: 'odoo', image: from, env: ENV }], volumes: VOLUMES } } } }] });
    expect(carriesSignIn({ ...BUNDLE, image }, HELD, running(image))).toBe(true);
    expect(carriesSignIn({ ...BUNDLE, image }, HELD, running('ghcr.io/koala/odoo:20.0-old@sha256:bb'))).toBe(false);
    expect(needsNothingInThePod({ env: [], mounts: [], image })).toBe(false);
  });

  it('needs nothing in the pod when it is set up only through the app\'s own API or commands', () => {
    expect(needsNothingInThePod({ ...BUNDLE, env: [], mounts: [] })).toBe(true);
    expect(needsNothingInThePod(BUNDLE)).toBe(false);
    expect(needsNothingInThePod({ ...BUNDLE, env: [] })).toBe(false);
  });
});
