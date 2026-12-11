const CLUSTER_TOOLS = ['kubectl', 'helm']
const SPAWNERS = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'execa', 'execShell', 'shell']
const PATH_BUILDERS = ['join', 'resolve']
const TOOL_TABLES = ['KUBE_TOOLS']

const toolNamed = (text) => {
  if (typeof text !== 'string') return undefined
  const first = text.trim().split(/\s+/)[0] ?? ''
  const base = first.split('/').pop()
  return CLUSTER_TOOLS.includes(base) ? base : undefined
}

const textOf = (node) => {
  if (!node) return undefined
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral') return node.quasis.map((quasi) => quasi.value.cooked ?? '').join('X')
  return undefined
}

const calleeName = (node) => (node.callee.type === 'Identifier' ? node.callee.name : node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier' ? node.callee.property.name : undefined)

const builtPathTo = (node) => {
  if (node?.type !== 'CallExpression' || !PATH_BUILDERS.includes(calleeName(node))) return undefined
  const parts = node.arguments.map(textOf)
  const last = parts[parts.length - 1]
  if (typeof last !== 'string') return undefined
  const tail = last.split('/').pop()
  return CLUSTER_TOOLS.includes(tail) && (parts.length > 1 || last.includes('/')) ? tail : undefined
}

const tableTool = (node) =>
  node?.type === 'MemberExpression' && node.object.type === 'Identifier' && TOOL_TABLES.includes(node.object.name) && node.property.type === 'Identifier' && CLUSTER_TOOLS.includes(node.property.name)
    ? node.property.name
    : undefined

const startsTool = (node) => toolNamed(textOf(node)) ?? builtPathTo(node)

const ONE_DOOR = "only @koala/provision's kube runs kubectl or helm"

export const CLUSTERS_PLUGIN = {
  rules: {
    'one-door': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const report = (node, tool) => context.report({ node, message: `${tool}: ${ONE_DOOR}` })
        return {
          CallExpression(node) {
            const name = calleeName(node)
            if (SPAWNERS.includes(name)) {
              const tool = startsTool(node.arguments[0]) ?? tableTool(node.arguments[0])
              if (tool) report(node, tool)
              return
            }
            const tool = builtPathTo(node)
            if (tool) report(node, tool)
          },
          Property(node) {
            if (node.key.type !== 'Identifier' || node.key.name !== 'command') return
            const run = node.parent?.type === 'ObjectExpression' && node.parent.properties.some((other) => other.type === 'Property' && other.key.type === 'Identifier' && other.key.name === 'args')
            if (!run) return
            const tool = startsTool(node.value)
            if (tool) report(node, tool)
          },
          MemberExpression(node) {
            if (node.object.type === 'Identifier' && node.object.name === 'TOOLS' && node.property.type === 'Identifier' && CLUSTER_TOOLS.includes(node.property.name)) report(node, node.property.name)
          },
        }
      },
    },
  },
}

export const oneDoor = ({ files, ignores = [], parser }) => ({
  files,
  ignores,
  languageOptions: { parser },
  plugins: { clusters: CLUSTERS_PLUGIN },
  rules: { 'clusters/one-door': 'error' },
})
