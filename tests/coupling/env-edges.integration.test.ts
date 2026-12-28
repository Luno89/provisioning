import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chartEnv, envChannels } from './env-edges.js';
import { buildGraph, isTest } from './graph.js';
import { unitsRanBy } from './join.js';
import { chartRan } from './chart-trace.js';
import { freshPlaces } from '../lib/fresh-places.js';
import { writeFileSync } from 'node:fs';

const aPlace = freshPlaces('env-edges-');
const ROOT = join(import.meta.dirname, 'fixture-http');
const graph = buildGraph({
  projects: [{ tsconfig: join(ROOT, 'tsconfig.json'), owns: () => true, readers: envChannels }],
  root: ROOT,
  calledFrom: (file) => !isTest(file),
  extraEnds: chartEnv(ROOT, 'chart', [[]]),
});

describe('env edges', () => {
  it('join each name the chart sets on Koala\'s own containers to the code that reads it, however it reads it', () => {
    expect(graph.edges.filter((edge) => edge.through === 'env').map((edge) => `${edge.site.file}:${edge.site.line} → ${edge.to.map((id) => graph.units[id]!.name).sort().join(' | ')}`).sort()).toEqual([
      'chart/templates/app.yaml:18 → settings',
      'chart/templates/app.yaml:22 → dbUrl',
      'chart/templates/app.yaml:24 → (anonymous)',
      'chart/templates/configmap-env.yaml:6 → settings',
    ]);
  });

  it('name what the chart sets that nothing reads, never a name only Kubernetes expands or another image\'s', () => {
    expect(graph.unmatched.filter((end) => end.side === 'sends').map((end) => end.name)).toEqual(['NOBODY_READS']);
  });

  it('count a line the chart sets as run by the test that rendered it, and a line no test rendered as run by none', () => {
    const trace = join(aPlace(), 'chart.trace');
    writeFileSync(trace, 'chart/templates/app.yaml:18\nchart/templates/app.yaml:18\nchart/templates/configmap-env.yaml:6\n');
    const ranBy = unitsRanBy(graph, [{ testFile: 'renders.integration.test.ts', files: chartRan(trace) }]);
    const chartUnits = Object.values(graph.units).filter((unit) => unit.name === 'chart');
    expect(Object.fromEntries(chartUnits.map((unit) => [`${unit.file}:${unit.line}`, ranBy.get(unit.id) ?? []]))).toMatchObject({
      'chart/templates/app.yaml:18': ['renders.integration.test.ts'],
      'chart/templates/app.yaml:22': [],
      'chart/templates/app.yaml:24': [],
      'chart/templates/configmap-env.yaml:6': ['renders.integration.test.ts'],
    });
  });
});
