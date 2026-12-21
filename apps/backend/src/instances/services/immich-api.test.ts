import { describe, expect, it } from 'vitest';
import type { AppHttp } from './app-apis.js';
import { IMMICH_ADMIN_EMAIL, immichApi, immichSignInConfig } from './immich-api.js';

const GIVEN = { issuer: 'https://koala.example/oidc', clientId: 'app-photos', clientSecret: 'client-secret', roleClaim: 'immich_role' };

interface Asked { path: string; method: string; body: unknown; key: string | undefined }

function immichAnswering(answers: Record<string, (asked: Asked) => Response>): { http: AppHttp; asked: Asked[] } {
  const asked: Asked[] = [];
  const http: AppHttp = async (path, init = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const one = { path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body as string) as unknown : undefined, key: headers['x-api-key'] };
    asked.push(one);
    const answer = answers[`${one.method} ${path}`];
    if (!answer) throw new Error(`Koala asked Immich for ${one.method} ${path}, which this Immich does not answer`);
    return answer(one);
  };
  return { http, asked };
}

const ok = (body: unknown) => () => Response.json(body);

describe('the settings Koala gives Immich for sign-in through root', () => {
  it('turns on sign-in through root as the only way in, keeps the settings it does not own, and checks root\'s RS256 signature', () => {
    const config = immichSignInConfig({ ffmpeg: { crf: 23 }, oauth: { defaultStorageQuota: 5, enabled: false }, passwordLogin: { enabled: true } }, GIVEN);
    expect(config).toEqual({
      ffmpeg: { crf: 23 },
      oauth: {
        defaultStorageQuota: 5, enabled: true, autoLaunch: true, autoRegister: true, buttonText: 'Sign in with Koala',
        issuerUrl: GIVEN.issuer, clientId: GIVEN.clientId, clientSecret: GIVEN.clientSecret, tokenEndpointAuthMethod: 'client_secret_basic',
        scope: 'openid email profile', signingAlgorithm: 'RS256', profileSigningAlgorithm: 'none', roleClaim: 'immich_role',
        mobileOverrideEnabled: false, allowInsecureRequests: false,
      },
      passwordLogin: { enabled: false },
    });
  });

  it('lets Immich reach a root served over plain http only when that is the root it is given', () => {
    expect((immichSignInConfig({}, { ...GIVEN, issuer: 'http://127.0.0.1:3002/oidc' }).oauth as { allowInsecureRequests: boolean }).allowInsecureRequests).toBe(true);
  });
});

describe('Koala setting Immich up through its API', () => {
  it('carries on with the administrator it already made when it stopped before keeping a key, never making a second one', async () => {
    const kept: unknown[] = [];
    const { http, asked } = immichAnswering({
      'POST /api/auth/login': ok({ accessToken: 'admin-session' }),
      'POST /api/api-keys': ok({ secret: 'key-1' }),
      'GET /api/system-config': ok({ oauth: {} }),
      'PUT /api/system-config': ok({}),
    });
    await immichApi.setUp(http, GIVEN, { password: 'kept-pw' }, async (admin) => { kept.push(admin); });
    expect(asked.map((one) => `${one.method} ${one.path}`)).not.toContain('POST /api/auth/admin-sign-up');
    expect(asked[0]?.body).toEqual({ email: IMMICH_ADMIN_EMAIL, password: 'kept-pw' });
    expect(kept).toEqual([{ apiKey: 'key-1' }]);
  });

  it('refuses, saying why, an Immich whose administrator someone else already made', async () => {
    const { http } = immichAnswering({ 'POST /api/auth/admin-sign-up': () => new Response('{"message":"The server already has an admin"}', { status: 400 }) });
    await expect(immichApi.setUp(http, GIVEN, {}, async () => undefined)).rejects.toThrow(/already has an administrator Koala did not make/);
  });
});

describe('Koala removing someone from Immich for good', () => {
  it('leaves alone an account Immich already deleted, and one root\'s person never had', async () => {
    const { http, asked } = immichAnswering({ 'GET /api/admin/users?withDeleted=true': ok([{ id: 'u1', oauthId: 'cy', deletedAt: '2026-12-01T00:00:00.000Z' }]) });
    await immichApi.removeForGood!(http, 'key-1', { sub: 'cy' }, []);
    await immichApi.removeForGood!(http, 'key-1', { sub: 'dee', email: 'dee@example.com' }, ['dee@example.com']);
    expect(asked.map((one) => one.method)).toEqual(['GET', 'GET']);
  });
});
