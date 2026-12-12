import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { proofStore, ROOT } from './artifacts.js';
import { AREAS, evidenceOf, recordOf, type KeptRun, type MutationReport } from './mutation.js';
import { proofsIn } from './proof-store.js';
import type { Layer } from '@koala/coupling';

export const EVIDENCE = join(ROOT, 'tests', 'coupling', 'evidence.json');


const [area] = process.argv.slice(2);
const where = area ? AREAS[area] : undefined;
if (!where) throw new Error(`name an area to mutate: ${Object.keys(AREAS).join(', ')}`);
const at = join(ROOT, where.report);
if (!existsSync(at)) throw new Error(`${where.report} does not exist: run stryker in ${where.workspace} first`);
const report = JSON.parse(readFileSync(at, 'utf8')) as MutationReport;
const layers = new Map<string, { at: string; layer: Layer }>();
for (const proof of proofsIn(proofStore(ROOT))) if ((layers.get(proof.test)?.at ?? '') < proof.at) layers.set(proof.test, { at: proof.at, layer: proof.layer });
const inCheckout = (file: string): string => relative(ROOT, resolve(ROOT, where.workspace, file));
const unplaced = Object.keys(report.testFiles ?? {}).map(inCheckout).filter((file) => !layers.has(file));
if (unplaced.length > 0) console.log(`${unplaced.length} test files have no kept run to say their layer, so their kills and misses are left out: run them once, then again here: ${unplaced.join(', ')}`);
const evidence = evidenceOf(report, (file) => layers.get(inCheckout(file))?.layer);
const commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
const kept = existsSync(EVIDENCE) ? JSON.parse(readFileSync(EVIDENCE, 'utf8')) as KeptRun[] : [];
const run = recordOf(evidence, area!, commit, new Date().toISOString());
writeFileSync(EVIDENCE, `${JSON.stringify([...kept, run], null, 1)}\n`);
console.log(`${area}: ${Object.entries(run.layers).map(([layer, counts]) => `${layer} caught ${counts?.caught ?? 0}, missed ${counts?.missed ?? 0}`).join('; ')}`);
