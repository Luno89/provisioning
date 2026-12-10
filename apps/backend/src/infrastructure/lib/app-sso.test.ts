import { describe, expect, it } from 'vitest';
import { appSsoOf, KOALA_EDGE_AUTH_FILES, koalaEdgeAuthSecretManifest } from './app-sso.js';
import { KOALA_EDGE_AUTH_FILES as CDKTF_ADDON_FILES } from '../../../../../packages/cdktf-infra/lib/koala-edge-auth.js';

describe('per-app SSO registry and Odoo edge auth addon', () => {
  it('classifies every known app type honestly and defaults unknown apps to edge-protected app-own', () => {
    expect(appSsoOf('odoo')).toMatchObject({ mode: 'trusted-header', automatic: true });
    expect(appSsoOf('odoo-project')).toMatchObject({ mode: 'trusted-header', automatic: true });
    expect(appSsoOf('openwebui')).toMatchObject({ mode: 'trusted-header', automatic: true });
    expect(appSsoOf('navidrome')).toMatchObject({ mode: 'trusted-header', automatic: true });
    expect(appSsoOf('prometheus')).toMatchObject({ mode: 'trusted-header', automatic: true });
    expect(appSsoOf('minio')).toMatchObject({ mode: 'oidc', automatic: true });
    expect(appSsoOf('vllm')).toMatchObject({ mode: 'edge-only', automatic: true });
    expect(appSsoOf('wordpress')).toMatchObject({ mode: 'app-own', automatic: false });
    expect(appSsoOf('palworld')).toMatchObject({ mode: 'none', automatic: false });
    expect(appSsoOf('custom-future-app')).toMatchObject({ mode: 'app-own', automatic: false });
  });

  it('keeps the Odoo koala_edge_auth addon identical between backend and cdktf-infra with constant-time token verification', () => {
    expect(KOALA_EDGE_AUTH_FILES).toEqual(CDKTF_ADDON_FILES);
    expect(KOALA_EDGE_AUTH_FILES['__manifest__.py']).toContain("'post_load': 'install_edge_auth_hook'");
    expect(KOALA_EDGE_AUTH_FILES['edge_auth.py']).toContain('hmac.compare_digest');
    expect(KOALA_EDGE_AUTH_FILES['edge_auth.py']).toContain('KOALA_EDGE_TOKEN');
    expect(KOALA_EDGE_AUTH_FILES['edge_auth.py']).toContain('X-Koala-Edge-Token');
  });

  it('renders a valid Secret manifest carrying KOALA_EDGE_TOKEN', () => {
    const parsed: unknown = JSON.parse(koalaEdgeAuthSecretManifest('erp-1234', 'tok-secret'));
    expect(parsed).toEqual({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'koala-edge-auth', namespace: 'erp-1234' },
      type: 'Opaque',
      stringData: { KOALA_EDGE_TOKEN: 'tok-secret' },
    });
  });
});
