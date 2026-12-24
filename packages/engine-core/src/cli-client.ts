import crypto from 'node:crypto';
import { causeCode, ignore, NAME_NOT_FOUND, stillDown } from './failures.js';
import { OIDC_PATH } from './root-client.js';

// The Koala CLI is a public client of root named once in root's code (the `koala-cli`
// client, kind `cli`). A person signs it in with PKCE: through a browser on the same
// machine (a loopback redirect) or through root's page with a user code when there is
// no browser (the device authorization grant, RFC 8628). Root gives it the person's
// root token, which the CLI keeps with its refresh. No secret lives in the bundle.

export const CLI_CLIENT_ID = 'koala-cli';
// The RFC 8628 device code grant, exactly as the koala-cli client is registered for it.
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
// The token exchange grant (RFC 8693): the CLI trades its own id token for a fresh
// five-minute token to one of the person's Koalas.
const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
// The id token the CLI presents as the exchange's subject token, exactly as root names it.
const ID_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:id_token';
// The resource the CLI names for a Koala: the Koala's own client, addressed the way
// root addresses every instance's resource.
export const koalaResourceOf = (koalaId: string): string => `urn:koala:instance:${koalaId}`;
// A subset of the scopes root registered the koala-cli client with (the sign-in scopes):
// openid for the id token, email and koala for the person's claims, offline_access for
// the refresh token that keeps the CLI signed in.
export const CLI_SCOPE = 'openid email offline_access koala';

export interface CliTokens {
  accessToken: string;
  idToken: string;
  refreshToken: string;
  /** When the access token runs out, in milliseconds since the epoch. */
  expiresAtMs: number;
}

export interface DeviceRequest {
  deviceCode: string;
  userCode: string;
  /** The page the person opens to enter the code. */
  verificationUri: string;
  /** The same page with the code pre-filled, when root offers one. */
  verificationUriComplete?: string | undefined;
  /** How long the code lives, in seconds. */
  expiresIn: number;
  /** The pace root asks the CLI to poll at, in seconds. */
  interval: number;
}

export interface CliClientSettings {
  rootUrl: string;
  clientId?: string | undefined;
  scope?: string | undefined;
  reach?: typeof fetch | undefined;
  now?: (() => number) | undefined;
}

interface Endpoints {
  issuer: string;
  authorization: string;
  token: string;
  deviceAuthorization?: string | undefined;
  revocation?: string | undefined;
}

const form = (body: Record<string, string>): string => new URLSearchParams(body).toString();
const FORM_HEADERS = { 'content-type': 'application/x-www-form-urlencoded' } as const;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
// root may answer a refusal in no body this can parse; the status and the text still say why.
const jsonBody = async (answer: Response): Promise<Record<string, unknown>> => {
  try {
    return (await answer.json()) as Record<string, unknown>;
  } catch (err) {
    ignore('a refusal may come with no body this can parse; the status and text still name it')(err);
    return {} as Record<string, unknown>;
  }
};

export const cliRefused = (err: unknown): boolean => (err as { error?: unknown }).error !== undefined;

export class CliClientError extends Error {
  constructor(
    message: string,
    readonly error?: string | undefined,
    readonly status?: number | undefined,
  ) {
    super(message);
    this.name = 'CliClientError';
  }
}

const tokenRefusal = (status: number, body: Record<string, unknown>): CliClientError =>
  new CliClientError(`root refused the token (${status}): ${String(body.error_description ?? body.error ?? 'no reason given')}`, String(body.error ?? ''), status);

const hostOf = (input: Parameters<typeof fetch>[0]): string => new URL(input instanceof Request ? input.url : input).hostname;

export class CliClient {
  private readonly rootUrl: string;
  private readonly clientId: string;
  private readonly scope: string;
  private readonly reach: typeof fetch;
  private readonly now: () => number;
  private endpoints: Promise<Endpoints> | undefined;

  constructor(parts: CliClientSettings) {
    this.rootUrl = parts.rootUrl.replace(/\/+$/, '');
    this.clientId = parts.clientId ?? CLI_CLIENT_ID;
    this.scope = parts.scope ?? CLI_SCOPE;
    this.now = parts.now ?? (() => Date.now());
    const base = parts.reach ?? fetch;
    this.reach = async (input, init) => {
      try {
        return await base(input, init);
      } catch (err) {
        const code = causeCode(err);
        if (code === undefined || !NAME_NOT_FOUND.has(code)) throw err;
        throw stillDown(`root's name ${hostOf(input)} does not resolve here yet (${code})`);
      }
    };
  }

  private async endpointsFor(): Promise<Endpoints> {
    this.endpoints ??= (async () => {
      const answer = await this.reach(`${this.rootUrl}${OIDC_PATH}/.well-known/openid-configuration`);
      if (!answer.ok) throw new CliClientError(`root's discovery refused (${answer.status}): is the address right?`);
      const doc = (await answer.json()) as Record<string, unknown>;
      const pick = (name: string): string | undefined => (typeof doc[name] === 'string' ? (doc[name] as string) : undefined);
      const token = pick('token_endpoint');
      const authorization = pick('authorization_endpoint');
      const issuer = pick('issuer');
      if (!token || !authorization || !issuer) throw new CliClientError("root's discovery named no endpoints; is that address a Koala root?");
      return { issuer, authorization, token, deviceAuthorization: pick('device_authorization_endpoint'), revocation: pick('revocation_endpoint') };
    })();
    this.endpoints.catch(() => { this.endpoints = undefined; });
    return this.endpoints;
  }

  /** A PKCE pair: the verifier to keep and the challenge to put in the browser's url. */
  static pkce(): { codeVerifier: string; codeChallenge: string } {
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    return { codeVerifier, codeChallenge };
  }

  private static fresh = (bytes = 16): string => crypto.randomBytes(bytes).toString('base64url');

  /**
   * Start the loopback sign-in. The CLI listens on `redirectUri` (a port of its own
   * choosing on 127.0.0.1), opens `authorizeUrl` in the browser, and waits for the
   * redirect carrying the code. `redirectUri` is `http://127.0.0.1:PORT` as RFC 8252
   * allows; the port is the one the CLI bound.
   */
  async startLoopback(redirectUri: string): Promise<LoopbackSession> {
    const endpoints = await this.endpointsFor();
    const { codeVerifier, codeChallenge } = CliClient.pkce();
    const state = CliClient.fresh();
    const nonce = CliClient.fresh();
    const params = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: this.scope,
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return { authorizeUrl: `${endpoints.authorization}?${params.toString()}`, state, nonce, codeVerifier, redirectUri };
  }

  /** Exchange the loopback code for the person's root tokens. */
  async exchangeCode(code: string, session: Pick<LoopbackSession, 'codeVerifier' | 'nonce' | 'redirectUri'>): Promise<CliTokens> {
    const endpoints = await this.endpointsFor();
    const answer = await this.reach(endpoints.token, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: form({ grant_type: 'authorization_code', client_id: this.clientId, code, redirect_uri: session.redirectUri, code_verifier: session.codeVerifier }),
    });
    return this.tokensFrom(answer);
  }

  /** Begin the device sign-in for a machine with no browser. */
  async startDevice(): Promise<DeviceRequest> {
    const endpoints = await this.endpointsFor();
    if (!endpoints.deviceAuthorization) throw new CliClientError('root offers no device sign-in from this address');
    const answer = await this.reach(endpoints.deviceAuthorization, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: form({ client_id: this.clientId, scope: this.scope }),
    });
    const body = await jsonBody(answer);
    if (!answer.ok) throw tokenRefusal(answer.status, body);
    const deviceCode = body.device_code;
    const userCode = body.user_code;
    const verificationUri = body.verification_uri;
    if (typeof deviceCode !== 'string' || !deviceCode || typeof userCode !== 'string' || !userCode || typeof verificationUri !== 'string' || !verificationUri) {
      throw new CliClientError('root gave no device sign-in to work with');
    }
    return {
      deviceCode,
      userCode,
      verificationUri,
      verificationUriComplete: typeof body.verification_uri_complete === 'string' ? body.verification_uri_complete : undefined,
      expiresIn: typeof body.expires_in === 'number' ? body.expires_in : 600,
      interval: typeof body.interval === 'number' && body.interval > 0 ? body.interval : 5,
    };
  }

  /**
   * Poll for the device sign-in's tokens until the person confirms the code, the code
   * expires, or `deadlineMs` passes. Throws while it is still pending only on timeout;
   * a refusal root states (a wrong or used code) is thrown at once.
   */
  async pollDevice(deviceCode: string, opts: { deadlineMs: number; intervalMs?: number | undefined }): Promise<CliTokens> {
    const endpoints = await this.endpointsFor();
    return this.pollOnce(endpoints.token, deviceCode, opts.intervalMs ?? 5_000, opts.deadlineMs);
  }

  // The device flow (RFC 8628) is a pull: root has no way to push "the code was confirmed",
  // so the CLI asks again at the pace root named, until the code is confirmed or the deadline.
  private async pollOnce(token: string, deviceCode: string, baseInterval: number, deadlineMs: number): Promise<CliTokens> {
    const answer = await this.reach(token, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: form({ grant_type: DEVICE_CODE_GRANT, client_id: this.clientId, device_code: deviceCode }),
    });
    if (answer.ok) return this.tokensFrom(answer);
    const body = await jsonBody(answer);
    const error = typeof body.error === 'string' ? body.error : undefined;
    if (error === 'authorization_pending' || error === 'slow_down') {
      const wait = baseInterval * (error === 'slow_down' ? 2 : 1);
      if (this.now() + wait > deadlineMs) throw new CliClientError('the device sign-in timed out before the code was confirmed; run the login again');
      await sleep(wait);
      return this.pollOnce(token, deviceCode, baseInterval, deadlineMs);
    }
    throw tokenRefusal(answer.status, body);
  }

  /** Renew the root tokens with the refresh token the CLI holds. */
  async refresh(refreshToken: string): Promise<CliTokens> {
    const endpoints = await this.endpointsFor();
    const answer = await this.reach(endpoints.token, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: form({ grant_type: 'refresh_token', client_id: this.clientId, refresh_token: refreshToken }),
    });
    return this.tokensFrom(answer);
  }

  /** Hand a token back to root, ending the grant it stands for. */
  async revoke(token: string, hint: 'refresh_token' | 'access_token' = 'refresh_token'): Promise<void> {
    const endpoints = await this.endpointsFor();
    if (!endpoints.revocation) return;
    const answer = await this.reach(endpoints.revocation, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: form({ token, token_type_hint: hint, client_id: this.clientId }),
    });
    // 200 is a revocation; a 400 for a token root has already ended is the same outcome.
    if (!answer.ok && answer.status !== 400) {
      const body = await jsonBody(answer);
      throw tokenRefusal(answer.status, body);
    }
  }

  /**
   * Ask root for a fresh five-minute token to one of the person's Koalas. The CLI
   * trades its own id token (the person's, signed by root) for a token addressed to
   * the named Koala; root admits the person by owner or share and refuses, saying
   * whose Koala it is, when it would not let them in. `koalaId` is the Koala's own
   * client, the one its address is served from.
   */
  async koalaToken(idToken: string, koalaId: string): Promise<{ accessToken: string; expiresAtMs: number }> {
    const endpoints = await this.endpointsFor();
    const answer = await this.reach(endpoints.token, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: form({ grant_type: TOKEN_EXCHANGE_GRANT, client_id: this.clientId, subject_token: idToken, subject_token_type: ID_TOKEN_TYPE, resource: koalaResourceOf(koalaId) }),
    });
    const body = await jsonBody(answer);
    if (!answer.ok) throw tokenRefusal(answer.status, body);
    const accessToken = body.access_token;
    if (typeof accessToken !== 'string' || !accessToken) throw new CliClientError('root gave the CLI no token to the Koala');
    const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 300;
    return { accessToken, expiresAtMs: this.now() + expiresIn * 1000 };
  }

  private async tokensFrom(answer: Response): Promise<CliTokens> {
    const body = await jsonBody(answer);
    if (!answer.ok) throw tokenRefusal(answer.status, body);
    const accessToken = body.access_token;
    const idToken = body.id_token;
    const refreshToken = body.refresh_token;
    if (typeof accessToken !== 'string' || !accessToken || typeof idToken !== 'string' || !idToken || typeof refreshToken !== 'string' || !refreshToken) {
      throw new CliClientError('root gave no full set of tokens to keep');
    }
    const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 300;
    return { accessToken, idToken, refreshToken, expiresAtMs: this.now() + expiresIn * 1000 };
  }
}

export interface LoopbackSession {
  /** Open this in the browser. */
  authorizeUrl: string;
  /** Check the redirect's `state` against this before trusting the code. */
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
}
