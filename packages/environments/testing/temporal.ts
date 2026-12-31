import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { sharedTmp, temporalServerExecutable } from '@koala/engine-core/testing/shared';
import { TESTS_FOLDER, type WorldContext } from '../src/index.js';
import { recordOf } from '../src/dependency.js';
import { temporal as temporalDependency, temporalProcess, temporalProcessStep, type TemporalProcessPlace, type TemporalProcess, type TemporalSettings } from '../src/temporal/index.js';
import { applyWorld } from './world-setup.js';

export const TEMPORAL_SERVER_NAME = 'temporal';

export async function testTemporalPlace(folder: string, port?: number): Promise<TemporalProcessPlace> {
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

export async function ownTemporal(place: TemporalProcessPlace, settings: TemporalSettings = {}): Promise<OwnTemporal> {
  const temporal = temporalProcess(place, undefined, undefined, settings);
  const remove = await applyWorld([{ record: recordOf(temporalDependency, place), step: temporalProcessStep<WorldContext>(temporal) }], process.env, join(sharedTmp(), TESTS_FOLDER));
  return { temporal, trust: { ca: await readFile(temporal.caPath(), 'utf8'), caPath: temporal.caPath(), serverName: TEMPORAL_SERVER_NAME }, remove };
}
