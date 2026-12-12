export const CONTAINER_ENDPOINTS = 'KOALA_CONTAINER_ENDPOINTS';

export interface Endpoint { host: string; port?: number }

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::', '[::]']);

const keyOf = (endpoint: Endpoint): string =>
  endpoint.port === undefined ? endpoint.host : `${LOOPBACK.has(endpoint.host) ? 'loopback' : endpoint.host}:${endpoint.port}`;

const listedIn = (env: NodeJS.ProcessEnv): string[] => (env[CONTAINER_ENDPOINTS] ?? '').split(',').filter(Boolean);

export function noteContainerEndpoint(env: NodeJS.ProcessEnv, endpoint: Endpoint): void {
  const listed = listedIn(env);
  const key = keyOf(endpoint);
  if (!listed.includes(key)) env[CONTAINER_ENDPOINTS] = [...listed, key].join(',');
}

export function isContainerEndpoint(env: NodeJS.ProcessEnv, target: Endpoint): boolean {
  const listed = listedIn(env);
  return listed.includes(target.host) || (target.port !== undefined && listed.includes(keyOf(target)));
}
