import { encryptValue } from '../../platform/index.js';
import type { ServerOrder } from '../lib/server-orders.js';

export const deliveredOrder = (key: string, extra: Partial<ServerOrder> = {}): ServerOrder => ({
  id: 'order-1', ownerId: 'op', provider: 'ovh', purpose: 'root', subsidiary: 'AU', planCode: 'vps', planLabel: 'VPS', datacenter: 'SYD',
  domain: 'nowrinkles.dev', ingressDomain: 'nowrinkles.app', acmeEmail: 'me@example.com', dns: { domain: 'cloudflare', ingress: 'porkbun' },
  quote: { currency: 'AUD', withoutTax: 1, tax: 0, withTax: 1, monthly: 1, setupFee: 0, lines: [], contracts: [] }, quotedAt: '2026-01-01T00:00:00.000Z',
  ip: '203.0.113.7', state: 'waiting-release', sshPrivateKey: encryptValue('k', key), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});
