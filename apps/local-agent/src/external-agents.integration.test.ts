import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExternalAgentSessions, TOOLS_LINE, runOfSession, WAIT_FOR, servesCall, stillRunning, workingDirOf, workspaceLine } from './external-agents.js';
import { LocalMcpServer } from './local-mcp.js';
import type { AgentScript } from './acp-script-agent.js';
import { IdleGate } from './idle-gate.js';
import type { ExternalAgentStepResult, MachineAgent } from '@koala/engine-core';

const failure = (step: ExternalAgentStepResult): string => (step.state === 'failed' ? step.error : `it did not fail: ${step.state}`);

const AGENT = fileURLToPath(new URL('./acp-script-agent.ts', import.meta.url));
const TSX = import.meta.resolve('tsx');

let dir: string;
let sessions: ExternalAgentSessions;

beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'external-agents-')); });
afterEach(async () => {
  await sessions?.closeAll();
  await rm(dir, { recursive: true, force: true });
});

const machine = async (script: AgentScript, segmentMs = 2000, gate?: IdleGate, onRunsChanged?: (runIds: string[]) => void) => {
  const scriptPath = path.join(dir, 'script.json');
  await writeFile(scriptPath, JSON.stringify(script));
  sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] } }, segmentMs, gate, onRunsChanged });
  return sessions;
};

describe('external agents on a machine', () => {
  it('runs only the agents it was last given', async () => {
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'ok' }] }] });
    expect(machineSessions.agents()).toEqual(['scripted']);
    machineSessions.setLaunches({}, []);
    expect(await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'go' } })).toEqual({ state: 'failed', error: 'this machine has no agent called scripted', events: [] });
  });

  it('waits for the machine to find its agents before it opens a session, rather than refusing an agent it has not looked for yet', async () => {
    const scriptPath = path.join(dir, 'script.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'found it' }] }] }));
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root') });
    let answered = false;
    const opening = sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'go' } }).finally(() => { answered = true; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).toBe(false);
    const launch = { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] };
    sessions.setLaunches({ scripted: launch }, [{ id: 'scripted', title: 'Scripted', state: 'ready', source: 'by-hand', ...launch }]);
    expect(await opening).toMatchObject({ state: 'ended', events: [{ type: 'text', delta: 'found it' }] });
  });

  it('waits for an agent being checked, and runs the turn once the check finds it ready', async () => {
    const scriptPath = path.join(dir, 'script.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'checked' }] }] }));
    const launch = { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] };
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), segmentMs: 200 });
    sessions.setLaunches({}, [{ id: 'scripted', title: 'Scripted', state: 'checking', source: 'by-hand', ...launch }]);
    const key = 'run-1:node:1';
    expect(await sessions.step({ key, agent: 'scripted', op: { kind: 'open', brief: 'go' } })).toEqual({ state: 'running', events: [] });
    sessions.setLaunches({ scripted: launch }, [{ id: 'scripted', title: 'Scripted', state: 'ready', source: 'by-hand', ...launch }]);
    const texts: string[] = [];
    let step = await sessions.step({ key, agent: 'scripted', op: { kind: 'continue' } });
    for (; step.state === 'running'; step = await sessions.step({ key, agent: 'scripted', op: { kind: 'continue' } })) texts.push(...step.events.flatMap((event) => (event.type === 'text' ? [event.delta] : [])));
    texts.push(...step.events.flatMap((event) => (event.type === 'text' ? [event.delta] : [])));
    expect(step).toMatchObject({ state: 'ended', stopReason: 'end_turn' });
    expect(texts.join('')).toBe('checked');
  });

  describe('a run that reaches the machine while its agent is being checked', () => {
    const CHECKING: MachineAgent = { id: 'antigravity', title: 'Antigravity', state: 'checking', source: 'found', command: '/usr/bin/antigravity' };
    const key = 'run-1:node:1';
    const waiting = async () => {
      const gate = new IdleGate();
      sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), segmentMs: 50, gate });
      sessions.setLaunches({}, [CHECKING]);
      expect(await sessions.step({ key, agent: 'antigravity', op: { kind: 'open', brief: 'go' } })).toEqual({ state: 'running', events: [] });
      expect(sessions.openRuns()).toEqual(['run-1']);
      expect(gate.busyWith()).toEqual(['a session of antigravity']);
      return { machineSessions: sessions, gate };
    };
    const next = (machineSessions: ExternalAgentSessions) => machineSessions.step({ key, agent: 'antigravity', op: { kind: 'continue' } });

    it('waits for the check, and ends with the reason when the agent the check found cannot run', async () => {
      const { machineSessions, gate } = await waiting();
      expect(await next(machineSessions)).toEqual({ state: 'running', events: [] });
      machineSessions.setLaunches({}, [{ ...CHECKING, state: 'not-answering', reason: 'it exited before it answered' }]);
      expect(failure(await next(machineSessions))).toBe('Antigravity on this machine is not ready: it exited before it answered');
      expect(machineSessions.openRuns()).toEqual([]);
      expect(gate.idle).toBe(true);
    });

    it('ends asking the person to choose how the agent signs in, when the check opened no session, found it offers ways and none was chosen', async () => {
      const { machineSessions } = await waiting();
      machineSessions.setLaunches({ antigravity: { command: '/usr/bin/antigravity', args: [] } }, [{ ...CHECKING, state: 'ready', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }], noSession: 'Authentication required' }]);
      expect(failure(await next(machineSessions))).toBe('choose how Antigravity signs in on this machine, on My Machines');
    });

    it('ends saying the agent is gone when the check no longer finds it', async () => {
      const { machineSessions } = await waiting();
      machineSessions.setLaunches({}, []);
      expect(failure(await next(machineSessions))).toBe('this machine has no agent called antigravity');
    });

    it('stops waiting when the run is cancelled, and lets go of the machine', async () => {
      const { machineSessions, gate } = await waiting();
      expect(await machineSessions.step({ key, agent: 'antigravity', op: { kind: 'cancel' } })).toEqual({ state: 'failed', error: 'the run was stopped while antigravity waited for its check to end', events: [] });
      expect(machineSessions.openRuns()).toEqual([]);
      expect(gate.idle).toBe(true);
    });
  });

  it('runs a turn in the folder it is given, telling the agent the context once, until the turn ends', async () => {
    const machineSessions = await machine({ name: 'scripted', version: '2', turns: [{ steps: [{ write: { path: 'notes.md', content: 'hello' } }, { say: 'Wrote it.' }] }] });
    const result = await machineSessions.step({ key: 'run-1:node:1', agent: 'scripted', op: { kind: 'open', brief: 'Write notes', context: 'You work on the shop.', path: 'shop' } });
    expect(result).toMatchObject({ state: 'ended', stopReason: 'end_turn', identity: { name: 'scripted', version: '2' }, sessionId: 'scripted-1', events: [{ type: 'text', delta: 'Wrote it.' }] });
    expect(await readFile(path.join(dir, 'root', 'shop', 'notes.md'), 'utf8')).toBe('hello');
    expect(await machineSessions.step({ key: 'run-1:node:1', agent: 'scripted', op: { kind: 'close' } })).toMatchObject({ state: 'closed' });
    expect(await machineSessions.step({ key: 'run-1:node:1', agent: 'scripted', op: { kind: 'continue' } })).toMatchObject({ state: 'failed', error: 'that session is no longer open on this machine' });
  });

  it('keeps the machine busy from the moment a session opens until it is closed, between its steps too', async () => {
    const gate = new IdleGate();
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'one' }] }, { steps: [{ say: 'two' }] }] }, 2000, gate);
    expect(gate.idle).toBe(true);
    await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'go' } });
    expect(gate.busyWith()).toEqual(['a session of scripted']);
    await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'prompt', text: 'again' } });
    expect(gate.idle).toBe(false);
    await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'close' } });
    expect(gate.idle).toBe(true);
    await machineSessions.step({ key: 'other', agent: 'scripted', op: { kind: 'open', brief: 'go' } });
    expect(gate.idle).toBe(false);
    await machineSessions.closeAll();
    expect(gate.idle).toBe(true);
  });

  it('knows the run each session belongs to from its key', () => {
    expect(runOfSession('chat-1-koala-1:external:1')).toBe('chat-1-koala-1');
    expect(runOfSession('grove-run-t~mvv1-executor-2:agent-loop:3')).toBe('grove-run-t~mvv1-executor-2');
    expect(runOfSession('odd')).toBe('odd');
  });

  it('closes every session of a run that ended, lets go of the machine, and says which runs still hold sessions', async () => {
    const gate = new IdleGate();
    const told: string[][] = [];
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'one' }] }] }, 2000, gate, (runIds) => told.push(runIds));
    await machineSessions.step({ key: 'run-a:external:1', agent: 'scripted', op: { kind: 'open', brief: 'go' } });
    await machineSessions.step({ key: 'run-a:external:2', agent: 'scripted', op: { kind: 'open', brief: 'go' } });
    await machineSessions.step({ key: 'run-b:external:1', agent: 'scripted', op: { kind: 'open', brief: 'go' } });
    expect(machineSessions.openRuns()).toEqual(['run-a', 'run-b']);
    expect(gate.busyWith()).toEqual(['3 × a session of scripted']);
    expect(await machineSessions.closeRun('run-a')).toBe(2);
    expect(machineSessions.openKeys()).toEqual(['run-b:external:1']);
    expect(gate.busyWith()).toEqual(['a session of scripted']);
    expect(await machineSessions.closeRun('run-gone')).toBe(0);
    expect(await machineSessions.step({ key: 'run-a:external:1', agent: 'scripted', op: { kind: 'continue' } })).toMatchObject({ state: 'failed', error: 'that session is no longer open on this machine' });
    await machineSessions.step({ key: 'run-b:external:1', agent: 'scripted', op: { kind: 'close' } });
    expect(gate.idle).toBe(true);
    expect(told).toEqual([['run-a'], ['run-a'], ['run-a', 'run-b'], ['run-b'], []]);
  });

  it('kills at once the sessions the named workflows opened, names their programs, and leaves another workflow\'s session open', async () => {
    const asking = { name: 'scripted', version: '1', turns: [{ steps: [{ tool: { id: 'push', title: 'git push', kind: 'execute' as const, input: { command: 'git push' } }, ask: true, output: 'pushed' }] }] };
    const gate = new IdleGate();
    const machineSessions = await machine(asking, 2000, gate);
    expect(await machineSessions.step({ key: 'run-a:node:1', agent: 'scripted', op: { kind: 'open', brief: 'push it' } }, () => undefined, 'workflow-a')).toMatchObject({ state: 'asks' });
    expect(await machineSessions.step({ key: 'run-b:node:1', agent: 'scripted', op: { kind: 'open', brief: 'push it' } }, () => undefined, 'workflow-b')).toMatchObject({ state: 'asks' });
    expect(await machineSessions.stopWorkflows(['workflow-a'])).toEqual([path.basename(process.execPath)]);
    expect(machineSessions.openKeys()).toEqual(['run-b:node:1']);
    expect(gate.busyWith()).toEqual(['a session of scripted']);
    expect(await machineSessions.stopWorkflows(['workflow-a'])).toEqual([]);
  });

  describe('an agent the person signs in to on the machine', () => {
    const LINK = 'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A41234%2F';
    const signingIn = async (gate?: IdleGate, onRunsChanged?: (runIds: string[]) => void) => {
      const scriptPath = path.join(dir, 'agy.json');
      const signedIn = path.join(dir, 'root', 'signed-in');
      await writeFile(scriptPath, JSON.stringify({ name: 'agy', version: '1.5.0', signIn: { methods: [{ id: 'oauth-personal', name: 'Log in with Google' }], link: LINK, waitFor: signedIn }, turns: [{ steps: [{ say: 'signed in' }] }] } satisfies AgentScript));
      sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { agy: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath], signIn: 'oauth-personal' } }, segmentMs: 200, gate, onRunsChanged });
      return { machineSessions: sessions, signIn: () => writeFile(signedIn, 'yes') };
    };

    it('hands the run the link to open while the agent waits for the person, holds the machine meanwhile, and starts the turn once they signed in', async () => {
      const gate = new IdleGate();
      const told: string[][] = [];
      const { machineSessions, signIn } = await signingIn(gate, (runIds) => told.push(runIds));
      const key = 'run-1:node:1';
      expect(await machineSessions.step({ key, agent: 'agy', op: { kind: 'open', brief: 'go' } })).toEqual({ state: 'running', events: [{ type: 'sign-in', url: LINK }] });
      expect(machineSessions.openRuns()).toEqual(['run-1']);
      expect(told).toEqual([['run-1']]);
      expect(gate.busyWith()).toEqual(['a session of agy']);
      expect(await machineSessions.step({ key, agent: 'agy', op: { kind: 'continue' } })).toEqual({ state: 'running', events: [] });
      await signIn();
      const texts: string[] = [];
      let step = await machineSessions.step({ key, agent: 'agy', op: { kind: 'continue' } });
      for (; step.state === 'running'; step = await machineSessions.step({ key, agent: 'agy', op: { kind: 'continue' } })) texts.push(...step.events.flatMap((event) => (event.type === 'text' ? [event.delta] : [])));
      texts.push(...step.events.flatMap((event) => (event.type === 'text' ? [event.delta] : [])));
      expect(step).toMatchObject({ state: 'ended', stopReason: 'end_turn', identity: { name: 'agy', version: '1.5.0' } });
      expect(texts.join('')).toBe('signed in');
      await machineSessions.step({ key, agent: 'agy', op: { kind: 'close' } });
      expect(gate.idle).toBe(true);
    });

    it('stops the agent waiting for the person when the run is cancelled, when its run ends and when its workflow is stopped', async () => {
      const gate = new IdleGate();
      const { machineSessions } = await signingIn(gate);
      await machineSessions.step({ key: 'run-1:node:1', agent: 'agy', op: { kind: 'open', brief: 'go' } });
      expect(await machineSessions.step({ key: 'run-1:node:1', agent: 'agy', op: { kind: 'cancel' } })).toEqual({ state: 'failed', error: 'the run was stopped while agy waited for the person to sign it in', events: [] });
      expect(machineSessions.openRuns()).toEqual([]);
      expect(gate.idle).toBe(true);

      await machineSessions.step({ key: 'run-2:node:1', agent: 'agy', op: { kind: 'open', brief: 'go' } });
      expect(await machineSessions.closeRun('run-2')).toBe(1);
      expect(gate.idle).toBe(true);

      await machineSessions.step({ key: 'run-3:node:1', agent: 'agy', op: { kind: 'open', brief: 'go' } }, () => undefined, 'workflow-3');
      expect(await machineSessions.stopWorkflows(['workflow-3'])).toEqual([path.basename(process.execPath)]);
      expect(machineSessions.openKeys()).toEqual([]);
      expect(gate.idle).toBe(true);
    });
  });

  it('pauses on a permission request with what is asked, and carries on with the answer', async () => {
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [{ tool: { id: 'push', title: 'git push', kind: 'execute', input: { command: 'git push' } }, ask: true, output: 'pushed' }, { say: 'Pushed.' }] }] });
    const asks = await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'push it' } });
    expect(asks).toMatchObject({ state: 'asks', ask: { tool: { callId: 'push', title: 'git push', kind: 'execute', input: { command: 'git push' } }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'reject', kind: 'reject_once' }] } });
    const after = await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'answer', optionId: 'allow' } });
    expect(after).toMatchObject({ state: 'ended', stopReason: 'end_turn' });
    const tools = after.events.flatMap((event) => (event.type === 'tool' ? [event.tool] : []));
    expect(tools.find((tool) => tool.callId === 'push' && tool.status === 'completed')?.output).toBe('pushed');
    expect(after.events).toContainEqual({ type: 'text', delta: 'Pushed.' });
  });

  it('hands back what happened so far every segment while a long turn runs, and stops it when cancelled', async () => {
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'starting' }, { wait: 60_000 }, { say: 'never' }] }] }, 300);
    let beats = 0;
    const first = await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'go' } }, () => { beats += 1; });
    expect(first).toMatchObject({ state: 'running', events: [{ type: 'text', delta: 'starting' }] });
    expect(await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } })).toMatchObject({ state: 'running', events: [] });
    expect(await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'cancel' } })).toMatchObject({ state: 'ended', stopReason: 'cancelled' });
    expect(beats).toBeGreaterThanOrEqual(1);
  });

  it('switches the agent into the mode asked for, and refuses one it does not have', async () => {
    const modes = { current: 'default', available: [{ id: 'default', name: 'Default' }, { id: 'auto_edit', name: 'Auto Edit' }] };
    const machineSessions = await machine({ name: 'scripted', version: '1', modes, turns: [{ steps: [{ say: 'ok' }] }, { steps: [{ say: 'ok' }] }] });
    const moded = await machineSessions.step({ key: 'a', agent: 'scripted', op: { kind: 'open', brief: 'go', mode: 'auto_edit' } });
    expect(moded.events).toContainEqual({ type: 'mode', modeId: 'auto_edit' });
    expect(await machineSessions.step({ key: 'b', agent: 'scripted', op: { kind: 'open', brief: 'go', mode: 'yolo' } })).toEqual({ state: 'failed', error: 'scripted has no yolo mode (it has default, auto_edit)', events: [] });
  });

  it('fails plainly for an agent the machine does not have, a folder outside it, or an agent that dies', async () => {
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [{ exit: 2 }] }] });
    expect(await machineSessions.step({ key: 'a', agent: 'claude', op: { kind: 'open', brief: 'go' } })).toEqual({ state: 'failed', error: 'this machine has no agent called claude (it has scripted)', events: [] });
    expect(await machineSessions.step({ key: 'b', agent: 'scripted', op: { kind: 'open', brief: 'go', path: '../elsewhere' } })).toEqual({ state: 'failed', error: '../elsewhere is outside this machine\'s folder', events: [] });
    expect(failure(await machineSessions.step({ key: 'c', agent: 'scripted', op: { kind: 'open', brief: 'go' } }))).toMatch(/exited \(2\) during the turn/);
  });

  it('says why the agent failed its turn in the agent\'s own words, not as the protocol\'s "Internal error"', async () => {
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [{ fail: 'Not logged in. Run /login to sign in to Claude.' }] }] });
    expect(failure(await machineSessions.step({ key: 'a', agent: 'scripted', op: { kind: 'open', brief: 'go' } }))).toBe('scripted could not take the turn: Not logged in. Run /login to sign in to Claude.');
  });

  it('tells the agent its folder and what it was given once, at the start, and only the task after that', async () => {
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [{ echo: true }] }] });
    const result = await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'Build the labels.', context: 'You build Odoo modules.', path: 'shop' } });
    const said = result.events.map((event) => (event.type === 'text' ? event.delta : '')).join('');
    expect(said).toBe(`${workspaceLine(path.join(dir, 'root', 'shop'))}\n\nYou build Odoo modules.\n\nBuild the labels.`);
  });

  it('flags a command the agent ran outside its folder, once per command', async () => {
    const machineSessions = await machine({ name: 'scripted', version: '1', turns: [{ steps: [
      { tool: { id: 'pwd', title: 'pwd', kind: 'execute', input: { workingDir: '/home/someone/.gemini/antigravity-cli/skills' } }, output: '/home/someone/.gemini/antigravity-cli/skills' },
      { tool: { id: 'ls', title: 'ls', kind: 'execute', input: { cwd: path.join(dir, 'root', 'shop', 'addons') } } },
    ] }] });
    const result = await machineSessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'look around', path: 'shop' } });
    expect(result.events.filter((event) => event.type === 'stray')).toEqual([
      { type: 'stray', callId: 'pwd', title: 'pwd', workingDir: '/home/someone/.gemini/antigravity-cli/skills', folder: path.join(dir, 'root', 'shop') },
    ]);
  });
});

describe('the run\'s tools for an external agent', () => {
  const READ_TREE = { name: 'read_tree', description: 'Read a tree.', inputSchema: { type: 'object', properties: { treeId: { type: 'string' } } } };

  it('serves the tools the run hands it, hands each call back to the run, and gives the agent the run\'s answer', async () => {
    const scriptPath = path.join(dir, 'script.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', turns: [{ steps: [{ echo: true }, { mcp: { server: 'koala', tool: 'read_tree', args: { treeId: 't1' } } }, { mcp: { server: 'koala', tool: 'read_tree', args: { treeId: 'gone' } } }] }] } satisfies AgentScript));
    const mcp = new LocalMcpServer();
    await mcp.start();
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] } }, mcp });
    try {
      let result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'look it up', tools: [READ_TREE] } });
      const opening = result.events.filter((event) => event.type === 'text').map((event) => (event as { delta: string }).delta).join('');
      expect(opening).toContain(TOOLS_LINE);
      expect(result).toMatchObject({ state: 'calls', calls: [{ name: 'read_tree', arguments: '{"treeId":"t1"}' }] });
      result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'result', callId: (result as { calls: { callId: string }[] }).calls[0]!.callId, ok: true, content: 'Tree "Shop": 2 stories' } });
      expect(result).toMatchObject({ state: 'calls', calls: [{ arguments: '{"treeId":"gone"}' }] });
      expect(result.events).toContainEqual({ type: 'text', delta: 'read_tree: Tree "Shop": 2 stories' });
      result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'results', results: [{ callId: (result as { calls: { callId: string }[] }).calls[0]!.callId, ok: false, content: 'no such tree: gone' }] } });
      while (result.state === 'running') result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
      expect(result.state).toBe('ended');
      expect(result.events).toContainEqual({ type: 'text', delta: 'read_tree: no such tree: gone' });
    } finally {
      await sessions.closeAll();
      await mcp.close();
    }
  });

  it('hands the run every call the agent makes at once, takes their answers together, and keeps a waiting agent hearing progress', async () => {
    const scriptPath = path.join(dir, 'script.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', turns: [{ steps: [{ mcp: [
      { server: 'koala', tool: 'read_tree', args: { treeId: 'a' }, progress: true },
      { server: 'koala', tool: 'read_tree', args: { treeId: 'b' } },
    ] }] }] } satisfies AgentScript));
    const logged: string[] = [];
    const mcp = new LocalMcpServer({ progressEveryMs: 50, log: (line) => logged.push(line) });
    await mcp.start();
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] } }, mcp });
    try {
      let result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'look both up', tools: [READ_TREE] } });
      while (result.state === 'calls' && result.calls.length < 2) {
        const more = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
        result = more.state === 'calls' ? { ...more, calls: [...result.calls, ...more.calls] } : more;
      }
      expect(result.state).toBe('calls');
      const calls = (result as { calls: { callId: string; arguments: string }[] }).calls;
      expect(calls.map((call) => call.arguments).sort()).toEqual(['{"treeId":"a"}', '{"treeId":"b"}']);
      await new Promise((resolve) => setTimeout(resolve, 200));
      result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'results', results: calls.map((call) => ({ callId: call.callId, ok: true, content: `tree ${(JSON.parse(call.arguments) as { treeId: string }).treeId}` })) } });
      while (result.state === 'running') result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
      expect(result.state).toBe('ended');
      const said = result.events.filter((event) => event.type === 'text').map((event) => (event as { delta: string }).delta);
      const heard = said.find((text) => text.startsWith('read_tree: tree a'))!;
      expect(Number(/\((\d+) progress\)/.exec(heard)?.[1])).toBeGreaterThanOrEqual(2);
      expect(said).toContain('read_tree: tree b');
      expect(logged).toEqual(expect.arrayContaining(['read_tree was called with a progress token']));
    } finally {
      await sessions.closeAll();
      await mcp.close();
    }
  });

  it('answers a call still running after its time with a job, and gives the result to wait_for once the run answers', async () => {
    const scriptPath = path.join(dir, 'script.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', turns: [{ steps: [
      { mcp: { server: 'koala', tool: 'read_tree', args: { treeId: 'slow' } } },
      { wait: 300 },
      { mcp: { server: 'koala', tool: WAIT_FOR, args: { job: 'unknown' } } },
    ] }] } satisfies AgentScript));
    const mcp = new LocalMcpServer();
    await mcp.start();
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] } }, mcp, callAnswerMs: 100, jobWaitMs: 100 });
    try {
      let result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'look it up', tools: [READ_TREE] } });
      expect(result).toMatchObject({ state: 'calls', calls: [{ name: 'read_tree' }] });
      const job = (result as { calls: { callId: string }[] }).calls[0]!.callId;
      let said: string[] = [];
      while (result.state !== 'ended') {
        result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
        said = [...said, ...result.events.filter((event) => event.type === 'text').map((event) => (event as { delta: string }).delta)];
      }
      expect(said).toContain(`read_tree: ${stillRunning('read_tree', job)}`);
      expect(said.some((text) => text.startsWith(`${WAIT_FOR}: there is no running job unknown`))).toBe(true);
    } finally {
      await sessions.closeAll();
      await mcp.close();
    }
  });

  it('waits for a job on the machine, says when it is still running, and hands over the result the run gave it', async () => {
    const scriptPath = path.join(dir, 'script.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', turns: [{ steps: [
      { mcp: { server: 'koala', tool: 'read_tree', args: { treeId: 'slow' } } },
    ] }] } satisfies AgentScript));
    const mcp = new LocalMcpServer();
    await mcp.start();
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] } }, mcp, callAnswerMs: 100, jobWaitMs: 200 });
    try {
      const opened = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'look it up', tools: [READ_TREE] } });
      const job = (opened as { calls: { callId: string }[] }).calls[0]!.callId;
      let result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
      while (result.state === 'running') result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
      const url = (sessions as unknown as { live: Map<string, { mounted: { url: string } }> }).live.get('k')!.mounted.url;
      const waitFor = (id: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: WAIT_FOR, arguments: { job: id } } }) })
        .then((response) => response.json() as Promise<{ result: { content: { text: string }[]; isError?: boolean } }>);
      expect((await waitFor(job)).result.content[0]!.text).toBe(`job ${job} is still running in Koala; call ${WAIT_FOR} with it again.`);
      const waiting = waitFor(job);
      await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'results', results: [{ callId: job, ok: true, content: 'Tree "Shop": 2 stories' }] } });
      expect((await waiting).result.content[0]!.text).toBe('Tree "Shop": 2 stories');
      expect((await waitFor(job)).result).toMatchObject({ isError: true });
    } finally {
      await sessions.closeAll();
      await mcp.close();
    }
  });

  it('answers a call the run never will when the session is cancelled, and serves nothing when the run offers nothing', async () => {
    const scriptPath = path.join(dir, 'script.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', turns: [{ steps: [{ mcp: { server: 'koala', tool: 'read_tree', args: {} } }] }] } satisfies AgentScript));
    const mcp = new LocalMcpServer();
    await mcp.start();
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] } }, mcp });
    try {
      const asked = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'go', tools: [READ_TREE] } });
      expect(asked.state).toBe('calls');
      let result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'cancel' } });
      while (result.state === 'running') result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
      expect(result.events).toContainEqual({ type: 'text', delta: 'read_tree: the run was cancelled' });
      await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'close' } });

      let bare = await sessions.step({ key: 'k2', agent: 'scripted', op: { kind: 'open', brief: 'go' } });
      while (bare.state === 'running') bare = await sessions.step({ key: 'k2', agent: 'scripted', op: { kind: 'continue' } });
      expect(bare.events).toContainEqual({ type: 'text', delta: 'no koala server' });
    } finally {
      await sessions.closeAll();
      await mcp.close();
    }
  });
});

describe('an agent asking leave to call a tool served from the run', () => {
  it('is answered on the machine, since the run decides whether the call needs the person, and anything else still asks', async () => {
    const call = (title: string, kind = 'other') => servesCall([{ name: 'read_tree' }], { title, kind });
    expect(call('koala_read_tree {"treeId":"t1"}')).toBe(true);
    expect(call('mcp__koala__read_tree')).toBe(true);
    expect(call('koala_propose_plan {}')).toBe(false);
    expect(call('Running rm -rf /')).toBe(false);
    expect(call('mcp__koala__read_tree && rm -rf ~', 'execute')).toBe(false);
    expect(call('mcp__koala__read_tree', 'edit')).toBe(false);

    const scriptPath = path.join(dir, 'script.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', turns: [{ steps: [
      { tool: { id: 'p1', title: 'koala_read_tree {"treeId":"t1"}' }, ask: true },
      { tool: { id: 'p2', title: 'Running rm stale.txt' }, ask: true },
    ] }] } satisfies AgentScript));
    const mcp = new LocalMcpServer();
    await mcp.start();
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] } }, mcp });
    try {
      let result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'go', tools: [{ name: 'read_tree', description: 'Read a tree.', inputSchema: { type: 'object' } }] } });
      while (result.state === 'running') result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
      expect(result).toMatchObject({ state: 'asks', ask: { tool: { title: 'Running rm stale.txt' } } });
    } finally {
      await sessions.closeAll();
      await mcp.close();
    }
  });
});

describe('the agent\'s model', () => {
  it('starts the session on the model picked, says which it ran on, and refuses one the agent does not offer', async () => {
    const scriptPath = path.join(dir, 'script.json');
    const models = { current: 'flash', available: [{ id: 'flash', name: 'Gemini 3.8 Flash' }, { id: 'pro', name: 'Gemini 3.8 Pro' }] };
    await writeFile(scriptPath, JSON.stringify({ name: 'scripted', version: '1', models, turns: [{ steps: [{ tellModel: true }] }] } satisfies AgentScript));
    sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: { command: process.execPath, args: ['--import', TSX, AGENT, scriptPath] } } });
    try {
      let result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'which?', model: 'pro' } });
      while (result.state === 'running') result = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'continue' } });
      expect(result.events).toContainEqual({ type: 'text', delta: 'on pro' });
      expect(result.model).toEqual({ id: 'pro', name: 'Gemini 3.8 Pro' });
      await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'close' } });

      const refused = await sessions.step({ key: 'k3', agent: 'scripted', op: { kind: 'open', brief: 'which?', model: 'ultra' } });
      expect(failure(refused)).toContain('has no model ultra (it has Gemini 3.8 Flash, Gemini 3.8 Pro)');
    } finally {
      await sessions.closeAll();
    }
  });
});

describe('where a command ran', () => {
  it('reads it from the call\'s input or from output the agent reports as JSON', () => {
    expect(workingDirOf({ input: { cwd: '/w' } })).toBe('/w');
    expect(workingDirOf({ output: '{"commandLine":"pwd","workingDir":"/home/x/skills","exitCode":0}' })).toBe('/home/x/skills');
    expect(workingDirOf({ output: 'plain text' })).toBeUndefined();
    expect(workingDirOf({ output: '{not json' })).toBeUndefined();
  });
});
