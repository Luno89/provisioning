import { execFile, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { withScratch } from '@koala/engine-core/files';
import { openInBrowser } from './browser.js';
import { saveCliConfig } from './cli-config.js';
import { loopback } from './loopback.js';

const ran = (program: string, args: string[], home: string): Promise<{ code: number; stdout: string; stderr: string }> => new Promise((done) => {
  execFile(program, args, { env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, 'config') } }, (err, stdout, stderr) => done({ code: err ? Number(err.code) : 0, stdout, stderr }));
});

describe('the one file koala is', () => {
  it('runs by itself away from the repository: it asks root, answers, and ends with the right exit code', async () => {
    await withScratch('koala-program', async (dir) => {
      await promisify(execFile)(process.execPath, [resolve(import.meta.dirname, '../scripts/bundle-cli.mjs'), dir]);
      const koala = join(dir, 'koala.mjs');
      expect(existsSync(koala)).toBe(true);
      expect(await ran(koala, ['help'], dir)).toMatchObject({ code: 0, stderr: '', stdout: expect.stringContaining('koala login') as string });
      expect(await ran(koala, ['frobnicate'], dir)).toMatchObject({ code: 2, stdout: '', stderr: expect.stringContaining('there is no koala frobnicate') as string });
      expect(await ran(koala, ['whoami'], dir)).toEqual({ code: 1, stdout: '', stderr: 'you are not signed in; run koala login\n' });
      const root = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ machines: [] })); });
      await new Promise<void>((listening) => { root.listen(0, '127.0.0.1', listening); });
      try {
        const rootUrl = `http://127.0.0.1:${(root.address() as AddressInfo).port}`;
        await saveCliConfig(join(dir, 'config', 'koala'), { rootUrl, accessToken: 'at', refreshToken: 'rt', expiresAtMs: Date.now() + 3_600_000, person: { id: 'ada', email: 'ada@example.com' } });
        expect(await ran(koala, ['machines'], dir)).toEqual({ code: 0, stdout: `You have no machines yet; add one at ${rootUrl}\n`, stderr: '' });
      } finally {
        root.closeAllConnections();
        await new Promise((closed) => { root.close(closed); });
      }
    });
  });
});

describe('koala login stopped with Ctrl-C', () => {
  it('ends the program at once, saying nobody was signed in, though the browser is still open', async () => {
    await withScratch('koala-stopped', async (dir) => {
      await promisify(execFile)(process.execPath, [resolve(import.meta.dirname, '../scripts/bundle-cli.mjs'), dir]);
      writeFileSync(join(dir, 'xdg-open'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const root = createServer((_req, res) => {
        const issuer = `${rootUrl}/oidc`;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, response_types_supported: ['code'], id_token_signing_alg_values_supported: ['Ed25519'] }));
      });
      await new Promise<void>((listening) => { root.listen(0, '127.0.0.1', listening); });
      const rootUrl = `http://127.0.0.1:${(root.address() as AddressInfo).port}`;
      try {
        const koala = spawn(join(dir, 'koala.mjs'), ['login', '--root', rootUrl], { env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, XDG_CONFIG_HOME: join(dir, 'config') } });
        let stderr = '';
        koala.stderr.on('data', (text: Buffer) => { stderr += text.toString(); });
        koala.stdout.on('data', (text: Buffer) => { if (text.toString().includes('Ctrl-C')) koala.kill('SIGINT'); });
        const ended = await new Promise((done) => { koala.once('close', (code, signal) => done({ code, signal })); });
        expect({ ended, stderr }).toEqual({ ended: { code: 130, signal: null }, stderr: 'you stopped the sign-in, so this computer is not signed in\n' });
      } finally {
        root.closeAllConnections();
        await new Promise((closed) => { root.close(closed); });
      }
    });
  });
});

describe('the listener a sign-in comes back to', () => {
  it('goes on waiting when something else calls, and takes the one it is waiting for', async () => {
    const here = await loopback();
    try {
      const at = `http://127.0.0.1:${here.port}`;
      const back = here.cameBack('right');
      expect((await fetch(`${at}/favicon.ico`)).status).toBe(404);
      const wrong = await fetch(`${at}/signed-in?code=c&state=wrong`);
      expect([wrong.status, await wrong.text()]).toEqual([400, 'This is not the sign-in your terminal is waiting for. Open the address it shows.']);
      const browser = fetch(`${at}/signed-in?code=c&state=right`);
      const { url, answer } = await back;
      expect(url.searchParams.get('code')).toBe('c');
      await answer(200,'You are signed in.');
      expect(await (await browser).text()).toBe('You are signed in.');
    } finally {
      await here.close();
    }
  });
});

describe('opening the person\'s browser', () => {
  it('says so when nothing opened it, so the sign-in can go on another way', async () => {
    await expect(openInBrowser('https://root.test', ['koala-no-such-opener'])).rejects.toThrow('koala-no-such-opener is not installed');
    await expect(openInBrowser('https://root.test', ['false'])).rejects.toThrow('false ended with 1');
    await expect(openInBrowser('https://root.test', ['true'])).resolves.toBeUndefined();
  });
});
