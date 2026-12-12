import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { ExtraEnd } from './graph.js';

const URL_AT = /(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|https?:\/\/[^/"'\s]+)(\/[^"'\s?]*)/g;
const FETCHED_CALL = /(?:^|[;&|({]\s*|\b(?:if|then|do|while|until)\s+|!\s*)fetched\s/;
const DATA = /\s(-d|--data(-binary|-raw|-urlencode)?|-F|--form|--json)\s/;
const FUNCTION = /^\s*(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(\)\s*\{?\s*$/;

interface Command { text: string; line: number }

function commandsOf(text: string): Command[] {
  const lines = text.split('\n');
  const commands: Command[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const start = at;
    let joined = lines[at]!;
    while (joined.endsWith('\\') && at + 1 < lines.length) {
      at += 1;
      joined = `${joined.slice(0, -1)} ${lines[at]!.trim()}`;
    }
    if (!/^\s*#/.test(joined)) commands.push({ text: joined, line: start + 1 });
  }
  return commands;
}

interface Span { name: string; from: number; to: number }

export const functionsOf = (lines: readonly string[]): Span[] => {
  const spans: Span[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const found = FUNCTION.exec(lines[at]!);
    if (!found) continue;
    const close = lines.findIndex((line, index) => index > at && /^\}\s*$/.test(line));
    if (close === -1) continue;
    spans.push({ name: found[1]!, from: at + 1, to: close + 1 });
    at = close;
  }
  return spans;
};

const unitAt = (lines: readonly string[], functions: readonly Span[], line: number): Span & { lines: number[] } => {
  const holding = functions.find((span) => span.from <= line && span.to >= line);
  const span = holding ?? { name: '(script)', from: 1, to: lines.at(-1) === '' ? lines.length - 1 : lines.length };
  const own = Array.from({ length: span.to - span.from + 1 }, (_, index) => span.from + index);
  return { ...span, lines: holding ? own : own.filter((at) => !functions.some((inner) => inner.from <= at && inner.to >= at)) };
};

export function shellEnds(root: string, file: string): ExtraEnd[] {
  const text = readFileSync(join(root, file), 'utf8');
  const lines = text.split('\n');
  const ends: ExtraEnd[] = [];
  const functions = functionsOf(lines);
  for (const command of commandsOf(text)) {
    if (!/\bcurl\b/.test(command.text) && !FETCHED_CALL.test(command.text.trim())) continue;
    const method = /\s(?:-X|--request)\s+([A-Z]+)/.exec(command.text)?.[1] ?? (DATA.test(command.text) ? 'POST' : 'GET');
    for (const found of command.text.matchAll(URL_AT)) {
      const path = found[1]!.replace(/\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*/g, ':*').replace(/\/+$/, '') || '/';
      if (!path.startsWith('/api/') && !/^\/[a-z-]+\.sh$/.test(path)) continue;
      const unit = unitAt(lines, functions, command.line);
      ends.push({ unit: { file, line: unit.from, name: unit.name, ends: unit.to, lines: unit.lines }, at: command.line, kind: 'http', name: `${method} ${path}`, side: 'sends' });
    }
  }
  return ends;
}

export function shellScripts(root: string, folder: string): string[] {
  return readdirSync(join(root, folder)).flatMap((entry) => {
    const path = join(root, folder, entry);
    if (statSync(path).isDirectory()) return entry === 'node_modules' ? [] : shellScripts(root, relative(root, path));
    return entry.endsWith('.sh') ? [relative(root, path)] : [];
  });
}
