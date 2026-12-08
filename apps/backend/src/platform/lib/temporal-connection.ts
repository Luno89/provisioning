import type { NativeConnection } from '@temporalio/worker'
import { connectTemporal } from '@koala/engine-core/temporal'
import { temporalDial, type TemporalDialSettings } from '@koala/engine-core/temporal-dial'

export function connectTemporalWorker(subject: string, settings: TemporalDialSettings): Promise<NativeConnection> {
  return connectTemporal(temporalDial(subject, settings), 'worker')
}
