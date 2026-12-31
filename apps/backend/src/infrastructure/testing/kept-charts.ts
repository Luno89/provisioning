import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { KUBE_TOOLS } from '@koala/provision';
import { locked } from '../../../../../tests/lib/file-lock.js';
import { nodeProcesses } from '../../platform/index.js';
import { localKube } from './cluster-access.js';

export interface ChartPin { name: string; version: string; source: string }

export interface ChartHelm {
  pull(pin: ChartPin, into: string): Promise<void>;
  index(folder: string, url: string): Promise<void>;
}

export interface KeptCharts {
  url: string;
  file(name: string): Promise<string>;
  close(): Promise<void>;
}

export const CHARTS_KEPT = join(userInfo().homedir, '.cache', 'koala', 'charts');

const pinnedCharts = (): ChartPin[] =>
  (JSON.parse(readFileSync(new URL('../../../../../dependencies.pins.json', import.meta.url), 'utf8')) as { components: (ChartPin & { kind: string })[] }).components
    .filter((pin) => pin.kind === 'chart');

const realHelm: ChartHelm = {
  async pull({ name, version, source }, into) {
    const from = source.startsWith('oci://') ? [`${source}/${name}`] : [name, '--repo', source];
    const pulled = await nodeProcesses.run({ command: KUBE_TOOLS.helm, args: ['pull', ...from, '--version', version, '--destination', into] });
    if (pulled.code !== 0) throw new Error(pulled.stderr.trim() || `helm pull exited ${pulled.code}`);
  },
  index: (folder, url) => localKube.indexCharts(folder, url),
};

const repositoryPath = (source: string): string => source.replace(/^https?:\/\//, '').replace(/\/+$/, '');

const digestOf = async (file: string): Promise<string> => createHash('sha256').update(await readFile(file)).digest('hex');

async function keptChart(helm: ChartHelm, folder: string, pin: ChartPin): Promise<string> {
  const file = join(folder, `${pin.name}-${pin.version}.tgz`);
  const digest = `${file}.sha256`;
  await mkdir(folder, { recursive: true });
  return locked(`${file}.lock`, `the chart ${pin.name} ${pin.version}`, async () => {
    if (existsSync(file) && existsSync(digest) && await digestOf(file) === (await readFile(digest, 'utf8')).trim()) return file;
    console.log(`    fetching the chart ${pin.name} ${pin.version}, kept in ${folder}`);
    const into = mkdtempSync(join(folder, '.fetching-'));
    try {
      await helm.pull(pin, into);
      const fetched = join(into, basename(file));
      await writeFile(digest, `${await digestOf(fetched)}\n`);
      await rename(fetched, file);
    } catch (failure) {
      throw new Error(`the chart ${pin.name} ${pin.version} could not be fetched from ${pin.source}: ${(failure as Error).message}`, { cause: failure });
    } finally {
      await rm(into, { recursive: true, force: true });
    }
    return file;
  });
}

export async function keptCharts({ helm = realHelm, folder = CHARTS_KEPT, pins = pinnedCharts() }: { helm?: ChartHelm; folder?: string; pins?: readonly ChartPin[] } = {}): Promise<KeptCharts> {
  const served = mkdtempSync(join(tmpdir(), 'koala-kept-charts-'));
  const ready = new Map<string, Promise<void>>();

  const prepare = async (repository: string, charts: readonly ChartPin[]): Promise<void> => {
    const place = join(served, repository);
    await mkdir(place, { recursive: true });
    for (const pin of charts) {
      const file = await keptChart(helm, folder, pin);
      await copyFile(file, join(place, basename(file)));
    }
    await helm.index(place, `${url}/${repository}`);
  };

  const answer = async (path: string): Promise<{ status: number; body: Buffer | string }> => {
    const repository = path.slice(0, path.lastIndexOf('/'));
    const charts = pins.filter((pin) => repositoryPath(pin.source) === repository);
    if (charts.length === 0) return { status: 404, body: `no pinned chart comes from ${repository}` };
    const preparing = ready.get(repository) ?? prepare(repository, charts);
    ready.set(repository, preparing);
    try {
      await preparing;
    } catch (failure) {
      return { status: 502, body: (failure as Error).message };
    }
    const file = join(served, repository, basename(path));
    return existsSync(file) ? { status: 200, body: await readFile(file) } : { status: 404, body: `${basename(path)} is not a chart dependencies.pins.json pins from ${repository}` };
  };

  const server = createServer((req, res) => {
    void answer(decodeURIComponent((req.url ?? '/').slice(1))).then(({ status, body }) => { res.writeHead(status).end(body); }, (failure: unknown) => { res.writeHead(500).end(String(failure)); });
  });
  await new Promise<void>((listening) => { server.listen(0, '127.0.0.1', listening); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    async file(name) {
      const pin = pins.find((one) => one.name === name);
      if (!pin) throw new Error(`dependencies.pins.json pins no chart ${name}`);
      return keptChart(helm, folder, pin);
    },
    close: () => new Promise((closed) => { server.close(() => { closed(); }); server.closeAllConnections(); }),
  };
}
