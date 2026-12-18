import assert from 'node:assert/strict';
import axios, { type AxiosInstance } from 'axios';
import { devKubectl, devPortForward } from './dev-stack.js';
import type { SharedModel } from './shared-model.js';
import { tabbyTokens } from './tabby-tokens.js';

export interface GenerationCount { tokens: () => Promise<number>; stop: () => void }

export const generationTokensOf = (metrics: string): number =>
  metrics.split('\n').filter((line) => line.startsWith('vllm:generation_tokens_total')).reduce((sum, line) => sum + Number(line.split(' ').at(-1)), 0);

export async function servedMetrics(port: number, apiKey?: string): Promise<string> {
  const metrics = await axios.get(`http://127.0.0.1:${port}/metrics`, { proxy: false, responseType: 'text', ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}) });
  return String(metrics.data);
}

export async function forwardedServer(namespace: string, port: number, localPort: number): Promise<{ stop: () => void }> {
  const services = JSON.parse(await devKubectl(namespace, 'get', 'services', '-o', 'json')) as { items: { metadata: { name: string }; spec: { ports: { port: number }[] } }[] };
  const service = services.items.find((entry) => entry.spec.ports.some((served) => served.port === port));
  assert.ok(service, `no service on port ${port} in ${namespace}`);
  const forward = await devPortForward(namespace, `svc/${service.metadata.name}`, `${localPort}:${port}`);
  return { stop: () => { forward.stop(); } };
}

export async function radianceGenerated(api: AxiosInstance, deploymentId: string, namespace: string, localPort: number): Promise<GenerationCount> {
  const asked = await api.get(`/api/deployments/${deploymentId}/sign-in`);
  assert.equal(asked.status, 200, `asking for Radiance's API key answered ${asked.status}`);
  const [key] = (asked.data as { signIns: { password: string }[] }).signIns;
  assert.ok(key, 'Koala shows no API key for Radiance on asking');
  const forward = await forwardedServer(namespace, 8000, localPort);
  return { tokens: async () => generationTokensOf(await servedMetrics(localPort, key.password)), stop: forward.stop };
}

export async function sharedModelGenerated(shared: SharedModel, api: AxiosInstance, deploymentId: string, namespace: string, localPort: number): Promise<GenerationCount> {
  if (shared.appType === 'radiance') return radianceGenerated(api, deploymentId, namespace, localPort);
  return { tokens: () => tabbyTokens(namespace), stop: () => undefined };
}
