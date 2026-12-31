import ts from 'typescript';

export interface OutsideFunctions { uses: number[]; loads: boolean }

interface Outside { bound: Map<string, string>; handedOn: Map<string, string>; from: Set<string>; onLoad: Map<string, number> }

const EVERY = '*';

const makesOnlyFunctions = (statement: ts.Statement): boolean =>
  ts.isFunctionDeclaration(statement)
  || (ts.isVariableStatement(statement) && statement.declarationList.declarations.every(({ initializer }) => initializer !== undefined && ts.isFunctionLike(initializer)));

const onlyTypes = (statement: ts.Statement): boolean => ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);

function withoutFunctions(node: ts.Node, source: ts.SourceFile): string {
  if (ts.isFunctionLike(node)) return '';
  const inner = node.getChildren(source);
  return inner.length === 0 ? node.getText(source) : inner.map((child) => withoutFunctions(child, source)).filter(Boolean).join(' ');
}

const count = (map: Map<string, number>, key: string): void => { map.set(key, (map.get(key) ?? 0) + 1); };

function importInto(outside: Outside, { importClause: clause, moduleSpecifier }: ts.ImportDeclaration): void {
  const from = (moduleSpecifier as ts.StringLiteral).text;
  if (!clause) {
    count(outside.onLoad, `import ${from}`);
    return;
  }
  if (clause.isTypeOnly) return;
  if (clause.name) outside.bound.set(clause.name.text, `${from}#default`);
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings)) outside.bound.set(bindings.name.text, `${from}#${EVERY}`);
  if (bindings && ts.isNamedImports(bindings)) for (const one of bindings.elements) if (!one.isTypeOnly) outside.bound.set(one.name.text, `${from}#${(one.propertyName ?? one.name).text}`);
}

function exportInto(outside: Outside, { exportClause: clause, isTypeOnly, moduleSpecifier }: ts.ExportDeclaration): void {
  if (isTypeOnly) return;
  const from = moduleSpecifier ? (moduleSpecifier as ts.StringLiteral).text : '';
  outside.from.add(from);
  if (!clause) outside.handedOn.set(`${EVERY} ${from}`, from);
  else if (ts.isNamespaceExport(clause)) outside.handedOn.set(clause.name.text, `${from}#${EVERY}`);
  else for (const one of clause.elements) if (!one.isTypeOnly) outside.handedOn.set(one.name.text, `${from}#${(one.propertyName ?? one.name).text}`);
}

function outsideOf(source: ts.SourceFile): Outside {
  const outside: Outside = { bound: new Map(), handedOn: new Map(), from: new Set(['']), onLoad: new Map() };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) importInto(outside, statement);
    else if (ts.isExportDeclaration(statement)) exportInto(outside, statement);
    else if (!onlyTypes(statement) && !makesOnlyFunctions(statement)) count(outside.onLoad, withoutFunctions(statement, source));
  }
  return outside;
}

const differing = <V>(before: ReadonlyMap<string, V>, now: ReadonlyMap<string, V>): string[] =>
  [...new Set([...before.keys(), ...now.keys()])].filter((key) => before.get(key) !== now.get(key));

function linesUsing(names: ReadonlySet<string>, source: ts.SourceFile): number[] {
  const lines = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && names.has(node.text)) lines.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...lines].sort((a, b) => a - b);
}

export function changedOutsideFunctions(file: string, before: string, now: string): OutsideFunctions {
  const parsed = (text: string): ts.SourceFile => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const source = parsed(now);
  const [was, is] = [outsideOf(parsed(before)), outsideOf(source)];
  const handsOnDifferently = differing(was.handedOn, is.handedOn).some((name) => was.handedOn.has(name)) || [...is.from].some((from) => !was.from.has(from));
  return {
    uses: linesUsing(new Set(differing(was.bound, is.bound)), source),
    loads: handsOnDifferently || differing(was.onLoad, is.onLoad).length > 0,
  };
}
