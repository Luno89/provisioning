import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Compose { services: Record<string, { ports?: string[] }> }

const root = new URL('../../', import.meta.url);
const published = (file: string, service: string): string[] => (parse(readFileSync(new URL(file, root), 'utf8')) as Compose).services[service]!.ports ?? [];

describe('root\'s image registry', () => {
  it('takes pushes on loopback alone, whatever root\'s compose env says, so only root\'s own processes write to it', () => {
    expect(published('docker-compose.registry.yml', 'registry-writer')).toEqual(['127.0.0.1:5000:5000', '127.0.0.1:5005:5002']);
  });

  it('is read on the mesh address bootstrap.sh writes, and on loopback alone until it has', () => {
    expect(published('docker-compose.registry.yml', 'registry-reader')).toEqual(['${REGISTRY_MESH_BIND:-127.0.0.1}:5001:5000', '127.0.0.1:5006:5002']);
  });
});
