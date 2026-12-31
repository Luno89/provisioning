import { dirname, join, normalize } from 'node:path';
import ts from 'typescript';
import type { Change } from './impact.js';
import type { LineSpan } from './v2.js';

export interface TestCodeWorld {
  files: readonly string[];
  named: readonly string[];
  roots: readonly string[];
  known: readonly string[];
  read: (file: string) => string;
  resolve: (from: string, specifier: string) => string | undefined;
}

export interface TestCode {
  reaching: (changed: readonly string[], change?: Change) => string[];
  naming: (files: readonly string[]) => string[];
  using: (changed: readonly string[], change?: Change) => Change;
}

interface Piece { from: number; to: number; names: string[]; mentions: Set<string>; calledOnLoad: Set<string>; runsOnLoad: boolean; loads: string[]; paths: string[] }
interface Imported { from: number; to: number; file: string | undefined; names: Array<{ local: string; name: string }>; type: boolean }
interface Again { from: number; to: number; file: string; names: Array<{ as: string; name: string }> | undefined }
interface Shape { pieces: Piece[]; imports: Imported[]; again: Again[]; exports: Map<string, string[]>; loadsAny: boolean }

const CODE = /\.(ts|tsx|mts|mjs|js|cjs)$/;
const TEST = /\.test\.(ts|tsx|mjs)$/;
const FIXTURE = /^fixture-/;
const HARMLESS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'RegExp', 'URL', 'Symbol', 'fileURLToPath', 'join', 'resolve', 'dirname']);
const EVERY = '*';

function boundNames(name: ts.BindingName): string[] {
  return ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)));
}

function declaredBy(statement: ts.Node): string[] {
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.flatMap((one) => boundNames(one.name));
  if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) return [statement.name.text];
  return [];
}

function scopeOf(node: ts.Node): string[] {
  if (ts.isFunctionLike(node)) return [...node.parameters.flatMap((one) => boundNames(one.name)), ...(ts.isFunctionExpression(node) && node.name ? [node.name.text] : [])];
  if (ts.isBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) return node.statements.flatMap(declaredBy);
  if ((ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) && node.initializer && ts.isVariableDeclarationList(node.initializer)) return node.initializer.declarations.flatMap((one) => boundNames(one.name));
  if (ts.isCatchClause(node) && node.variableDeclaration) return boundNames(node.variableDeclaration.name);
  return [];
}

const onlyNamed = (node: ts.Identifier): boolean => {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  return (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isJsxAttribute(parent)) && parent.name === node;
};

const textOf = (node: ts.Node): string | undefined =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isTemplateHead(node) ? node.text : undefined;

const exported = (statement: ts.Statement): boolean => ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((one) => one.kind === ts.SyntaxKind.ExportKeyword);
const byDefault = (statement: ts.Statement): boolean => ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((one) => one.kind === ts.SyntaxKind.DefaultKeyword);
const ambient = (statement: ts.Statement): boolean => ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || (ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((one) => one.kind === ts.SyntaxKind.DeclareKeyword));

type NamedFiles = (from: string, literal: string) => string[];

function pieceOf(statement: ts.Statement, file: string, named: NamedFiles, loaded: (specifier: string) => string[], anyLoaded: () => void): Omit<Piece, 'from' | 'to'> {
  const names = ts.isExportAssignment(statement) || byDefault(statement) ? [...declaredBy(statement), 'default'] : declaredBy(statement);
  const mentions = new Set<string>();
  const calledOnLoad = new Set<string>();
  const loads = new Set<string>();
  const paths = new Set<string>();
  const visit =(node: ts.Node, hidden: ReadonlySet<string>, later: boolean): void => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isIdentifier(node)) {
      if (!hidden.has(node.text) && !onlyNamed(node)) mentions.add(node.text);
      return;
    }
    const literal = textOf(node);
    if (literal !== undefined) for (const target of named(file, literal)) paths.add(target);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const parts = (node.arguments ?? []).flatMap((one) => textOf(one) ?? []);
      if (parts.length > 1) for (const target of named(file, parts.join('/'))) paths.add(target);
      let callee: ts.Expression = node.expression;
      const first = node.arguments?.[0];
      const imports = callee.kind === ts.SyntaxKind.ImportKeyword;
      const mocks = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'vi';
      if (imports && first && textOf(first) === undefined) anyLoaded();
      if ((imports || mocks) && first && textOf(first) !== undefined) for (const target of loaded(textOf(first)!)) loads.add(target);
      while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) callee = callee.expression;
      if (!later && ts.isIdentifier(callee) && !HARMLESS.has(callee.text)) calledOnLoad.add(callee.text);
    }
    const own = scopeOf(node);
    const within = own.length > 0 ? new Set([...hidden, ...own]) : hidden;
    ts.forEachChild(node, (child) => visit(child, within, later || ts.isFunctionLike(node)));
  };
  visit(statement, new Set(), false);
  return { names, mentions, calledOnLoad, loads: [...new Set([...loads, ...paths])], paths: [...paths], runsOnLoad: names.length === 0 };
}

function shapeOf(file: string, world: TestCodeWorld, named: NamedFiles): Shape {
  const source = ts.createSourceFile(file, world.read(file), ts.ScriptTarget.Latest, true);
  const shape: Shape = { pieces: [], imports: [], again: [], exports: new Map(), loadsAny: false };
  const exportAs = (local: string, as: string): void => { shape.exports.set(local, [...(shape.exports.get(local) ?? []), as]); };
  const lineAt = (at: number): number => source.getLineAndCharacterOfPosition(at).line + 1;
  const loaded = (specifier: string): string[] => { const target = world.resolve(file, specifier); return target === undefined ? [] : [target]; };
  for (const statement of source.statements) {
    const span = { from: lineAt(statement.getStart(source)), to: lineAt(statement.getEnd()) };
    if (ambient(statement)) continue;
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      const names = [
        ...(clause?.name ? [{ local: clause.name.text, name: 'default' }] : []),
        ...(bindings && ts.isNamespaceImport(bindings) ? [{ local: bindings.name.text, name: EVERY }] : []),
        ...(bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((one) => !one.isTypeOnly).map((one) => ({ local: one.name.text, name: (one.propertyName ?? one.name).text })) : []),
      ];
      const type = clause !== undefined && (clause.isTypeOnly || names.length === 0);
      shape.imports.push({ ...span, file: world.resolve(file, (statement.moduleSpecifier as ts.StringLiteral).text), names: type ? [] : names, type });
      continue;
    }
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      const clause = statement.exportClause;
      const elements = clause && ts.isNamedExports(clause) ? clause.elements.filter((one) => !one.isTypeOnly).map((one) => ({ as: one.name.text, name: (one.propertyName ?? one.name).text })) : undefined;
      const target = statement.moduleSpecifier ? world.resolve(file, (statement.moduleSpecifier as ts.StringLiteral).text) : undefined;
      if (target !== undefined) shape.again.push({ ...span, file: target, names: clause && ts.isNamespaceExport(clause) ? [{ as: clause.name.text, name: EVERY }] : elements });
      else if (!statement.moduleSpecifier) for (const { as, name } of elements ?? []) exportAs(name, as);
      continue;
    }
    const piece = pieceOf(statement, file, named, loaded, () => { shape.loadsAny = true; });
    shape.pieces.push({ ...span, ...piece });
    if (ts.isExportAssignment(statement)) exportAs('default', 'default');
    else if (exported(statement)) for (const name of piece.names) exportAs(name, byDefault(statement) ? 'default' : name);
  }
  return shape;
}

function foldersFrom(file: string): string[] {
  const parts = dirname(file).split('/');
  return [...parts.map((_, at) => parts.slice(0, parts.length - at).join('/')), '.'];
}

function filesNamedBy(world: TestCodeWorld): NamedFiles {
  const every = new Set(world.files);
  const byPath = new Set(world.named);
  const held = (file: string): boolean => every.has(file) || byPath.has(file);
  const kept = new Set([...world.roots, ...world.known]);
  const byName = new Map<string, string[]>();
  const byFixture = new Map<string, string[]>();
  for (const file of world.files) {
    const parts = file.split('/');
    byName.set(parts.at(-1)!, [...(byName.get(parts.at(-1)!) ?? []), file]);
    for (const part of parts.slice(0, -1)) if (FIXTURE.test(part)) byFixture.set(part, [...(byFixture.get(part) ?? []), file]);
  }
  return (from, literal) => {
    const fixtures = literal.split('/').filter((part) => FIXTURE.test(part)).flatMap((part) => byFixture.get(part) ?? []);
    if (!CODE.test(literal)) return fixtures;
    const same = byName.get(literal) ?? [];
    const folders = foldersFrom(from).slice(0, TEST.test(from) ? undefined : 1);
    const nearest = folders.map((folder) => normalize(join(folder, literal))).find(TEST.test(from) || every.has(from) ? held : (file) => every.has(file));
    const found = nearest !== undefined ? [nearest] : same.length === 1 ? same : byPath.has(literal) ? [literal] : [];
    return [...fixtures, ...found].filter((file) => file !== from && !kept.has(file));
  };
}

const holds = (span: { from: number; to: number }, line: number): boolean => span.from <= line && span.to >= line;

export function testCodeOf(world: TestCodeWorld): TestCode {
  const named = filesNamedBy(world);
  const shapes = new Map<string, Shape>();
  const waiting = [...world.roots, ...world.files];
  for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
    if (shapes.has(file) || !CODE.test(file)) continue;
    const shape = shapeOf(file, world, named);
    shapes.set(file, shape);
    for (const one of [...shape.imports, ...shape.again]) if (one.file !== undefined) waiting.push(one.file);
    for (const piece of shape.pieces) waiting.push(...piece.loads);
  }
  const importers = new Map<string, Array<{ file: string; local: string; name: string }>>();
  const passedOn = new Map<string, Array<{ file: string; names: Again['names'] }>>();
  const loaders = new Map<string, Set<string>>();
  const starters = new Map<string, Array<{ file: string; piece: Piece }>>();
  const put = <V>(map: Map<string, V[]>, key: string, value: V): void => { const kept = map.get(key); if (kept) kept.push(value); else map.set(key, [value]); };
  const loadedBy = (target: string, file: string): void => { const kept = loaders.get(target); if (kept) kept.add(file); else loaders.set(target, new Set([file])); };
  for (const [file, shape] of shapes) {
    for (const one of shape.imports) {
      if (one.file === undefined || one.type) continue;
      loadedBy(one.file, file);
      for (const name of one.names) put(importers, one.file, { file, ...name });
    }
    for (const one of shape.again) {
      loadedBy(one.file, file);
      put(passedOn, one.file, { file, names: one.names });
    }
    for (const piece of shape.pieces) for (const target of piece.loads) put(starters, target, { file, piece });
  }
  const roots = new Set(world.roots);
  const byPath = new Set(world.named);
  const loadingAny = world.roots.filter((file) => TEST.test(file) && shapes.get(file)?.loadsAny);

  const namers = new Map<string, Array<{ file: string; piece: Piece }>>();
  const testCode = new Set([...world.files, ...world.roots]);
  for (const [file, shape] of shapes) if (testCode.has(file)) for (const piece of shape.pieces) for (const target of piece.paths) put(namers, target, { file, piece });

  const follow = (changed: readonly string[], change?: Change, startingAt: ReadonlyArray<{ file: string; piece: Piece }> = []): { reached: Set<string>; used: Record<string, LineSpan[]> } => {
    const reached = new Set<string>();
    const used: Record<string, LineSpan[]> = {};
    const pieces = new Set<Piece>();
    const loads = new Set<string>();
    const exportsSeen = new Set<string>();
    const steps: Array<() => void> = [];
    const touch = (file: string): void => {
      if (reached.has(file)) return;
      reached.add(file);
      for (const { file: by, piece } of starters.get(file) ?? []) steps.push(() => takePiece(by, piece));
    };
    const load = (file: string): void => {
      if (loads.has(file)) return;
      loads.add(file);
      touch(file);
      for (const by of loaders.get(file) ?? []) steps.push(() => load(by));
    };
    const takeName = (file: string, name: string): void => {
      for (const piece of shapes.get(file)!.pieces) if (piece.mentions.has(name)) takePiece(file, piece, name);
      for (const as of shapes.get(file)!.exports.get(name) ?? []) steps.push(() => takeExport(file, as));
    };
    const takeExport = (file: string, name: string): void => {
      const key = `${file}#${name}`;
      if (exportsSeen.has(key)) return;
      exportsSeen.add(key);
      for (const one of importers.get(file) ?? []) if (one.name === name || one.name === EVERY) steps.push(() => takeName(one.file, one.local));
      for (const { file: by, names } of passedOn.get(file) ?? []) {
        if (names === undefined) steps.push(() => takeExport(by, name));
        else for (const one of names) if (one.name === name || one.name === EVERY) steps.push(() => takeExport(by, one.as));
      }
    };
    const takePiece = (file: string, piece: Piece, through?: string): void => {
      if (piece.runsOnLoad || (through === undefined ? piece.calledOnLoad.size > 0 : piece.calledOnLoad.has(through))) load(file);
      if (pieces.has(piece)) return;
      pieces.add(piece);
      (used[file] ??= []).push([piece.from, piece.to]);
      touch(file);
      for (const name of piece.names) steps.push(() => takeName(file, name));
    };
    const takeWhole = (file: string): void => {
      load(file);
      for (const piece of shapes.get(file)!.pieces) takePiece(file, piece);
      for (const { names } of shapes.get(file)!.again) for (const { as } of names ?? []) takeExport(file, as);
    };
    for (const file of changed) {
      const shape = shapes.get(file);
      if (!shape) continue;
      const spans = change?.lines[file] ?? [];
      const removed = change?.removedAfter[file] ?? [];
      const between = [...shape.pieces, ...shape.imports, ...shape.again];
      if (change === undefined || change.whole.includes(file) || removed.some((line) => !between.some((one) => holds(one, line) && holds(one, line + 1)))) {
        takeWhole(file);
        continue;
      }
      const hit = (span: { from: number; to: number }): boolean => spans.some(([from, to]) => from <= span.to && to >= span.from) || removed.some((line) => holds(span, line) && holds(span, line + 1));
      for (const piece of shape.pieces.filter(hit)) takePiece(file, piece);
      for (const one of shape.imports.filter(hit)) {
        if (one.names.length === 0 && !one.type) load(file);
        for (const { local } of one.names) takeName(file, local);
      }
      for (const one of shape.again.filter(hit)) {
        if (one.names === undefined) takeWhole(file);
        for (const { as } of one.names ?? []) takeExport(file, as);
      }
      if (roots.has(file) || byPath.has(file)) touch(file);
    }
    for (const { file, piece } of startingAt) takePiece(file, piece);
    for (let step = steps.pop(); step !== undefined; step = steps.pop()) step();
    return { reached, used };
  };
  return {
    reaching: (changed, change) => [...new Set([...[...follow(changed, change).reached].filter((file) => roots.has(file)), ...(changed.length > 0 ? loadingAny : [])])].sort(),
    naming: (files) => [...follow([], undefined, files.flatMap((file) => namers.get(file) ?? [])).reached].filter((file) => roots.has(file)).sort(),
    using: (changed, change) => ({ whole: [], lines: follow(changed, change).used, removedAfter: {} }),
  };
}
