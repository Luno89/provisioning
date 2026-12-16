import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldTo, reportOf, untestedList, type UntestedList, type Weights } from '@koala/coupling';
import { DECISIONS } from '../alignment/decisions.js';
import { grants } from '../lib/baseline-growth.js';
import { acceptedUntested } from './accepted.js';
import { ROOT } from './artifacts.js';
import { changeInCheckout } from './impact.js';
import { judgeRepo } from './judging.js';
import { isService } from './v2.js';

const { dependencyCalls, judged, learned, mutationRuns, tested } = judgeRepo(ROOT, () => {
  const changedNow = changeInCheckout(ROOT);
  return { lines: { changed: [...changedNow.whole], changedLines: changedNow.lines, removedAfter: changedNow.removedAfter } };
}, (line) => console.log(line));
const WEIGHTS = learned.weights;
const args = process.argv.slice(2);
const shown = Number(args.find((arg) => /^\d+$/.test(arg)) ?? 25);
console.log(`layer weights, from ${mutationRuns} mutation runs: ${Object.entries(WEIGHTS).map(([layer, weight]) => `${layer} ${weight.toFixed(2)} (${learned.evidence[layer as keyof Weights].caught} caught, ${learned.evidence[layer as keyof Weights].missed} missed)`).join(', ')}`);
const failureLinks = judged.links.filter((link) => link.id.endsWith('!fails'));
for (const [what, service] of [['a service', true], ['an in-process library', false]] as const) {
  const calls = dependencyCalls.filter((edge) => isService(edge.path?.[0] ?? '') === service);
  const handled = failureLinks.filter((link) => isService(link.path?.[0]?.replace(/!fails$/, '') ?? '') === service);
  console.log(`dependency failures: ${calls.length} calls into ${what}, ${handled.length} handle their failure where they are made, ${handled.filter((link) => link.provenAt.length > 0).length} of those proven by a run that entered the handler at a layer where it is real`);
}
console.log(reportOf(judged, shown));
console.log(`known faults, against the risk given their code: ${tested.inRiskierHalf} of ${tested.judged} in the riskier half`);
for (const entry of tested.faults) console.log(entry.found ? `  ${String(entry.percentile).padStart(3)}%  ${entry.fault.file}#${entry.fault.name} (rank ${entry.rank} of ${entry.ofAll}, run at ${entry.runAt.join(', ') || 'no layer'}): ${entry.fault.what}` : `    -   ${entry.fault.file}#${entry.fault.name}: not in the graph`);
if (judged.blocking.length > 0) process.exitCode = 1;

const LIST = join(ROOT, 'tests', 'coupling', 'untested.json');
const writeList = (list: UntestedList) => writeFileSync(LIST, `${JSON.stringify(list, null, 1)}\n`);
if (!existsSync(LIST)) {
  if (!args.includes('--seed')) throw new Error(`${LIST} does not exist: run once with --seed to record today's untested functions`);
  const notYetProven = [...judged.untested, ...judged.provenOnlyLive];
  writeList(untestedList(notYetProven));
  console.log(`untested list written: ${notYetProven.length} functions`);
} else {
  if (args.includes('--seed')) throw new Error(`${LIST} exists: the untested list only shrinks, so it is never seeded again; use --prune`);
  const list = JSON.parse(readFileSync(LIST, 'utf8')) as UntestedList;
  if (args.includes('--accept')) {
    const accepted = acceptedUntested(list, untestedList([...judged.untested, ...judged.provenOnlyLive]), grants(DECISIONS));
    if ('refused' in accepted) throw new Error(accepted.refused);
    writeList(accepted.list);
    console.log(`untested list taken as it is today, as the register allows: ${Object.keys(accepted.list).length} functions`);
    process.exit(0);
  }
  const held = heldTo(judged.untested, list, judged.provenOnlyLive);
  for (const added of held.added) console.log(`new untested function: ${added.key} (${added.was} -> ${added.now}), no test runs line${added.lines.length === 1 ? '' : 's'} ${added.lines.join(', ')}`);
  for (const fixed of held.fixed) console.log(`now tested or gone, prune it: ${fixed.key} (${fixed.was} -> ${fixed.now})`);
  if (args.includes('--prune') && held.added.length === 0) writeList(Object.fromEntries(Object.entries(list).flatMap(([key, was]) => { const now = held.fixed.find((fixed) => fixed.key === key)?.now ?? was; return now > 0 ? [[key, now]] : []; })));
  else if (held.added.length > 0 || held.fixed.length > 0) process.exitCode = 1;
}
