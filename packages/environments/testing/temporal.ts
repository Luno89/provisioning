import { readFile } from 'node:fs/promises';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { temporalServerExecutable } from '@koala/engine-core/testing/shared';
import type { WorldContext } from '../src/index.js';
import { TEMPORAL_DESCRIPTION, temporalProcess, temporalProcessStep, type TemporalPlace, type TemporalProcess } from '../src/temporal/index.js';
import { applyWorld } from './world-setup.js';

export const TEMPORAL_SERVER_NAME = 'temporal';

export async function testTemporalPlace(folder: string, port?: number): Promise<TemporalPlace> {
  return { binary: temporalServerExecutable().path, folder, port: String(port ?? await portToHandOn()), front: String(await portToHandOn()) };
}

export interface TemporalTrust {
  ca: string;
  caPath: string;
  serverName: string;
}

export interface OwnTemporal {
  temporal: TemporalProcess;
  trust: TemporalTrust;
  remove(): Promise<void>;
}

export async function ownTemporal(place: TemporalPlace): Promise<OwnTemporal> {
  const temporal = temporalProcess(place);
  const remove = await applyWorld([{ record: { description: TEMPORAL_DESCRIPTION, place }, step: temporalProcessStep<WorldContext>(temporal) }]);
  return { temporal, trust: { ca: await readFile(temporal.caPath(), 'utf8'), caPath: temporal.caPath(), serverName: TEMPORAL_SERVER_NAME }, remove };
}
