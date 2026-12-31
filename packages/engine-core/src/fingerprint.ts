import { createHash } from 'crypto';
import { canonicalJson } from './canonical.js';
import type { EnvironmentSpec } from './environment.js';

export function specFingerprint(spec: EnvironmentSpec): string {
  const normalised = canonicalJson({
    kind: spec.kind,
    languages: [...(spec.languages ?? [])].sort(),
    packages: [...(spec.packages ?? [])].sort(),
    egress: spec.egress !== false,
    egressAllowlist: [...(spec.egressAllowlist ?? [])].sort(),
    env: spec.env ?? {},
  });

  return createHash('sha256').update(normalised).digest('hex').slice(0, 32);
}
