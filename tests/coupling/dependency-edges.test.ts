import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { judge } from '@koala/coupling';
import type { Ran, RanRange } from './collect.js';
import { buildGraph, isTest } from './graph.js';
import { codebaseOf, realFromOf, runsOf } from './v2.js';

const ROOT = join(import.meta.dirname, 'fixture-deps');

const graph = buildGraph({
  projects: [{
    tsconfig: join(ROOT, 'tsconfig.json'),
    owns: () => true,
    records: () => (call) => (call.expression.getText() === 'writeFile' ? [{ collection: 'notes', writes: true }] : []),
  }],
  root: ROOT,
  calledFrom: (file) => !isTest(file),
  dependencies: true,
});

describe('calls into an outside dependency', () => {
  it('keeps each call into a package Koala did not write as an edge to that package\'s operation, with the record it touches in its path', () => {
    const into = graph.edges.filter((edge) => edge.through === 'dependency' && edge.site.file === 'src/notes.ts').map((edge) => ({ line: edge.site.line, to: edge.to, path: edge.path }));

    expect(into).toEqual([
      { line: 5, to: ['pkg:node:fs/promises#writeFile'], path: ['node:fs/promises', 'notes', 'writeFile'] },
      { line: 5, to: ['pkg:node:path#join'], path: ['node:path', 'join'] },
      { line: 9, to: ['pkg:node:fs/promises#readFile'], path: ['node:fs/promises', 'readFile'] },
      { line: 9, to: ['pkg:node:path#join'], path: ['node:path', 'join'] },
    ]);
  });

  it('records where each call into a dependency has its failure handled: the catch around it or the .catch on it, and none where nothing near it does', () => {
    const handled = (file: string) => graph.edges.filter((edge) => edge.through === 'dependency' && edge.site.file === file).map((edge) => ({ line: edge.site.line, handler: edge.handler && { from: edge.handler.line, to: edge.handler.endLine } }));

    expect(handled('src/careful.ts')).toEqual([
      { line: 5, handler: { from: 6, to: 9 } },
      { line: 13, handler: { from: 13, to: 15 } },
    ]);
    expect(handled('src/notes.ts').every((edge) => edge.handler === undefined)).toBe(true);
  });

  it('takes a call over a socket, HTTP or fetch as a call into an outside service, proven where the service is real', () => {
    const into = graph.edges.filter((edge) => edge.through === 'dependency' && edge.site.file === 'src/talks.ts').map((edge) => edge.path?.[0]);

    expect(into).toEqual(['node:tls', 'node:net', 'node:http', 'node:http2', 'fetch']);
    expect(['node:net', 'node:tls', 'node:http', 'node:http2', 'fetch'].map(realFromOf)).toEqual(['component', 'component', 'component', 'component', 'component']);
  });
});

describe('every library Koala did not write', () => {
  const ranWhole = (file: string): RanRange[] => Object.values(graph.units).filter((unit) => unit.file === file && unit.ends !== undefined)
    .map((unit) => ({ start: { line: unit.line, column: unit.column }, end: unit.ends!, count: 1, fn: unit.name }));
  const named = (name: string) => Object.values(graph.units).find((unit) => unit.name === name)!;

  it('holds a function whose only outside call is into an in-process library to a unit test, the library real at unit and the language\'s own built-ins no library, while one calling a service is proven where the service is real', () => {
    const into = graph.edges.filter((edge) => edge.through === 'dependency' && edge.site.file === 'src/settings.ts').map((edge) => edge.path);
    const run: Ran = { testFile: 'src/settings.integration.test.ts', files: { 'src/settings.ts': ranWhole('src/settings.ts'), 'src/talks.ts': ranWhole('src/talks.ts') }, reached: { programs: [], connected: true, listened: false, container: false } };

    const codebase = codebaseOf(graph, runsOf(graph, [run]), { changed: ['src/settings.ts', 'src/talks.ts'] });
    const judged = judge(codebase, { unit: 0.5, component: 0.6, contract: 0.7, container: 0.8, vm: 0.9 });

    expect(into).toEqual([['yaml', 'parse']]);
    expect(codebase.links.filter((link) => link.from === named('settingsOf').id).map((link) => link.realFrom)).toEqual(['unit']);
    expect(judged.blocking.map((unit) => [unit.name, unit.reason])).toEqual([['settingsOf', 'runs only at component; its logic needs a unit test']]);
  });

  it('holds a frontend API function calling axios and a workflow calling proxyActivities to a unit test: their calls reach Koala\'s own pieces or stay in-process, so neither library is a service', () => {
    const run: Ran = { testFile: 'src/api.integration.test.ts', files: { 'src/api.ts': ranWhole('src/api.ts'), 'src/workflow.ts': ranWhole('src/workflow.ts') }, reached: { programs: [], connected: true, listened: false, container: false } };

    const codebase = codebaseOf(graph, runsOf(graph, [run]), { changed: ['src/api.ts', 'src/workflow.ts'] });
    const judged = judge(codebase, { unit: 0.5, component: 0.6, contract: 0.7, container: 0.8, vm: 0.9 });

    expect(['axios', 'socket.io', 'socket.io-client', '@temporalio/workflow', '@temporalio/common'].map(realFromOf)).toEqual(['unit', 'unit', 'unit', 'unit', 'unit']);
    expect(judged.blocking.map((unit) => [unit.name, unit.reason])).toEqual([
      ['projectsOf', 'runs only at component; its logic needs a unit test'],
      ['saving', 'runs only at component; its logic needs a unit test'],
    ]);
  });

  it('holds a construct calling cdktf to a unit test, since cdktf only builds and synthesizes in-process and Terraform is the service', () => {
    const run: Ran = { testFile: 'src/stack.container.test.ts', files: { 'src/stack.ts': ranWhole('src/stack.ts') }, reached: { programs: ['terraform'], connected: false, listened: false, container: false } };

    const codebase = codebaseOf(graph, runsOf(graph, [run]), { changed: ['src/stack.ts'] });
    const judged = judge(codebase, { unit: 0.5, component: 0.6, contract: 0.7, container: 0.8, vm: 0.9 });

    expect(graph.edges.filter((edge) => edge.through === 'dependency' && edge.site.file === 'src/stack.ts').map((edge) => edge.path?.[0])).toEqual(['cdktf']);
    expect(judged.blocking.map((unit) => [unit.name, unit.reason])).toEqual([['outputOf', 'runs only at container; its logic needs a unit test']]);
  });

  it('names the Temporal packages that reach the Temporal service, each real from component', () => {
    expect(['@temporalio/client', '@temporalio/worker', '@temporalio/activity', '@temporalio/proto'].map(realFromOf)).toEqual(['component', 'component', 'component', 'component']);
  });

  it('takes a call into a method @temporalio/proto declares as a call into Temporal, real from component', () => {
    const into = graph.edges.filter((edge) => edge.through === 'dependency' && edge.site.file === 'src/namespaces.ts').map((edge) => edge.path?.[0]);

    const codebase = codebaseOf(graph, [], { changed: [] });

    expect(into).toEqual(['@temporalio/proto']);
    expect(codebase.links.filter((link) => link.from === named('namespaceOf').id).map((link) => link.realFrom)).toEqual(['component']);
  });
});
