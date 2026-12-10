import type { ProvisionShare } from '@koala/engine-core/koala-install';

export const SHARE_HOUR_SECONDS = 3600;
export const SHARE_STEP_SECONDS = 60;

export interface SetupMeasure {
  appsRunning: number;
  measuredSeconds: number;
  freeCores: number;
}

export type SetupShare = ProvisionShare;

const coresText = (cores: number): string => `${Number(cores.toFixed(2))}`;

export function setupShare(measure: SetupMeasure): SetupShare {
  if (measure.appsRunning === 0) return { capped: false, why: 'nothing of yours runs on this machine, so setup uses all of it' };
  if (measure.measuredSeconds < SHARE_HOUR_SECONDS - SHARE_STEP_SECONDS) {
    return { capped: false, why: `this machine has been measured for ${Math.floor(measure.measuredSeconds / 60)} min, less than an hour, so setup uses all of it` };
  }
  return { capped: true, cores: measure.freeCores, why: `setup uses the ${coresText(measure.freeCores)} cores that sat free over the last hour, so your apps keep the rest` };
}

export const MIN_SETUP_CPU_MILLIS = 100;

export function cpuLimitOf(cores: number): string {
  const millis = Math.max(MIN_SETUP_CPU_MILLIS, Math.floor(cores * 1000));
  return millis % 1000 === 0 ? `${millis / 1000}` : `${millis}m`;
}
