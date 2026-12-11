import { describe, expect, it } from 'vitest';
import { POLLING_PLUGIN, PROBER_HOME } from '../../eslint.bug-backed.mjs';
import { messagesOf } from './linter.js';

const lint = (code: string, filename = 'src/sample.ts'): string[] => messagesOf(code, { polling: POLLING_PLUGIN }, { 'polling/no-polling': 'error' }, filename);

describe('polling', () => {
  it.each([
    ['setTimeout in a while loop', 'async function f() { while (!done()) { await new Promise((r) => setTimeout(r, 100)); } }'],
    ['setTimeout in a for loop', 'async function f() { for (let i = 0; i < 9; i++) { await new Promise((r) => setTimeout(r, 100)); } }'],
    ['a sleep in a loop', 'async function f() { while (!done()) { await sleep(100); } }'],
    ['a delay in a loop', 'async function f() { do { await delay(100); } while (!done()); }'],
    ['a member sleep in a loop', 'async function f() { for (const x of xs) { await timers.sleep(100); } }'],
    ['setInterval', 'setInterval(() => check(), 500);'],
    ['a member setInterval', 'globalThis.setInterval(() => check(), 500);'],
    ['for(;;)', 'async function f() { for (;;) { if (await ok()) return; } }'],
    ['while(true)', 'async function f() { while (true) { if (await ok()) return; } }'],
    ['do while(true)', 'async function f() { do { if (await ok()) return; } while (true); }'],
    ['waitUntil import', "import { waitUntil } from '@koala/provision/wait-until';"],
    ['waitUntil renamed import', "import { waitUntil as wait } from '../wait-until.js';"],
    ['untilPolling import', "import { untilPolling } from '@koala/engine-core/testing/temporal';"],
    ['three-roles until', "import { until } from '../platform/testing/three-roles.js';"],
    ['wiring-world until', "import { until } from '../testing/wiring-world.js';"],
    ['wiring-world untilWhile', "import { untilWhile } from './wiring-world.js';"],
    ['tests/lib/until', "import { until } from '../lib/until.js';"],
    ['tests/lib/until namespace', "import * as u from './lib/until.js';"],
    ['a re-export of waitUntil', "export { waitUntil } from './wait-until.js';"],
    ['a dynamic import of waitUntil', "const m = await import('./wait-until.js');"],
    ['kubectl wait with timeout in a string', "run('kubectl wait --for=condition=Ready pod/x --timeout=60s');"],
    ['kubectl wait with timeout in a template', 'run(`kubectl wait --for=condition=Ready pod/${name} --timeout=60s`);'],
    ['kubectl wait with timeout in args', "spawn('kubectl', ['wait', '--for=condition=Ready', 'pod/x', '--timeout=60s']);"],
    ['helm --wait in a string', "run('helm upgrade --install koala ./chart --wait');"],
    ['helm --wait in args', "spawn('helm', ['upgrade', '--install', 'koala', './chart', '--wait']);"],
    ['helm --wait=true in args', "spawn('helm', ['upgrade', '--wait=true']);"],
  ])('refuses %s, naming the rule and until(event)', (_name, code) => {
    const messages = lint(code);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('until(event)');
  });

  it.each([
    ['an event wait through until', "import { until } from '@koala/engine-core/until';\nawait until('the pod is ready', informers.pods, (pods) => (ready(pods) ? { done: pods } : { waiting: 'not ready' }));"],
    ['a for-of over items', 'async function f() { for (const x of xs) { await save(x); } }'],
    ['a loop with a condition', 'async function f() { while (queue.length > 0) { await handle(queue.pop()); } }'],
    ['setTimeout outside a loop', 'const t = setTimeout(() => stop(), 5);'],
    ['kubectl wait without a timeout in args', "spawn('kubectl', ['get', 'pod']);"],
    ['helm upgrade without wait', "spawn('helm', ['upgrade', '--install', 'koala']);"],
    ['the word wait in a sentence', "const m = 'we wait for the pod';"],
    ['a dynamic import of a module that is no wait', "const { executeDeployAppWorkflow } = await import('./AppDeployWorkflow.js');"],
  ])('allows %s', (_name, code) => {
    expect(lint(code)).toEqual([]);
  });

  it('allows the one visible prober module', () => {
    const sample = 'async function f() { while (true) { await sleep(100); } }';
    expect(lint(sample, PROBER_HOME)).toEqual([]);
    expect(lint(sample)).not.toEqual([]);
  });
});
