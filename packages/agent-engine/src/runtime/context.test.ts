import { describe, it, expect } from 'vitest';
import {
  describeOnMachine,
  describeOwnOnMachine,
  describeAsks,
  describeAvailable,
  describeEnvironment,
  describeWithheld,
  joinSections,
  resolveToolSet,
  type ContextRequest,
  type ResolvedEnvironment,
} from './context.js';
import type { AgentDefinition } from '../agent/agent.js';
import type { EnvironmentCapabilities, ToolContract } from '@koala/engine-core';
import type { RunWorkspace } from '../environment/workspace.js';

const FULL: EnvironmentCapabilities = {
  terminal: true, filesystem: true, egress: true, git: true, languages: ['node'],
};

const NOTHING: EnvironmentCapabilities = {
  terminal: false, filesystem: false, egress: false, git: false, languages: [],
};

const agent = (over: Partial<AgentDefinition> = {}): AgentDefinition => ({
  slug: 'fixer',
  name: 'Fixer',
  description: 'Fixes things in a workspace.',
  version: '1',
  guidance: 'Hand it a broken thing.',
  returns: 'What it changed.',
  failures: [],
  procedure: 'do-one-task',
  environment: { terminal: true, filesystem: true, workspace: true },
  prompt: 'You fix things.',
  tools: ['run_command', 'read_file'],
  ...over,
});

const catalogue: ToolContract[] = [
  { name: 'run_command', description: 'Run a shell command', binding: 'environment', requires: { terminal: true } },
  { name: 'read_file', description: 'Read a file', binding: 'environment', requires: { filesystem: true } },
  { name: 'search_web', description: 'Search the web', binding: 'network' },
  { name: 'request_egress', description: 'Ask for a host to be unblocked', binding: 'platform' },
  { name: 'request_secret', description: 'Ask for a credential', binding: 'platform' },
  { name: 'propose_work', description: 'Propose a unit of work', binding: 'platform' },
  {
    name: 'run_migrations',
    description: 'Apply database migrations',
    binding: 'environment',
    requires: { terminal: true },
    usageGuidance: 'Always dry-run first.',
  },
];

const workspace = (over: Partial<RunWorkspace> = {}): RunWorkspace => ({

  runId: 'run-abc',
  ownerId: 'user-1',
  agent: 'executor',
  image: 'registry.access.redhat.com/ubi9/nodejs-22',
  provides: ['bash', 'git', 'node', 'npm', 'python3'],
  egressMode: 'declared',
  lifetimeMs: 30 * 60_000,
  cpu: '2',
  memory: '2Gi',
  egress: [{ namespace: 'koala-registry', ports: [4873] }],
  env: [{ name: 'NPM_CONFIG_REGISTRY', value: 'http://verdaccio.koala-registry.svc.cluster.local:4873' }],
  ...over,
});

const sandbox = (over: Partial<RunWorkspace> = {}): ResolvedEnvironment => ({
  kind: 'sandbox',
  workspace: workspace(over),
});

const compose = (over: Partial<ContextRequest> = {}) => {
  const request: ContextRequest = { agent: agent(), environment: sandbox(), capabilities: FULL, catalogue, ...over };
  const { tools, withheld } = resolveToolSet(request);

  return {
    tools,
    withheld,
    text: joinSections([
      describeEnvironment(request.environment, request.callable),
      describeAvailable(tools),
      describeWithheld(withheld),
      describeAsks(request.environment, tools),
    ]),
  };
};

describe('the environment the model is told about', () => {
  it('describes the real image, not a generic sandbox', () => {
    const { text } = compose();

    expect(text).toContain('ubi9/nodejs-22');
    expect(text).toContain('node');
  });

  it('names what is NOT installed, so the model does not plan around it', () => {
    const { text } = compose();

    expect(text).toMatch(/NOT installed:.*go/);
  });

  it('says what the network actually allows, from the same rules the pod is built with', () => {
    const { text } = compose({
      environment: sandbox({ egress: [], env: [] }),
    });

    expect(text).toContain('NO outbound network');
  });

  it('tells an agent that only delegates where that work will run, without handing it a shell', () => {
    const { text } = compose({
      agent: agent({ tools: [], agents: ['hands'] }),
      environment: { kind: 'none', egress: false, bases: ['node', 'python'] },
      capabilities: NOTHING,
      callable: [{ ...agent({ slug: 'hands' }), interface: { workspace: true } }],
    });

    expect(text).toContain('WHERE THE WORK YOU PROPOSE WILL RUN');
    expect(text).not.toContain('You run shell commands');
  });

  it('says nothing about containers to an agent that delegates to nobody', () => {
    const { text } = compose({
      agent: agent({ tools: [] }),
      environment: { kind: 'none', egress: false, bases: ['node', 'python'] },
      capabilities: NOTHING,
    });

    expect(text).not.toContain('WHERE THE WORK YOU PROPOSE WILL RUN');
  });

  it('does not pretend a run with no machine has one', () => {
    const { text } = compose({
      environment: { kind: 'none', egress: false },
      capabilities: NOTHING,
    });

    expect(text).toContain('You have no machine this turn');
    expect(text).toContain('cannot run commands');
  });

  it('is honest that your own machine is not a sandbox and is not contained', () => {
    const { text } = compose({
      environment: { kind: 'machine', deviceName: 'Tallgeese', root: '~/code/thing', egressMode: 'auto' },
    });

    expect(text).toContain('Tallgeese');
    expect(text).toContain('not a sandbox');
    expect(text).toContain('~/code/thing');
    expect(text).toMatch(/approval before it runs/);
  });

  it('says what a command on the person\'s machine can reach, so none is spent on what is not there', () => {
    const { text } = compose({
      environment: { kind: 'machine', deviceName: 'Tallgeese', root: '~/code/thing', egressMode: 'auto' },
    });

    const said = text.replace(/\s+/g, ' ');
    expect(said).toContain('- Your file tools work only inside ~/code/thing. Paths outside it are refused.');
    expect(said).toContain('- Commands run inside bubblewrap: they write in that folder and in the build caches that are already there, and can read the rest of this person\'s home. There is no Docker, no cluster, and sudo does not work.');
    expect(said).toContain('- What a command writes anywhere else, /tmp included, is refused or gone when it ends.');
  });

  it('says that a secret nobody listed can be read, and what to do about it', () => {
    const { text } = compose({
      environment: { kind: 'machine', deviceName: 'Tallgeese', root: '~/code/thing', egressMode: 'auto' },
    });

    expect(text.replace(/\s+/g, ' ')).toContain('- Koala hides the places it knows keep keys, tokens, passwords, browser profiles and shell history, and any folder the person hid. A secret kept anywhere else can be read: do not look for one, and never print or send one you come across.');
  });
});

describe('the tools the model is told about', () => {
  it('lists what it can actually call, with any guidance the catalogue carries', () => {
    const { text, tools } = compose({ agent: agent({ tools: ['run_migrations'] }) });

    expect(tools.map((tool) => tool.name)).toEqual(['run_migrations']);
    expect(text).toContain('- run_migrations: Apply database migrations\n  Always dry-run first.');
  });

  it('names a granted tool it cannot use here, and why', () => {
    const { text } = compose({
      agent: agent({ tools: ['run_command', 'propose_work'] }),
      environment: { kind: 'none', egress: false },
      capabilities: NOTHING,
    });

    expect(text).toContain('NOT AVAILABLE TO YOU THIS TURN');
    expect(text).toMatch(/run_command: .*command/);
    expect(text).toContain('Do not call these');
  });

  it('keeps a web tool even in a sandbox with no egress, since the server performs it', () => {
    const { tools } = compose({
      agent: agent({ tools: ['search_web'] }),
      capabilities: { ...FULL, egress: false },
    });

    expect(tools.map((tool) => tool.name)).toEqual(['search_web']);
  });

  it('says nothing about withheld tools when none are withheld', () => {
    const { text } = compose();
    expect(text).not.toContain('NOT AVAILABLE TO YOU THIS TURN');
  });

  it('offers a delegate agent as a tool the model can call', () => {
    const lookup = agent({ slug: 'lookup', name: 'Lookup', guidance: 'Ask it to find something out.', tools: ['search_web'], environment: {} });
    const { text, tools } = compose({
      agent: agent({ tools: [], agents: ['lookup'] }),
      callable: [lookup],
    });

    expect(tools.map((tool) => tool.name)).toContain('lookup');
    expect(text).toContain('lookup:');
  });
});

describe('what the model is expected to ask for', () => {
  it('tells it how to get a blocked host unblocked, when it can ask', () => {
    const { text } = compose({ agent: agent({ tools: ['run_command', 'request_egress'] }) });

    expect(text).toContain('WHEN YOU CANNOT PROCEED');
    expect(text).toContain('request_egress');
    expect(text).toContain('Do not work around a blocked host');
  });

  it('stays silent about asking when the agent has no way to ask', () => {
    const { text } = compose();
    expect(text).not.toContain('request_egress');
  });

  it('tells it to ask for credentials instead of guessing them', () => {
    const { text } = compose({ agent: agent({ tools: ['request_secret'] }) });

    expect(text).toMatch(/Never guess one/);
  });

  it('tells it to propose bigger work rather than doing it uninvited', () => {
    const { text } = compose({ agent: agent({ tools: ['propose_work'] }) });

    expect(text).toMatch(/rather than doing it uninvited/);
  });

  it('says a declared allowlist is final, so it stops retrying a blocked host', () => {
    const { text } = compose();
    expect(text).toMatch(/no retry changes that/);
  });

  it('says plainly when egress is open instead of implying a restriction', () => {
    const { text } = compose({ environment: sandbox({ egressMode: 'auto' }) });

    expect(text).toContain('Outbound network is open');
    expect(text).not.toMatch(/no retry changes that/);
  });
});

describe('a tool whose results come from outside', () => {
  it('is described as not reproducible, and a closed tool is not', () => {
    const text = describeAvailable([
      { name: 'search_web', description: 'Search the web', binding: 'network', openWorld: true },
      { name: 'read_file', description: 'Read a file', binding: 'environment', openWorld: false },
    ]);
    const [search, read] = text.split('\n- ').slice(1);
    expect(search).toContain('can differ from one call to the next');
    expect(read).not.toContain('can differ');
  });
});

describe('the tools an MCP server serves', () => {
  it('are listed together under the server, once, with what it says about itself and the person\'s notes', () => {
    const servedBy = { server: 'playwright', where: 'workspace' as const, summary: 'A headless browser.', instructions: 'Snapshot before you click.', notes: 'Odoo is at http://localhost:8069.', dependsOn: 'the kept Odoo' };
    const text = describeAvailable([
      { name: 'read_file', description: 'Read a file', binding: 'environment' },
      { name: 'playwright__browser_snapshot', description: 'Capture the page', binding: 'environment', servedBy, usageGuidance: 'Prefer this to screenshots.' },
      { name: 'playwright__browser_click', description: 'Click', binding: 'environment', servedBy },
      { name: 'docs__search', description: 'Search', binding: 'network', servedBy: { server: 'docs', where: 'hosted' } },
    ]);
    expect(text).toBe([
      'TOOLS YOU CAN USE RIGHT NOW',
      '',
      '- read_file: Read a file',
      '- From playwright, an MCP server that runs in your workspace: A headless browser.',
      '  What the server says about itself: Snapshot before you click.',
      "  The person's notes: Odoo is at http://localhost:8069.",
      '  It depends on: the kept Odoo',
      '  - playwright__browser_snapshot: Capture the page',
      '    Prefer this to screenshots.',
      '  - playwright__browser_click: Click',
      '- From docs, an MCP server this platform reaches for you',
      '  - docs__search: Search',
    ].join('\n'));
  });

  it('carry what was learned from earlier runs, about the server and about each tool, under what the person wrote', () => {
    const servedBy = { server: 'playwright', where: 'workspace' as const, notes: 'Odoo is on 8069.', learned: ['Wait for the page to settle before a snapshot.'] };
    const text = describeAvailable([
      { name: 'start_task', description: 'Claim a task', binding: 'platform', usageGuidance: 'Call it before working.', learned: ['It claims the task; task_status first is not needed.'] },
      { name: 'playwright__browser_click', description: 'Click', binding: 'environment', servedBy, learned: ['Click by ref, not by text.'] },
    ]);
    expect(text).toBe([
      'TOOLS YOU CAN USE RIGHT NOW',
      '',
      '- start_task: Claim a task',
      '  Call it before working.',
      '  Learned from earlier runs: It claims the task; task_status first is not needed.',
      '- From playwright, an MCP server that runs in your workspace',
      "  The person's notes: Odoo is on 8069.",
      '  Learned from earlier runs: Wait for the page to settle before a snapshot.',
      '  - playwright__browser_click: Click',
      '    Learned from earlier runs: Click by ref, not by text.',
    ].join('\n'));
  });
});

describe('what an agent on the person\'s machine is told about how it works', () => {
  const workspace = { runId: 'tree-t1', ownerId: 'o', agent: 'executor', image: 'koala/odoo-20', provides: [], lifetimeMs: 1, cpu: '1', memory: '1Gi', egress: [], env: [], egressMode: 'declared', repository: 'the project\'s repository' } as unknown as RunWorkspace;

  it('tells an agent working a story that its folder is a checkout of the story\'s, and where the project runs', () => {
    const told = describeOnMachine({ kind: 'sandbox', workspace, worktree: 'trees/l1' });
    expect(told).toContain('a checkout of the folder trees/l1 of the project\'s repository');
    expect(told).toContain('Run them with run_in_workspace');
    expect(told).toContain('everything in your folder goes back into the workspace, committed or not');
    expect(told).toContain('a command it describes is one you run with run_in_workspace');
  });

  it('tells an agent working the whole repository, such as a planner, the same of the repository', () => {
    expect(describeOnMachine({ kind: 'sandbox', workspace })).toContain('is a checkout of the project\'s repository, from its workspace in Koala');
  });

  it('tells an agent in a conversation\'s workspace that its folder is a checkout of the conversation\'s documents', () => {
    expect(describeOnMachine({ kind: 'sandbox', workspace: { ...workspace, runId: 'conversation-c1', repository: 'this conversation\'s documents' } })).toContain('is a checkout of this conversation\'s documents, from its workspace in Koala');
  });

  it('tells an agent whose sandbox keeps no repository that its folder is its own and only Koala\'s tools reach the sandbox', () => {
    const { repository: _kept, ...own } = workspace;
    const told = describeOnMachine({ kind: 'sandbox', workspace: { ...own, runId: 'run-1' } });
    expect(told).toContain('The folder you were told to work in is your own, on this machine. Nothing in it reaches Koala');
    expect(told).toContain('You cannot run commands in it');
    expect(told).not.toContain('run_in_workspace');
    expect(told).not.toContain('checkout');
  });

  it('tells an agent in a folder of the machine\'s own that it is the project\'s, with no workspace to reach', () => {
    const told = describeOnMachine({ kind: 'machine', deviceName: 'desk', root: '/home/me/koala', egressMode: 'auto' });
    expect(told).toContain('the project\'s own folder on this machine');
    expect(told).not.toContain('run_in_workspace');
    expect(describeOnMachine({ kind: 'none', egress: false })).toBe('');
  });

  it('names the tools a model would be given that the agent has for itself', () => {
    const own = [{ name: 'run_command' }, { name: 'read_file' }] as ToolContract[];
    expect(describeOwnOnMachine(own, true)).toContain('Koala would give a model these tools: run_command, read_file. You have your own for the same work, so use yours, in your folder. To run something in the workspace, use run_in_workspace.');
    expect(describeOwnOnMachine(own, false)).not.toContain('run_in_workspace');
    expect(describeOwnOnMachine([], true)).toBe('');
  });
});
