import { MECHANICS_CHECKS } from '../../apps/backend/src/eval/level2/mechanics.js';
import { checksToRun } from './checks-to-run.js';

export const NOT_ON_AN_INSTANCE: Readonly<Record<string, string>> = {
  'mechanics-run-revoked': 'signs its space out everywhere, which since step 3 only root does, and a check\'s space has no account at root; revocation reaches an instance only as root\'s signed back-channel logout',
};

export const shipChecks = (): string[] => MECHANICS_CHECKS().map((scenario) => scenario.id).filter((id) => !(id in NOT_ON_AN_INSTANCE));

export const checksLiveScenarios = (named: string | undefined): { checks: string[] } | { refused: string } =>
  checksToRun(shipChecks(), [], named ? named.split(',') : []);

export const MEASURED_STACK: Readonly<Record<string, string>> = { COUPLING_LIVE: '1' };

export function e2eEnv(): Record<string, string> {
  return {
    CHECKS_LIVE_SCENARIOS: shipChecks().join(','),
    CHECKS_LIVE_TOGETHER: '3',
    ...MEASURED_STACK,
  };
}
