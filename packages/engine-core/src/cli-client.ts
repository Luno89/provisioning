import * as client from 'openid-client';
import { failureOf, refusedByServer, stillDown } from './failures.js';
import { dependencyFetch } from './http.js';
import { reopening, untilAnswered } from './reopening.js';
import { ACCESS_TOKEN_TYPE, CLI_CLIENT_ID, CLI_REDIRECT_HOST, CLI_REDIRECT_PATH, CLIENT_SIGNING_ALG, koalaResourceOf, rootIssuerOf, rootNameStillComing, TOKEN_EXCHANGE, withAnswerUnlimited } from './root-client.js';

export const CLI_SCOPE = 'openid email offline_access koala';

export interface CliPerson {
  id: string;
  email: string;
}

export interface CliTokens {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  person: CliPerson;
}

export interface LoopbackSession {
  authorizeUrl: string;
  state: string;
  redirectUri: string;
  finish(returned: URL): Promise<CliTokens>;
}

export type DeviceRequest = client.DeviceAuthorizationResponse;

export interface CliClientSettings {
  rootUrl: string;
  reach?: typeof fetch | undefined;
  now?: (() => number) | undefined;
}

export class CliRefused extends Error {
  constructor(message: string, readonly error: string) {
    super(message);
    this.name = 'CliRefused';
  }
}

export class RootUnreachable extends Error {
  constructor(rootUrl: string, reason: string) {
    const said = `root at ${rootUrl} cannot be reached: ${reason}`;
    super(said, { cause: stillDown(said) });
    this.name = 'RootUnreachable';
  }
}

const SIGN_IN_ENDED = 'this sign-in has ended at root; run koala login again';
const CODE_ENDED ='the code ran out or was used already; run koala login --device again';

const DEVICE_ENDINGS: Readonly<Record<string, string>> = {
  access_denied: "the sign-in was refused on root's page",
  expired_token: CODE_ENDED,
  invalid_grant: CODE_ENDED,
};

const refusalOf = (err: unknown): { error: string; said: string } | undefined => {
  if (!refusedByServer(err) && !(err instanceof client.AuthorizationResponseError)) return undefined;
  const { error, error_description: described } = err as { error: string; error_description?: string };
  return { error, said: described ?? error };
};

type Granted = client.TokenEndpointResponse & client.TokenEndpointResponseHelpers;

export class CliClient {
  private readonly rootUrl: string;
  private readonly reach: typeof fetch;
  private readonly now: () => number;
  private discovered: Promise<client.Configuration> | undefined;

  constructor(settings: CliClientSettings) {
    this.rootUrl = settings.rootUrl.replace(/\/+$/, '');
    this.reach = rootNameStillComing(settings.reach ?? dependencyFetch);
    this.now = settings.now ?? (() => Date.now());
  }

  private discover(reach: typeof fetch): Promise<client.Configuration> {
    return client.discovery(
      new URL(rootIssuerOf(this.rootUrl)),
      CLI_CLIENT_ID,
      { id_token_signed_response_alg: CLIENT_SIGNING_ALG },
      client.None(),
      {
        ...withAnswerUnlimited(reach),
        execute: [client.enableNonRepudiationChecks, ...(this.rootUrl.startsWith('http://') ? [client.allowInsecureRequests] : [])],
      },
    ).catch((err: unknown) => {
      const failure = failureOf(err);
      if (failure.kind === 'temporary') throw new RootUnreachable(this.rootUrl, failure.reason);
      throw new Error(`${this.rootUrl} does not answer as a Koala root: ${failure.reason}`);
    });
  }

  private config(): Promise<client.Configuration> {
    this.discovered ??= this.discover(this.reach);
    this.discovered.catch(() => { this.discovered = undefined; });
    return this.discovered;
  }

  private async asking<T>(ask: () => Promise<T>, endings: Readonly<Record<string, string>> = {}): Promise<T> {
    try {
      return await ask();
    } catch (err) {
      const refusal = refusalOf(err);
      if (refusal) throw new CliRefused(endings[refusal.error] ?? `root refused: ${refusal.said}`, refusal.error);
      const failure = failureOf(err);
      if (failure.kind === 'temporary') throw new RootUnreachable(this.rootUrl, failure.reason);
      throw new Error(`root's answer could not be trusted: ${failure.reason}`);
    }
  }

  private tokensOf(granted: Granted): CliTokens {
    const identity = granted.claims();
    if (!granted.refresh_token || granted.expires_in === undefined || typeof identity?.email !== 'string') throw new Error('it gave no full sign-in to keep');
    return {
      accessToken: granted.access_token,
      refreshToken: granted.refresh_token,
      expiresAtMs: this.now() + granted.expires_in * 1000,
      person: { id: identity.sub, email: identity.email },
    };
  }

  async startLoopback(port: number): Promise<LoopbackSession> {
    const config = await this.config();
    const redirectUri = `${CLI_REDIRECT_HOST}:${port}${CLI_REDIRECT_PATH}`;
    const verifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const authorizeUrl = client.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      scope: CLI_SCOPE,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    }).href;
    return {
      authorizeUrl,
      state,
      redirectUri,
      finish: (returned) => this.asking(async () => this.tokensOf(await client.authorizationCodeGrant(config, returned, {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
      }))),
    };
  }

  async startDevice(): Promise<DeviceRequest> {
    const config = await this.config();
    return this.asking(() => client.initiateDeviceAuthorization(config, { scope: CLI_SCOPE }));
  }

  async pollDevice(device: DeviceRequest, waiting: (line: string) => void): Promise<CliTokens> {
    const config = await this.discover((input, init) =>
      untilAnswered(() => this.reach(input, init), reopening(), (why, seconds) => waiting(`root cannot be reached just now (${why}); asking again in ${seconds} s`)));
    const untilRootSays = new AbortController().signal;
    return this.asking(async () => this.tokensOf(await client.pollDeviceAuthorizationGrant(config, device, undefined, { signal: untilRootSays })), DEVICE_ENDINGS);
  }

  async refresh(refreshToken: string): Promise<CliTokens> {
    const config = await this.config();
    return this.asking(async () => this.tokensOf(await client.refreshTokenGrant(config, refreshToken)), { invalid_grant: SIGN_IN_ENDED });
  }

  async revoke(refreshToken: string): Promise<void> {
    const config = await this.config();
    return this.asking(() => client.tokenRevocation(config, refreshToken, { token_type_hint: 'refresh_token' }));
  }

  async koalaToken(accessToken: string, koalaId: string): Promise<string> {
    const config = await this.config();
    return this.asking(async () => (await client.genericGrantRequest(config, TOKEN_EXCHANGE, {
      subject_token: accessToken,
      subject_token_type: ACCESS_TOKEN_TYPE,
      resource: koalaResourceOf(koalaId),
    })).access_token);
  }
}
