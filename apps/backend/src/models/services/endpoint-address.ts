import dns from 'node:dns/promises';
import { addressProblem, type Database } from '../../platform/index.js';
import { checkEndpointUrl, isMeshAddress, type EndpointRules } from '../lib/endpoint-url-safety.js';

export type AddressRefusal = { kind: 'refused' | 'not-yours' | 'unresolved'; reason: string };

export interface CheckedAddress {
  refusal?: AddressRefusal;
  mesh: boolean;
}

async function notYours(db: Pick<Database, 'machines'>, userId: string, host: string): Promise<AddressRefusal | undefined> {
  const owned = (await db.machines.getLocalAgentDevices()).some((machine) => machine.ownerId === userId && machine.meshIp === host);
  return owned ? undefined : { kind: 'not-yours', reason: `${host} is not one of your machines. Join it under My Machines first.` };
}

export async function checkEndpointAddress(db: Pick<Database, 'machines'>, userId: string, baseUrl: string, rules: EndpointRules): Promise<CheckedAddress> {
  const check = checkEndpointUrl(baseUrl, rules);
  if (!check.ok) return { refusal: { kind: 'refused', reason: check.reason }, mesh: false };
  if (check.literalIp) {
    if (!isMeshAddress(check.literalIp)) return { mesh: false };
    const refusal = await notYours(db, userId, check.literalIp);
    return refusal ? { refusal, mesh: true } : { mesh: true };
  }
  if (rules.lab) return { mesh: false };
  let addresses: { address: string }[];
  try {
    addresses = await dns.lookup(check.hostname, { all: true });
  } catch (err) {
    return { refusal: { kind: 'unresolved', reason: `${check.hostname} does not resolve (${(err as Error).message})` }, mesh: false };
  }
  let mesh = false;
  for (const { address } of addresses) {
    if (isMeshAddress(address)) {
      mesh = true;
      const refusal = await notYours(db, userId, address);
      if (refusal) return { refusal, mesh };
      continue;
    }
    const problem = addressProblem(address);
    if (problem) return { refusal: { kind: 'refused', reason: `${check.hostname} resolves to ${problem}` }, mesh };
  }
  return { mesh };
}
