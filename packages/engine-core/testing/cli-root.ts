import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { CLI_CLIENT_ID } from '../src/root-client.js';

export const CLI_ROOT = 'https://root.test';
export const CLI_ROOT_ISSUER = `${CLI_ROOT}/oidc`;

export const jsonOf = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export interface Signed {
  sub?: string;
  email?: string;
  aud?: string;
  nonce?: string;
  iss?: string;
  key?: CryptoKey;
  expired?: boolean;
}

export type SignsIdentity = (over?: Signed) => Promise<string>;

export interface FakeCliRoot {
  reach: typeof fetch;
  asked: Array<{ path: string; form: URLSearchParams }>;
}

export async function fakeCliRoot(token: (form: URLSearchParams, idToken: SignsIdentity) => Promise<Response> | Response): Promise<FakeCliRoot> {
  const { publicKey, privateKey } = await generateKeyPair('Ed25519', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'Ed25519', use: 'sig' };
  const idToken: SignsIdentity = (over = {}) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ email: over.email ?? 'ada@example.com', ...(over.nonce ? { nonce: over.nonce } : {}) })
      .setProtectedHeader({ alg: 'Ed25519', kid: 'k1' }).setIssuer(over.iss ?? CLI_ROOT_ISSUER).setAudience(over.aud ?? CLI_CLIENT_ID).setSubject(over.sub ?? 'ada')
      .setIssuedAt(over.expired ? now - 7200 : now).setExpirationTime(over.expired ? now - 3600 : now + 1200).sign(over.key ?? privateKey);
  };
  const asked: FakeCliRoot['asked'] = [];
  const reach: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      return jsonOf(200, {
        issuer: CLI_ROOT_ISSUER, authorization_endpoint: `${CLI_ROOT_ISSUER}/auth`, token_endpoint: `${CLI_ROOT_ISSUER}/token`, jwks_uri: `${CLI_ROOT_ISSUER}/jwks`,
        device_authorization_endpoint: `${CLI_ROOT_ISSUER}/device/auth`, revocation_endpoint: `${CLI_ROOT_ISSUER}/token/revocation`,
        response_types_supported: ['code'], id_token_signing_alg_values_supported: ['Ed25519'],
      });
    }
    if (url.pathname === '/oidc/jwks') return jsonOf(200, { keys: [jwk] });
    const form = new URLSearchParams(String(init?.body as string | URLSearchParams));
    asked.push({ path: url.pathname, form });
    if (url.pathname === '/oidc/device/auth') return jsonOf(200, { device_code: 'dc', user_code: 'ABCD-EFGH', verification_uri: `${CLI_ROOT_ISSUER}/device`, verification_uri_complete: `${CLI_ROOT_ISSUER}/device?user_code=ABCD-EFGH`, expires_in: 60 });
    if (url.pathname === '/oidc/token') return token(form, idToken);
    return new Response(null, { status: 200 });
  };
  return { reach, asked };
}

export const signInWith = (idToken: string, tokens: { access?: string; refresh?: string } = {}): Response =>
  jsonOf(200, { access_token: tokens.access ?? 'at', id_token: idToken, refresh_token: tokens.refresh ?? 'rt', token_type: 'Bearer', expires_in: 1200 });

export const rootDown: typeof fetch = async () => {
  throw new TypeError('fetch failed', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) });
};
