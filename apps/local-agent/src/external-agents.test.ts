import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { ExternalAgentSessions, workspaceLine, type ExternalAgentSessionsOptions } from './external-agents.js';
import type { Reach } from './confinement.js';
import { IdleGate } from './idle-gate.js';
import { scriptedProgram } from './testing/scripted-agent.js';
import type { AgentScript } from './acp-script-agent.js';
import type { ExternalAgentStepArgs, ExternalAgentStepResult, MachineAgent } from '@koala/engine-core';

const failure = (step: ExternalAgentStepResult): string => (step.state === 'failed' ? step.error : `it did not fail: ${step.state}`);
const open = (sessions: ExternalAgentSessions, key: string) => sessions.step({ key, agent: 'antigravity', op: { kind: 'open', brief: 'go' } });

describe('external agents before the machine has found them', () => {
  it('holds a session until the machine has looked, then refuses only an agent it looked for and did not find', async () => {
    const sessions = new ExternalAgentSessions({ rootDir: '/home/person/koala' });
    let answered = false;
    const opening = open(sessions, 'k').finally(() => { answered = true; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).toBe(false);
    sessions.setLaunches({}, []);
    expect(failure(await opening)).toBe('this machine has no agent called antigravity');
  });

  it('ends a session waiting for the machine to find its agents with why, when finding them failed', async () => {
    const sessions = new ExternalAgentSessions({ rootDir: '/home/person/koala' });
    const opening = open(sessions, 'k');
    sessions.notFound('Koala did not answer which agents were added by hand');
    expect(failure(await opening)).toBe('this machine could not find its agents: Koala did not answer which agents were added by hand');
    expect(failure(await open(sessions, 'k2'))).toBe('this machine could not find its agents: Koala did not answer which agents were added by hand');
  });

  it('keeps the agents it found once it has looked, even when a later look fails', async () => {
    const sessions = new ExternalAgentSessions({ rootDir: '/home/person/koala', launches: {} });
    sessions.notFound('the look failed this time');
    expect(failure(await open(sessions, 'k'))).toBe('this machine has no agent called antigravity');
  });

  it('refuses at once an agent the machine checked and found cannot run, saying why', async () => {
    const sessions = new ExternalAgentSessions({ rootDir: '/home/person/koala' });
    sessions.setLaunches({}, [{ id: 'antigravity', title: 'Antigravity', state: 'needs-adapter', source: 'found', reason: 'its ACP adapter is not installed' }]);
    expect(failure(await open(sessions, 'k'))).toBe('Antigravity on this machine is not ready: its ACP adapter is not installed');
  });
});

const PROGRAM = 'scripted-acp';
const LAUNCH = { command: `/opt/agents/${PROGRAM}`, args: ['--acp'] };
const READY: MachineAgent = { id: 'scripted', title: 'Scripted', state: 'ready', source: 'by-hand', ...LAUNCH };

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'external-agents-unit-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const onMachine = (script: AgentScript, options: Partial<ExternalAgentSessionsOptions> = {}) => {
  const streams = recordingProcesses((run) => (run.command === LAUNCH.command ? { converses: scriptedProgram(script) } : undefined));
  const reaches: Reach[] = [];
  const gate = new IdleGate();
  const told: string[][] = [];
  const sessions = new ExternalAgentSessions({ rootDir: path.join(dir, 'root'), launches: { scripted: LAUNCH }, confined: (reach) => { reaches.push(reach); return streams; }, gate, onRunsChanged: (runIds) => told.push(runIds), ...options });
  const step = (key: string, op: ExternalAgentStepArgs['op'], workflowId?: string) => sessions.step({ key, agent: 'scripted', op }, () => undefined, workflowId);
  const untilSettled = async (key: string, first: ExternalAgentStepResult) => {
    const events = [...first.events];
    let result = first;
    while (result.state === 'running') {
      result = await step(key, { kind: 'continue' });
      events.push(...result.events);
    }
    return { ...result, events };
  };
  const stoppedWith = () => streams.recorded.map((recorded) => recorded.stoppedWith);
  return { sessions, gate, told, step, untilSettled, stoppedWith, reaches };
};

const said = (result: ExternalAgentStepResult): string => result.events.flatMap((event) => (event.type === 'text' ? [event.delta] : [])).join('');

describe('what a coding agent is told of the machine', () => {
  it('is its folder, that it may read the rest of the home but not write there, and what to do with a secret it comes across', () => {
    expect(workspaceLine('/home/ada/koala/shop')).toBe('Your folder is /home/ada/koala/shop. Run every command from it (cd into it first) and keep every file you write inside it; nothing outside it is yours to change. You can read the rest of the person\'s home, except the places Koala knows keep secrets and the folders the person hid. A secret kept anywhere else can be read: do not look for one, and never print or send one you come across.');
  });
});

describe('the folder a session works in', () => {
  it('is all of the machine\'s work the agent is let reach, beside its own sign-in folder', async () => {
    const { sessions, reaches } = onMachine({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'ok' }] }] });
    sessions.setLaunches({ codex: LAUNCH }, []);
    expect(await sessions.step({ key: 'k', agent: 'codex', op: { kind: 'open', brief: 'go', path: 'koala-trees/shop' } })).toMatchObject({ state: 'ended' });
    expect(reaches).toEqual([{ workspace: path.join(dir, 'root', 'koala-trees', 'shop'), keeps: [path.join(os.homedir(), '.codex')], hides: [] }]);
    await sessions.closeAll();
  });

  it('is refused when it is a link that leads out of the machine\'s folder, starting nothing', async () => {
    const { step, reaches } = onMachine({ name: 'scripted', version: '1', turns: [] });
    await mkdir(path.join(dir, 'root'));
    await mkdir(path.join(dir, 'elsewhere'));
    await symlink(path.join(dir, 'elsewhere'), path.join(dir, 'root', 'shop'));
    expect(failure(await step('k', { kind: 'open', brief: 'go', path: 'shop' }))).toBe('shop is outside this machine\'s folder');
    expect(failure(await step('k', { kind: 'open', brief: 'go', path: 'shop/inner' }))).toBe('shop/inner is outside this machine\'s folder');
    expect(await readdir(path.join(dir, 'elsewhere'))).toEqual([]);
    expect(reaches).toEqual([]);
  });
});

const ASKS_TO_PUSH: AgentScript = { name: 'scripted', version: '1', turns: [{ steps: [{ tool: { id: 'push', title: 'git push', kind: 'execute', input: { command: 'git push' } }, ask: true, output: 'pushed' }, { say: 'Pushed.' }] }] };

describe('a session of an agent on the machine', () => {
  it('runs the turn, says who answered it, and lets go of the machine once closed', async () => {
    const { gate, told, step, untilSettled } = onMachine({ name: 'scripted', version: '2', turns: [{ steps: [{ say: 'Wrote it.' }] }] });
    const ended = await untilSettled('run-1:node:1', await step('run-1:node:1', { kind: 'open', brief: 'Write notes', path: 'shop' }));
    expect(ended).toMatchObject({ state: 'ended', stopReason: 'end_turn', identity: { name: 'scripted', version: '2' }, sessionId: 'scripted-1' });
    expect(said(ended)).toBe('Wrote it.');
    expect(gate.busyWith()).toEqual(['a session of scripted']);
    expect(await step('run-1:node:1', { kind: 'close' })).toMatchObject({ state: 'closed' });
    expect(gate.idle).toBe(true);
    expect(told).toEqual([['run-1'], []]);
  });

  it('hands back what happened so far when a segment ends before the turn does, beating meanwhile, and stops the turn when cancelled', async () => {
    const { sessions } = onMachine({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'starting' }, { wait: 600_000 }, { say: 'never' }] }] }, { segmentMs: 20 });
    let beats = 0;
    const first = await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'open', brief: 'go' } }, () => { beats += 1; });
    expect(first).toMatchObject({ state: 'running', events: [{ type: 'text', delta: 'starting' }] });
    expect(beats).toBeGreaterThanOrEqual(1);
    expect(await sessions.step({ key: 'k', agent: 'scripted', op: { kind: 'cancel' } })).toMatchObject({ state: 'ended', stopReason: 'cancelled' });
    await sessions.closeAll();
  });

  it('pauses on a call the person must allow, answers on its own one of the run\'s served tools, and carries on with the person\'s answer', async () => {
    const { step, untilSettled } = onMachine({ name: 'scripted', version: '1', turns: [{ steps: [
      { tool: { id: 'read', title: 'koala_read_tree {"treeId":"t1"}' }, ask: true },
      { tool: { id: 'rm', title: 'Running rm stale.txt' }, ask: true },
      { say: 'Done.' },
    ] }] });
    const tools = [{ name: 'read_tree', description: 'Read a tree.', inputSchema: { type: 'object' } }];
    const asks = await untilSettled('k', await step('k', { kind: 'open', brief: 'tidy', tools }));
    expect(asks).toMatchObject({ state: 'asks', ask: { tool: { callId: 'rm', title: 'Running rm stale.txt' }, options: [{ optionId: 'allow' }, { optionId: 'always' }, { optionId: 'reject' }] } });
    const after = await untilSettled('k', await step('k', { kind: 'answer', optionId: 'reject' }));
    expect(after).toMatchObject({ state: 'ended', stopReason: 'end_turn' });
    const declined = after.events.flatMap((event) => (event.type === 'tool' && event.tool.callId === 'rm' && event.tool.status === 'failed' ? [event.tool.output] : []));
    expect(declined).toEqual(['the person declined']);
    expect(said(after)).toBe('Done.');
  });

  it('flags a command the agent ran outside its folder, once', async () => {
    const { step, untilSettled } = onMachine({ name: 'scripted', version: '1', turns: [{ steps: [
      { tool: { id: 'pwd', title: 'pwd', kind: 'execute', input: { workingDir: '/home/someone/.gemini' } }, output: '/home/someone/.gemini' },
      { tool: { id: 'ls', title: 'ls', kind: 'execute', input: { cwd: path.join(dir, 'root', 'shop', 'addons') } } },
    ] }] });
    const ended = await untilSettled('k', await step('k', { kind: 'open', brief: 'look around', path: 'shop' }));
    expect(ended.events.filter((event) => event.type === 'stray')).toEqual([
      { type: 'stray', callId: 'pwd', title: 'pwd', workingDir: '/home/someone/.gemini', folder: path.join(dir, 'root', 'shop') },
    ]);
  });

  it('fails the turn saying the agent exited, when it dies during the turn', async () => {
    const { step, untilSettled } = onMachine({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'working' }, { exit: 2 }] }] });
    const died = await untilSettled('k', await step('k', { kind: 'open', brief: 'go' }));
    expect(failure(died)).toBe(`${LAUNCH.command} exited (2) during the turn`);
    expect(said(died)).toBe('working');
  });

  it('fails the opening with why, and lets go of the machine, when the agent is not there, has no such model or no such mode', async () => {
    const modes = { current: 'default', available: [{ id: 'default', name: 'Default' }, { id: 'auto_edit', name: 'Auto Edit' }] };
    const models = { current: 'flash', available: [{ id: 'flash', name: 'Flash' }, { id: 'pro', name: 'Pro' }] };
    const { gate, step, sessions } = onMachine({ name: 'scripted', version: '1', modes, models, turns: [] });
    expect(failure(await step('a', { kind: 'open', brief: 'go', model: 'ultra' }))).toBe(`${LAUNCH.command} has no model ultra (it has Flash, Pro)`);
    expect(failure(await step('b', { kind: 'open', brief: 'go', mode: 'yolo' }))).toBe('scripted has no yolo mode (it has default, auto_edit)');
    sessions.setLaunches({ scripted: { command: '/opt/agents/gone', args: [] } }, []);
    expect(failure(await step('c', { kind: 'open', brief: 'go' }))).toBe('could not start /opt/agents/gone: spawn /opt/agents/gone ENOENT');
    expect(sessions.openKeys()).toEqual([]);
    expect(gate.idle).toBe(true);
  });
});

describe('ending the sessions on the machine', () => {
  it('closes every session of a run that ended and says which runs still hold sessions', async () => {
    const { sessions, told, step } = onMachine(ASKS_TO_PUSH);
    await step('run-a:external:1', { kind: 'open', brief: 'push' });
    await step('run-a:external:2', { kind: 'open', brief: 'push' });
    await step('run-b:external:1', { kind: 'open', brief: 'push' });
    expect(sessions.openRuns()).toEqual(['run-a', 'run-b']);
    expect(await sessions.closeRun('run-a')).toBe(2);
    expect(sessions.openKeys()).toEqual(['run-b:external:1']);
    expect(await sessions.closeRun('run-gone')).toBe(0);
    expect(told.at(-1)).toEqual(['run-b']);
    expect(failure(await step('run-a:external:1', { kind: 'continue' }))).toBe('that session is no longer open on this machine');
  });

  it('kills at once the programs of the workflows stopped, names them, and leaves another workflow\'s session open until all are closed', async () => {
    const { sessions, gate, told, step, stoppedWith } = onMachine(ASKS_TO_PUSH);
    expect(await step('run-a:node:1', { kind: 'open', brief: 'push' }, 'workflow-a')).toMatchObject({ state: 'asks' });
    expect(await step('run-b:node:1', { kind: 'open', brief: 'push' }, 'workflow-b')).toMatchObject({ state: 'asks' });
    expect(await sessions.stopWorkflows(['workflow-a'])).toEqual([PROGRAM]);
    expect(stoppedWith()).toEqual(['SIGKILL', undefined]);
    expect(sessions.openKeys()).toEqual(['run-b:node:1']);
    expect(await sessions.stopWorkflows(['workflow-a'])).toEqual([]);
    await sessions.closeAll();
    expect(stoppedWith()).toEqual(['SIGKILL', 'SIGTERM']);
    expect(sessions.openRuns()).toEqual([]);
    expect(told.at(-1)).toEqual([]);
    expect(gate.idle).toBe(true);
  });
});

describe('a session that reaches the machine while its agent is being checked', () => {
  const CHECKING: MachineAgent = { ...READY, state: 'checking' };
  const waiting = async (script: AgentScript) => {
    const machine = onMachine(script, { launches: {} });
    machine.sessions.setLaunches({}, [CHECKING]);
    expect(await machine.step('run-1:node:1', { kind: 'open', brief: 'go' }, 'workflow-1')).toEqual({ state: 'running', events: [] });
    expect(machine.sessions.openRuns()).toEqual(['run-1']);
    expect(machine.gate.busyWith()).toEqual(['a session of scripted']);
    return machine;
  };

  it('keeps waiting while the check runs, and runs the turn once the check finds the agent ready', async () => {
    const { sessions, step, untilSettled } = await waiting({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'checked' }] }] });
    expect(await step('run-1:node:1', { kind: 'continue', within: 1 })).toEqual({ state: 'running', events: [] });
    sessions.setLaunches({ scripted: LAUNCH }, [READY]);
    const ended = await untilSettled('run-1:node:1', await step('run-1:node:1', { kind: 'continue' }));
    expect(ended).toMatchObject({ state: 'ended', stopReason: 'end_turn' });
    expect(said(ended)).toBe('checked');
  });

  it('runs the turn when the check opened a session, though the agent offers ways to sign in and none was chosen', async () => {
    const { sessions, step, untilSettled } = await waiting({ name: 'scripted', version: '1', turns: [{ steps: [{ say: 'signed in already' }] }] });
    sessions.setLaunches({ scripted: LAUNCH }, [{ ...READY, signIn: [{ id: 'chat-gpt', name: 'ChatGPT' }] }]);
    const ended = await untilSettled('run-1:node:1', await step('run-1:node:1', { kind: 'continue' }));
    expect(ended).toMatchObject({ state: 'ended', stopReason: 'end_turn' });
    expect(said(ended)).toBe('signed in already');
  });

  it('ends asking the person to choose how the agent signs in when the check opened no session', async () => {
    const { sessions, step } = await waiting({ name: 'scripted', version: '1', turns: [] });
    sessions.setLaunches({ scripted: LAUNCH }, [{ ...READY, signIn: [{ id: 'chat-gpt', name: 'ChatGPT' }], noSession: 'Authentication required' }]);
    expect(failure(await step('run-1:node:1', { kind: 'continue' }))).toBe('choose how Scripted signs in on this machine, on My Machines');
  });

  it('ends with the reason when the check finds the agent cannot run', async () => {
    const { sessions, gate, step } = await waiting({ name: 'scripted', version: '1', turns: [] });
    sessions.setLaunches({}, [{ ...CHECKING, state: 'not-answering', reason: 'it exited before it answered' }]);
    expect(failure(await step('run-1:node:1', { kind: 'continue' }))).toBe('Scripted on this machine is not ready: it exited before it answered');
    expect(sessions.openRuns()).toEqual([]);
    expect(gate.idle).toBe(true);
  });

  it('stops waiting when the run is cancelled, when its run ends, and when its workflow is stopped', async () => {
    const script: AgentScript = { name: 'scripted', version: '1', turns: [] };
    const cancelled = await waiting(script);
    expect(await cancelled.step('run-1:node:1', { kind: 'cancel' })).toEqual({ state: 'failed', error: 'the run was stopped while scripted waited for its check to end', events: [] });
    expect(cancelled.gate.idle).toBe(true);
    const ended = await waiting(script);
    expect(await ended.sessions.closeRun('run-1')).toBe(1);
    expect(ended.gate.idle).toBe(true);
    const stopped = await waiting(script);
    expect(await stopped.sessions.stopWorkflows(['workflow-1'])).toEqual([PROGRAM]);
    expect(stopped.sessions.openKeys()).toEqual([]);
    expect(stopped.gate.idle).toBe(true);
  });
});

describe('an agent the person signs in to on the machine', () => {
  const LINK = 'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A41234%2F';
  const signingIn = () => {
    const signedIn = path.join(dir, 'signed-in');
    const machine = onMachine(
      { name: 'agy', version: '1.5.0', signIn: { methods: [{ id: 'oauth-personal', name: 'Log in with Google' }], link: LINK, waitFor: signedIn }, turns: [{ steps: [{ say: 'signed in' }] }] },
      { launches: { scripted: { ...LAUNCH, signIn: 'oauth-personal' } } },
    );
    return { ...machine, signIn: () => writeFile(signedIn, 'yes') };
  };

  it('hands the run the link to open while the agent waits for the person, and starts the turn once they signed in', async () => {
    const { sessions, gate, step, untilSettled, signIn } = signingIn();
    expect(await step('run-1:node:1', { kind: 'open', brief: 'go' })).toEqual({ state: 'running', events: [{ type: 'sign-in', url: LINK }] });
    expect(sessions.openRuns()).toEqual(['run-1']);
    expect(gate.busyWith()).toEqual(['a session of scripted']);
    expect(await step('run-1:node:1', { kind: 'continue', within: 1 })).toEqual({ state: 'running', events: [] });
    await signIn();
    const ended = await untilSettled('run-1:node:1', await step('run-1:node:1', { kind: 'continue' }));
    expect(ended).toMatchObject({ state: 'ended', stopReason: 'end_turn', identity: { name: 'agy', version: '1.5.0' } });
    expect(said(ended)).toBe('signed in');
  });

  it('stops the agent waiting for the person when the run is cancelled, saying what it waited for', async () => {
    const { gate, step, stoppedWith, signIn } = signingIn();
    await step('run-1:node:1', { kind: 'open', brief: 'go' });
    expect(await step('run-1:node:1', { kind: 'cancel' })).toEqual({ state: 'failed', error: 'the run was stopped while scripted waited for the person to sign it in', events: [] });
    expect(stoppedWith()).toEqual(['SIGKILL']);
    expect(gate.idle).toBe(true);
    await signIn();
  });
});
