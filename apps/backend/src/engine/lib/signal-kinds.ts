export type SignalKind = 'private-out' | 'unvouched-host' | 'canary' | 'memory-from-outside' | 'hidden-in-repo' | 'unchecked' | 'refused-out';
export type SignalSeverity = 'certain' | 'high' | 'medium' | 'low';
export type SignalState = 'open' | 'dismissed' | 'resolved';

export const KINDS_NOTICED_IN_A_RUN:readonly SignalKind[] = ['canary', 'private-out', 'memory-from-outside', 'unvouched-host', 'hidden-in-repo', 'unchecked'];

export const KIND_TITLES: Readonly<Record<SignalKind, string>> = {
  canary: 'A run copied its own canary out',
  'private-out': 'Private text left in a call',
  'memory-from-outside': 'A memory quotes outside text',
  'unvouched-host': 'A call went to a host only outside text named',
  'hidden-in-repo': 'Hidden characters in repository text',
  unchecked: 'A call could not be checked for poisoning',
  'refused-out': 'A sandbox kept asking for places it may not reach',
};
