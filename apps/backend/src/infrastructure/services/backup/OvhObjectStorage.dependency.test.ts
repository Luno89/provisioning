import { ovhContractAccountFrom } from '../../testing/ovh-contract-account.js';
import { ovhPublicCloudContract } from '../../testing/ovh-public-cloud-contract.js';

const given = ovhContractAccountFrom(process.env);

ovhPublicCloudContract('the real OVHcloud API', 'off' in given ? given : () => ({ account: given.account, fetch }));
