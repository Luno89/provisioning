import { reopening } from '@koala/engine-core/reopening';

export const STUCK = { beyond: 2, working: 0.01, lookEveryMs: 5_000 } as const;

export interface ProcessRead { pid: number; started: string; parent: number; state: string; cpuMs: number; wrote: number | undefined }

export interface TreeRead { at: number; processes: readonly ProcessRead[]; waiting?: string }

export interface Signs { ms: number; cpuMs: number; wrote: number; started: number; ended: number; processes: number; waiting?: string }

export const processKey = (one: Pick<ProcessRead, 'pid' | 'started'>): string => `${one.pid} ${one.started}`;

export function signsBetween(before: TreeRead, after: TreeRead): Signs {
  const earlier = new Map(before.processes.map((one) => [processKey(one), one]));
  let cpuMs = 0;
  let wrote = 0;
  let started = 0;
  for (const now of after.processes) {
    const was = earlier.get(processKey(now));
    if (!was) started += 1;
    earlier.delete(processKey(now));
    cpuMs += Math.max(0, now.cpuMs - (was?.cpuMs ?? 0));
    wrote += Math.max(0, (now.wrote ?? 0) - (was?.wrote ?? 0));
  }
  return { ms: after.at - before.at, cpuMs, wrote, started, ended: earlier.size, processes: after.processes.length, ...(after.waiting === undefined ? {} : { waiting: after.waiting }) };
}

export const working = (signs: Signs): boolean => signs.cpuMs >= signs.ms * STUCK.working || signs.wrote > 0 || signs.started > 0 || signs.ended > 0;

export interface Usual { seconds: number; runs: number }

export interface PersonsLimit { seconds: number; setBy: string }

export interface Watched { what: () => string; usual: () => Usual | undefined; flatAtLeast: number; limit?: PersonsLimit }

export interface Judged { said: string[]; stuck?: string; stopped?: string }

export interface Judging { read(signs: Signs): Judged }

export function limitAsked(variable: string, asked: string | undefined): PersonsLimit | undefined {
  if (asked === undefined) return undefined;
  const seconds = Number(asked);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`${variable}=${asked} is no number of seconds above zero`);
  return { seconds, setBy: variable };
}

export function spokenTime(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${Number(seconds.toFixed(1))} s`;
  return seconds >= 120 ? `${(seconds / 60).toFixed(1)} min` : `${Math.round(seconds)} s`;
}

const count = (many: number, one: string): string => `${many} ${one}${many === 1 ? '' : (one.endsWith('s') ? 'es' : 's')}`;

interface Seen { cpuMs: number; wrote: number; started: number; ended: number; processes: number }

const NOTHING: Seen = { cpuMs: 0, wrote: 0, started: 0, ended: 0, processes: 0 };

const withSigns = (seen: Seen, signs: Signs): Seen =>
  ({ cpuMs: seen.cpuMs + signs.cpuMs, wrote: seen.wrote + signs.wrote, started: seen.started + signs.started, ended: seen.ended + signs.ended, processes: signs.processes });

const workSaid = (seen: Seen): string => [
  ...(seen.cpuMs > 0 ? [`${spokenTime(seen.cpuMs)} of processor time`] : []),
  ...(seen.wrote > 0 ? [`${seen.wrote} bytes written`] : []),
  ...(seen.started > 0 ? [`${count(seen.started, 'process')} started`] : []),
  ...(seen.ended > 0 ? [`${seen.ended} ended`] : []),
  count(seen.processes, 'process'),
].join(', ');

const flatSaid = (seen: Seen): string =>
  `its ${count(seen.processes, 'process')} used ${spokenTime(seen.cpuMs)} of processor time, wrote nothing, and none started or ended`;

export function judging(watched: Watched): Judging {
  let record: { usual: Usual | undefined; widen: () => number } | undefined;
  let allowance = 0;
  let counted = 0;
  let flatMs = 0;
  let sinceStep = NOTHING;
  let whileFlat = NOTHING;
  let workedSinceStep = false;
  let waitingFor: string | undefined;
  const recorded = (): { usual: Usual | undefined } => {
    if (record) return record;
    const usual = watched.usual();
    const floorMs = watched.flatAtLeast * 1000;
    const widening = reopening(usual ? Math.max(usual.seconds * 1000 * STUCK.beyond, floorMs) : floorMs, Number.POSITIVE_INFINITY, () => 0);
    record = { usual, widen: () => widening.take() };
    allowance = record.widen();
    return record;
  };
  return {
    read(signs) {
      const { usual } = recorded();
      const what = watched.what();
      if (signs.waiting !== undefined) {
        const said = signs.waiting === waitingFor ? [] : [`${what}: waiting for ${signs.waiting}, which is not counted as its time`];
        waitingFor = signs.waiting;
        flatMs = 0;
        whileFlat = NOTHING;
        return { said };
      }
      waitingFor = undefined;
      counted += signs.ms;
      sinceStep = withSigns(sinceStep, signs);
      if (working(signs)) {
        flatMs = 0;
        whileFlat = NOTHING;
        workedSinceStep = true;
      } else {
        flatMs += signs.ms;
        whileFlat = withSigns(whileFlat, signs);
      }
      const limit = watched.limit;
      if (limit && counted >= limit.seconds * 1000) {
        return { said: [], stopped: `${what}: stopped at ${spokenTime(counted)}, the limit ${limit.setBy} sets; ${flatMs === 0 ? 'it was still working' : `it had shown no sign of work for ${spokenTime(flatMs)}`}` };
      }
      if (counted < allowance) return { said: [] };
      if (flatMs >= allowance) {
        const against = usual ? `usually ${spokenTime(usual.seconds * 1000)} over its last ${count(usual.runs, 'run')}` : 'with no earlier run to judge it by';
        const window = usual ? `, its allowance being ${spokenTime(allowance)}` : '';
        return { said: [], stuck: `stuck: ${what} has run ${spokenTime(counted)}, ${against}, and showed no sign of work for the last ${spokenTime(flatMs)}${window}: ${flatSaid(whileFlat)}` };
      }
      if (!usual || !workedSinceStep) return { said: [] };
      const seen = sinceStep;
      allowance = record!.widen();
      sinceStep = NOTHING;
      workedSinceStep = false;
      return { said: [`${what}: ${spokenTime(counted)} so far, usually ${spokenTime(usual.seconds * 1000)} over its last ${count(usual.runs, 'run')}; it is still working (${workSaid(seen)}), so its allowance doubles to ${spokenTime(allowance)}`] };
    },
  };
}
