import { FAKE_OVH_KEYS, fakeOvh } from '../fake-ovh.js';
import { ovhPublicCloudContract } from '../../testing/ovh-public-cloud-contract.js';

ovhPublicCloudContract('the fake', () => ({ account: { ...FAKE_OVH_KEYS, subsidiary: 'AU' }, fetch: fakeOvh().fetch }));
