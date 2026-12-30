import type { AllowedCall } from '../lib/outside-calls.js';
import type { Tier } from '../lib/timings.js';

export const REFUSED_IN: readonly Tier[] = ['unit', 'component', 'contract', 'dependency'];

export const ALLOWED_OUTSIDE: readonly AllowedCall[] = [];
