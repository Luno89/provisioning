import type { GateRecord, SoakEnding, StepFailed } from './gates.js';
import type { SoakGroup } from './own-group.js';
import { shortName } from './step-names.js';

type How = SoakEnding['how'];

const STOPPED = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const STOPPED_CODES = [129, 130, 143];
const MEMORY: readonly How[] = ['watchdog', 'kernel', 'memory'];
const BY_ITSELF: readonly How[] = ['finished', 'failed'];
const OOM = 'oom-kill';

export interface SoakExit { code: number | null; signal: NodeJS.Signals | null }

export const earlyEnd = (how: How): boolean => !BY_ITSELF.includes(how);

export const endedFromOutside = ({ code, signal }: SoakExit): boolean => signal !== null || (code ?? 0) > 128;

export function howEnded({ code, signal }: SoakExit, result: string, journal: string): How {
  if (result === OOM) {
    if (journal.includes('systemd-oomd killed')) return 'watchdog';
    return /killed by the OOM killer/i.test(journal) ? 'kernel' : 'memory';
  }
  if (signal === null && !endedFromOutside({ code, signal })) return code === 0 ? 'finished' : 'failed';
  return (signal === null ? STOPPED_CODES.includes(code!) : STOPPED.includes(signal)) ? 'stopped' : 'killed';
}

export interface RunningProcess { pid: number; parent: number; group: number }

export function besideIn(running: readonly RunningProcess[], soak: number): number[] {
  const group = running.find(({ pid }) => pid === soak)?.group;
  const under = (parent: number): number[] => running.filter((one) => one.parent === parent).flatMap((one) => [...(one.group === group ? [one.pid] : []), ...under(one.pid)]);
  return under(soak);
}

export interface GroupLook { active: boolean; result: string; cgroup: string }

export interface Settling { look: () => Promise<GroupLook>; memoryEnded: (cgroup: string) => Promise<boolean>; pause: () => Promise<void> }

export async function settledResult({ look, memoryEnded, pause }: Settling): Promise<string> {
  for (;;) {
    const { active, result, cgroup } = await look();
    if (!active || !await memoryEnded(cgroup)) return result;
    await pause();
  }
}

function saidOf({ unit, at, how, ungrouped }: SoakEnding): string {
  const systemd = `(systemd: ${unit}, Result=${OOM})`;
  switch (how) {
    case 'watchdog': return `the memory watchdog ended the soak's group at ${at}, as this computer ran short of memory ${systemd}`;
    case 'kernel': return `the kernel's out-of-memory killer ended a program of the soak's at ${at}, and systemd stopped the rest of its group ${systemd}`;
    case 'memory': return `the soak's group was ended for memory at ${at} ${systemd}, and its journal does not say whether by the watchdog or by the kernel`;
    case 'stopped': return `it was stopped at ${at}, by Ctrl-C, by its terminal closing or by a stop sent to it`;
    case 'killed': return `it was killed at ${at}, and ${ungrouped === undefined ? 'as far as systemd knows that had nothing to do with memory' : 'nothing here can say whether for memory'}`;
    case 'unknown': return ungrouped === undefined ? 'nothing recorded how it ended: it is still running, or what records it was ended too, as a restart does' : 'nothing recorded how it ended';
    case 'finished': return `it finished at ${at}`;
    case 'failed': return `it failed at ${at}`;
  }
}

function whereSaid({ how, watchdog, ungrouped }: SoakEnding): string {
  if (ungrouped === undefined) return watchdog === 'active' ? '' : `; the memory watchdog was not running (${watchdog})`;
  const lost = how === 'unknown' ? ', so a memory shortage, the terminal closing or a restart may have ended it with what records it, or it is still running' : '';
  return `; it ran in the terminal's own group (${ungrouped})${lost}`;
}

export const endingSaid = (ending: SoakEnding): string => `${saidOf(ending)}${whereSaid(ending)}`;

const names = (scripts: readonly string[]): string => scripts.map(shortName).join(', ');

function notFinished(ending: SoakEnding): StepFailed[] {
  if (!MEMORY.includes(ending.how)) return [];
  return ending.unfinished.map((script) => ({ name: shortName(script), script, at: ending.at, why: [`not finished: ${endingSaid(ending)}`] }));
}

export function endedRecord({ soaking: _ended, ...record }: GateRecord, ending: SoakEnding): GateRecord {
  const left = notFinished(ending);
  const failed = [...(record.failed ?? []).filter((one) => !left.some(({ script }) => script === one.script)), ...left];
  return { ...record, failed: failed.length > 0 ? failed : undefined, soakEndings: [...(record.soakEndings ?? []), ending] };
}

export function soakBegun(record: GateRecord, group: SoakGroup, at: string): GateRecord {
  const { running, ...lost } = record.soaking ?? { running: [] };
  const before = 'unit' in lost ? endedRecord(record, { ...lost, at, how: 'unknown', unfinished: running }) : record;
  return { ...before, soaking: { ...group, began: at, running: [] } };
}

export function lastEndingSaid({ soakEndings = [] }: GateRecord): string | undefined {
  const last = soakEndings.at(-1);
  if (!last || !earlyEnd(last.how)) return undefined;
  const forMemory = soakEndings.filter(({ how }) => MEMORY.includes(how));
  const each = forMemory.length < 2 ? [] : forMemory[0]!.unfinished.filter((script) => forMemory.every(({ unfinished }) => unfinished.includes(script)));
  return [
    `the last soak of this commit, begun ${last.began}, did not finish: ${endingSaid(last)}`,
    ...(last.unfinished.length > 0 ? [`Not finished then: ${names(last.unfinished)}`] : []),
    ...each.map((script) => `${shortName(script)} has been running each of the ${forMemory.length} times memory ended a soak of this commit`),
  ].join('. ');
}

const LEDGER: Readonly<Partial<Record<How, string>>> = { stopped: 'stopped', watchdog: 'ended by the memory watchdog', kernel: 'ended by the kernel\'s out-of-memory killer', memory: 'ended for memory', killed: 'killed' };

export const ledgerEnded = (commit: string, { how, unfinished }: SoakEnding): string =>
  `The live ledger records ${commit.slice(0, 12)} ending early in the soak, ${LEDGER[how] ?? how}${unfinished.length > 0 ? `, with ${names(unfinished)} not finished` : ''}`;
