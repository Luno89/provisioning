import { describe, expect, it } from 'vitest';
import { ovhContractAccountFrom } from './ovh-contract-account.js';

describe('the OVHcloud keys the Public Cloud contract takes as a test parameter', () => {
  it('takes all four as the account to hold the fake to, none as not run with why, and a part of them as a problem naming what is missing', () => {
    expect(ovhContractAccountFrom({
      OVH_CONTRACT_APPLICATION_KEY: 'ak', OVH_CONTRACT_APPLICATION_SECRET: 'as', OVH_CONTRACT_CONSUMER_KEY: 'ck', OVH_CONTRACT_SUBSIDIARY: 'fr',
    })).toEqual({ account: { applicationKey: 'ak', applicationSecret: 'as', consumerKey: 'ck', subsidiary: 'FR' } });
    expect(ovhContractAccountFrom({})).toEqual({ off: 'OVH_CONTRACT_APPLICATION_KEY, OVH_CONTRACT_APPLICATION_SECRET, OVH_CONTRACT_CONSUMER_KEY and OVH_CONTRACT_SUBSIDIARY are not given' });
    expect(() => ovhContractAccountFrom({ OVH_CONTRACT_APPLICATION_KEY: 'ak', OVH_CONTRACT_SUBSIDIARY: 'FR' })).toThrow('the OVHcloud contract takes all four of OVH_CONTRACT_APPLICATION_KEY, OVH_CONTRACT_APPLICATION_SECRET, OVH_CONTRACT_CONSUMER_KEY and OVH_CONTRACT_SUBSIDIARY; OVH_CONTRACT_APPLICATION_SECRET and OVH_CONTRACT_CONSUMER_KEY are missing');
  });
});
