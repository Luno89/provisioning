import { v4 as uuidv4 } from 'uuid';
import { ignore } from '@koala/engine-core/failures';
import { type Database, decryptValue, encryptValue, failureOf, isRecord, listAt, type ModelEndpointMetadata, type SecretKey } from '../../platform/index.js';
import type { CredentialService } from '../../infrastructure/index.js';
import {
  ENDPOINT_PROVIDERS, endpointProviderOf, providerOfEndpoint, selfHostedBaseUrl, selfHostedRefusal,
  type EndpointProvider, type HostedProvider, type SelfHostedAddress, type SelfHostedProvider,
} from '../lib/endpoint-providers.js';
import type { EndpointRules } from '../lib/endpoint-url-safety.js';
import { buildIntelligenceIndex, intelligenceFor } from '../lib/intelligence-index.js';
import { aaModelOf, listedModels, type ListedModel } from '../lib/model-list.js';
import { checkEndpointAddress } from './endpoint-address.js';

const AA_MODELS_URL = 'https://artificialanalysis.ai/api/v2/data/llms/models';

export type Credentials = Pick<CredentialService, 'resolveCredentials'>;

export type ProviderStatus = EndpointProvider & { provider: string; modelCount: number; hasKey: boolean };

export interface ConnectRequest {
  provider?: string | undefined;
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  model?: string | undefined;
  machineId?: string | undefined;
  port?: string | undefined;
}

export type Refusal = { error: string; status: 400 | 404 };

export interface RefreshAnswer {
  updated: number;
  added: number;
  unmatched: number;
  total: number;
  scored: number;
  scoresAvailable: number;
  scoresNotRead?: string;
}

type Listing = { models: ListedModel[] } | { unreachable: string } | { status: number; text: string };

type Scores = { scores: Map<string, number>; notRead?: string };

const unknown = (provider: string | undefined): Refusal => ({ status: 400, error: `Unknown provider: ${provider}` });

async function listModels(baseUrl: string, apiKey: string | undefined): Promise<Listing> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, { headers });
  } catch (err) {
    return { unreachable: failureOf(err).reason };
  }
  if (!res.ok) {
    const text = await res.text().catch(ignore('a refusal whose body cannot be read is reported by its status alone')) ?? '';
    return { status: res.status, text };
  }
  return { models: listedModels(await res.json()) };
}

function listingRefusal(provider: EndpointProvider, baseUrl: string, listing: Exclude<Listing, { models: ListedModel[] }>): Refusal {
  if (provider.kind === 'self-hosted') {
    return { status: 400, error: selfHostedRefusal(provider, baseUrl, 'unreachable' in listing ? { kind: 'unreachable', reason: listing.unreachable } : { kind: 'refused', status: listing.status, text: listing.text }) };
  }
  if ('unreachable' in listing) return { status: 400, error: listing.unreachable };
  return { status: 400, error: `Provider returned ${listing.status}: ${listing.text.slice(0, 200)}` };
}

export class EndpointProviders {
  constructor(
    private db: Pick<Database, 'models' | 'machines'>,
    private dataKey: SecretKey,
    private rules: EndpointRules,
    private modelsChanged: (ownerId: string) => void,
    private credentials?: Credentials | undefined,
  ) {}

  private async mine(userId: string): Promise<ModelEndpointMetadata[]> {
    return (await this.db.models.getModelEndpoints()).filter((e) => e.ownerId === userId);
  }

  async list(userId: string): Promise<ProviderStatus[]> {
    const mine = await this.mine(userId);
    return ENDPOINT_PROVIDERS.map((provider) => {
      const models = mine.filter((row) => providerOfEndpoint(row) === provider.key);
      return { ...provider, provider: provider.key, modelCount: models.length, hasKey: models.some((row) => Boolean(row.apiKeyEnc)) };
    });
  }

  async connect(userId: string, request: ConnectRequest): Promise<{ endpoints: ModelEndpointMetadata[] } | Refusal> {
    if (!request.provider) return { status: 400, error: 'provider is required' };
    const provider = endpointProviderOf(request.provider);
    if (!provider) return unknown(request.provider);
    if (provider.kind === 'custom') return this.connectCustom(userId, request);
    if (provider.kind === 'self-hosted') return this.connectSelfHosted(userId, provider, request);
    return this.connectHosted(userId, provider, request.apiKey);
  }

  async connectWithKey(userId: string, providerKey: string, apiKey: string): Promise<{ endpoints: ModelEndpointMetadata[] } | Refusal> {
    const provider = endpointProviderOf(providerKey);
    if (provider?.kind !== 'hosted') return unknown(providerKey);
    return this.connectHosted(userId, provider, apiKey);
  }

  private async connectCustom(userId: string, request: ConnectRequest): Promise<{ endpoints: ModelEndpointMetadata[] } | Refusal> {
    if (!request.baseUrl) return { status: 400, error: 'baseUrl is required for custom endpoints' };
    if (!request.model) return { status: 400, error: 'model is required for custom endpoints' };
    const baseUrl = request.baseUrl.replace(/\/$/, '');
    const { model, apiKey } = request;
    const label = apiKey ? `Custom · ${model}` : model;
    const found = (await this.mine(userId)).find((e) => e.name === label && e.baseUrl === baseUrl && e.model === model);
    if (!found) {
      await this.db.models.saveModelEndpoint({
        id: uuidv4(),
        ownerId: userId,
        name: label,
        baseUrl,
        model,
        ...(apiKey ? { apiKeyEnc: encryptValue(apiKey, this.dataKey) } : {}),
        createdAt: new Date().toISOString(),
      });
      this.modelsChanged(userId);
    }
    return { endpoints: await this.mine(userId) };
  }

  private async connectHosted(userId: string, provider: HostedProvider, apiKey: string | undefined): Promise<{ endpoints: ModelEndpointMetadata[] } | Refusal> {
    if (provider.modelListAuth && !apiKey) return { status: 400, error: 'API key is required for this provider' };
    const listing = await listModels(provider.baseUrl, provider.modelListAuth ? apiKey : undefined);
    if (!('models' in listing)) return listingRefusal(provider, provider.baseUrl, listing);
    if (listing.models.length === 0) return { status: 400, error: 'No models returned from provider' };
    return this.replaceModels(userId, provider, provider.baseUrl, listing.models, apiKey, false);
  }

  private async addressOf(userId: string, provider: SelfHostedProvider, request: ConnectRequest): Promise<SelfHostedAddress | Refusal> {
    if (request.machineId) {
      const machine = (await this.db.machines.getLocalAgentDevices()).find((m) => m.id === request.machineId && m.ownerId === userId);
      if (!machine) return { status: 400, error: `That machine is not one of yours. Pick one under My Machines, or type ${provider.label}'s address.` };
      if (!machine.meshIp) return { status: 400, error: `${machine.name} has no mesh address yet. Wait until it shows as joined under My Machines, or type ${provider.label}'s address.` };
      return { meshIp: machine.meshIp, port: request.port };
    }
    if (request.baseUrl) return { typed: request.baseUrl };
    return { status: 400, error: `Pick the machine ${provider.label} runs on, or type its address.` };
  }

  private async connectSelfHosted(userId: string, provider: SelfHostedProvider, request: ConnectRequest): Promise<{ endpoints: ModelEndpointMetadata[] } | Refusal> {
    const address = await this.addressOf(userId, provider, request);
    if ('error' in address) return address;
    const composed = selfHostedBaseUrl(provider, address);
    if ('problem' in composed) return { status: 400, error: composed.problem };
    const { baseUrl } = composed;
    const checked = await checkEndpointAddress(this.db, userId, baseUrl, this.rules);
    if (checked.refusal) return { status: 400, error: `${provider.label} at ${baseUrl} cannot be used: ${checked.refusal.reason}` };
    const listing = await listModels(baseUrl, request.apiKey);
    if (!('models' in listing)) return listingRefusal(provider, baseUrl, listing);
    if (listing.models.length === 0) return { status: 400, error: selfHostedRefusal(provider, baseUrl, { kind: 'empty' }) };
    return this.replaceModels(userId, provider, baseUrl, listing.models, request.apiKey, checked.mesh);
  }

  private async replaceModels(userId: string, provider: HostedProvider | SelfHostedProvider, baseUrl: string, models: ListedModel[], apiKey: string | undefined, mesh: boolean): Promise<{ endpoints: ModelEndpointMetadata[] }> {
    for (const e of await this.mine(userId)) {
      if (e.baseUrl === baseUrl && providerOfEndpoint(e) === provider.key) await this.db.models.deleteModelEndpoint(e.id);
    }
    for (const m of models) {
      await this.db.models.saveModelEndpoint({
        id: uuidv4(),
        ownerId: userId,
        name: `${provider.label} · ${m.id}`,
        baseUrl,
        ...(provider.kind === 'self-hosted' ? { provider: provider.key } : {}),
        model: m.id,
        ...(apiKey ? { apiKeyEnc: encryptValue(apiKey, this.dataKey) } : {}),
        ...(mesh ? { isMesh: true } : {}),
        ...(m.contextTokens ? { contextTokens: m.contextTokens } : {}),
        ...(m.pricing ? { pricing: m.pricing } : {}),
        createdAt: new Date().toISOString(),
      });
    }
    this.modelsChanged(userId);
    return { endpoints: await this.mine(userId) };
  }

  private async intelligenceIndex(userId: string): Promise<Scores> {
    const none = (notRead: string): Scores => ({ scores: new Map(), notRead });
    let apiKey: unknown;
    try {
      apiKey = (await this.credentials?.resolveCredentials(userId, 'artificialanalysis'))?.env.ARTIFICIALANALYSIS_API_KEY;
    } catch (err) {
      return none(`your Artificial Analysis key could not be read: ${(err as Error).message}`);
    }
    if (!apiKey) return none('no Artificial Analysis key is saved');
    let res: Response;
    try {
      res = await fetch(AA_MODELS_URL, { headers: { accept: 'application/json', 'x-api-key': String(apiKey) } });
    } catch (err) {
      return none(`Artificial Analysis could not be reached: ${failureOf(err).reason}`);
    }
    if (!res.ok) return none(`Artificial Analysis answered ${res.status}`);
    const body: unknown = await res.json();
    return { scores: buildIntelligenceIndex(listAt(body, 'data').filter(isRecord).map(aaModelOf)) };
  }

  async refresh(userId: string, providerKey: string): Promise<RefreshAnswer | Refusal> {
    const provider = endpointProviderOf(providerKey);
    if (!provider) return unknown(providerKey);
    const rows = (await this.mine(userId)).filter((e) => providerOfEndpoint(e) === provider.key);
    if (rows.length === 0) return { status: 404, error: `${provider.label} is not set up on this account` };

    const servers = [...new Set(rows.map((row) => row.baseUrl))].map((baseUrl) => ({ baseUrl, rows: rows.filter((row) => row.baseUrl === baseUrl) }));
    const read: { baseUrl: string; rows: ModelEndpointMetadata[]; models: ListedModel[]; apiKeyEnc: string | undefined; mesh: boolean }[] = [];
    for (const server of servers) {
      const apiKeyEnc = server.rows.find((row) => row.apiKeyEnc)?.apiKeyEnc;
      const checked = provider.kind === 'hosted' ? { mesh: false } : await checkEndpointAddress(this.db, userId, server.baseUrl, this.rules);
      if (checked.refusal) return { status: 400, error: `${provider.label} at ${server.baseUrl} cannot be used: ${checked.refusal.reason}` };
      const sendsKey = provider.kind !== 'hosted' || provider.modelListAuth;
      const listing = await listModels(server.baseUrl, sendsKey && apiKeyEnc ? decryptValue(apiKeyEnc, this.dataKey) : undefined);
      if (!('models' in listing)) return listingRefusal(provider, server.baseUrl, listing);
      read.push({ ...server, models: listing.models, apiKeyEnc, mesh: checked.mesh });
    }

    const { scores, notRead } = await this.intelligenceIndex(userId);
    let updated = 0;
    let added = 0;
    let scored = 0;
    for (const server of read) {
      const fresh = new Map(server.models.map((m) => [m.id, m]));
      for (const row of server.rows) {
        const match = row.model ? fresh.get(row.model) : undefined;
        if (!match) continue;
        const intelligence = row.model ? intelligenceFor(row.model, scores) : undefined;
        if (intelligence !== undefined) scored++;
        await this.db.models.saveModelEndpoint({
          ...row,
          ...(match.contextTokens ? { contextTokens: match.contextTokens } : {}),
          ...(match.pricing ? { pricing: match.pricing } : {}),
          ...(intelligence !== undefined ? { intelligence } : {}),
        });
        updated++;
      }
      if (provider.kind === 'custom') continue;
      const stored = new Set(server.rows.map((row) => row.model));
      for (const m of server.models.filter((listed) => !stored.has(listed.id))) {
        const intelligence = intelligenceFor(m.id, scores);
        if (intelligence !== undefined) scored++;
        await this.db.models.saveModelEndpoint({
          id: uuidv4(),
          ownerId: userId,
          name: `${provider.label} · ${m.id}`,
          baseUrl: server.baseUrl,
          ...(provider.kind === 'self-hosted' ? { provider: provider.key } : {}),
          model: m.id,
          ...(server.apiKeyEnc ? { apiKeyEnc: server.apiKeyEnc } : {}),
          ...(server.mesh ? { isMesh: true } : {}),
          ...(m.contextTokens ? { contextTokens: m.contextTokens } : {}),
          ...(m.pricing ? { pricing: m.pricing } : {}),
          ...(intelligence !== undefined ? { intelligence } : {}),
          createdAt: new Date().toISOString(),
        });
        added++;
      }
    }
    if (added > 0) this.modelsChanged(userId);
    return { updated, added, unmatched: rows.length - updated, total: rows.length, scored, scoresAvailable: scores.size, ...(notRead ? { scoresNotRead: notRead } : {}) };
  }

  async remove(userId: string, providerKey: string): Promise<{ removed: number } | Refusal> {
    const provider = endpointProviderOf(providerKey);
    if (!provider) return unknown(providerKey);
    let removed = 0;
    for (const e of await this.mine(userId)) {
      if (providerOfEndpoint(e) !== provider.key) continue;
      await this.db.models.deleteModelEndpoint(e.id);
      removed++;
    }
    if (removed > 0) this.modelsChanged(userId);
    return { removed };
  }
}
