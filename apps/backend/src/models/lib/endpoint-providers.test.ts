import { describe, expect, it } from 'vitest';
import { ENDPOINT_PROVIDERS, endpointProviderOf, providerOfEndpoint, selfHostedBaseUrl, selfHostedRefusal, type SelfHostedProvider } from './endpoint-providers.js';

const radiance = endpointProviderOf('radiance') as SelfHostedProvider;

describe('the provider catalogue', () => {
  it('describes each provider once, Radiance among them as a server of the person\'s own on port 8000', () => {
    const keys = ENDPOINT_PROVIDERS.map((provider) => provider.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(radiance).toMatchObject({ kind: 'self-hosted', label: 'Radiance', defaultPort: 8000, keyName: 'RADIANCE_API_KEY' });
    expect(endpointProviderOf('acme')).toBeUndefined();
  });

  it('says what each provider needs to be set up', () => {
    expect(Object.fromEntries(ENDPOINT_PROVIDERS.map((provider) => [provider.key, provider.needs]))).toEqual({
      openrouter: 'an API key',
      groq: 'an API key',
      together: 'an API key',
      mistral: 'an API key',
      radiance: 'its address and its key',
      custom: 'an endpoint address and a model name',
    });
  });

  it('tells whose a stored endpoint is: its own provider, else the hosted one at its address, else custom', () => {
    expect(providerOfEndpoint({ provider: 'radiance', baseUrl: 'http://100.64.0.7:8000/v1' })).toBe('radiance');
    expect(providerOfEndpoint({ baseUrl: 'https://api.groq.com/openai/v1' })).toBe('groq');
    expect(providerOfEndpoint({ baseUrl: 'https://models.example.com/v1' })).toBe('custom');
  });
});

describe('where a Radiance is', () => {
  it('is its machine\'s mesh address on the port given, 8000 when none is', () => {
    expect(selfHostedBaseUrl(radiance, { meshIp: '100.64.0.7', port: undefined })).toEqual({ baseUrl: 'http://100.64.0.7:8000/v1' });
    expect(selfHostedBaseUrl(radiance, { meshIp: '100.64.0.7', port: ' ' })).toEqual({ baseUrl: 'http://100.64.0.7:8000/v1' });
    expect(selfHostedBaseUrl(radiance, { meshIp: '100.64.0.7', port: '9100' })).toEqual({ baseUrl: 'http://100.64.0.7:9100/v1' });
  });

  it('refuses a port that is not one, saying which to give', () => {
    for (const port of ['0', '65536', '80.5', 'http']) {
      expect(selfHostedBaseUrl(radiance, { meshIp: '100.64.0.7', port })).toEqual({ problem: `"${port}" is not a port. Give the port Radiance listens on, from 1 to 65535 (8000 unless you changed it).` });
    }
  });

  it('takes a typed address as the server, adding its /v1, or as its API already', () => {
    expect(selfHostedBaseUrl(radiance, { typed: 'http://gpu.example.com:8000' })).toEqual({ baseUrl: 'http://gpu.example.com:8000/v1' });
    expect(selfHostedBaseUrl(radiance, { typed: 'http://gpu.example.com:8000/' })).toEqual({ baseUrl: 'http://gpu.example.com:8000/v1' });
    expect(selfHostedBaseUrl(radiance, { typed: 'http://gpu.example.com:8000/v1/' })).toEqual({ baseUrl: 'http://gpu.example.com:8000/v1' });
    expect(selfHostedBaseUrl(radiance, { typed: 'http://gpu.example.com:8000/v1/chat/completions' })).toEqual({ baseUrl: 'http://gpu.example.com:8000/v1' });
    expect(selfHostedBaseUrl(radiance, { typed: 'gpu box' })).toEqual({ problem: '"gpu box" is not an address. Give it as http://host:8000.' });
  });
});

describe('why a Radiance could not be connected', () => {
  const at = 'http://100.64.0.7:8000/v1';

  it('says to check it runs on its port when nothing answers', () => {
    expect(selfHostedRefusal(radiance, at, { kind: 'unreachable', reason: 'it refused the connection (ECONNREFUSED)' }))
      .toBe('Radiance at http://100.64.0.7:8000/v1 could not be reached: it refused the connection (ECONNREFUSED). Check that it is running and listens on port 8000.');
    expect(selfHostedRefusal(radiance, 'https://gpu.example.com/v1', { kind: 'unreachable', reason: 'x' })).toMatch(/listens on port 443\.$/);
  });

  it('names the key to give when the key is refused', () => {
    for (const status of [401, 403]) {
      expect(selfHostedRefusal(radiance, at, { kind: 'refused', status, text: '' })).toBe('Radiance at http://100.64.0.7:8000/v1 refused the key. Give the RADIANCE_API_KEY it was started with.');
    }
  });

  it('says what it answered otherwise, and to load a model when it serves none', () => {
    expect(selfHostedRefusal(radiance, at, { kind: 'refused', status: 500, text: 'x'.repeat(300) })).toBe(`Radiance at http://100.64.0.7:8000/v1 answered 500: ${'x'.repeat(200)}`);
    expect(selfHostedRefusal(radiance, at, { kind: 'empty' })).toBe('Radiance at http://100.64.0.7:8000/v1 serves no models yet. Load a model into it, then connect it again.');
  });
});
