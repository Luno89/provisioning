import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { programReach } from './program-reach.js';

let home: string;
let bin: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'program-reach-')));
  bin = path.join(home, '.local', 'bin');
  await mkdir(bin, { recursive: true });
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const put = async (file: string, content: string): Promise<string> => {
  const at = path.join(home, file);
  await mkdir(path.dirname(at), { recursive: true });
  await writeFile(at, content);
  await chmod(at, 0o755);
  return at;
};

const reach = (command: string, args: string[] = []) => programReach(command, args, { home, searched: bin, hidden: [] });

describe('what a program needs to read to run', () => {
  it('is nothing more for a program of the system itself', () => {
    expect(reach('/usr/bin/env')).toEqual({ command: '/usr/bin/env', reads: [], links: [] });
    expect(reach('/bin/sh')).toEqual({ command: '/bin/sh', reads: [], links: [] });
  });

  it('is only its own file when it stands alone in the home, never the folder it is in', async () => {
    const goose = await put('.local/bin/goose', '\x7fELF');
    await put('.local/bin/other', 'x');
    expect(reach('goose')).toEqual({ command: goose, reads: [goose], links: [] });
  });

  it('is the whole folder Koala installed it into', async () => {
    const agy = await put('.local/share/koala/agents/antigravity-acp/agy_acp_server.par', '\x7fELF');
    await put('.local/share/koala/agents/goose/goose', '\x7fELF');
    expect(reach(agy).reads).toEqual([path.join(home, '.local/share/koala/agents/antigravity-acp')]);
  });

  it('is its package, the packages Node finds from there, its link on the PATH and the Node that runs it, for a program installed with npm', async () => {
    const script = await put('.nvm/v22/lib/node_modules/gemini/dist/index.js', '#!/usr/bin/env node\n');
    await put('.nvm/v22/lib/node_modules/gemini/package.json', '{}');
    const node = await put('.nvm/v22/bin/node', '\x7fELF');
    await symlink(script, path.join(bin, 'gemini'));
    await symlink(node, path.join(bin, 'node'));
    const found = reach('gemini');
    expect(found.command).toBe(path.join(bin, 'gemini'));
    expect(found.reads.sort()).toEqual([node, path.join(home, '.nvm/v22/lib/node_modules')].sort());
    expect(found.links).toEqual([{ at: path.join(bin, 'node'), to: node }, { at: path.join(bin, 'gemini'), to: script }]);
  });

  it('is the environment it was installed into and that environment\'s Python, for a program installed with uv', async () => {
    const python = await put('.local/share/uv/python/cpython-3.13/bin/python3.13', '\x7fELF');
    await put('.local/share/uv/tools/hands/pyvenv.cfg', `home = ${path.dirname(python)}\nversion_info = 3.13\n`);
    const venvPython = path.join(home, '.local/share/uv/tools/hands/bin/python');
    const hands = await put('.local/share/uv/tools/hands/bin/hands', `#!${venvPython}\n`);
    await symlink(python, venvPython);
    expect(reach(hands).reads.sort()).toEqual([path.join(home, '.local/share/uv/python/cpython-3.13'), path.join(home, '.local/share/uv/tools/hands')].sort());
  });

  it('includes the files its arguments name, as a path or as a file address', async () => {
    const script = await put('agents/mine/index.mjs', '');
    await put('agents/mine/package.json', '{}');
    const loader = await put('agents/loader.mjs', '');
    expect(reach('/usr/bin/env', ['--import', pathToFileURL(loader).href, script, path.join(home, 'not-there'), '--acp']).reads.sort()).toEqual([loader, path.join(home, 'agents/mine')].sort());
  });

  it('never becomes the whole home because a package.json lies in it', async () => {
    await put('package.json', '{}');
    const tool = await put('.local/bin/tool', 'x');
    expect(reach('tool').reads).toEqual([tool]);
  });

  it('never opens a hidden place because an argument names a file in it, or because the program\'s own folder holds one', async () => {
    const key = await put('.ssh/id_ed25519', 'PRIVATE');
    const tool = await put('tools/bin/tool', 'x');
    await put('tools/package.json', '{}');
    await put('tools/private/token', 'x');
    const hidden = [path.join(home, '.ssh'), path.join(home, 'tools/private')];
    const reached = programReach(tool, [key, pathToFileURL(key).href], { home, searched: bin, hidden });
    expect(reached.reads).toEqual([tool]);
    expect(reached.links).toEqual([]);
  });

  it('still opens the program itself when it is kept in a hidden place, and nothing beside it', async () => {
    const tool = await put('.agent/bin/tool', 'x');
    await put('.agent/package.json', '{}');
    await put('.agent/auth.json', '{}');
    expect(programReach(tool, [], { home, searched: bin, hidden: [path.join(home, '.agent')] }).reads).toEqual([tool]);
  });

  it('is unknown for a program that is not on the machine', () => {
    expect(reach('no-such-agent').command).toBeUndefined();
    expect(reach(path.join(home, 'gone')).command).toBeUndefined();
  });
});
