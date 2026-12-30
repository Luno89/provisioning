import { Router, type Request, type Response, type NextFunction } from 'express';
import axios from 'axios';
import { asyncRoute, carriedByOAuthState, type CloudProvider, cookieNamed, isCloudProvider, newOAuthState, OAUTH_STATE_COOKIE, OAUTH_STATE_SECONDS, parseCookie, recordAt, type SecretKey, textAt } from '../../platform/index.js';
import { credentialFieldsFrom } from '../lib/credential-resolver.js';
import { UnreadableCredential, type CredentialService } from '../services/CredentialService.js';

export interface CredentialsRouterDeps {
  credentialService: Pick<
    CredentialService,
    'getConfiguredProviders' | 'getCredentials' | 'saveCredentials'
    | 'deleteCredentials' | 'validateCredentials' | 'testGoogleDriveConnection'
  >;
  publicUrl: string;
  appUrl: string;
  sessionKey: SecretKey;
  googleDrive: { clientId: string; clientSecret: string } | { off: string };
}

const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

const providerOf = (req: Request): CloudProvider =>
  (req as unknown as { provider: CloudProvider }).provider;

function requireProvider(req: Request, res: Response, next: NextFunction): void {
  const { provider } = req.params;
  if (!isCloudProvider(provider)) {
    res.status(400).json({ error: `Invalid provider: ${provider}` });
    return;
  }
  (req as unknown as { provider: CloudProvider }).provider = provider;
  next();
}

export function credentialsRouter(deps: CredentialsRouterDeps): Router {
  const { credentialService, publicUrl, appUrl } = deps;
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    const statuses = await credentialService.getConfiguredProviders(userOf(req).id);
    res.json({ providers: statuses });
  }));

  router.post('/validate/:provider', requireProvider, asyncRoute(async (req, res) => {
    const provider = providerOf(req);
    if (provider === 'googledrive') return res.json(await credentialService.testGoogleDriveConnection(userOf(req).id));
    const read = credentialFieldsFrom(req.body);
    if ('problem' in read) return res.status(400).json({ error: read.problem });
    return res.json(await credentialService.validateCredentials(provider, read.fields));
  }));

  router.get('/:provider', requireProvider, asyncRoute(async (req, res) => {
    const provider = providerOf(req);
    try {
      res.json({ provider, credentials: await credentialService.getCredentials(userOf(req).id, provider) });
    } catch (err) {
      if (err instanceof UnreadableCredential) return res.status(409).json({ error: err.message });
      throw err;
    }
  }));

  router.put('/:provider', requireProvider, asyncRoute(async (req, res) => {
    const provider = providerOf(req);
    const read = credentialFieldsFrom(req.body);
    if ('problem' in read) return res.status(400).json({ error: read.problem });
    await credentialService.saveCredentials(userOf(req).id, provider, read.fields);
    const updated = await credentialService.getCredentials(userOf(req).id, provider);
    res.json({ success: true, provider, credentials: updated });
  }));

  router.delete('/:provider', requireProvider, asyncRoute(async (req, res) => {
    const provider = providerOf(req);
    await credentialService.deleteCredentials(userOf(req).id, provider);
    res.json({ success: true, provider });
  }));

  const stateCookie = { httpOnly: true, secure: publicUrl.startsWith('https://'), sameSite: 'lax' as const };
  const stateName = cookieNamed(OAUTH_STATE_COOKIE, stateCookie.secure);

  router.get('/googledrive/connect', (req, res) => {
    const googleId = 'off' in deps.googleDrive ? undefined : deps.googleDrive.clientId;
    if (!googleId) {
      return res.redirect(`${appUrl}/?driveError=missing_client_id#/settings/files`);
    }
    const redirectUri = encodeURIComponent(`${publicUrl}/api/credentials/googledrive/callback`);
    const { state: started, cookie } = newOAuthState(userOf(req).id, deps.sessionKey);
    res.cookie(stateName, cookie, { ...stateCookie, maxAge: OAUTH_STATE_SECONDS * 1000 });
    res.redirect(
      'https://accounts.google.com/o/oauth2/v2/auth'
      + `?client_id=${googleId}&redirect_uri=${redirectUri}&response_type=code`
      + '&access_type=offline&prompt=consent'
      + `&scope=${encodeURIComponent('https://www.googleapis.com/auth/drive.file')}`
      + `&state=${encodeURIComponent(started)}`,
    );
  });

  router.get('/googledrive/callback', asyncRoute(async (req, res) => {
    try {
      const { code } = req.query;
      const held = carriedByOAuthState(parseCookie(req.headers.cookie, stateName), req.query.state, deps.sessionKey);
      res.clearCookie(stateName, stateCookie);
      if (!held || held.carried !== userOf(req).id) return res.redirect(`${appUrl}/?driveError=not_started_here#/settings/files`);
      const google = 'off' in deps.googleDrive ? undefined : deps.googleDrive;
      const googleId = google?.clientId;
      const googleSecret = google?.clientSecret;
      if (!googleId || !googleSecret) {
        return res.redirect(`${appUrl}/?driveError=missing_client_id#/settings/files`);
      }

      const tokenRes = await axios.post<unknown>('https://oauth2.googleapis.com/token', {
        client_id: googleId,
        client_secret: googleSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: `${publicUrl}/api/credentials/googledrive/callback`,
      });

      const refreshToken = textAt(tokenRes.data, 'refresh_token');
      const accessToken = textAt(tokenRes.data, 'access_token');
      if (!refreshToken) {
        return res.redirect(`${appUrl}/?driveError=no_refresh_token#/settings/files`);
      }

      const aboutRes = await axios.get<unknown>('https://www.googleapis.com/drive/v3/about?fields=user', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const email = textAt(recordAt(aboutRes.data, 'user'), 'emailAddress') || '';

      await credentialService.saveCredentials(userOf(req).id, 'googledrive', { refreshToken, email });
      res.redirect(`${appUrl}/?driveConnected=1#/settings/files`);
    } catch (err) {
      res.redirect(`${appUrl}/?driveError=${encodeURIComponent((err as Error).message)}#/settings/files`);
    }
  }));

  return router;
}
