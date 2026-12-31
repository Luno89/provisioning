import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CHARTS_KEPT, keptCharts, type ChartHelm, type KeptCharts } from './kept-charts.js';

const PINS = [
  { name: 'loki', version: '7.3.0', source: 'https://charts.example/grafana' },
  { name: 'tempo', version: '1.24.4', source: 'https://charts.example/grafana' },
  { name: 'traefik', version: '41.4.0', source: 'https://charts.example/traefik/' },
];

const open: KeptCharts[] = [];
afterEach(async () => { for (const one of open.splice(0)) await one.close(); });

function aHelm(): ChartHelm & { pulled: string[] } {
  const pulled: string[] = [];
  return {
    pulled,
    pull: async ({ name, version, source }, into) => {
      pulled.push(`${source} ${name} ${version}`);
      await new Promise((done) => setImmediate(done));
      writeFileSync(join(into, `${name}-${version}.tgz`), `the chart ${name} ${version}`);
    },
    index: async (folder, url) => { writeFileSync(join(folder, 'index.yaml'), readdirSync(folder).filter((file) => file.endsWith('.tgz')).sort().map((file) => `${url}/${file}\n`).join('')); },
  };
}

const kept = async (helm: ChartHelm, folder: string): Promise<KeptCharts> => {
  const charts = await keptCharts({ helm, folder, pins: PINS });
  open.push(charts);
  return charts;
};

const text = async (url: string): Promise<string> => (await fetch(url)).text();

describe('the pinned charts kept on this computer', () => {
  it('are kept in the account\'s own home, not the throwaway one each test file is given', () => {
    expect(homedir()).not.toBe(userInfo().homedir);
    expect(CHARTS_KEPT).toBe(join(userInfo().homedir, '.cache', 'koala', 'charts'));
  });

  it('stand in for the repository that has them, each fetched once at its pinned version and then served from the folder', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'kept-charts-'));
    const helm = aHelm();
    const charts = await kept(helm, folder);
    const index = await text(`${charts.url}/charts.example/grafana/index.yaml`);
    expect(index).toBe(`${charts.url}/charts.example/grafana/loki-7.3.0.tgz\n${charts.url}/charts.example/grafana/tempo-1.24.4.tgz\n`);
    expect(await text(index.split('\n')[0]!)).toBe('the chart loki 7.3.0');
    expect(helm.pulled).toEqual(['https://charts.example/grafana loki 7.3.0', 'https://charts.example/grafana tempo 1.24.4']);

    const again = aHelm();
    const later = await kept(again, folder);
    expect(await text(`${later.url}/charts.example/grafana/tempo-1.24.4.tgz`)).toBe('the chart tempo 1.24.4');
    expect(await text(`${later.url}/charts.example/grafana/index.yaml`)).toContain('tempo-1.24.4.tgz');
    expect(again.pulled).toEqual([]);
  });

  it('are fetched once when two runs ask at the same moment', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'kept-charts-'));
    const helm = aHelm();
    const [first, second] = [await kept(helm, folder), await kept(helm, folder)];
    await Promise.all([first, second].map((one) => text(`${one.url}/charts.example/traefik/index.yaml`)));
    expect(helm.pulled).toEqual(['https://charts.example/traefik/ traefik 41.4.0']);
  });

  it('are fetched again when what is kept is no longer what was fetched', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'kept-charts-'));
    const helm = aHelm();
    const chart = await (await kept(helm, folder)).file('traefik');
    writeFileSync(chart, 'something else');
    expect(readFileSync(await (await kept(helm, folder)).file('traefik'), 'utf8')).toBe('the chart traefik 41.4.0');
    expect(helm.pulled).toHaveLength(2);
  });

  it('answers that it has no such repository, and says why when a chart cannot be fetched', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'kept-charts-'));
    const charts = await kept({ ...aHelm(), pull: async () => { throw new Error('no route to host'); } }, folder);
    expect((await fetch(`${charts.url}/elsewhere.example/index.yaml`)).status).toBe(404);
    const refused = await fetch(`${charts.url}/charts.example/traefik/index.yaml`);
    expect(refused.status).toBe(502);
    expect(await refused.text()).toBe('the chart traefik 41.4.0 could not be fetched from https://charts.example/traefik/: no route to host');
    await expect(charts.file('nothing')).rejects.toThrow('dependencies.pins.json pins no chart nothing');
  });
});
