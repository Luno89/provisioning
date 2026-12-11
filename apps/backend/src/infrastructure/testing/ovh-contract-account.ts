import type { OvhAccount } from '../lib/ovh-api.js';

const PARAMETERS = ['OVH_CONTRACT_APPLICATION_KEY', 'OVH_CONTRACT_APPLICATION_SECRET', 'OVH_CONTRACT_CONSUMER_KEY', 'OVH_CONTRACT_SUBSIDIARY'] as const;

const listed = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}` : names.join(''));

export function ovhContractAccountFrom(env: Readonly<Record<string, string | undefined>>): { account: OvhAccount } | { off: string } {
  const missing = PARAMETERS.filter((name) => !env[name]?.trim());
  if (missing.length === PARAMETERS.length) return { off: `${listed(PARAMETERS)} are not given` };
  if (missing.length > 0) throw new Error(`the OVHcloud contract takes all four of ${listed(PARAMETERS)}; ${listed(missing)} ${missing.length === 1 ? 'is' : 'are'} missing`);
  const value = (name: (typeof PARAMETERS)[number]): string => env[name]!.trim();
  return {
    account: {
      applicationKey: value('OVH_CONTRACT_APPLICATION_KEY'),
      applicationSecret: value('OVH_CONTRACT_APPLICATION_SECRET'),
      consumerKey: value('OVH_CONTRACT_CONSUMER_KEY'),
      subsidiary: value('OVH_CONTRACT_SUBSIDIARY').toUpperCase(),
    },
  };
}
