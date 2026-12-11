import { ovhContractAccountFrom } from './ovh-contract-account.js';
import { ovhPublicCloudContract } from './ovh-public-cloud-contract.js';

const { account } = ovhContractAccountFrom(process.env);

ovhPublicCloudContract('the real OVHcloud API', () => ({ account, fetch }));
