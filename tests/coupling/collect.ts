import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TraceMap, type SourceMapInput } from '@jridgewell/trace-mapping';
import { mappedFunctions, type MappedRange, type V8Function } from './mapped.js';
import { ranIn, type RawCoverage } from './live.js';
import { chartRan } from './chart-trace.js';
import { shellRan, shellUnitRuns } from './shell-trace.js';
import { writeRan } from './ran-record.js';
import { blobHash } from './staged.js';

export interface Position { line: number; column: number }
export interface RanRange { start: Position; end: Position; count: number; fn?: string }
export interface Reached { programs: string[]; connected: boolean; listened: boolean }

export interface Ran { testFile: string; files: Record<string, RanRange[]>; hashes?: Record<string, string>; lock?: string; tags?: string[]; reached?: Reached }

interface V8Script { scriptId: string; url: string; functions: V8Function[] }
interface MappedScript { own: string; map: TraceMap; starts: number[]; bundle: boolean }
interface ScriptParsed { scriptId: string; url: string; sourceMapURL?: string }

const INLINE_MAP = /\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,([A-Za-z0-9+/=]+)\s*$/m;

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) === 10) starts.push(index + 1);
  return starts;
}

function generatedAt(starts: number[], offset: number): Position {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: offset - starts[low]! };
}

const madeInMemory = (url: string): boolean => url.startsWith('file://') && !existsSync(fileURLToPath(url));

const sourceFileOf = (source: string | null, root: string): string | undefined => {
  if (!source) return undefined;
  const path = source.startsWith('file://') ? fileURLToPath(source) : source;
  return isAbsolute(path) && existsSync(path) ? relative(root, path) : undefined;
};

export interface Collector {
  childEnv: Record<string, string>;
  part(): Promise<void>;
  take(testFile: string): Promise<void>;
  sample(label: string, out: string): Promise<void>;
}

export interface Collecting { dir: string; root: string; keep: (file: string) => boolean; shellTrace?: string; shellUnits?: string; chartTrace?: string; children?: string; lock?: string; tags?: string[]; reached?: () => Reached }

function measured(root: string, label: string, files: Record<string, RanRange[]>, options: Pick<Collecting, 'lock' | 'tags'>, reached?: Reached): Ran {
  const hashes: Record<string, string> = {};
  for (const file of [...Object.keys(files), label]) {
    const at = join(root, file);
    if (existsSync(at) && statSync(at).isFile()) hashes[file] = blobHash(readFileSync(at));
  }
  return { testFile: label, files, hashes, ...(options.lock ? { lock: options.lock } : {}), ...(options.tags ? { tags: options.tags } : {}), ...(reached ? { reached } : {}) };
}

export async function startCollecting(options: Collecting): Promise<Collector> {
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  const mapped = new Map<string, MappedScript | undefined>();
  const bundles = new Map<string, MappedScript>();
  const scriptOf = (url: string, scriptSource: string, bundle: boolean): MappedScript | undefined => {
    const inline = INLINE_MAP.exec(scriptSource)?.[1];
    if (!inline) return undefined;
    return { own: relative(options.root, fileURLToPath(url)), map: new TraceMap(JSON.parse(Buffer.from(inline, 'base64').toString('utf8')) as SourceMapInput), starts: lineStarts(scriptSource), bundle };
  };
  const learning: Promise<void>[] = [];
  session.on('Debugger.scriptParsed', ({ params }: { params: ScriptParsed }) => {
    if (!params.sourceMapURL?.startsWith('data:') || !madeInMemory(params.url)) return;
    learning.push(session.post('Debugger.getScriptSource', { scriptId: params.scriptId }).then(({ scriptSource }) => {
      const found = scriptOf(params.url, scriptSource, true);
      mapped.set(params.scriptId, found);
      if (found) bundles.set(params.url, found);
    }));
  });
  await session.post('Debugger.enable');
  await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  mkdirSync(options.dir, { recursive: true });
  const { children } = options;
  if (children) mkdirSync(children, { recursive: true });
  const childEnv: Record<string, string> = children
    ? { NODE_V8_COVERAGE: children, NODE_OPTIONS: `--enable-source-maps ${process.env.NODE_OPTIONS ?? ''}`.trim() }
    : {};
  const intoFiles = (into: Record<string, RanRange[]>, script: V8Script, found: MappedScript): void => {
    const fileOf = ({ source }: MappedRange): string | undefined => (found.bundle ? sourceFileOf(source, options.root) : found.own);
    for (const ranges of mappedFunctions(script.functions, found.map, (offset) => generatedAt(found.starts, offset))) {
      for (const one of ranges) {
        const file = fileOf(one);
        if (file !== undefined && options.keep(file)) (into[file] ??= []).push(one.range);
      }
    }
  };
  const childrenRan = (label: string, out: string): void => {
    if (!children || !existsSync(children)) return;
    readdirSync(children).filter((entry) => entry.endsWith('.json')).sort().forEach((name, index) => {
      const path = join(children, name);
      const coverage = JSON.parse(readFileSync(path, 'utf8')) as RawCoverage;
      const files = Object.fromEntries(Object.entries(ranIn(coverage, options.root)).filter(([file]) => options.keep(file)));
      for (const script of coverage.result) {
        const bundle = bundles.get(script.url);
        if (bundle) intoFiles(files, { scriptId: '', ...script }, bundle);
      }
      if (Object.keys(files).length > 0) writeRan(join(options.dir, out.replace(/\.json$/, `.child-${index}.json`)), measured(options.root, label, files, options));
      rmSync(path, { force: true });
    });
  };
  const mappedOf = async (script: V8Script): Promise<MappedScript | undefined> => {
    if (mapped.has(script.scriptId)) return mapped.get(script.scriptId);
    const own = script.url.startsWith('file://') ? relative(options.root, fileURLToPath(script.url)) : undefined;
    const wanted = own !== undefined && options.keep(own) && !madeInMemory(script.url);
    const found = wanted ? scriptOf(script.url, (await session.post('Debugger.getScriptSource', { scriptId: script.scriptId }) as { scriptSource: string }).scriptSource, false) : undefined;
    mapped.set(script.scriptId, found);
    return found;
  };
  let files: Record<string, RanRange[]> = {};
  const part = async (): Promise<void> => {
    const { result } = await session.post('Profiler.takePreciseCoverage') as { result: V8Script[] };
    await Promise.all(learning.splice(0));
    for (const script of result) {
      const found = await mappedOf(script);
      if (found) intoFiles(files, script, found);
    }
  };
  const write = async (label: string, out: string): Promise<void> => {
    await part();
    if (options.shellTrace) {
      Object.assign(files, shellRan(options.shellTrace, options.root));
      rmSync(options.shellTrace, { force: true });
    }
    if (options.chartTrace) {
      for (const [file, ranges] of Object.entries(chartRan(options.chartTrace))) (files[file] ??= []).push(...ranges);
      rmSync(options.chartTrace, { force: true });
    }
    writeRan(join(options.dir, out), measured(options.root, label, files, options, options.reached?.()));
    files = {};
    childrenRan(label, out);
    if (options.shellUnits) {
      for (const unit of shellUnitRuns(options.shellUnits, options.root)) writeRan(join(options.dir, `${unit.testFile.replace(/[^A-Za-z0-9.-]+/g, '_')}.${process.pid}.json`), unit);
      rmSync(options.shellUnits, { recursive: true, force: true });
    }
  };
  return {
    childEnv,
    part,
    async take(testFile) {
      const label = relative(options.root, testFile);
      await write(label, `${label.replace(/[^A-Za-z0-9.-]+/g, '_')}.json`);
      await session.post('Profiler.stopPreciseCoverage');
      session.disconnect();
    },
    sample: write,
  };
}
