import { createHash } from 'node:crypto';
import { relative } from 'node:path';
import ts from 'typescript';
import type { RecordAccess } from './record-access.js';
import { NO_OP_FUNCTIONS, onlyLogs } from './no-behaviour.js';

export interface Unit {
  id: string;
  file: string;
  name: string;
  line: number;
  column: number;
  start: number;
  end: number;
  ends?: { line: number; column: number } | undefined;
  inTest: boolean;
  noBehaviour?: boolean | undefined;
  lines?: readonly number[] | undefined;
}

export interface Site { file: string; line: number; column: number; start: number; end: number }

export interface Edge {
  from: string;
  site: Site;
  to: string[];
  through: 'call' | 'interface' | 'temporal' | 'render' | 'reference' | 'dependency' | ChannelEnd['kind'];
  device?: boolean;
  path?: string[];
  handler?: { line: number; endLine: number } | undefined;
}

export interface Unresolved { from: string; site: Site; text: string; why: string }

export interface ExtraEnd { unit: { file: string; line: number; name: string; ends?: number; lines?: readonly number[] }; at?: number; kind: ChannelEnd['kind']; name: string; side: ChannelEnd['side'] }

export interface Unmatched { kind: ChannelEnd['kind']; name: string; side: ChannelEnd['side']; site: Site }

export interface RecordTouch { unit: string; collection: string; writes: boolean; site: Site }

export interface Graph {
  units: Record<string, Unit>;
  edges: Edge[];
  unresolved: Unresolved[];
  unmatched: Unmatched[];
  records: RecordTouch[];
}

export interface CrossProcess { to: ts.Node[]; through: 'temporal'; device?: boolean; alsoCalls?: boolean }

export interface ChannelEnd { kind: 'socket' | 'http' | 'env'; name: string; side: 'sends' | 'hears'; handler?: ts.Node }

export interface Project {
  tsconfig: string;
  owns: (file: string) => boolean;
  crossing?: (program: ts.Program) => (call: ts.CallExpression) => CrossProcess | undefined;
  channels?: (program: ts.Program) => (call: ts.CallExpression) => ChannelEnd[] | undefined;
  readers?: (program: ts.Program) => (node: ts.Node) => ChannelEnd[] | undefined;
  records?: (program: ts.Program) => (call: ts.CallExpression) => RecordAccess[];
}

export interface GraphOptions {
  projects: readonly Project[];
  root: string;
  calledFrom: (file: string) => boolean;
  matches?: Partial<Record<ChannelEnd['kind'], (sent: string, heard: string) => boolean>>;
  extraEnds?: readonly ExtraEnd[];
  withinFiles?: boolean;
  handOffs?: boolean;
  dependencies?: boolean;
}

const TEST_FOLDER = /(^|\/)(tests?|testing|__tests__)\//;
const TEST_FILE = /\.test\.tsx?$|(^|\/)(test-[^/]*|fake-[^/]*|[^/]*-fakes?|[^/]*\.fake)\.tsx?$/;

export const isTestFile = (file: string): boolean => TEST_FILE.test(file);

export const isTest = (file: string): boolean => isTestFile(file) || TEST_FOLDER.test(file);

const GENERATED = /\.generated\.ts$/;

const ownCode = (file: string): boolean => !file.includes('/node_modules/') && !file.includes('/.gen/') && !file.endsWith('.d.ts');

export function moduleOf(file: string): string | undefined {
  const at = file.lastIndexOf('/node_modules/');
  if (at < 0) return undefined;
  const parts = file.slice(at + '/node_modules/'.length).split('/');
  if (parts[0] === 'typescript' && parts[1] === 'lib' && /^lib\..*\.d\.ts$/.test(parts[2] ?? '')) return undefined;
  if (parts[0] === '@types' && parts[1] === 'node' && parts[2] === 'web-globals' && parts[3] === 'fetch.d.ts') return 'fetch';
  if (parts[0] === '@types' && parts[1] === 'node') return `node:${parts.slice(2).join('/').replace(/\.d\.ts$/, '').replace(/\/index$/, '')}`;
  if (parts[0] === '@types') return parts[1];
  return parts[0]?.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
}

function memberOf(declaration: ts.Declaration): string {
  const name = ts.getNameOfDeclaration(declaration)?.getText() ?? '(call)';
  const owner = declaration.parent;
  const ownerName = owner && (ts.isClassDeclaration(owner) || ts.isInterfaceDeclaration(owner)) && owner.name ? `${owner.name.text}.` : '';
  return `${ownerName}${name}`;
}

function functionName(node: ts.Node): string {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) && node.name) {
    const owner = node.parent && (ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent)) && node.parent.name ? `${node.parent.name.text}.` : '';
    return `${owner}${node.name.getText()}`;
  }
  if (ts.isConstructorDeclaration(node)) return `${node.parent.name?.text ?? 'class'}.constructor`;
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent)) return parent.name.getText();
  if (parent && ts.isPropertyAssignment(parent)) return parent.name.getText();
  if (parent && ts.isPropertyDeclaration(parent)) return parent.name.getText();
  return '(anonymous)';
}

const FUNCTION_KINDS = new Set([
  ts.SyntaxKind.FunctionDeclaration, ts.SyntaxKind.MethodDeclaration, ts.SyntaxKind.ArrowFunction, ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.Constructor, ts.SyntaxKind.GetAccessor, ts.SyntaxKind.SetAccessor,
]);

const implementationOf = (node: ts.Node): ts.Node => {
  if (!(ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)) || node.body) return node;
  const siblings: readonly ts.Node[] = ts.isSourceFile(node.parent) || ts.isModuleBlock(node.parent) ? node.parent.statements : ts.isClassLike(node.parent) ? node.parent.members : [];
  const name = node.name?.getText();
  return siblings.find((sibling) => sibling.kind === node.kind && (sibling as ts.FunctionLikeDeclaration).body !== undefined && (sibling as ts.FunctionLikeDeclaration).name?.getText() === name) ?? node;
};

const isMember = (node: ts.Node): boolean => ts.isMethodSignature(node) || ts.isPropertySignature(node);

const declaringMember = (node: ts.Declaration | undefined): ts.Declaration | undefined => {
  if (!node || !ts.isFunctionTypeNode(node)) return node;
  let at: ts.Node = node.parent;
  while (ts.isParenthesizedTypeNode(at) || ts.isUnionTypeNode(at)) at = at.parent;
  return isMember(at) ? at as ts.Declaration : node;
};

export const hashText = (text: string): string => createHash('sha1').update(text).digest('hex');

type End = { kind: ChannelEnd['kind']; name: string; side: ChannelEnd['side']; from: string; site: Site; handler?: string };
export type Registration = [member: string, body: string, found: Unit | 'member'];
export interface Lookup { units: string[]; outside: boolean }

export interface ProjectPart {
  tsconfig: string;
  roots: string[];
  files: Record<string, string>;
  registrations: Registration[];
  outside: string[];
  units: Record<string, Unit>;
  edges: Edge[];
  unresolved: Unresolved[];
  records: RecordTouch[];
  ends: End[];
  lookups: Record<string, Lookup>;
}

export interface Reuse {
  hashOf: (file: string) => string | undefined;
  parts: readonly (ProjectPart | undefined)[];
}

type Implementations = Map<string, Map<string, Unit | 'member'>>;

const register = (implementations: Implementations, outside: Set<string>, entry: Registration | string): void => {
  if (typeof entry === 'string') {
    outside.add(entry);
    return;
  }
  const [member, body, found] = entry;
  const known = implementations.get(member) ?? new Map<string, Unit | 'member'>();
  known.set(body, found);
  implementations.set(member, known);
};

const resolving = (implementations: Implementations, outside: ReadonlySet<string>) => {
  const byKey = (key: string, seen: Set<string>): Unit[] => {
    if (seen.has(key)) return [];
    seen.add(key);
    return [...(implementations.get(key) ?? new Map<string, Unit | 'member'>()).entries()]
      .flatMap(([body, found]) => (found === 'member' ? byKey(body, seen) : [found]));
  };
  const outsideByKey = (key: string, seen: Set<string>): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    if (outside.has(key)) return true;
    return [...(implementations.get(key) ?? new Map<string, Unit | 'member'>()).entries()].some(([body, found]) => found === 'member' && outsideByKey(body, seen));
  };
  return {
    units: (key: string): Unit[] => byKey(key, new Set<string>()),
    outside: (key: string): boolean => outsideByKey(key, new Set<string>()),
    lookup: (key: string): Lookup => ({ units: byKey(key, new Set<string>()).map((unit) => unit.id), outside: outsideByKey(key, new Set<string>()) }),
  };
};

const sameLookup = (a: Lookup, b: Lookup): boolean => a.outside === b.outside && a.units.length === b.units.length && a.units.every((id, index) => id === b.units[index]);

const configOf = (tsconfig: string): ts.ParsedCommandLine => {
  const config = ts.getParsedCommandLineOfConfigFile(tsconfig, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (problem) => { throw new Error(String(problem.messageText)); } });
  if (!config) throw new Error(`${tsconfig} could not be read`);
  return config;
};

function stillHolds(part: ProjectPart | undefined, project: Project, reuse: Reuse, root: string, implementations: Implementations, outside: Set<string>): part is ProjectPart {
  if (!part || part.tsconfig !== relative(root, project.tsconfig)) return false;
  if (Object.entries(part.files).some(([file, hash]) => reuse.hashOf(file) !== hash)) return false;
  const roots = new Set(part.roots);
  if (configOf(project.tsconfig).fileNames.some((file) => !roots.has(relative(root, file)))) return false;
  const trial: Implementations = new Map([...implementations].map(([member, bodies]) => [member, new Map(bodies)]));
  const trialOutside = new Set(outside);
  for (const entry of part.registrations) register(trial, trialOutside, entry);
  for (const key of part.outside) trialOutside.add(key);
  const resolve = resolving(trial, trialOutside);
  return Object.entries(part.lookups).every(([key, was]) => sameLookup(resolve.lookup(key), was));
}

export function buildParts(options: GraphOptions, reuse?: Reuse): { parts: ProjectPart[]; reused: number } {
  const at = (file: string) => relative(options.root, file);
  const implementations: Implementations = new Map();
  const implementedOutside = new Set<string>();
  const parts: ProjectPart[] = [];
  let reused = 0;

  options.projects.forEach((project, index) => {
    const cached = reuse?.parts[index];
    if (reuse && stillHolds(cached, project, reuse, options.root, implementations, implementedOutside)) {
      for (const entry of cached.registrations) register(implementations, implementedOutside, entry);
      for (const key of cached.outside) implementedOutside.add(key);
      parts.push(cached);
      reused += 1;
      return;
    }
    parts.push(analyse(project));
  });
  return { parts, reused };

  function analyse(project: Project): ProjectPart {
    const units: Record<string, Unit> = {};
    const edges: Edge[] = [];
    const unresolved: Unresolved[] = [];
    const records: RecordTouch[] = [];
    const ends: End[] = [];
    const registrations: Registration[] = [];
    const outside: string[] = [];
    const lookups: Record<string, Lookup> = {};

    const unitAt = (declared: ts.Node): Unit => {
      const node = implementationOf(declared);
      const source = node.getSourceFile();
      const file = at(source.fileName);
      const start = node.getStart(source);
      const { line, character } = source.getLineAndCharacterOfPosition(start);
      const last = source.getLineAndCharacterOfPosition(node.getEnd());
      const name = functionName(node);
      const noBehaviour = onlyLogs(node) || NO_OP_FUNCTIONS.some((known) => known.file === file && known.name === name);
      return { id: `${file}:${line + 1}:${character + 1}`, file, name, line: line + 1, column: character + 1, start, end: node.getEnd(), ends: { line: last.line + 1, column: last.character + 1 }, inTest: isTest(file), ...(noBehaviour ? { noBehaviour } : {}) };
    };
    const kept = (unit: Unit): Unit => {
      units[unit.id] ??= unit;
      return units[unit.id]!;
    };
    const unitOf = (node: ts.Node): Unit => kept(unitAt(node));

    const moduleUnit = (source: ts.SourceFile): Unit => {
      const file = at(source.fileName);
      const id = `${file}:module`;
      units[id] ??= { id, file, name: '(module)', line: 1, column: 1, start: 0, end: source.getEnd(), inTest: isTest(file) };
      return units[id];
    };

    const enclosing = (node: ts.Node): Unit => {
      for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) if (FUNCTION_KINDS.has(parent.kind)) return unitOf(parent);
      return moduleUnit(node.getSourceFile());
    };

    const linesOf = (node: ts.Node): { line: number; endLine: number } => {
      const source = node.getSourceFile();
      return { line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, endLine: source.getLineAndCharacterOfPosition(node.getEnd()).line + 1 };
    };
    const handlerOf = (call: ts.Node): { line: number; endLine: number } | undefined => {
      const chained = call.parent;
      if (chained && ts.isPropertyAccessExpression(chained) && chained.expression === call && chained.name.text === 'catch' && ts.isCallExpression(chained.parent) && chained.parent.arguments[0]) return linesOf(chained.parent.arguments[0]);
      for (let at: ts.Node = call; at.parent && !FUNCTION_KINDS.has(at.kind); at = at.parent) {
        const up = at.parent;
        if (ts.isTryStatement(up) && up.tryBlock === at && up.catchClause) return linesOf(up.catchClause);
      }
      return undefined;
    };
    const siteOf = (node: ts.Node): Site => {
      const source = node.getSourceFile();
      const start = node.getStart(source);
      const { line, character } = source.getLineAndCharacterOfPosition(start);
      return { file: at(source.fileName), line: line + 1, column: character + 1, start, end: node.getEnd() };
    };

    const keyOf = (node: ts.Node): string => `${at(node.getSourceFile().fileName)}:${node.getStart(node.getSourceFile())}`;
    const implement = (member: ts.Node, body: ts.Node) => {
      if (!ownCode(body.getSourceFile().fileName)) {
        outside.push(keyOf(member));
        implementedOutside.add(keyOf(member));
        return;
      }
      const entry: Registration = [keyOf(member), keyOf(body), isMember(body) || ts.isFunctionTypeNode(body) ? 'member' : unitAt(body)];
      registrations.push(entry);
      register(implementations, implementedOutside, entry);
    };
    const resolve = resolving(implementations, implementedOutside);
    const looked = (member: ts.Node): string => {
      const key = keyOf(member);
      lookups[key] ??= resolve.lookup(key);
      return key;
    };
    const implementationsOf = (member: ts.Node): Unit[] => resolve.units(looked(member)).map(kept);
    const implementedElsewhere = (member: ts.Node): boolean => resolve.outside(looked(member));

    const seenSites = new Set<string>();

    const config = configOf(project.tsconfig);
    const program = ts.createProgram(config.fileNames, { ...config.options, noEmit: true });
    const checker = program.getTypeChecker();
    const sources = program.getSourceFiles().filter((source) => ownCode(source.fileName));
    const roots = config.fileNames.map(at);
    const files = Object.fromEntries(sources.map((source) => [at(source.fileName), hashText(source.text)]));
    const crossing = project.crossing?.(program);
    const channels = project.channels?.(program);
    const readers = project.readers?.(program);
    const recordOf = project.records?.(program);

    const aliased = (symbol: ts.Symbol | undefined): ts.Symbol | undefined => (symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
    const functionOf = (node: ts.Node | undefined, depth = 0): ts.Node | undefined => {
      if (!node || depth > 4) return undefined;
      if (FUNCTION_KINDS.has(node.kind)) return node;
      if (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)) return functionOf(node.initializer, depth + 1);
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return functionOf(node.expression, depth + 1);
      if (ts.isShorthandPropertyAssignment(node)) return functionOf(aliased(checker.getShorthandAssignmentValueSymbol(node))?.valueDeclaration, depth + 1);
      if (ts.isIdentifier(node)) return functionOf(aliased(checker.getSymbolAtLocation(node))?.valueDeclaration, depth + 1);
      if (ts.isPropertyAccessExpression(node)) return functionOf(checker.getSymbolAtLocation(node.name)?.valueDeclaration, depth + 1);
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) return functionOf(checker.getTypeAtLocation(node.parent).getProperty((node.propertyName ?? node.name).getText())?.valueDeclaration, depth + 1);
      return undefined;
    };

    const memberBehind = (node: ts.Node | undefined, depth = 0): ts.Node | undefined => {
      if (!node || depth > 4) return undefined;
      if (ts.isPropertyAssignment(node)) return memberBehind(node.initializer, depth + 1);
      if (ts.isShorthandPropertyAssignment(node)) return memberBehind(aliased(checker.getShorthandAssignmentValueSymbol(node))?.valueDeclaration, depth + 1);
      if (ts.isIdentifier(node)) return memberBehind(aliased(checker.getSymbolAtLocation(node))?.valueDeclaration, depth + 1);
      if (ts.isVariableDeclaration(node)) return memberBehind(node.initializer, depth + 1);
      if (ts.isParameter(node)) {
        if (node.type) {
          let type: ts.TypeNode = node.type;
          while (ts.isParenthesizedTypeNode(type)) type = type.type;
          if (ts.isUnionTypeNode(type)) type = type.types.map((part) => (ts.isParenthesizedTypeNode(part) ? part.type : part)).find(ts.isFunctionTypeNode) ?? type;
          return ts.isFunctionTypeNode(type) ? type : undefined;
        }
        return checker.getTypeAtLocation(node).getNonNullableType().getCallSignatures()
          .map((signature) => signature.getDeclaration())
          .find((declaration): declaration is ts.FunctionTypeNode => declaration !== undefined && ts.isFunctionTypeNode(declaration) && ownCode(declaration.getSourceFile().fileName));
      }
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const property = checker.getTypeAtLocation(node.parent).getProperty((node.propertyName ?? node.name).getText());
        return property?.getDeclarations()?.find((declaration) => isMember(declaration) && ownCode(declaration.getSourceFile().fileName));
      }
      if (ts.isPropertyAccessExpression(node)) return checker.getSymbolAtLocation(node.name)?.getDeclarations()?.find((declaration) => isMember(declaration) && ownCode(declaration.getSourceFile().fileName));
      return undefined;
    };
    const returnedBy = (node: ts.Node | undefined): ts.Node | undefined => {
      if (!node || !ts.isCallExpression(node)) return undefined;
      const called = checker.getResolvedSignature(node)?.getDeclaration();
      if (!called || !FUNCTION_KINDS.has(called.kind) || !ownCode(called.getSourceFile().fileName)) return undefined;
      const body = (called as ts.FunctionLikeDeclaration).body;
      if (!body) return undefined;
      if (!ts.isBlock(body)) return functionOf(body);
      let found: ts.Node | undefined;
      const look = (inner: ts.Node): void => {
        if (found || FUNCTION_KINDS.has(inner.kind)) return;
        if (ts.isReturnStatement(inner) && inner.expression) found = functionOf(inner.expression);
        ts.forEachChild(inner, look);
      };
      ts.forEachChild(body, look);
      return found;
    };
    const handed = (node: ts.Node | undefined, depth = 0): ts.Node | undefined => {
      if (!node || depth > 5) return undefined;
      if (ts.isPropertyAssignment(node)) return handed(node.initializer, depth + 1);
      if (ts.isParenthesizedExpression(node)) return handed(node.expression, depth + 1);
      if (ts.isConditionalExpression(node)) return handed(node.whenTrue, depth + 1) ?? handed(node.whenFalse, depth + 1);
      if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
        return handed(node.right, depth + 1) ?? handed(node.left, depth + 1);
      }
      if (ts.isIdentifier(node)) {
        const declared = aliased(checker.getSymbolAtLocation(node))?.valueDeclaration;
        if (declared && ts.isVariableDeclaration(declared) && declared.initializer && !FUNCTION_KINDS.has(declared.initializer.kind)) {
          const through = handed(declared.initializer, depth + 1);
          if (through) return through;
        }
      }
      return functionOf(node) ?? memberBehind(node) ?? returnedBy(node);
    };
    const ownMembers = new Map<ts.Type, Array<[string, ts.Node[]]>>();
    const membersWanted = (type: ts.Type): Array<[string, ts.Node[]]> => {
      const known = ownMembers.get(type);
      if (known) return known;
      const found: Array<[string, ts.Node[]]> = [];
      for (const property of type.getNonNullableType().getProperties()) {
        const members = (property.getDeclarations() ?? []).filter((declaration) => isMember(declaration) && ownCode(declaration.getSourceFile().fileName));
        if (members.length > 0) found.push([property.getName(), members]);
      }
      ownMembers.set(type, found);
      return found;
    };
    const matched = new Map<ts.Type, Set<ts.Type>>();
    const typeOf = (symbol: ts.Symbol, near: ts.Node): ts.Type => checker.getTypeOfSymbolAtLocation(symbol, near).getNonNullableType();
    const matchTypes = (target: ts.Type, actual: ts.Type, near: ts.Node, depth = 0) => {
      if (depth > 3 || target === actual) return;
      const pairs = matched.get(target) ?? new Set<ts.Type>();
      if (pairs.has(actual)) return;
      pairs.add(actual);
      matched.set(target, pairs);
      for (const [name, members] of membersWanted(target)) {
        const property = actual.getProperty(name);
        if (!property) continue;
        for (const declaration of property.getDeclarations() ?? []) {
          const body = isMember(declaration) ? declaration : handed(declaration);
          if (body && !members.includes(body)) for (const member of members) implement(member, body);
        }
        const wanted = target.getProperty(name);
        if (!wanted) continue;
        const inner = typeOf(wanted, near);
        const given = typeOf(property, near);
        if (inner.getCallSignatures().length > 0) {
          callsInto(inner, given, (property.getDeclarations() ?? []).map((declaration) => handed(declaration)).find(Boolean));
          continue;
        }
        if (membersWanted(inner).length === 0) continue;
        matchTypes(inner, given, near, depth + 1);
      }
    };
    const callsInto = (target: ts.Type, actual: ts.Type, body: ts.Node | undefined) => {
      const signatures = target.getCallSignatures().map((signature) => signature.getDeclaration()).filter((declaration) => declaration && (ts.isCallSignatureDeclaration(declaration) || ts.isFunctionTypeNode(declaration)) && ownCode(declaration.getSourceFile().fileName));
      if (signatures.length === 0) return;
      const declared = actual.getCallSignatures().map((signature) => signature.getDeclaration()).filter((declaration): declaration is ts.SignatureDeclaration => declaration !== undefined);
      const made = body
        ?? declared.find((declaration) => FUNCTION_KINDS.has(declaration.kind) || ts.isCallSignatureDeclaration(declaration))
        ?? declared.find((declaration) => !ownCode(declaration.getSourceFile().fileName));
      if (made) for (const signature of signatures) implement(declaringMember(signature as ts.Declaration) ?? signature!, made);
    };
    const handedTo = (target: ts.Type | undefined, value: ts.Node): void => {
      if (!target) return;
      const wanted = target.getNonNullableType();
      if (wanted.isUnion()) {
        for (const part of wanted.types) handedTo(part, value);
        return;
      }
      const actual = checker.getTypeAtLocation(value).getNonNullableType();
      callsInto(wanted, actual, handed(value));
      if (membersWanted(wanted).length === 0) return;
      matchTypes(wanted, actual, value);
    };
    const classInto = (target: ts.Type, made: ts.ClassLikeDeclaration) => {
      const symbol = made.name ? checker.getSymbolAtLocation(made.name) : undefined;
      if (symbol) matchTypes(target.getNonNullableType(), checker.getDeclaredTypeOfSymbol(symbol), made);
    };

    for (const source of sources) {
      const index = (node: ts.Node) => {
        if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.heritageClauses) {
          for (const clause of node.heritageClauses) for (const type of clause.types) classInto(checker.getTypeAtLocation(type), node);
        }
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          for (const argument of node.arguments ?? []) handedTo(checker.getContextualType(argument), argument);
        } else if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer) {
          handedTo(checker.getContextualType(node.initializer), node.initializer);
        } else if (ts.isShorthandPropertyAssignment(node) && ts.isObjectLiteralExpression(node.parent)) {
          const owner = checker.getContextualType(node.parent);
          const property = owner?.getNonNullableType().getProperty(node.name.text);
          if (property) handedTo(checker.getTypeOfSymbolAtLocation(property, node), node.name);
        } else if (ts.isReturnStatement(node) && node.expression) {
          handedTo(checker.getContextualType(node.expression), node.expression);
        } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          handedTo(checker.getTypeAtLocation(node.left), node.right);
        } else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
          handedTo(checker.getTypeAtLocation(node.left), node.right);
        } else if (ts.isSatisfiesExpression(node) || ts.isAsExpression(node)) {
          handedTo(checker.getTypeAtLocation(node.type), node.expression);
        } else if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          handedTo(checker.getContextualType(node.initializer.expression), node.initializer.expression);
        } else if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
          handedTo(checker.getContextualType(node.expression), node.expression);
        } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
          handedTo(checker.getContextualType(node.body), node.body);
        }
        ts.forEachChild(node, index);
      };
      index(source);
    }

    const renderedComponent = (tag: ts.JsxTagNameExpression): ts.Node | undefined => {
      if (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) return undefined;
      const named = checker.getSymbolAtLocation(tag);
      const symbol = named && named.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named;
      const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
      if (!declaration || !ownCode(declaration.getSourceFile().fileName)) return undefined;
      return FUNCTION_KINDS.has(declaration.kind) ? declaration : functionOf(declaration);
    };

    const handedFunction = (name: ts.Identifier): ts.Node | undefined => {
      const value = ts.isPropertyAccessExpression(name.parent) && name.parent.name === name ? name.parent : name;
      const parent = value.parent;
      if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === value) return undefined;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === value) return undefined;
      if (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent) || ts.isJsxClosingElement(parent)) return undefined;
      if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isExportSpecifier(parent) || ts.isNamespaceImport(parent)) return undefined;
      if (ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)) return undefined;
      const named = checker.getSymbolAtLocation(name);
      const symbol = named && named.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named;
      const declaration = symbol?.valueDeclaration;
      if (!declaration || ts.getNameOfDeclaration(declaration) === name) return undefined;
      if (!ownCode(declaration.getSourceFile().fileName) || GENERATED.test(declaration.getSourceFile().fileName)) return undefined;
      if (FUNCTION_KINDS.has(declaration.kind)) return declaration;
      return ts.isVariableDeclaration(declaration) ? functionOf(declaration) : undefined;
    };

    for (const source of sources) {
      const file = at(source.fileName);
      if (!project.owns(file) || !options.calledFrom(file)) continue;
      const visit = (node: ts.Node) => {
        for (const end of readers?.(node) ?? []) {
          const site = siteOf(node);
          ends.push({ kind: end.kind, name: end.name, side: end.side, from: enclosing(node).id, site });
        }
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          const site = siteOf(node);
          const key = `${site.file}:${site.start}:${site.end}`;
          if (!seenSites.has(key)) {
            seenSites.add(key);
            const from = enclosing(node);
            for (const end of (channels && ts.isCallExpression(node) ? channels(node) : undefined) ?? []) {
              const handler = end.handler ? functionOf(end.handler) : undefined;
              ends.push({ kind: end.kind, name: end.name, side: end.side, from: from.id, site, ...(handler ? { handler: unitOf(handler).id } : {}) });
            }
            const touchedHere = recordOf && ts.isCallExpression(node) ? recordOf(node) : [];
            for (const touched of touchedHere) records.push({ unit: from.id, collection: touched.collection, writes: touched.writes, site });
            const crossed = crossing && ts.isCallExpression(node) ? crossing(node) : undefined;
            if (crossed) {
              const to = crossed.to.flatMap((declared) => { if (isMember(declared)) return implementationsOf(declared); const body = functionOf(declared); return body ? [unitOf(body)] : []; }).filter((unit) => !unit.inTest);
              edges.push({ from: from.id, site, to: [...new Set(to.map((unit) => unit.id))], through: crossed.through, ...(crossed.device ? { device: true } : {}) });
            }
            const declaration = crossed && !crossed.alsoCalls ? undefined : declaringMember(checker.getResolvedSignature(node)?.getDeclaration() as ts.Declaration | undefined);
            if (!crossed && !declaration) {
              const type = checker.getTypeAtLocation(node.expression);
              if (type.flags & ts.TypeFlags.Any) unresolved.push({ from: from.id, site, text: node.expression.getText().slice(0, 80), why: 'called through any' });
            } else if (declaration && options.dependencies && !ownCode(declaration.getSourceFile().fileName)) {
              const module = moduleOf(declaration.getSourceFile().fileName);
              if (module !== undefined) {
                const member = memberOf(declaration);
                const collections = [...new Set(touchedHere.map((touched) => touched.collection))];
                const handler = handlerOf(node);
                edges.push({ from: from.id, site, to: [`pkg:${module}#${member}`], through: 'dependency', path: [module, ...collections, member], ...(handler ? { handler } : {}) });
              }
            } else if (declaration && ownCode(declaration.getSourceFile().fileName) && !GENERATED.test(declaration.getSourceFile().fileName)) {
              const target = at(declaration.getSourceFile().fileName);
              const counted = (file: string) => options.withinFiles || file !== from.file;
              if (FUNCTION_KINDS.has(declaration.kind)) {
                if (counted(target)) edges.push({ from: from.id, site, to: [unitOf(declaration).id], through: 'call' });
              } else if (isMember(declaration) || ts.isCallSignatureDeclaration(declaration)) {
                const all = implementationsOf(declaration);
                const real = all.filter((unit) => !unit.inTest);
                const elsewhere = real.filter((unit) => counted(unit.file));
                if ((all.length === 0 && !implementedElsewhere(declaration)) || elsewhere.length > 0) edges.push({ from: from.id, site, to: elsewhere.map((unit) => unit.id), through: 'interface' });
              } else if (ts.isFunctionTypeNode(declaration) && ts.isTypeAliasDeclaration(declaration.parent)) {
                const given = implementationsOf(declaration).filter((unit) => !unit.inTest && counted(unit.file));
                if (given.length > 0) edges.push({ from: from.id, site, to: given.map((unit) => unit.id), through: 'interface' });
              } else if (ts.isVariableDeclaration(declaration)) {
                const body = functionOf(declaration);
                if (body && counted(target)) edges.push({ from: from.id, site, to: [unitOf(body).id], through: 'call' });
              }
            }
          }
        }
        if (options.handOffs && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
          const rendered = renderedComponent(node.tagName);
          if (rendered) edges.push({ from: enclosing(node).id, site: siteOf(node), to: [unitOf(rendered).id], through: 'render' });
        }
        if (options.handOffs && ts.isIdentifier(node)) {
          const handed = handedFunction(node);
          const from = handed ? enclosing(node) : undefined;
          const to = handed ? unitOf(handed) : undefined;
          if (from && to && from.id !== to.id && !to.inTest) edges.push({ from: from.id, site: siteOf(node), to: [to.id], through: 'reference' });
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }

    return { tsconfig: at(project.tsconfig), roots, files, registrations, outside, units, edges, unresolved, records, ends, lookups };
  }
}

export function assemble(options: GraphOptions, parts: readonly ProjectPart[]): Graph {
  const units: Record<string, Unit> = {};
  for (const part of parts) for (const [id, unit] of Object.entries(part.units)) units[id] ??= unit;
  const edges: Edge[] = parts.flatMap((part) => part.edges);
  const unresolved = parts.flatMap((part) => part.unresolved);
  const records = parts.flatMap((part) => part.records);
  const ends: End[] = parts.flatMap((part) => part.ends);
  for (const extra of options.extraEnds ?? []) {
    const id = `${extra.unit.file}:${extra.unit.line}:1`;
    units[id] ??= { id, file: extra.unit.file, name: extra.unit.name, line: extra.unit.line, column: 1, start: 0, end: 0, inTest: false, ...(extra.unit.ends === undefined ? {} : { ends: { line: extra.unit.ends, column: 1 } }), ...(extra.unit.lines ? { lines: extra.unit.lines } : {}) };
    ends.push({ kind: extra.kind, name: extra.name, side: extra.side, from: id, site: { file: extra.unit.file, line: extra.at ?? extra.unit.line, column: 1, start: 0, end: 0 } });
  }
  const unmatched: Unmatched[] = [];
  const byKind = new Map<string, typeof ends>();
  for (const end of ends) byKind.set(end.kind, [...(byKind.get(end.kind) ?? []), end]);
  for (const end of ends) {
    const match = options.matches?.[end.kind] ?? ((sent: string, heard: string) => sent === heard);
    const partners = (byKind.get(end.kind) ?? []).filter((other) => other.side !== end.side && (end.side === 'sends' ? match(end.name, other.name) : match(other.name, end.name)));
    if (partners.length === 0) unmatched.push({ kind: end.kind, name: end.name, side: end.side, site: end.site });
    if (end.side !== 'sends' || partners.length === 0) continue;
    const to = [...new Set(partners.map((partner) => partner.handler ?? partner.from))];
    edges.push({ from: end.from, site: end.site, to, through: end.kind });
  }
  return { units, edges, unresolved, unmatched, records };
}

export function buildGraph(options: GraphOptions): Graph {
  return assemble(options, buildParts(options).parts);
}
