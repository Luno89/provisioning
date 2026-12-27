import type { CompactionConfig } from '@koala/harness-types';

export type { CompactionConfig };

export interface ExtendedCompactionConfig extends CompactionConfig {
  elidePayloadAboveBytes: number;
  maxDiscoveries: number;
  discoveryChars: number;
  goalChars: number;
}

export const DEFAULT_COMPACTION_CONFIG: Readonly<ExtendedCompactionConfig> = {
  softThreshold: 0.65,
  hardThreshold: 0.78,
  criticalThreshold: 0.90,
  liveTailTurns: 6,
  preserveHeadTurns: 2,
  maxOutputChars: 30_000,
  outputHeadRatio: 0.20,
  memoryChars: 6000,
  maxBranchMessages: 200,
  reasoningKeptTurns: 6,
  elidePayloadAboveBytes: 400,
  maxDiscoveries: 8,
  discoveryChars: 240,
  goalChars: 1200,
};

export function createCompactionConfig(overrides?: Partial<ExtendedCompactionConfig>): ExtendedCompactionConfig {
  return {
    ...DEFAULT_COMPACTION_CONFIG,
    ...Object.fromEntries(
      Object.entries(overrides ?? {}).filter(([_, v]) => v !== undefined && v !== null)
    ),
  } as ExtendedCompactionConfig;
}
