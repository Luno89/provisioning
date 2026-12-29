import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { generateKey, type Database, type SecretKey } from '../../platform/index.js';
import { appSigningKeysFrom, generateAppSigningKey, generateIdentityKey, identityKeysFrom } from '../lib/identity-token.js';
import { INTERACTION_PATH, OIDC_PATH } from '../lib/oidc.js';
import { InstanceReach } from '../services/InstanceReach.js';
import { RootProvider } from '../services/RootProvider.js';
import { unwatchedMachineTokens, unwatchedSignIns } from './registration-code.js';
import { rootWebFor } from './root-web.js';

export interface RootOnLoopback {
  rp: RootProvider;
  rootUrl: string;
  issuer: string;
  dataKey: SecretKey;
  close(): Promise<void>;
}

export async function rootOnLoopback(db: Database, cookieKey: string, signingIn: () => string, host = '127.0.0.1'): Promise<RootOnLoopback> {
  const dataKey = generateKey();
  const rootApp = express();
  const server = http.createServer(rootApp);
  await new Promise<void>((done) => server.listen(0, host, done));
  const rootUrl = `http://${host}:${(server.address() as AddressInfo).port}`;
  const issuer = `${rootUrl}${OIDC_PATH}`;
  const rp = new RootProvider({
    issuer,
    signing: identityKeysFrom(generateIdentityKey()),
    appSigning: appSigningKeysFrom(generateAppSigningKey()),
    cookieKey,
    proxied: false,
    reach: new InstanceReach({ open: true }),
    web: rootWebFor(rootUrl),
    dataKey,
    machineTokens: unwatchedMachineTokens,
    signIns: unwatchedSignIns,
  }, db);
  rootApp.get(`${INTERACTION_PATH}/:uid`, (req, res, next) => {
    const who = signingIn();
    void rp.continueInteraction(req, res, { accountId: who, sessionAt: Date.now() }).then((again) => {
      if (again) throw new Error(`root asked ${who} to sign in again at ${again.resume}`);
    }).catch(next);
  });
  rootApp.use(OIDC_PATH, rp.provider.callback());
  return { rp, rootUrl, issuer, dataKey, close: () => new Promise<void>((done) => server.close(() => done())) };
}
