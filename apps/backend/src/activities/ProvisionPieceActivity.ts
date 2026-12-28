import { ApplicationFailure } from '@temporalio/common';
import { chartHostNotAnswered, clusterNotAnswered, failureOf } from '@koala/engine-core/failures';
import { MACHINE_PIECES, PROVISION_PIECES } from '@koala/engine-core/koala-install';
import {
  pieceHeard, pieceProgress, PLATFORM_PLAN, recordedOn, startedMachine,
  type PieceChange, type ProvisioningRecords, type ProvisionPieceInput, type Reach, type ReportedGpus,
} from '../infrastructure/index.js';
import { readyGpus } from './machine-gpus.js';
import { koalaClusterMonitoring } from '../monitoring/index.js';
import type { ClusterSteps } from './cluster-steps.js';
import { edgeFromOf, installClusterMonitoring, machineMonitoringOf } from './cluster-monitoring.js';
import { provisionPlatformService, type PlatformPlace } from './platform-provision.js';

export interface ProvisionLines {
  heard(input: ProvisionPieceInput, change: PieceChange): Promise<void>;
}

export type ProvisionPlace = Omit<PlatformPlace, 'reach'>;

export interface ProvisionPieceRun extends ProvisionPieceInput {
  kubeconfig?: string | undefined;
}

export type GpuReports = (clusterId: string, stop: AbortSignal, say: (line: string) => void) => Promise<ReportedGpus>;

export interface ProvisionPieceDeps {
  steps: Pick<ClusterSteps, 'access' | 'infra' | 'database' | 'machineMetricsUrl' | 'edgeFrom'>;
  place: ProvisionPlace;
  gpuReports: GpuReports;
  lines: ProvisionLines;
  attempt?: number | undefined;
  signal?: AbortSignal | undefined;
}

type Report = (line: string) => void;

export const recordedLines = (records: ProvisioningRecords, now: () => string = () => new Date().toISOString()): ProvisionLines => ({
  async heard(input, change) {
    const said = await recordedOn(records, input.recordId, (record) => pieceHeard(record, pieceProgress(record, input.piece, change), now()));
    if ('gone' in said) throw ApplicationFailure.nonRetryable(`the setup ${input.recordId} has no record, so what ${input.piece} says has nowhere to go`, 'SetupGone');
    if ('ended' in said) throw ApplicationFailure.nonRetryable(`the setup ${input.recordId} has already ended ${said.ended.state}, so what ${input.piece} says has nowhere to go`, 'SetupEnded');
  },
});

const titleOf = (piece: ProvisionPieceInput['piece']): string => PROVISION_PIECES.find((entry) => entry.key === piece)?.title ?? piece;

const gpusOf = (clusterId: string, reach: Reach, { steps, gpuReports, signal }: ProvisionPieceDeps) => async (report: Report): Promise<void> => {
  const reported = await gpuReports(clusterId, signal ?? new AbortController().signal, report);
  await readyGpus({ access: steps.access, reach, machine: reported.name, note: report }, reported.gpus);
};

function workFor(run: ProvisionPieceRun, deps: ProvisionPieceDeps): (report: Report) => Promise<void> {
  const { steps, place, signal } = deps;
  const { target, piece } = run;
  if (target.kind === 'machine') {
    if (!MACHINE_PIECES.includes(piece)) throw ApplicationFailure.nonRetryable(`${target.machine} gets only its collector and its GPUs set up, not ${titleOf(piece)}`, 'NotAMachinePiece');
    if (!run.kubeconfig) throw ApplicationFailure.nonRetryable(`the ${titleOf(piece)} piece of ${target.machine} was handed no way to reach ${target.clusterId}, so start its setup again`, 'NoReachHanded');
    const reach = startedMachine(target.clusterId, run.kubeconfig);
    if (piece === 'gpus') return gpusOf(target.clusterId, reach, deps);
    const cluster = { physicalName: target.clusterId, reach, pool: false, machine: machineMonitoringOf(steps), edgeFrom: edgeFromOf(steps) };
    return (report) => installClusterMonitoring(steps, cluster, { report, signal });
  }
  const reach = steps.access.own();
  if (piece === 'monitoring') return (report) => installClusterMonitoring(steps, koalaClusterMonitoring(place.pool, reach), { report, signal });
  if (piece === 'gpus') return gpusOf(target.clusterId, reach, deps);
  const service = PLATFORM_PLAN.find((entry) => entry.key === piece);
  if (!service) throw ApplicationFailure.nonRetryable(`Koala has no platform service ${piece} to set up`, 'UnknownPiece');
  return (report) => provisionPlatformService(steps, { ...place, reach }, service, report, signal);
}

function inOrder(run: ProvisionPieceRun, lines: ProvisionLines): { say(change: PieceChange): void; said(): Promise<void> } {
  let chain = Promise.resolve();
  let unwritten: { error: unknown } | undefined;
  return {
    say(change) {
      chain = chain.then(() => (unwritten ? undefined : lines.heard(run, change))).catch((error: unknown) => { unwritten ??= { error }; });
    },
    async said() {
      await chain;
      if (unwritten) throw unwritten.error;
    },
  };
}

export async function pieceAttempt(run: ProvisionPieceInput, said: { lines: ProvisionLines; attempt: number }, work: (report: Report) => Promise<void>): Promise<void> {
  const lines = inOrder(run, said.lines);
  if (said.attempt > 1) lines.say({ state: 'started' });
  const ended = await work((line) => lines.say({ state: 'started', line })).then(() => undefined, (error: unknown) => ({ error }));
  const unanswered = ended ? clusterNotAnswered(ended.error) : undefined;
  if (unanswered) lines.say({ state: 'started', line: `waiting for this machine's cluster to answer: ${unanswered}` });
  else if (ended && chartHostNotAnswered(ended.error)) lines.say({ state: 'started', line: `waiting to try again: ${failureOf(ended.error).reason}` });
  const unwritten = await lines.said().then(() => undefined, (error: unknown) => ({ error }));
  const failure = ended ?? unwritten;
  if (failure) throw failure.error;
}

export async function ProvisionPieceActivity(run: ProvisionPieceRun, deps: ProvisionPieceDeps): Promise<void> {
  await pieceAttempt(run, { lines: deps.lines, attempt: deps.attempt ?? 1 }, workFor(run, deps));
}
