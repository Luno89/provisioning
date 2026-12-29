import type { Request, RequestHandler } from 'express';
import { describe, expect, it } from 'vitest';
import { matches, mock } from 'vitest-mock-extended';
import type { ServerOrderView } from '../services/ServerOrderService.js';
import { ServerOrderProblem, type QuoteAsk, type ServerOrderService, type TakeOverAsk } from '../services/ServerOrderService.js';
import { serverOrdersRouter } from './server-orders.js';
import { DependencyDownError } from '../../platform/lib/dependencies.js';
import { PERSON, routesInProcess } from '../../platform/testing/routes.js';

const open: RequestHandler = (_req, _res, next) => next();
const closed: RequestHandler = (_req, res) => { res.status(403).json({ error: 'only the operator' }); };

const ASK = { planCode: 'vps-2027-model2', planLabel: 'VPS-2 2027', datacenter: 'SYD', domain: 'nowrinkles.dev', ingressDomain: 'nowrinkles.app', acmeEmail: 'me@example.com' };
const order = (extra: object = {}): ServerOrderView => ({ id: 'o1', state: 'quoted', sshPrivateKey: 'PRIVATE', setupCode: 'CODE', signInEnv: 'v2:sealed', ...extra }) as unknown as ServerOrderView;

type Confirmed = (req: Request) => Promise<{ status: number; error: string } | undefined>;
const proven: Confirmed = async (req) => ((req.body as { password?: string } | undefined)?.password === 'the-password' ? undefined : { status: 403, error: 'Enter your password to do this' });

const call = (serverOrders: ServerOrderService, path: string, method: 'GET' | 'POST' | 'DELETE' = 'GET', body?: unknown, operatorOnly: RequestHandler = open, confirmed: Confirmed = proven) =>
  routesInProcess({ prefix: '/api/server-orders', router: () => serverOrdersRouter({ serverOrders, operatorOnly, confirmed }), user: PERSON })
    .then((routes) => routes.request(method, `/api/server-orders${path}`, body !== undefined ? { body } : {}));

describe('/api/server-orders', () => {
  it('is the operator\'s alone', async () => {
    const serverOrders = mock<ServerOrderService>();
    expect((await call(serverOrders, '', 'GET', undefined, closed)).status).toBe(403);
    expect((await call(serverOrders, '/quote', 'POST', ASK, closed)).status).toBe(403);
    expect(serverOrders.quote).not.toHaveBeenCalled();
  });

  it('lists the person\'s orders without a secret in them', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.list.calledWith(PERSON.id).mockResolvedValue([order()]);
    const answer = await call(serverOrders, '');
    expect(answer.data).toEqual([{ id: 'o1', state: 'quoted' }]);
  });

  it('prices a plan from the ask and answers 201 with the order, reading no domain DNS provider that was left blank', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.quote.calledWith(PERSON.id, matches<QuoteAsk>((ask) => ask.planCode === 'vps-2027-model2' && ask.domainDns === undefined && ask.ingressDns === 'porkbun' && ask.acmeEmail === 'me@example.com')).mockResolvedValue(order());
    const answer = await call(serverOrders, '/quote', 'POST', { ...ASK, ingressDns: 'porkbun' });
    expect(answer.status).toBe(201);
    expect(answer.data).toEqual({ id: 'o1', state: 'quoted' });
  });

  it('answers a refused quote with the status and words the service gave', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.quote.mockRejectedValue(new ServerOrderProblem(400, 'Add your OVHcloud keys under Settings › Connections first'));
    const answer = await call(serverOrders, '/quote', 'POST', ASK);
    expect(answer.status).toBe(400);
    expect(answer.data).toEqual({ error: 'Add your OVHcloud keys under Settings › Connections first' });
  });

  it('answers 502 with the reason when OVHcloud itself fails', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.quote.mockRejectedValue(new Error('OVHcloud answered 500'));
    const answer = await call(serverOrders, '/quote', 'POST', ASK);
    expect(answer.status).toBe(502);
    expect(answer.data).toEqual({ error: 'OVHcloud answered 500' });
  });

  it('says who serves each zone\'s DNS, refusing a request naming none or three', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.zones.calledWith(PERSON.id, matches<readonly string[]>((zones) => zones.join() === 'a.test,b.test')).mockResolvedValue([{ zone: 'a.test', nameservers: [], credentials: false }, { zone: 'b.test', nameservers: [], credentials: false }]);
    expect((await call(serverOrders, '/zones?zone=a.test&zone=b.test')).status).toBe(200);
    expect((await call(serverOrders, '/zones')).status).toBe(400);
    expect((await call(serverOrders, '/zones?zone=a.test&zone=b.test&zone=c.test')).data).toEqual({ error: 'Name one or two zones as ?zone=' });
  });

  it('describes the sign-in providers root can be given, for the domain when one is typed', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.signInProviders.calledWith('nowrinkles.dev').mockReturnValue([{ id: 'google' }] as never);
    serverOrders.signInProviders.calledWith(undefined).mockReturnValue([]);
    expect((await call(serverOrders, '/sign-in-providers?domain=nowrinkles.dev')).data).toEqual([{ id: 'google' }]);
    expect((await call(serverOrders, '/sign-in-providers')).data).toEqual([]);
  });

  it('shows one order, and says when there is none', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.get.calledWith(PERSON.id, 'o1').mockResolvedValue(order());
    serverOrders.get.calledWith(PERSON.id, 'nope').mockRejectedValue(new ServerOrderProblem(404, 'No such server order'));
    expect((await call(serverOrders, '/o1')).data).toEqual({ id: 'o1', state: 'quoted' });
    expect((await call(serverOrders, '/nope')).status).toBe(404);
  });

  it('buys at the total the person confirmed and hands the service nothing else', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.buy.calledWith(PERSON.id, 'o1', 15.4).mockResolvedValue(order({ state: 'bought' }));
    serverOrders.buy.calledWith(PERSON.id, 'o1', 1).mockRejectedValue(new ServerOrderProblem(409, 'You confirmed 1 AUD'));
    expect((await call(serverOrders, '/o1/buy', 'POST', { confirmedTotal: 15.4 })).data).toEqual({ id: 'o1', state: 'bought' });
    expect((await call(serverOrders, '/o1/buy', 'POST', { confirmedTotal: 1 })).status).toBe(409);
  });

  it('takes over a server the person names, answering 201 with the order and no secret', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.takeOver.calledWith(PERSON.id, matches<TakeOverAsk>((ask) => ask.address === '51.68.10.20' && ask.domain === 'nowrinkles.dev' && ask.domainDns === undefined && ask.ingressDns === 'porkbun')).mockResolvedValue(order({ state: 'waiting-key' }));
    serverOrders.takeOver.calledWith(PERSON.id, matches<TakeOverAsk>((ask) => ask.address === '10.0.0.5')).mockRejectedValue(new ServerOrderProblem(400, '10.0.0.5 is a private, loopback, mesh or reserved address'));
    const { domain, ingressDomain, acmeEmail } = ASK;
    const taken = await call(serverOrders, '/take-over', 'POST', { address: '51.68.10.20', domain, ingressDomain, acmeEmail, ingressDns: 'porkbun' });
    expect(taken.status).toBe(201);
    expect(taken.data).toEqual({ id: 'o1', state: 'waiting-key' });
    const refused = await call(serverOrders, '/take-over', 'POST', { address: '10.0.0.5', domain, ingressDomain, acmeEmail });
    expect(refused.status).toBe(400);
    expect(refused.data).toEqual({ error: '10.0.0.5 is a private, loopback, mesh or reserved address' });
  });

  it('tells the order the person ran the command on the server, answering the order', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.keyInstalled.calledWith(PERSON.id, 'o1').mockResolvedValue(order({ state: 'checking-server' }));
    serverOrders.keyInstalled.calledWith(PERSON.id, 'o2').mockRejectedValue(new ServerOrderProblem(409, 'This order is not waiting for the command.'));
    expect((await call(serverOrders, '/o1/key-installed', 'POST')).data).toEqual({ id: 'o1', state: 'checking-server' });
    expect((await call(serverOrders, '/o2/key-installed', 'POST')).status).toBe(409);
  });

  it('cancels an order', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.cancel.calledWith(PERSON.id, 'o1').mockResolvedValue(order({ state: 'quote-cancelled' }));
    expect((await call(serverOrders, '/o1', 'DELETE')).data).toEqual({ id: 'o1', state: 'quote-cancelled' });
  });

  it('answers the setup code and the SSH key uncached, and only when there is one', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.setupCode.calledWith(PERSON.id, 'o1').mockResolvedValue('0123');
    serverOrders.sshKey.calledWith(PERSON.id, 'o1').mockResolvedValue({ privateKey: 'KEY', host: '203.0.113.7' });
    serverOrders.setupCode.calledWith(PERSON.id, 'o2').mockRejectedValue(new ServerOrderProblem(404, 'not given a setup code'));
    const code = await call(serverOrders, '/o1/setup-code', 'POST');
    expect(code.data).toEqual({ setupCode: '0123' });
    expect(code.headers['cache-control']).toBe('no-store');
    expect((await call(serverOrders, '/o1/ssh-key', 'POST')).data).toEqual({ privateKey: 'KEY', host: '203.0.113.7' });
    const none = await call(serverOrders, '/o2/setup-code', 'POST');
    expect(none.status).toBe(404);
    expect(none.headers['cache-control']).toBe('no-store');
  });

  it('gives root\'s recovery kit as a file, uncached, only to the person proving it is them', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.recoveryKit.calledWith(PERSON.id, 'o1').mockResolvedValue({ fileName: 'koala-recovery-kit-nowrinkles.dev-2026-12-11.json', text: '{"format":"koala-recovery-kit"}\n' });
    const refused = await call(serverOrders, '/o1/recovery-kit', 'POST', { password: 'a-guess' });
    expect(refused.status).toBe(403);
    expect(refused.data).toEqual({ error: 'Enter your password to do this' });
    expect(serverOrders.recoveryKit).not.toHaveBeenCalled();
    const kit = await call(serverOrders, '/o1/recovery-kit', 'POST', { password: 'the-password' });
    expect(kit.status).toBe(200);
    expect(kit.data).toEqual({ format: 'koala-recovery-kit' });
    expect(kit.headers['cache-control']).toBe('no-store');
    expect(kit.headers['content-disposition']).toBe('attachment; filename="koala-recovery-kit-nowrinkles.dev-2026-12-11.json"');
    serverOrders.recoveryKit.calledWith(PERSON.id, 'o2').mockRejectedValue(new ServerOrderProblem(404, 'Root\'s recovery kit is not made yet'));
    expect((await call(serverOrders, '/o2/recovery-kit', 'POST', { password: 'the-password' })).status).toBe(404);
  });

  it('asks the order to try root\'s backups again, answering the order without a secret', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.backupsAgain.calledWith(PERSON.id, 'o1').mockResolvedValue(order({ state: 'ready' }));
    serverOrders.backupsAgain.calledWith(PERSON.id, 'o2').mockRejectedValue(new ServerOrderProblem(409, 'not waiting on you'));
    expect((await call(serverOrders, '/o1/backups-again', 'POST')).data).toEqual({ id: 'o1', state: 'ready' });
    expect((await call(serverOrders, '/o2/backups-again', 'POST')).status).toBe(409);
  });

  it('answers an order with the state of its recovery kit, never the sealed kit', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.get.calledWith(PERSON.id, 'o1').mockResolvedValue({ ...order({ state: 'ready' }), recoveryKit: 'not-downloaded', sealedRecoveryKit: 'v2:sealed' } as unknown as ServerOrderView);
    expect((await call(serverOrders, '/o1')).data).toEqual({ id: 'o1', state: 'ready', recoveryKit: 'not-downloaded' });
  });

  it('answers a call OVHcloud cannot take right now with its state and 503, never another answer', async () => {
    const serverOrders = mock<ServerOrderService>();
    serverOrders.get.calledWith(PERSON.id, 'o1').mockRejectedValue(new DependencyDownError('ovhcloud', '2026-12-11T10:00:00.000Z', 'connect ECONNREFUSED'));
    const answered = await call(serverOrders, '/o1');
    expect(answered.status).toBe(503);
    expect(answered.data).toEqual({ error: 'OVHcloud\'s API isn\'t answering since 10:00 UTC: connect ECONNREFUSED', dependency: 'ovhcloud', since: '2026-12-11T10:00:00.000Z', reason: 'connect ECONNREFUSED' });
  });
});

