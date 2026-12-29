import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { nodeRunner } from '@koala/engine-core/node-processes';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { insideRoot, openAcpSession, probeAcp, AcpSessionError, type AcpLaunch, type AcpSession, type PermissionAnswer, type PermissionAsk } from './acp-session.js';
import type { AgentEvent } from './acp-events.js';
import type { AgentScript } from './acp-script-agent.js';

const AGENT = fileURLToPath(new URL('./acp-script-agent.ts', import.meta.url));
const TSX = import.meta.resolve('tsx');

let dir: string;
let session: AcpSession | undefined;

beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'acp-session-')); });
afterEach(async () => {
  await session?.close();
  session = undefined;
  await rm(dir, { recursive: true, force: true });
});

const open = async (script: AgentScript, answer: (ask: PermissionAsk) => Promise<PermissionAnswer> = async () => ({ optionId: 'allow' }), { hides, ...extra }: { resume?: string; hides?: string[] } = {}) => {
  const scriptPath = path.join(dir, 'script.json');
  await writeFile(scriptPath, JSON.stringify(script));
  const events: AgentEvent[] = [];
  const asks: PermissionAsk[] = [];
  const watching: Array<() => void> = [];
  const changed = () => { for (const look of watching) look(); };
  const heard = (seen: () => boolean): Promise<void> => new Promise((done) => {
    const look = () => { if (seen()) done(); };
    watching.push(look);
    look();
  });
  session = await openAcpSession({
    launch: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath], hides },
    cwd: path.join(dir, 'work'),
    onEvent: (event) => { events.push(event); changed(); },
    onPermission: (ask) => { asks.push(ask); changed(); return answer(ask); },
    ...extra,
  });
  return { session, events, asks, heard };
};

const script = (steps: AgentScript['turns'][number]['steps'], more: Partial<AgentScript> = {}): AgentScript => ({ name: 'scripted', version: '1.2.3', turns: [{ steps }], ...more });

describe('a session with an ACP agent', () => {
  beforeEach(async () => { await import('node:fs/promises').then((fs) => fs.mkdir(path.join(dir, 'work'))); });

  it('says which agent it is, and streams a turn\'s thinking, text and tool calls until the turn ends', async () => {
    const { session, events } = await open(script([
      { think: 'Reading the brief' },
      { tool: { id: 't1', title: 'Run odoo-check', kind: 'execute', input: { command: 'odoo-check delivery_labels addons' } }, output: 'PASSED' },
      { say: 'Done.' },
    ], { modes: { current: 'ask', available: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }] } }));

    expect(session.identity).toEqual({ name: 'scripted', version: '1.2.3' });
    expect(session.modes).toEqual({ current: 'ask', available: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }] });
    expect(await session.prompt('Build the labels')).toEqual({ stopReason: 'end_turn' });
    expect(events).toEqual([
      { type: 'thinking', delta: 'Reading the brief' },
      { type: 'tool', tool: { callId: 't1', title: 'Run odoo-check', kind: 'execute', status: 'pending', input: { command: 'odoo-check delivery_labels addons' } } },
      { type: 'tool', tool: { callId: 't1', title: 'Run odoo-check', kind: 'execute', status: 'completed', input: { command: 'odoo-check delivery_labels addons' }, output: 'PASSED' } },
      { type: 'text', delta: 'Done.' },
    ]);
  });

  it('asks before a call the agent wants permission for, and tells the agent what the person chose', async () => {
    const { session, events, asks } = await open({ name: 'scripted', version: '1', turns: [
      { steps: [{ tool: { id: 'rm', title: 'rm -rf build', kind: 'delete' }, ask: true }] },
      { steps: [{ tool: { id: 'push', title: 'git push', kind: 'execute' }, ask: true }] },
    ] }, async (ask) => ({ optionId: ask.tool.callId === 'rm' ? 'reject' : 'allow' }));

    await session.prompt('clean up');
    await session.prompt('push it');
    expect(asks.map((ask) => [ask.tool.title, ask.tool.kind, ask.options.map((option) => option.kind)])).toEqual([
      ['rm -rf build', 'delete', ['allow_once', 'allow_always', 'reject_once']],
      ['git push', 'execute', ['allow_once', 'allow_always', 'reject_once']],
    ]);
    const finals = events.filter((event) => event.type === 'tool').map((event) => event.type === 'tool' && [event.tool.callId, event.tool.status]);
    expect(finals).toContainEqual(['rm', 'failed']);
    expect(finals).toContainEqual(['push', 'completed']);
  });

  it('reads and writes files for the agent inside its folder only', async () => {
    await writeFile(path.join(dir, 'work', 'brief.md'), 'line one\nline two');
    await writeFile(path.join(dir, 'secret.txt'), 'nope');
    const { session, events } = await open({ name: 'scripted', version: '1', turns: [
      { steps: [{ write: { path: 'addons/x/__init__.py', content: 'from . import models\n' } }, { read: { path: 'brief.md' } }] },
      { steps: [{ write: { path: '../escaped.txt', content: 'out' } }] },
      { steps: [{ read: { path: '../secret.txt' } }] },
    ] });

    await session.prompt('write it');
    expect(await readFile(path.join(dir, 'work', 'addons/x/__init__.py'), 'utf8')).toBe('from . import models\n');
    expect(events).toContainEqual({ type: 'text', delta: 'read: line one\nline two' });
    await expect(session.prompt('escape')).rejects.toThrow(/outside the session's folder/);
    expect(existsSync(path.join(dir, 'escaped.txt'))).toBe(false);
    await expect(session.prompt('peek')).rejects.toThrow(/outside the session's folder/);
  });

  it('reads and writes nothing for the agent through a link it left in its folder that leads out of it', async () => {
    await writeFile(path.join(dir, 'secret.txt'), 'nope');
    await symlink(path.join(dir, 'secret.txt'), path.join(dir, 'work', 'notes.md'));
    await symlink(dir, path.join(dir, 'work', 'up'));
    const { session, events } = await open({ name: 'scripted', version: '1', turns: [
      { steps: [{ read: { path: 'notes.md' } }] },
      { steps: [{ write: { path: 'up/escaped.txt', content: 'out' } }] },
    ] });
    await expect(session.prompt('peek')).rejects.toThrow(/outside the session's folder/);
    await expect(session.prompt('escape')).rejects.toThrow(/outside the session's folder/);
    expect(events).toEqual([]);
    expect(existsSync(path.join(dir, 'escaped.txt'))).toBe(false);
  });

  it('reads and writes nothing for the agent in a folder the person hid inside its own, and says that is why', async () => {
    const hidden = path.join(dir, 'work', 'private');
    await mkdir(hidden);
    await writeFile(path.join(hidden, 'plan.md'), 'nope');
    await symlink(path.join(hidden, 'plan.md'), path.join(dir, 'work', 'notes.md'));
    const { session, events } = await open({ name: 'scripted', version: '1', turns: [
      { steps: [{ read: { path: 'private/plan.md' } }] },
      { steps: [{ read: { path: 'notes.md' } }] },
      { steps: [{ write: { path: 'private/plan.md', content: 'changed' } }] },
    ] }, undefined, { hides: [hidden] });
    for (const asked of ['peek', 'peek through a link', 'change it']) await expect(session.prompt(asked)).rejects.toThrow(/which you hid on this machine in My Machines, so it is refused/);
    expect(events).toEqual([]);
    expect(await readFile(path.join(hidden, 'plan.md'), 'utf8')).toBe('nope');
  });

  it('runs the agent inside bubblewrap', async () => {
    const { session } = await open(script([{ say: 'ready' }]));
    await session.prompt('go');
    const seen = await nodeRunner.run({ command: 'ps', args: ['-eo', 'args'] });
    expect(seen.stdout.split('\n').some((line) => line.startsWith('/usr/bin/bwrap ') && line.includes(path.join(dir, 'script.json')))).toBe(true);
  });

  it('stops a turn when cancelled, and answers a permission still waiting as cancelled', async () => {
    const { session, events, asks, heard } = await open({ name: 'scripted', version: '1', turns: [
      { steps: [{ say: 'working' }, { wait: 60_000 }, { say: 'never' }] },
      { steps: [{ tool: { id: 'ask', title: 'deploy', kind: 'execute' }, ask: true }] },
    ] }, () => new Promise<PermissionAnswer>(() => {}));

    const turn = session.prompt('go');
    await Promise.race([heard(() => events.some((event) => event.type === 'text' && event.delta === 'working')), turn]);
    await session.cancel();
    expect(await turn).toEqual({ stopReason: 'cancelled' });

    const asking = session.prompt('deploy');
    await Promise.race([heard(() => asks.length === 1), asking]);
    await session.cancel();
    expect(await asking).toEqual({ stopReason: 'cancelled' });
  });

  it('fails the turn, with what the agent printed, when the agent dies mid-turn', async () => {
    const { session } = await open(script([{ say: 'about to crash' }, { exit: 3 }]));
    const failure = await session.prompt('go').catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(AcpSessionError);
    expect((failure as Error).message).toMatch(/exited \(3\) during the turn/);
  });

  it('continues an earlier session without replaying its history as new events', async () => {
    const { session, events } = await open(script([{ say: 'continued' }]), undefined, { resume: 'scripted-7' });
    expect(session.resumed).toBe(true);
    expect(session.sessionId).toBe('scripted-7');
    await session.prompt('next');
    expect(events).toEqual([{ type: 'text', delta: 'continued' }]);
  });

  it('switches the agent\'s mode', async () => {
    const { session, events, heard } = await open(script([], { modes: { current: 'ask', available: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }] } }));
    await session.setMode('auto');
    await heard(() => events.some((event) => event.type === 'mode'));
    expect(events).toContainEqual({ type: 'mode', modeId: 'auto' });
  });

  const openFailure = (launch: AcpLaunch) => openAcpSession({
    launch,
    cwd: path.join(dir, 'work'),
    onEvent: () => {},
    onPermission: async () => ({ cancelled: true }),
  }).catch((err: unknown) => err);

  it('says why when the agent cannot be started', async () => {
    const failure = await openFailure({ command: path.join(dir, 'no-such-agent'), args: [] });
    expect(failure).toBeInstanceOf(AcpSessionError);
    expect((failure as Error).message).toMatch(/could not start/);
  });

  it('reports the agent\'s own words when it answers initialize but refuses to open a session', async () => {
    const gooseScript = path.join(dir, 'goose-unconfigured.json');
    await writeFile(gooseScript, JSON.stringify({
      name: 'goose',
      version: '1.59.2',
      noSession: { code: -32603, message: 'Internal error', data: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER' },
      turns: [],
    }));
    const launch = { command: process.execPath, args: ['--import', TSX, AGENT, gooseScript] };
    const probed = await probeAcp(launch, path.join(dir, 'work'));
    expect(probed).toEqual({
      identity: { name: 'goose', version: '1.59.2' },
      signIn: [],
      noSession: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER',
    });

    const opened = await openFailure(launch);
    expect(opened).toBeInstanceOf(AcpSessionError);
    expect((opened as Error).message).toBe('Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER');

    const exitingScript = path.join(dir, 'gemini-exits.json');
    await writeFile(exitingScript, JSON.stringify({
      name: 'gemini-cli',
      version: '0.61.0',
      noSession: { stderr: 'Gemini CLI is no longer supported for individuals; use Antigravity\n', exit: 1 },
      turns: [],
    }));
    const exitedProbe = await probeAcp({ command: process.execPath, args: ['--import', TSX, AGENT, exitingScript] }, path.join(dir, 'work'));
    expect(exitedProbe).toEqual({
      identity: { name: 'gemini-cli', version: '0.61.0' },
      signIn: [],
      noSession: 'Gemini CLI is no longer supported for individuals; use Antigravity',
    });
  });
});

describe('an agent that signs in', () => {
  const METHODS = [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Use Gemini API key' }];
  const MODELS = { current: 'g3', available: [{ id: 'g3', name: 'Gemini 3' }] };
  beforeEach(async () => { await import('node:fs/promises').then((fs) => fs.mkdir(path.join(dir, 'work'))); });

  const launchOf = async (signIn: NonNullable<AgentScript['signIn']>): Promise<AcpLaunch> => {
    const scriptPath = path.join(dir, 'agy.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'agy', version: '1.5.0', signIn, models: MODELS, turns: [{ steps: [{ say: 'signed in' }] }] } satisfies AgentScript));
    return { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] };
  };

  it('signs in with the method chosen before it opens a session, and names the methods it offers', async () => {
    const launch = await launchOf({ methods: METHODS });
    const unsigned = await probeAcp(launch, path.join(dir, 'work'));
    expect(unsigned.signIn).toEqual(METHODS);
    expect(unsigned.models).toBeUndefined();
    expect(unsigned.noSession).toMatch(/Authentication required/);

    const signed = await probeAcp({ ...launch, signIn: 'oauth-personal' }, path.join(dir, 'work'));
    expect(signed).toEqual({ identity: { name: 'agy', version: '1.5.0' }, signIn: METHODS, models: { configId: 'model', ...MODELS } });

    const events: AgentEvent[] = [];
    session = await openAcpSession({ launch: { ...launch, signIn: 'oauth-personal' }, cwd: path.join(dir, 'work'), onEvent: (event) => events.push(event), onPermission: async () => ({ cancelled: true }) });
    expect(session.models?.current).toBe('g3');
    expect(await session.prompt('hello')).toEqual({ stopReason: 'end_turn' });
    expect(events).toContainEqual({ type: 'text', delta: 'signed in' });
  });

  it('says why when the agent refuses the method chosen', async () => {
    const launch = await launchOf({ methods: METHODS });
    await expect(openAcpSession({ launch: { ...launch, signIn: 'vertex' }, cwd: path.join(dir, 'work'), onEvent: () => {}, onPermission: async () => ({ cancelled: true }) }))
      .rejects.toThrow(/vertex is not a sign-in method of agy/);
  });

  it('shows the link the agent prints while it waits for the person to sign in, and opens the session once they have', async () => {
    const signedInFile = path.join(dir, 'work', 'signed-in');
    const link = 'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A41234%2F';
    const launch = { ...(await launchOf({ methods: METHODS, link, waitFor: signedInFile })), signIn: 'oauth-personal' };
    const events: AgentEvent[] = [];
    let linkShown: () => void = () => {};
    const shown = new Promise<void>((resolve) => { linkShown = resolve; });
    const opening = openAcpSession({
      launch, cwd: path.join(dir, 'work'),
      onEvent: (event) => { events.push(event); if (event.type === 'sign-in') linkShown(); },
      onPermission: async () => ({ cancelled: true }),
    });
    await shown;
    expect(events).toEqual([{ type: 'sign-in', url: link }]);
    await writeFile(signedInFile, 'yes');
    session = await opening;
    expect(session.models?.current).toBe('g3');
  });

  it('stops the agent when the run is stopped while it waits for the person to sign in', async () => {
    const launch = { ...(await launchOf({ methods: METHODS, link: 'https://accounts.google.com/o/oauth2/v2/auth', waitFor: path.join(dir, 'never') })), signIn: 'oauth-personal' };
    const stop = new AbortController();
    const opening = openAcpSession({
      launch, cwd: path.join(dir, 'work'), signal: stop.signal,
      onEvent: (event) => { if (event.type === 'sign-in') stop.abort(); },
      onPermission: async () => ({ cancelled: true }),
    });
    await expect(opening).rejects.toThrow(`${process.execPath} was stopped before its session opened`);
  });

  it('reports an agent that would wait for a person to sign in as not signed in here, without waiting', async () => {
    const launch = { ...(await launchOf({ methods: METHODS, link: 'https://accounts.google.com/o/oauth2/v2/auth', waitFor: path.join(dir, 'never') })), signIn: 'oauth-personal' };
    const probed = await probeAcp(launch, path.join(dir, 'work'));
    expect(probed).toEqual({
      identity: { name: 'agy', version: '1.5.0' },
      signIn: METHODS,
      noSession: 'agy is not signed in on this machine yet; the first run shows the link to sign it in, to open on this machine',
    });
  });
});

describe('the session\'s folder', () => {
  it('holds paths inside it and refuses ones that climb out', () => {
    expect(insideRoot('/w/tree', 'addons/a.py')).toBe('/w/tree/addons/a.py');
    expect(insideRoot('/w/tree', '/w/tree/x')).toBe('/w/tree/x');
    expect(insideRoot('/w/tree', '/w/tree')).toBe('/w/tree');
    expect(insideRoot('/w/tree', '../x')).toBeUndefined();
    expect(insideRoot('/w/tree', '/w/tree-other/x')).toBeUndefined();
  });
});
