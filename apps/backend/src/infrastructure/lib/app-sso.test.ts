import { describe, expect, it } from 'vitest';
import { appSsoOf } from './app-sso.js';

describe('per-app SSO registry', () => {
  it('classifies every known app type honestly and defaults unknown apps to edge-protected app-own', () => {
    expect(appSsoOf('odoo')).toMatchObject({ mode: 'oidc', automatic: true });
    expect(appSsoOf('odoo-project')).toMatchObject({ mode: 'oidc', automatic: true });
    expect(appSsoOf('openwebui')).toMatchObject({ mode: 'app-own', automatic: false });
    expect(appSsoOf('navidrome')).toMatchObject({ mode: 'app-own', automatic: false });
    expect(appSsoOf('prometheus')).toMatchObject({ mode: 'edge-only', automatic: true });
    expect(appSsoOf('minio')).toMatchObject({ mode: 'app-own', automatic: false });
    expect(appSsoOf('vllm')).toMatchObject({ mode: 'edge-only', automatic: true });
    expect(appSsoOf('wordpress')).toMatchObject({ mode: 'app-own', automatic: false });
    expect(appSsoOf('palworld')).toMatchObject({ mode: 'none', automatic: false });
    expect(appSsoOf('custom-future-app')).toMatchObject({ mode: 'app-own', automatic: false });
  });
});
