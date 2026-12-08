import { describe, expect, it } from 'vitest';
import { nodePortsOf } from './node-ports.js';

describe('the node ports a cluster hands out', () => {
  it('lists every TCP node port of NodePort and LoadBalancer services, and nothing else', () => {
    expect(nodePortsOf({
      items: [
        { metadata: { namespace: 'traefik', name: 'traefik' }, spec: { type: 'NodePort', ports: [{ nodePort: 31443, protocol: 'TCP' }, { nodePort: 30080 }] } },
        { metadata: { namespace: 'game', name: 'valheim' }, spec: { type: 'NodePort', ports: [{ nodePort: 30456, protocol: 'UDP' }] } },
        { metadata: { namespace: 'default', name: 'kubernetes' }, spec: { type: 'ClusterIP', ports: [{ protocol: 'TCP' }] } },
        { metadata: { namespace: 'x', name: 'lb' }, spec: { type: 'LoadBalancer', ports: [{ nodePort: 32001 }] } },
      ],
    })).toEqual([
      { service: 'traefik/traefik', port: 30080 },
      { service: 'x/lb', port: 32001 },
      { service: 'traefik/traefik', port: 31443 },
    ].sort((a, b) => a.port - b.port));
    expect(nodePortsOf(undefined)).toEqual([]);
  });
});
