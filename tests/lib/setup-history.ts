import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setupKeyOf } from '../tiers/failure-reporter.js';
import { projectOfTest } from '../tiers/projects.js';
import { FAILURES_FILE, type Failure, type Failures } from './audits.js';

const UNDER = '    ';
const LEFT = /^this file left \d+ programs? of its own running after its last afterAll, now killed: (.+)$/;
const LAYER_MONGOD = /^\d+ \S+\/mongod-\S+ .*--dbpath \/tmp\/koala-tests\/[0-9a-f]{12}\/\d+\/mongo-([a-z]+)(?: |$)/;
const K3S_WIPE = 'k3s, its node, DNS and add-ons ready (k3s): wiping it failed: a container test started a process (spawn docker)';
const NO_GRAPH = 'graph was not built for this run';
const NO_GRAPH_OF_FILE = /^the repository's \S+ graph was not built for this run/;

interface OfSetup { layer: string; inTest: boolean }

const errorsOf = (why: string): string[] => why.split('\n').reduce<string[]>((errors, line) => {
  if (line.startsWith(UNDER) && errors.length > 0) errors[errors.length - 1] += `\n${line}`;
  else errors.push(line);
  return errors;
}, []);

function leftMongodLayer(first: string): string | undefined {
  const programs = LEFT.exec(first)?.[1]?.split(/, (?=\d+ )/) ?? [];
  const layers = new Set(programs.map((program) => LAYER_MONGOD.exec(program)?.[1]));
  const [layer] = layers;
  return programs.length > 0 && layers.size === 1 ? layer : undefined;
}

function ofSetup(file: string, error: string): OfSetup | undefined {
  const first = error.split('\n')[0] ?? '';
  const mongod = leftMongodLayer(first);
  if (mongod !== undefined) return { layer: mongod, inTest: false };
  if (first.startsWith(K3S_WIPE) || NO_GRAPH_OF_FILE.test(first)) return { layer: projectOfTest(file), inTest: false };
  if (first.includes(`: ${K3S_WIPE}`) || first.includes(NO_GRAPH)) return { layer: projectOfTest(file), inTest: true };
  return undefined;
}

function workspaceOf(file: string): string {
  const own = /^(apps|packages)\/[^/]+/.exec(file)?.[0];
  if (own !== undefined) return own;
  if (file.startsWith('tests/')) return 'apps/backend';
  throw new Error(`${file} is in no workspace whose layers record failures, so its setup cannot be named`);
}

export function setupHistory(failures: Failures): Failures {
  const kept: Failures = {};
  const ofSetupRuns = new Map<string, Map<string, string[]>>();
  for (const [name, list] of Object.entries(failures)) {
    const left: Failure[] = [];
    for (const failure of list) {
      const errors = failure.why === undefined ? [] : errorsOf(failure.why);
      const own = errors.filter((error) => ofSetup(name, error) === undefined);
      for (const error of errors) {
        const setup = ofSetup(name, error);
        if (setup === undefined) continue;
        const key = setupKeyOf(workspaceOf(name), setup.layer);
        const runs = ofSetupRuns.get(key) ?? new Map<string, string[]>();
        runs.set(failure.at, [...(runs.get(failure.at) ?? []), `${name}${setup.inTest ? ' > ' : ': '}${error}`]);
        ofSetupRuns.set(key, runs);
      }
      if (failure.why === undefined) left.push(failure);
      else if (own.length > 0) left.push({ ...failure, why: own.join('\n') });
    }
    if (left.length > 0) kept[name] = left;
  }
  for (const [key, runs] of ofSetupRuns) {
    kept[key] = [...runs].sort(([one], [other]) => Date.parse(one) - Date.parse(other)).map(([at, lines]) => ({ at, why: lines.join('\n') }));
  }
  return kept;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const file = resolve(import.meta.dirname, '..', '..', FAILURES_FILE);
  const failures = JSON.parse(readFileSync(file, 'utf8')) as Failures;
  writeFileSync(file, `${JSON.stringify(setupHistory(failures), null, 1)}\n`);
}
