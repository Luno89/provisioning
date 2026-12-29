import { mkdir,mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AcpLaunch } from './acp-session.js';
import { KNOWN_AGENTS } from './agent-discovery.js';
import { agentEnv, signInFolderProblem, signInReach } from './agent-reach.js';

let home: string;
beforeEach(async () => { home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-reach-'))); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const at = (...names: string[]): string => path.join(home, ...names);
const made = async (...folders: string[]): Promise<void> => { for (const folder of folders) await mkdir(at(folder), { recursive: true }); };
const launch: AcpLaunch = { command: 'agent', args: [] };

describe('the sign-in folder an agent keeps on the machine', () => {
  it('is its own and no other agent\'s, for each agent Koala knows', async () => {
    await made('.claude', '.codex', '.gemini/antigravity', '.gemini/antigravity-acp', '.antigravity', '.config/goose', '.local/share/goose', '.ssh', '.config/koala');
    await writeFile(at('.claude.json'), '{}');
    const kept = Object.fromEntries(KNOWN_AGENTS.map(({ id }) => [id, signInReach(id, launch, { HOME: home }, home)]));
    expect(kept).toEqual({
      claude: { keeps: [at('.claude'), at('.claude.json')], hides: [] },
      codex: { keeps: [at('.codex')], hides: [] },
      gemini: { keeps: [at('.gemini')], hides: [at('.gemini/antigravity-acp'), at('.gemini/antigravity')] },
      antigravity: { keeps: [at('.gemini/antigravity-acp'), at('.gemini/antigravity'), at('.antigravity')], hides: [] },
      goose: { keeps: [at('.config/goose'), at('.local/share/goose')], hides: [] },
    });
  });

  it('is made for this person alone when the agent has never signed in here, so its first sign-in is kept', async () => {
    expect(signInReach('codex', launch, { HOME: home }, home).keeps).toEqual([at('.codex')]);
    expect((await stat(at('.codex'))).mode & 0o777).toBe(0o700);
    signInReach('claude', launch, { HOME: home }, home);
    expect(existsSync(at('.claude.json'))).toBe(false);
  });

  it('is where the person moved it to, when they set the agent\'s own setting for it', async () => {
    await made('work/claude', 'work/codex', 'cfg/goose');
    expect(signInReach('claude', launch, { CLAUDE_CONFIG_DIR: at('work/claude') }, home).keeps).toEqual([at('work/claude')]);
    expect(signInReach('codex', launch, { CODEX_HOME: at('work/codex') }, home).keeps).toEqual([at('work/codex')]);
    expect(signInReach('goose', launch, { XDG_CONFIG_HOME: at('cfg') }, home).keeps).toEqual([at('cfg/goose')]);
  });

  it('is the one the person named for an agent added by hand, and none when they named none', async () => {
    await made('.my-agent');
    expect(signInReach('mine', { ...launch, signInFolder: '~/.my-agent' }, {}, home).keeps).toEqual([at('.my-agent')]);
    expect(signInReach('mine', launch, {}, home)).toEqual({ keeps: [], hides: [] });
  });

  it('is refused when it would open more than the agent\'s own: the home, Koala\'s folders, keys, another agent\'s sign-in or the system', () => {
    expect(signInFolderProblem('mine', '~/.my-agent', {}, home)).toBeUndefined();
    for (const folder of ['~', '/', path.dirname(home), '~/.config', '~/.config/koala', '~/.local/share', '~/.ssh', '~/.kube/x', '~/.gnupg', '~/.docker', '~/.claude', '/etc/rancher', '/run', '/var/run/docker.sock', '/proc/1']) {
      expect(signInFolderProblem('mine', folder, {}, home), folder).toMatch(/cannot be the sign-in folder of mine/);
    }
    expect(() => signInReach('mine', { ...launch, signInFolder: '~/.ssh' }, {}, home)).toThrow('cannot be the sign-in folder of mine');
    expect(() => signInReach('claude', launch, { CLAUDE_CONFIG_DIR: home }, home)).toThrow('cannot be the sign-in folder of claude');
  });
});

describe('what an agent is told of the person\'s environment', () => {
  const PARENT = { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', CODEX_API_KEY: 'c', GEMINI_API_KEY: 'g', CLAUDE_CODE_OAUTH_TOKEN: 't', GOOSE_PROVIDER: 'openai', USER: 'ada', KOALA_ROOT_URL: 'https://root.test', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', XDG_RUNTIME_DIR: '/run/user/1000' };

  it('is its own keys and no other agent\'s, never Koala\'s settings or the way to the person\'s session bus', () => {
    expect(agentEnv('claude', launch, PARENT)).toEqual({ USER: 'ada', ANTHROPIC_API_KEY: 'a', CLAUDE_CODE_OAUTH_TOKEN: 't' });
    expect(agentEnv('codex', launch, PARENT)).toEqual({ USER: 'ada', OPENAI_API_KEY: 'o', CODEX_API_KEY: 'c' });
    expect(agentEnv('gemini', launch, PARENT)).toEqual({ USER: 'ada', GEMINI_API_KEY: 'g' });
    expect(agentEnv('goose', { ...launch, env: { GOOSE_MODEL: 'm' } }, PARENT)).toEqual({ USER: 'ada', GOOSE_PROVIDER: 'openai', GOOSE_MODEL: 'm', ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', GEMINI_API_KEY: 'g' });
  });

  it('is every agent\'s keys only for an agent added by hand that Koala does not know, since it cannot tell which it uses', () => {
    expect(agentEnv('mine', launch, PARENT)).toEqual({ USER: 'ada', ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', CODEX_API_KEY: 'c', GEMINI_API_KEY: 'g', CLAUDE_CODE_OAUTH_TOKEN: 't', GOOSE_PROVIDER: 'openai' });
  });
});
