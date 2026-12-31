import tseslint from 'typescript-eslint'

const SWALLOWED = ":matches([body.type='Identifier'][body.name='undefined'], [body.type='BlockStatement'][body.body.length=0], [body.type='Literal'], [body.type='ArrayExpression'][body.elements.length=0], [body.type='ObjectExpression'][body.properties.length=0])"
const SWALLOW_MESSAGE = 'a failure dropped silently turns into a hang or a wrong answer later: handle it, or say why it does not matter with ignore(why) from @koala/engine-core/failures'

const MADE_UP = (key) => `:matches([${key}=null], [${key}.type='Identifier'][${key}.name='undefined'], [${key}.type='Literal'], [${key}.type='ArrayExpression'][${key}.elements.length=0], [${key}.type='ObjectExpression'][${key}.properties.length=0])`
const MADE_UP_MESSAGE = 'a failure answered with a made-up value is shown to the person as if it were true: return the failure with its reason, or say why it does not matter with ignore(why) from @koala/engine-core/failures'
const WARN_MESSAGE = 'a failure that is only logged is lost to the person, who sees the work carry on as if it had worked: handle it, throw it, or say why it does not matter with ignore(why) from @koala/engine-core/failures'
const HANDLER_MESSAGE = 'Express 4 never awaits a handler, so one that rejects sends no response and the request hangs: wrap it in asyncRoute'

export const ASYNC_HANDLER_IN_VARIABLE = {
  selector: ":matches(VariableDeclarator[id.typeAnnotation.typeAnnotation.typeName.name='RequestHandler'], VariableDeclarator[id.typeAnnotation.typeAnnotation.typeName.right.name='RequestHandler']) > :matches(ArrowFunctionExpression, FunctionExpression).init[async=true]",
  message: HANDLER_MESSAGE,
}

const consoleCall = (statement) => {
  if (statement.type !== 'ExpressionStatement' || statement.expression.type !== 'CallExpression') return false
  const callee = statement.expression.callee
  return callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'console'
}

const onlyConsole = (block) => block.body.length > 0 && block.body.every(consoleCall)

const isFunction = (node) => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression'

const failureHandler = (call) => {
  if (call.callee.type !== 'MemberExpression' || call.callee.property.type !== 'Identifier') return undefined
  if (call.callee.property.name === 'catch') return isFunction(call.arguments[0]) ? call.arguments[0] : undefined
  if (call.callee.property.name === 'then' && call.arguments.length === 2) return isFunction(call.arguments[1]) ? call.arguments[1] : undefined
  return undefined
}

export const FAILURES_PLUGIN = {
  rules: {
    'no-warn-and-carry-on': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        return {
          CatchClause(node) {
            if (onlyConsole(node.body)) context.report({ node, message: WARN_MESSAGE })
          },
          CallExpression(node) {
            const handler = failureHandler(node)
            if (handler && handler.body.type === 'BlockStatement' && onlyConsole(handler.body)) context.report({ node: handler, message: WARN_MESSAGE })
          },
        }
      },
    },
  },
}

const FUNCTION = ':matches(ArrowFunctionExpression, FunctionExpression)'

export const SWALLOWING = [
  { selector: `CallExpression[callee.property.name='catch'] > ${FUNCTION}.arguments > BlockStatement > ReturnStatement${MADE_UP('argument')}`, message: MADE_UP_MESSAGE },
  { selector: `CallExpression[callee.property.name='then'][arguments.length=2] > ${FUNCTION}.arguments:nth-child(2) > BlockStatement > ReturnStatement${MADE_UP('argument')}`, message: MADE_UP_MESSAGE },
  { selector: `CatchClause > BlockStatement > ReturnStatement${MADE_UP('argument')}`, message: MADE_UP_MESSAGE },
  { selector: `CallExpression[callee.property.name='catch'] > ArrowFunctionExpression.arguments[params.length>0]${SWALLOWED}`, message: MADE_UP_MESSAGE },
  { selector: 'CatchClause > BlockStatement[body.length=0]', message: SWALLOW_MESSAGE },
  { selector: `CallExpression[callee.property.name='catch'] > ArrowFunctionExpression.arguments[params.length=0]${SWALLOWED}`, message: SWALLOW_MESSAGE },
  { selector: `CallExpression[callee.property.name='then'][arguments.length=2] > ArrowFunctionExpression.arguments:nth-child(2)[params.length=0]${SWALLOWED}`, message: SWALLOW_MESSAGE },
  { selector: "CallExpression[callee.property.name=/^(start|signalWithStart|execute)$/][callee.object.property.name='workflow'] > Literal.arguments:first-child", message: 'start a workflow by its function, so a renamed or misspelt workflow fails the typecheck rather than every start' },
]

const POLLING_MESSAGE = (what) => `polling is refused (${what}): pass in the event the wait is for with until(event) from @koala/engine-core/until, and name the final states that end it; only what cannot push belongs in the one visible prober`

export const PROBER_HOME = 'packages/engine-core/src/prober/index.ts'

const PROBER_PATHS = ['packages/engine-core/src/prober/', PROBER_HOME]

const LOOPS = new Set(['ForStatement', 'WhileStatement', 'DoWhileStatement', 'ForOfStatement', 'ForInStatement'])
const SLEEPERS = /^(sleep|delay|snooze|pause)(Ms)?$/i
const WAITERS_BY_NAME = new Set(['waitUntil', 'untilPolling'])
const WAITERS_BY_SOURCE = new Set(['until', 'untilWhile'])
const POLLING_SOURCE = /(^|\/)(three-roles|wiring-world)(\.js)?$|(^|\/)lib\/until(\.js)?$/
const WAIT_UNTIL_SOURCE = /(^|\/)wait-until(\.js)?$/

const calleeName = (callee) => {
  if (callee.type === 'Identifier') return callee.name
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') return callee.property.name
  return undefined
}

const endless = (test) => test === null || (test.type === 'Literal' && (test.value === true || test.value === 1))

const stringsOf = (node) => (node.type === 'Literal' && typeof node.value === 'string' ? [node.value] : [])

const refusedText = (text) => (/\bkubectl\b[^\n]*\bwait\b/.test(text) && /--timeout\b/.test(text) ? 'kubectl wait with --timeout' : /\bhelm\b[^\n]*--wait\b/.test(text) ? 'helm --wait' : undefined)

const refusedArgs = (elements) => {
  const words = elements.flatMap((element) => (element && element.type === 'Literal' && typeof element.value === 'string' ? [element.value] : []))
  if (words.includes('wait') && words.some((word) => word.startsWith('--timeout'))) return 'kubectl wait with --timeout'
  if (words.some((word) => word === '--wait' || word.startsWith('--wait=') || word === '--wait-for-jobs')) return 'helm --wait'
  return undefined
}

export const POLLING_PLUGIN = {
  rules: {
    'no-polling': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const file = context.filename.replaceAll('\\', '/')
        if (PROBER_PATHS.some((home) => file.endsWith(home))) return {}
        const report = (node, what) => context.report({ node, message: POLLING_MESSAGE(what) })
        const inLoop = (node) => context.sourceCode.getAncestors(node).some((ancestor) => LOOPS.has(ancestor.type))
        const refuseSource = (node, source, names) => {
          if (typeof source !== 'string') return
          if (WAIT_UNTIL_SOURCE.test(source)) return report(node, 'waitUntil')
          if (/(^|\/)lib\/until(\.js)?$/.test(source)) return report(node, 'tests/lib/until')
          if (names.some((name) => WAITERS_BY_NAME.has(name))) return report(node, 'a polling wait')
          if (POLLING_SOURCE.test(source) && names.some((name) => WAITERS_BY_SOURCE.has(name))) return report(node, 'a polling wait')
        }
        const refuseSpecifiers = (node) => {
          if (!node.source) return
          const names = node.specifiers.map((specifier) => (specifier.type === 'ImportSpecifier' || specifier.type === 'ExportSpecifier' ? (specifier.local?.name === undefined ? undefined : specifier.type === 'ImportSpecifier' ? specifier.imported.name : specifier.local.name) : specifier.type === 'ImportNamespaceSpecifier' || specifier.type === 'ExportAllDeclaration' ? 'until' : undefined)).filter((name) => name !== undefined)
          refuseSource(node, node.source.value, names)
        }
        const loopTest = (node) => {
          if (endless(node.test)) report(node, 'an endless loop around a check')
        }
        return {
          ImportDeclaration: refuseSpecifiers,
          ExportNamedDeclaration: refuseSpecifiers,
          ExportAllDeclaration(node) {
            refuseSource(node, node.source.value, ['until'])
          },
          ImportExpression(node) {
            if (node.source.type === 'Literal') refuseSource(node, node.source.value, [...WAITERS_BY_SOURCE])
          },
          ForStatement: loopTest,
          WhileStatement: loopTest,
          DoWhileStatement: loopTest,
          CallExpression(node) {
            const name = calleeName(node.callee)
            if (name === 'setInterval') return report(node, 'setInterval')
            if (name === 'setTimeout' && inLoop(node)) return report(node, 'setTimeout in a loop')
            if (name !== undefined && SLEEPERS.test(name) && inLoop(node)) return report(node, 'a sleep in a loop')
            if (name === 'require' && node.arguments[0]?.type === 'Literal') refuseSource(node, node.arguments[0].value, [...WAITERS_BY_NAME, ...WAITERS_BY_SOURCE])
          },
          ArrayExpression(node) {
            const what = refusedArgs(node.elements)
            if (what) report(node, what)
          },
          Literal(node) {
            const what = stringsOf(node).map(refusedText).find((found) => found !== undefined)
            if (what) report(node, what)
          },
          TemplateLiteral(node) {
            const what = refusedText(node.quasis.map((quasi) => quasi.value.cooked ?? '').join(' '))
            if (what) report(node, what)
          },
        }
      },
    },
  },
}

const LIMIT_MESSAGE = 'a test has no time limit: on a slow computer it fails work that was still going. A wait ends on what it waits for, or on the state in which that can never come, saying why'
const TESTS = new Set(['it', 'test', 'describe'])
const HOOKS = new Set(['beforeAll', 'beforeEach', 'afterAll', 'afterEach'])
const TIME_LIMIT = /^(timeout|testTimeout|hookTimeout|teardownTimeout)$/

const rootName = (callee) => {
  if (callee.type === 'Identifier') return callee.name
  if (callee.type === 'CallExpression') return rootName(callee.callee)
  return callee.type === 'MemberExpression' ? rootName(callee.object) : undefined
}

const namesLimit = (node) => node.type === 'ObjectExpression' && node.properties.some((property) => property.type === 'Property' && TIME_LIMIT.test(property.key.name ?? property.key.value))

const timeLimited = (call) => {
  const root = rootName(call.callee)
  if (root === 'vi' && calleeName(call.callee) === 'setConfig') return call.arguments.some(namesLimit)
  const body = TESTS.has(root) ? 1 : HOOKS.has(root) ? 0 : undefined
  return body !== undefined && (call.arguments.slice(body).some(namesLimit) || call.arguments.slice(body + 1).some((argument) => !isFunction(argument) && argument.type !== 'ObjectExpression'))
}

export const LIMITS_PLUGIN = {
  rules: {
    'no-time-limit-on-a-test': {
      meta: { type: 'problem', schema: [] },
      create: (context) => ({
        CallExpression(node) {
          if (timeLimited(node)) context.report({ node, message: LIMIT_MESSAGE })
        },
      }),
    },
  },
}

export const BUG_BACKED = {
  '@typescript-eslint/no-explicit-any': 'error',
  '@typescript-eslint/no-unsafe-member-access': 'error',
  '@typescript-eslint/no-unsafe-assignment': 'error',
  '@typescript-eslint/no-unsafe-argument': 'error',
  '@typescript-eslint/no-unsafe-call': 'error',
  '@typescript-eslint/no-unsafe-return': 'error',
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
  '@typescript-eslint/await-thenable': 'error',
  '@typescript-eslint/only-throw-error': 'error',
  '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
  'no-empty': ['error', { allowEmptyCatch: false }],
  'failures/no-warn-and-carry-on': 'error',
  'polling/no-polling': 'error',
  'limits/no-time-limit-on-a-test': 'error',
}

export function bugBacked({ files, root, project = true }) {
  return {
    files,
    languageOptions: { parser: tseslint.parser, parserOptions: { ...(project === true ? { projectService: true } : { project }), tsconfigRootDir: root } },
    plugins: { '@typescript-eslint': tseslint.plugin, failures: FAILURES_PLUGIN, polling: POLLING_PLUGIN, limits: LIMITS_PLUGIN },
    rules: BUG_BACKED,
  }
}
