import type { ModelEndpointMetadata } from '../../platform/index.js';
import { normaliseBaseUrl } from './endpoint-url-safety.js';

export type ProviderFieldKey = 'apiKey' | 'baseUrl' | 'model' | 'machineId' | 'port';

export interface ProviderField {
  key: ProviderFieldKey;
  label: string;
  kind: 'secret' | 'text' | 'machine' | 'port';
  placeholder: string;
  optional: boolean;
}

interface ProviderDescription {
  key: string;
  label: string;
  icon: string;
  color: string;
  docsUrl: string;
  connectsWithAccount: boolean;
  fields: ProviderField[];
  needs: string;
}

export interface HostedProvider extends ProviderDescription {
  kind: 'hosted';
  baseUrl: string;
  modelListAuth: boolean;
}

export interface SelfHostedProvider extends ProviderDescription {
  kind: 'self-hosted';
  defaultPort: number;
  keyName: string;
}

export interface CustomProvider extends ProviderDescription {
  kind: 'custom';
}

export type EndpointProvider = HostedProvider | SelfHostedProvider | CustomProvider;

const apiKey = (placeholder: string): ProviderField => ({ key: 'apiKey', label: 'API Key', kind: 'secret', placeholder, optional: false });

export const RADIANCE_PROVIDER: SelfHostedProvider = {
  kind: 'self-hosted',
  key: 'radiance',
  label: 'Radiance',
  defaultPort: 8000,
  keyName: 'RADIANCE_API_KEY',
  docsUrl: 'https://codeberg.org/StillDeadcode/radiance',
  icon: '✺',
  color: '#E8590C',
  connectsWithAccount: false,
  fields: [
    { key: 'machineId', label: 'Machine', kind: 'machine', placeholder: 'Type an address instead', optional: true },
    { key: 'port', label: 'Port', kind: 'port', placeholder: '8000', optional: true },
    { key: 'baseUrl', label: 'Address', kind: 'text', placeholder: 'http://100.64.0.7:8000', optional: true },
    { key: 'apiKey', label: 'API Key (RADIANCE_API_KEY)', kind: 'secret', placeholder: 'the key Radiance was started with', optional: true },
  ],
  needs: 'its address and its key',
};

export const ENDPOINT_PROVIDERS: readonly EndpointProvider[] = [
  {
    kind: 'hosted',
    key: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    docsUrl: 'https://openrouter.ai/keys',
    modelListAuth: false,
    icon: '◇',
    color: '#FF6600',
    connectsWithAccount: true,
    fields: [apiKey('sk-or-v1-...')],
    needs: 'an API key',
  },
  {
    kind: 'hosted',
    key: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    docsUrl: 'https://console.groq.com/keys',
    modelListAuth: false,
    icon: '⚡',
    color: '#F55036',
    connectsWithAccount: false,
    fields: [apiKey('gsk_...')],
    needs: 'an API key',
  },
  {
    kind: 'hosted',
    key: 'together',
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    docsUrl: 'https://api.together.ai/settings/api-keys',
    modelListAuth: false,
    icon: '◆',
    color: '#FF6B6B',
    connectsWithAccount: false,
    fields: [apiKey('xxxxxxxx')],
    needs: 'an API key',
  },
  {
    kind: 'hosted',
    key: 'mistral',
    label: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    docsUrl: 'https://console.mistral.ai/api-keys/',
    modelListAuth: true,
    icon: '◈',
    color: '#FF9900',
    connectsWithAccount: false,
    fields: [apiKey('xxxxxxxx')],
    needs: 'an API key',
  },
  RADIANCE_PROVIDER,
  {
    kind: 'custom',
    key: 'custom',
    label: 'Custom Endpoint',
    docsUrl: '',
    icon: '🔌',
    color: '#6366F1',
    connectsWithAccount: false,
    fields: [
      { key: 'baseUrl', label: 'Base URL', kind: 'text', placeholder: 'https://your-api.com/v1', optional: false },
      { key: 'apiKey', label: 'API Key (optional)', kind: 'secret', placeholder: 'sk-...', optional: true },
      { key: 'model', label: 'Model Name', kind: 'text', placeholder: 'gpt-4o-mini', optional: false },
    ],
    needs: 'an endpoint address and a model name',
  },
];

export function endpointProviderOf(key: string): EndpointProvider | undefined {
  return ENDPOINT_PROVIDERS.find((provider) => provider.key === key);
}

export function providerOfEndpoint(row: Pick<ModelEndpointMetadata, 'provider' | 'baseUrl'>): string {
  if (row.provider !== undefined) return row.provider;
  const hosted = ENDPOINT_PROVIDERS.find((provider) => provider.kind === 'hosted' && provider.baseUrl === row.baseUrl);
  return hosted ? hosted.key : 'custom';
}

export type SelfHostedAddress = { meshIp: string; port: string | undefined } | { typed: string };

export function selfHostedBaseUrl(provider: SelfHostedProvider, address: SelfHostedAddress): { baseUrl: string } | { problem: string } {
  if ('typed' in address) {
    const normalised = normaliseBaseUrl(address.typed.trim());
    let url: URL;
    try {
      url = new URL(normalised);
    } catch {
      return { problem: `"${address.typed}" is not an address. Give it as http://host:${provider.defaultPort}.` };
    }
    return { baseUrl: url.pathname === '/' ? `${url.origin}/v1` : normalised };
  }
  const raw = address.port?.trim() ?? '';
  const port = raw === '' ? provider.defaultPort : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { problem: `"${raw}" is not a port. Give the port ${provider.label} listens on, from 1 to 65535 (${provider.defaultPort} unless you changed it).` };
  }
  return { baseUrl: `http://${address.meshIp}:${port}/v1` };
}

export type ModelListFailure =
  | { kind: 'unreachable'; reason: string }
  | { kind: 'refused'; status: number; text: string }
  | { kind: 'empty' };

export function selfHostedRefusal(provider: SelfHostedProvider, baseUrl: string, failure: ModelListFailure): string {
  const where = `${provider.label} at ${baseUrl}`;
  if (failure.kind === 'unreachable') {
    const url = new URL(baseUrl);
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    return `${where} could not be reached: ${failure.reason}. Check that it is running and listens on port ${port}.`;
  }
  if (failure.kind === 'empty') return `${where} serves no models yet. Load a model into it, then connect it again.`;
  if (failure.status === 401 || failure.status === 403) return `${where} refused the key. Give the ${provider.keyName} it was started with.`;
  return `${where} answered ${failure.status}: ${failure.text.slice(0, 200)}`;
}
