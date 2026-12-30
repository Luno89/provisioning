import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { mailProblem, MailError, type MailReputation, type MailService, allowed, asyncRoute, fieldsOf, principalFrom, shareFrom, type OpenRoute } from '../../platform/index.js';
import type { InstanceService, StatusReport } from '../services/InstanceService.js';
import type { RootProvider } from '../services/RootProvider.js';
import type { DependencyWatch } from '../services/DependencyWatch.js';
import type { InstanceMailLimit } from '../services/InstanceMailLimit.js';
import { heldBackMail } from '../lib/instance-mail-limit.js';
import { appClientAboutOf, redirectUrisForHosts } from '../lib/app-client-hosts.js';
import { backchannelLogoutUriOf } from '../lib/oidc.js';
import { builtInSignInOf, signInClientOf } from '../../infrastructure/index.js';
import { isDeletionProgress, type DeletionProgress } from '../../projects/index.js';
import type { People, SecurityEvents } from '../../accounts/index.js';

export interface OwnerRemovalAtRoot {
  removing(ownerId: string): Promise<boolean>;
  told(ownerId: string, progress: DeletionProgress): Promise<{ ok: true; value: Record<string, never> } | { ok: false; status: number; error: string }>;
}

const userOf = (req: Request): { id: string } => (req as unknown as { user: { id: string } }).user;

const credentialOf = (req: Request): { instanceId: string; credential: string } => ({
  instanceId: String(req.headers['x-instance-id'] ?? ''),
  credential: String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''),
});

const answer = <T,>(res: Response, outcome: { ok: true; value: T } | { ok: false; status: number; error: string }) =>
  (outcome.ok ? res.json(outcome.value) : res.status(outcome.status).json({ error: outcome.error }));

const notifyOf = (req: Request): unknown => ((req.body ?? {}) as { notifyWhenUnreachable?: unknown }).notifyWhenUnreachable;

export const INSTANCES_OPEN: readonly OpenRoute[] = ['/chart.tgz', '/chart/:file', '/release', '/status', '/addresses', '/updates', '/release-findings', '/groups', '/groups/check', '/groups/:projectId', '/watch', '/mail', '/owner-removal', '/setup-again', '/app-clients', '/app-clients/:clientId', '/app-clients/:clientId/hosts', '/app-clients/deployment/:deploymentId', '/people', '/people/sign-ins', '/people/:personId', '/projects/:projectId/people', '/projects/:projectId/people/:personId', '/projects/:projectId/invites/:inviteId', '/projects/:projectId/deleted', '/apps/:app/people', '/apps/:app/people/:personId', '/apps/:app/invites/:inviteId'];

export type MyKoalaAction = 'set-up-again';

export function instancesRouter(deps: {
  instances: Pick<InstanceService, 'release' | 'updates' | 'setUpdates' | 'report' | 'mine' | 'nameCheck' | 'addresses' | 'setAddresses' | 'checkGroup' | 'claimGroup' | 'releaseGroup' | 'ownerOf' | 'runningOf' | 'watchAs' | 'setWatchAs' | 'setWatchOf' | 'setUpAgain' | 'setupAskedAs'>;
  chart: () => Promise<string>;
  mailLimit?: InstanceMailLimit | undefined;
  chartOf?: ((imageTag: string) => string | undefined) | undefined;
  mail?: Pick<MailService, 'toOwner'> | undefined;
  operatorOnly?: RequestHandler | undefined;
  administers?: RequestHandler | undefined;
  dependencies?: Pick<DependencyWatch, 'view' | 'check' | 'forRelease'> | undefined;
  mailReputation?: Pick<MailReputation, 'view' | 'check'> | undefined;
  ownerRemoval?: OwnerRemovalAtRoot | undefined;
  appClients?: Pick<RootProvider, 'createAppClient' | 'listAppClients' | 'revokeAppClient' | 'revokeDeploymentAppClients' | 'updateAppSignInClient' | 'getAppClientForInstance' | 'appLogoutsWaiting'> | undefined;
  people?: People | undefined;
  security?: Pick<SecurityEvents, 'collaboratorSignIns'> | undefined;
}): Router {
  const router = Router();

  router.get('/name-check', asyncRoute(async (req: Request, res: Response) => {
    res.json(await deps.instances.nameCheck(userOf(req).id, req.query.name));
  }));

  const admin: RequestHandler = deps.operatorOnly ?? ((_req: Request, res: Response, _next: NextFunction) => { res.status(403).json({ error: 'Admin only' }); });

  router.get('/mine', asyncRoute(async (req: Request, res: Response) => {
    const ownerId = userOf(req).id;
    const instance = await deps.instances.mine(ownerId);
    const can: MyKoalaAction[] = instance?.setupAgain === 'stopped' && allowed(principalFrom(req), 'set-up-again', { kind: 'koala', ownerId }) ? ['set-up-again'] : [];
    res.json({ instance, can });
  }));

  router.post('/:id/setup-again', asyncRoute(async (req: Request, res: Response) => {
    const asked = await deps.instances.setUpAgain(principalFrom(req), String(req.params.id));
    return asked.ok ? res.status(202).json(asked.value) : res.status(asked.status).json({ error: asked.error });
  }));

  router.get('/setup-again', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    return answer(res, await deps.instances.setupAskedAs(instanceId, credential));
  }));

  router.put('/mine/watch', asyncRoute(async (req: Request, res: Response) => {
    return answer(res, await deps.instances.setWatchOf(userOf(req).id, notifyOf(req)));
  }));

  router.get('/watch', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    return answer(res, await deps.instances.watchAs(instanceId, credential));
  }));

  router.put('/watch', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    return answer(res, await deps.instances.setWatchAs(instanceId, credential, notifyOf(req)));
  }));

  router.get('/chart.tgz', asyncRoute(async (_req: Request, res: Response) => {
    res.type('application/gzip').sendFile(await deps.chart());
  }));

  router.get('/chart/:file', asyncRoute(async (req: Request, res: Response) => {
    const imageTag = /^(.+)\.tgz$/.exec(String(req.params.file ?? ''))?.[1];
    const file = imageTag ? deps.chartOf?.(imageTag) : undefined;
    if (!file) return res.status(404).json({ error: 'root keeps no chart for that release' });
    return res.type('application/gzip').sendFile(file);
  }));

  router.get('/updates', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    return answer(res, await deps.instances.updates(instanceId, credential));
  }));

  const administers: RequestHandler = deps.administers ?? admin;

  router.get('/dependencies', administers, asyncRoute(async (_req: Request, res: Response) => {
    if (!deps.dependencies) return res.status(404).json({ error: 'this server keeps no record of its dependencies' });
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await deps.dependencies.view());
  }));

  router.post('/dependencies/check', administers, asyncRoute(async (_req: Request, res: Response) => {
    if (!deps.dependencies) return res.status(404).json({ error: 'this server keeps no record of its dependencies' });
    try {
      return res.json(await deps.dependencies.check());
    } catch (err) {
      return res.status(502).json({ error: `the check could not finish: ${(err as Error).message}` });
    }
  }));

  router.get('/mail-reputation', administers, (_req: Request, res: Response) => {
    if (!deps.mailReputation) return res.status(404).json({ error: 'this server does not send mail itself' });
    res.setHeader('Cache-Control', 'no-store');
    return res.json(deps.mailReputation.view());
  });

  router.post('/mail-reputation/check', administers, (_req: Request, res: Response) => {
    if (!deps.mailReputation) return res.status(404).json({ error: 'this server does not send mail itself' });
    void deps.mailReputation.check().catch((err: Error) => console.warn(`[mail] the check of root's mail could not finish: ${err.message}`));
    return res.status(202).json(deps.mailReputation.view());
  });

  router.get('/release-findings', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    const outcome = await deps.instances.runningOf(instanceId, credential);
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    if (!deps.dependencies || !outcome.value.running) return res.json({ findings: [] });
    return res.json(await deps.dependencies.forRelease(outcome.value.running));
  }));

  router.put('/updates', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    return answer(res, await deps.instances.setUpdates(instanceId, credential, (req.body ?? {}) as { auto?: unknown; version?: unknown }));
  }));

  router.get('/release', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    return answer(res, await deps.instances.release(instanceId, credential));
  }));


  router.get('/addresses', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    return answer(res, await deps.instances.addresses(instanceId, credential));
  }));

  router.put('/addresses', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    return answer(res, await deps.instances.setAddresses(instanceId, credential, ((req.body ?? {}) as { nested?: unknown }).nested));
  }));

  router.get('/groups/check', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    answer(res, await deps.instances.checkGroup(instanceId, credential, req.query.name));
  }));

  router.put('/groups', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    const body = (req.body ?? {}) as { projectId?: unknown; name?: unknown };
    answer(res, await deps.instances.claimGroup(instanceId, credential, body.projectId, body.name));
  }));

  router.delete('/groups/:projectId', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    answer(res, await deps.instances.releaseGroup(instanceId, credential, String(req.params.projectId ?? '')));
  }));

  router.post('/mail', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    const owner = await deps.instances.ownerOf(instanceId, credential);
    if (!owner.ok) return res.status(owner.status).json({ error: owner.error });
    const body = (req.body ?? {}) as { subject?: unknown; text?: unknown };
    const problem = mailProblem(body);
    if (problem) return res.status(400).json({ error: problem });
    if (!deps.mail) return res.status(503).json({ error: 'this root sends no email' });
    const verdict = deps.mailLimit?.take(instanceId);
    if (verdict && !verdict.send) {
      if (verdict.tell) await deps.mail.toOwner(owner.value.ownerId, heldBackMail(verdict.until)).catch((err: Error) => console.warn(`[mail] ${instanceId}'s owner could not be told their email is held back: ${err.message}`));
      return res.status(429).json({ error: `this instance has sent as many emails as an hour allows; more are held back until ${new Date(verdict.until).toISOString()}` });
    }
    try {
      await deps.mail.toOwner(owner.value.ownerId, { subject: body.subject as string, text: body.text as string });
      return res.json({ sent: true });
    } catch (err) {
      if (err instanceof MailError) return res.status(err.status).json({ error: err.message });
      return res.status(502).json({ error: `it could not be sent: ${(err as Error).message}` });
    }
  }));

  router.post('/status', asyncRoute(async (req: Request, res: Response) => {
    const { instanceId, credential } = credentialOf(req);
    const outcome = await deps.instances.report(instanceId, credential, (req.body ?? {}) as StatusReport);
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    return res.json({ status: outcome.value.status });
  }));

  const ownerOfRequest = async (req: Request, res: Response): Promise<{ instanceId: string; ownerId: string; name?: string | undefined; domain?: string | undefined } | undefined> => {
    const { instanceId, credential } = credentialOf(req);
    const owner = await deps.instances.ownerOf(instanceId, credential);
    if (!owner.ok) {
      res.status(owner.status).json({ error: owner.error });
      return undefined;
    }
    return { instanceId, ...owner.value };
  };

  const ownerOfCaller = async (req: Request, res: Response): Promise<string | undefined> => {
    if (!deps.ownerRemoval) {
      res.status(404).json({ error: 'this server removes no accounts' });
      return undefined;
    }
    return (await ownerOfRequest(req, res))?.ownerId;
  };

  router.get('/owner-removal', asyncRoute(async (req: Request, res: Response) => {
    const ownerId = await ownerOfCaller(req, res);
    if (ownerId === undefined) return undefined;
    return res.json({ removing: await deps.ownerRemoval!.removing(ownerId) });
  }));

  router.put('/owner-removal', asyncRoute(async (req: Request, res: Response) => {
    const ownerId = await ownerOfCaller(req, res);
    if (ownerId === undefined) return undefined;
    const progress = ((req.body ?? {}) as { progress?: unknown }).progress;
    if (!isDeletionProgress(progress)) return res.status(400).json({ error: 'send progress: how the removal stands, its seq, phase, work and parts' });
    return answer(res, await deps.ownerRemoval!.told(ownerId, progress));
  }));

  const appClientsCaller = async (req: Request, res: Response) => {
    const appClients = deps.appClients;
    if (!appClients) {
      res.status(404).json({ error: 'this server issues no app OAuth clients' });
      return undefined;
    }
    const owner = await ownerOfRequest(req, res);
    return owner && { ...owner, appClients };
  };

  router.get('/app-clients', asyncRoute(async (req: Request, res: Response) => {
    const caller = await appClientsCaller(req, res);
    if (!caller) return undefined;
    const { instanceId, appClients } = caller;
    const deploymentId = typeof req.query.deploymentId === 'string' && req.query.deploymentId ? req.query.deploymentId : undefined;
    return res.json({ clients: await appClients.listAppClients(instanceId, deploymentId) });
  }));

  const checkedAppRedirects = (
    rawHosts: unknown,
    redirectPaths: readonly string[],
    caller: { name?: string | undefined; domain?: string | undefined },
    res: Response,
  ): string[] | undefined => {
    if (!Array.isArray(rawHosts) || !rawHosts.every((h): h is string => typeof h === 'string')) {
      res.status(400).json({ error: 'send "hosts" as a list of app hosts' });
      return undefined;
    }
    const checked = redirectUrisForHosts(rawHosts, redirectPaths, {
      instanceName: caller.name,
      domain: caller.domain,
      allowLocalhost: true,
    });
    if (!checked.ok) {
      res.status(400).json({ error: checked.error });
      return undefined;
    }
    return checked.redirectUris;
  };

  router.post('/app-clients', asyncRoute(async (req: Request, res: Response) => {
    const caller = await appClientsCaller(req, res);
    if (!caller) return undefined;
    const { instanceId, appClients } = caller;
    const body = (req.body ?? {}) as { deploymentId?: unknown; kind?: unknown; name?: unknown; appType?: unknown; hosts?: unknown; projectId?: unknown; backChannelPath?: unknown };
    if (typeof body.deploymentId !== 'string' || !body.deploymentId.trim()) return res.status(400).json({ error: 'send "deploymentId"' });
    if (body.kind !== 'app-api' && body.kind !== 'app-sso') return res.status(400).json({ error: 'send "kind" as "app-api" or "app-sso"' });
    const about = appClientAboutOf(body);
    if (!about.ok) return res.status(400).json({ error: about.error });
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : body.kind;
    let appType: string | undefined;
    let authMethod: 'client_secret_basic' | 'client_secret_post' | undefined;
    let redirectUris: string[] | undefined;
    if (body.kind === 'app-sso') {
      if (typeof body.appType !== 'string' || !body.appType.trim()) {
        return res.status(400).json({ error: 'send "appType" for app-sso clients' });
      }
      appType = body.appType.trim();
      const client = signInClientOf(builtInSignInOf(appType));
      if (!client) return res.status(400).json({ error: `Koala sets no sign-in up in app type "${appType}"` });
      redirectUris = checkedAppRedirects(body.hosts, client.redirectPaths, caller, res);
      if (!redirectUris) return undefined;
      authMethod = client.tokenAuth;
    }
    const created = await appClients.createAppClient({
      instanceId,
      ownerId: caller.ownerId,
      deploymentId: body.deploymentId.trim(),
      kind: body.kind,
      name,
      appType,
      authMethod,
      ...(body.kind === 'app-sso' && about.projectId !== undefined ? { projectId: about.projectId } : {}),
      ...(body.kind === 'app-sso' && redirectUris ? { backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, about.backChannelPath) } : {}),
      redirectUris,
    });
    if (body.kind === 'app-sso' && about.projectId !== undefined) await deps.people?.appShared(instanceId, about.projectId);
    return res.status(201).json(created);
  }));

  router.get('/app-clients/logouts-waiting', asyncRoute(async (req: Request, res: Response) => {
    const caller = await appClientsCaller(req, res);
    if (!caller) return undefined;
    return res.json({ waiting: await caller.appClients.appLogoutsWaiting(caller.instanceId) });
  }));

  router.put('/app-clients/:clientId/hosts', asyncRoute(async (req: Request, res: Response) => {
    const caller = await appClientsCaller(req, res);
    if (!caller) return undefined;
    const { instanceId, appClients } = caller;
    const clientId = String(req.params.clientId ?? '').trim();
    const existing = await appClients.getAppClientForInstance(instanceId, clientId);
    if (!existing || existing.kind !== 'app-sso') return res.status(404).json({ error: 'no such app-sso OAuth client' });
    const client = signInClientOf(builtInSignInOf(existing.appType));
    if (!client) return res.status(400).json({ error: `Koala sets no sign-in up in app type "${existing.appType ?? ''}"` });
    const body = (req.body ?? {}) as { hosts?: unknown; projectId?: unknown; backChannelPath?: unknown };
    const about = appClientAboutOf(body);
    if (!about.ok) return res.status(400).json({ error: about.error });
    const redirectUris = checkedAppRedirects(body.hosts, client.redirectPaths, caller, res);
    if (!redirectUris) return undefined;
    const updated = await appClients.updateAppSignInClient(instanceId, clientId, { redirectUris, projectId: about.projectId, backchannelLogoutUri: backchannelLogoutUriOf(redirectUris, about.backChannelPath) });
    if (!updated) return res.status(404).json({ error: 'no such app-sso OAuth client' });
    if (about.projectId !== undefined) await deps.people?.appShared(instanceId, about.projectId);
    return res.json(updated);
  }));

  router.delete('/app-clients/:clientId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await appClientsCaller(req, res);
    if (!caller) return undefined;
    const { instanceId, appClients } = caller;
    const deleted = await appClients.revokeAppClient(instanceId, String(req.params.clientId ?? ''));
    if (!deleted) return res.status(404).json({ error: 'no such app OAuth client' });
    return res.json({ revoked: true });
  }));

  const peopleCaller = async (req: Request, res: Response): Promise<{ instanceId: string; ownerId: string; people: People; projectId: string } | undefined> => {
    const owner = await ownerOfRequest(req, res);
    if (!owner) return undefined;
    if (!deps.people) {
      res.status(404).json({ error: 'this server keeps no accounts, so no one is on a project here' });
      return undefined;
    }
    return { instanceId: owner.instanceId, ownerId: owner.ownerId, people: deps.people, projectId: String(req.params.projectId ?? '') };
  };

  router.get('/people', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    return res.json(await caller.people.everyoneOn(caller.instanceId));
  }));

  router.get('/people/sign-ins', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    if (!deps.security) return res.status(404).json({ error: 'this server keeps no accounts, so it knows of no sign-ins' });
    const { before } = req.query;
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await deps.security.collaboratorSignIns(caller.instanceId, typeof before === 'string' ? before : undefined));
  }));

  router.delete('/people/:personId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    return answer(res, await caller.people.removeEverywhere(caller.instanceId, String(req.params.personId ?? '')));
  }));

  router.get('/projects/:projectId/people', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    return res.json(await caller.people.peopleOf(caller.instanceId, caller.projectId));
  }));

  router.post('/projects/:projectId/people', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    const body = (req.body ?? {}) as { email?: unknown; projectName?: unknown; as?: unknown };
    if (typeof body.projectName !== 'string' || !body.projectName.trim()) return res.status(400).json({ error: 'send the project\'s name as "projectName"' });
    const sent = await caller.people.invite({ instanceId: caller.instanceId, ownerId: caller.ownerId, projectId: caller.projectId, projectName: body.projectName.trim(), email: body.email, ...(body.as === undefined ? {} : { as: body.as }) });
    return sent.ok ? res.status(201).json(sent.value) : res.status(sent.status).json({ error: sent.error });
  }));

  router.delete('/projects/:projectId/invites/:inviteId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    return answer(res, await caller.people.withdraw(caller.instanceId, { kind: 'project', id: caller.projectId }, String(req.params.inviteId ?? '')));
  }));

  router.delete('/projects/:projectId/people/:personId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    return answer(res, await caller.people.remove(caller.instanceId, { kind: 'project', id: caller.projectId }, String(req.params.personId ?? '')));
  }));

  router.post('/apps/:app/people', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    const body = fieldsOf(req.body);
    const sent = await caller.people.shareApp({ instanceId: caller.instanceId, ownerId: caller.ownerId, app: String(req.params.app ?? ''), email: body.email, ...(body.as === undefined ? {} : { as: body.as }) });
    return sent.ok ? res.status(201).json(sent.value) : res.status(sent.status).json({ error: sent.error });
  }));

  router.put('/apps/:app/people/:personId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    const { as } = fieldsOf(req.body);
    if (typeof as !== 'string') return res.status(400).json({ error: 'send the person\'s role on the app as "as"' });
    return answer(res, await caller.people.setAppRole(caller.instanceId, String(req.params.app ?? ''), String(req.params.personId ?? ''), as));
  }));

  router.delete('/apps/:app/people/:personId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    return answer(res, await caller.people.remove(caller.instanceId, { kind: 'app', id: String(req.params.app ?? '') }, String(req.params.personId ?? '')));
  }));

  router.delete('/apps/:app/invites/:inviteId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    return answer(res, await caller.people.withdraw(caller.instanceId, { kind: 'app', id: String(req.params.app ?? '') }, String(req.params.inviteId ?? '')));
  }));

  router.put('/projects/:projectId/people/:personId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    const body = fieldsOf(req.body);
    const share = shareFrom(body);
    if (!share || typeof body.narrowed !== 'boolean') return res.status(400).json({ error: 'send the role as "as", the person\'s own additions and removals as "plus" and "minus" from what a role may hold, and whether this narrows what they may do as "narrowed"' });
    return answer(res, await caller.people.setShare(caller.instanceId, caller.projectId, String(req.params.personId ?? ''), { share, narrowed: body.narrowed }));
  }));

  router.post('/projects/:projectId/deleted', asyncRoute(async (req: Request, res: Response) => {
    const caller = await peopleCaller(req, res);
    if (!caller) return undefined;
    return answer(res, await caller.people.deleted(caller.instanceId, { kind: 'project', id: caller.projectId }));
  }));

  router.delete('/app-clients/deployment/:deploymentId', asyncRoute(async (req: Request, res: Response) => {
    const caller = await appClientsCaller(req, res);
    if (!caller) return undefined;
    const { instanceId, appClients } = caller;
    const deploymentId = String(req.params.deploymentId ?? '');
    const deleted = await appClients.revokeDeploymentAppClients(instanceId, deploymentId);
    if (deps.people) await deps.people.deleted(instanceId, { kind: 'app', id: deploymentId });
    return res.json({ deleted });
  }));

  return router;
}
