import { closeSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import type { Ran, RanRange } from './collect.js';

const NEWLINE = 10;

function writeLines(path: string, ran: Ran): void {
  const fd = openSync(path, 'w');
  try {
    const { files: _files, ...head } = ran;
    writeSync(fd, `${JSON.stringify(head)}\n`);
    for (const [file, ranges] of Object.entries(ran.files)) writeSync(fd, `${JSON.stringify([file, ranges])}\n`);
  } finally {
    closeSync(fd);
  }
}

export function writeRan(path: string, ran: Ran): void {
  const writing = `${path}.${process.pid}.writing`;
  try {
    writeLines(writing, ran);
  } catch (err) {
    rmSync(writing, { force: true });
    throw err;
  }
  renameSync(writing, path);
}

function* linesOf(bytes: Buffer): Generator<string> {
  for (let start = 0; start < bytes.length;) {
    const found = bytes.indexOf(NEWLINE, start);
    const end = found < 0 ? bytes.length : found;
    if (end > start) yield bytes.toString('utf8', start, end);
    start = end + 1;
  }
}

export function readRan(path: string): Ran {
  const lines = linesOf(readFileSync(path));
  const head = lines.next();
  if (head.done) throw new Error(`${path} holds no record of a test file's run`);
  const header = JSON.parse(head.value) as Omit<Ran, 'files'>;
  const files: Record<string, RanRange[]> = {};
  for (const line of lines) {
    const [file, ranges] = JSON.parse(line) as [string, RanRange[]];
    files[file] = ranges;
  }
  return { ...header, files };
}
