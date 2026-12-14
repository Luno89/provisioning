import ts from 'typescript';

const LEADERS = new Set(['if', 'then', 'do', 'else', 'elif', 'while', 'until', '!', 'time', '{']);
const DECLARERS = new Set(['local', 'export', 'readonly', 'declare', 'typeset']);
const RUNNERS = new Set(['bash', 'sh', 'source', '.', 'exec', 'sudo', 'env', 'nohup', 'command', 'under_test', 'load', 'run', 'npx', 'tsx', 'node']);
const COMPOSE_FILE_FLAGS = new Set(['-f', '--file']);
const COPIERS = new Set(['cp', 'install']);
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const SEPARATORS = new Set(['\n', ';', '&', '|', '(', ')', '`']);

function commandsOf(text: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | null = null;
  const resumes: (string | null)[] = [];
  const endWord = () => { if (inWord) words.push(word); word = ''; inWord = false; };
  const endCommand = () => { endWord(); if (words.length > 0) commands.push(words); words = []; };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (quote !== null) {
      if (char === quote) quote = null;
      else if (quote === '"' && char === '$' && text[at + 1] === '(') { endCommand(); resumes.push(quote); quote = null; at += 1; }
      else if (char === '\\' && quote === '"' && at + 1 < text.length) word += text[++at];
      else word += char;
      continue;
    }
    if (char === '\\') { if (text[at + 1] !== '\n') { word += text[at + 1] ?? ''; inWord = true; } at += 1; continue; }
    if (char === '"' || char === "'") { quote = char; inWord = true; continue; }
    if (char === '#' && !inWord) { while (at < text.length && text[at] !== '\n') at += 1; endCommand(); continue; }
    if (char === '$' && text[at + 1] === '(') { endCommand(); resumes.push(null); at += 1; continue; }
    if (char === '(') { endCommand(); resumes.push(null); continue; }
    if (char === ')') {
      endCommand();
      const resumed = resumes.pop() ?? null;
      if (resumed !== null) { quote = resumed; inWord = true; }
      continue;
    }
    if (SEPARATORS.has(char)) { endCommand(); continue; }
    if (char === ' ' || char === '\t') { endWord(); continue; }
    word += char;
    inWord = true;
  }
  endCommand();
  return commands;
}

const commandName = (word: string): string => word.slice(word.lastIndexOf('/') + 1);

function namesScript(word: string, name: string, variables: ReadonlySet<string>): boolean {
  if (word === name || word.endsWith(`/${name}`)) return true;
  for (const variable of variables) for (const used of [`$${variable}`, `\${${variable}}`]) if (word === used || word.endsWith(`/${used}`)) return true;
  return false;
}

function assignedIn(commands: readonly string[][], name: string): Set<string> {
  const variables = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const words of commands) {
      const found: string[] = [];
      if (words[0] === 'for' && words[2] === 'in' && words.slice(3).some((word) => namesScript(word, name, variables))) found.push(words[1]!);
      for (const word of words) {
        const assignment = ASSIGNMENT.exec(word);
        if (assignment && namesScript(assignment[2]!, name, variables)) found.push(assignment[1]!);
      }
      for (const variable of found) if (!variables.has(variable)) { variables.add(variable); grew = true; }
    }
  }
  return variables;
}

function commandRuns(words: readonly string[], name: string, variables: ReadonlySet<string>, bare: boolean): boolean {
  let at = 0;
  while (at < words.length && LEADERS.has(words[at]!)) at += 1;
  if (at < words.length && DECLARERS.has(words[at]!)) return false;
  while (at < words.length && ASSIGNMENT.test(words[at]!)) at += 1;
  const command = words[at];
  if (command === undefined) return false;
  if (bare && namesScript(command, name, variables)) return true;
  const args = words.slice(at + 1);
  const runner = commandName(command);
  if (COPIERS.has(runner)) return args.some((word) => namesScript(word, name, variables));
  if (runner === 'docker' && args[0] === 'compose') return args.some((word, at) => at > 0 && COMPOSE_FILE_FLAGS.has(args[at - 1]!) && namesScript(word, name, variables));
  if (runner === 'ssh') return args.some((_, from) => textRuns(args.slice(from).join(' '), name, variables, true));
  if (!RUNNERS.has(runner)) return false;
  const shellText = args.indexOf('-c');
  if (shellText >= 0 && args[shellText + 1] !== undefined) return textRuns(args[shellText + 1]!, name, variables, true);
  let first = 0;
  while (args[first]?.startsWith('-')) first += 1;
  return commandRuns(args.slice(first), name, variables, true);
}

function textRuns(text: string, name: string, outer: ReadonlySet<string>, bare: boolean): boolean {
  const commands = commandsOf(text);
  const variables = new Set([...outer, ...assignedIn(commands, name)]);
  return commands.some((words) => commandRuns(words, name, variables, bare));
}

export const shellRuns = (text: string, name: string): boolean => textRuns(text, name, new Set(), true);

const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'exec', 'command']);
const NPM_RUN = new Set(['run', 'run-script']);

function npmCommandRuns(words: readonly string[], key: string): boolean {
  let at = 0;
  const skipFlags = (): void => { while (words[at]?.startsWith('-')) at += 1; };
  while (at < words.length && (LEADERS.has(words[at]!) || ASSIGNMENT.test(words[at]!))) at += 1;
  while (at < words.length && WRAPPERS.has(commandName(words[at]!))) {
    at += 1;
    skipFlags();
  }
  if (commandName(words[at] ?? '') !== 'npm' || !NPM_RUN.has(words[at + 1] ?? '')) return false;
  at += 2;
  skipFlags();
  return words[at] === key;
}

const npmTextRuns = (text: string, key: string): boolean => commandsOf(text).some((words) => npmCommandRuns(words, key));

const SHELL_FILE = /\.(sh|bats)$/;

const RUNNING_CALL = /^(spawn|exec|fork|run|copy|cp|read)([A-Z]\w*)?$/;
const CARRIERS = new Set([
  ts.SyntaxKind.TemplateSpan, ts.SyntaxKind.TemplateExpression, ts.SyntaxKind.ArrayLiteralExpression, ts.SyntaxKind.SpreadElement,
  ts.SyntaxKind.ParenthesizedExpression, ts.SyntaxKind.AsExpression, ts.SyntaxKind.SatisfiesExpression, ts.SyntaxKind.NewExpression,
]);

const calleeName = (call: ts.CallExpression): string | undefined =>
  ts.isIdentifier(call.expression) ? call.expression.text : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : undefined;

const literalText = (node: ts.Node): string | undefined =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text
    : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((span) => `\${}${span.literal.text}`).join('') : undefined;

function reachesRun(source: ts.SourceFile, from: ts.Node, seen: Set<string>): boolean {
  let node = from;
  for (let parent = node.parent; parent !== undefined; node = parent, parent = node.parent) {
    if (ts.isCallExpression(parent)) {
      if (parent.expression === node) continue;
      if (RUNNING_CALL.test(calleeName(parent) ?? '')) return true;
      continue;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) continue;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken) continue;
    if (CARRIERS.has(parent.kind)) continue;
    if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) return usesRun(source, parent.name.text, seen);
    if (ts.isForOfStatement(parent) && parent.expression === node && ts.isVariableDeclarationList(parent.initializer)) {
      const declared = parent.initializer.declarations[0]?.name;
      return declared !== undefined && ts.isIdentifier(declared) && usesRun(source, declared.text, seen);
    }
    return false;
  }
  return false;
}

function usesRun(source: ts.SourceFile, identifier: string, seen: Set<string>): boolean {
  if (seen.has(identifier)) return false;
  seen.add(identifier);
  let runs = false;
  const visit = (node: ts.Node): void => {
    if (runs) return;
    if (ts.isIdentifier(node) && node.text === identifier && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)) runs = reachesRun(source, node, seen);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return runs;
}

export function npmRuns(file: string, text: string, key: string): boolean {
  if (SHELL_FILE.test(file)) return npmTextRuns(text, key);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  let runs = false;
  const visit = (node: ts.Node): void => {
    if (runs) return;
    const literal = literalText(node);
    if (literal !== undefined) {
      const parent = node.parent;
      const before = ts.isArrayLiteralExpression(parent) ? parent.elements[parent.elements.indexOf(node as ts.Expression) - 1] : undefined;
      const handed = literal === key && before !== undefined && NPM_RUN.has(literalText(before) ?? '');
      if ((handed || npmTextRuns(literal, key)) && reachesRun(source, node, new Set())) runs = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return runs;
}

export function codeRuns(file: string, text: string, name: string): boolean {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  let runs = false;
  const visit = (node: ts.Node): void => {
    if (runs) return;
    const literal = literalText(node);
    if (literal !== undefined && literal.includes(name)) {
      runs = textRuns(literal, name, new Set(), false) || reachesRun(source, node, new Set());
      if (!ts.isTemplateExpression(node)) return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return runs;
}
