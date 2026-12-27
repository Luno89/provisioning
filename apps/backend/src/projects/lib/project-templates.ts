import { ODOO_CHART_FILES } from '../../releases/lib/odoo-chart-template.js';
import { ODOO_E2E_HELPERS, ODOO_E2E_HELPERS_PATH } from '../../releases/lib/odoo-e2e-helpers.js';
import { E2E_RUNNER, PLAYWRIGHT_VERSION } from '../../engine/lib/e2e.js';
import { WORKSPACE_FILE, writeWorkspaceFile } from '../../engine/lib/workspace-file.js';

export interface TemplateFile {
  path: string;
  content: string;
}

const NODE_BASE_IMAGE = 'node:22-alpine';

const NODE_DOCKERFILE = (base: string) => [
  '# This Dockerfile already works. Change it only if you add dependencies or build steps.',
  '#',
  '# It is deliberately single-stage. A multi-stage build that copies node_modules out of an',
  '# install stage FAILS on a project with no dependencies — npm installs nothing, the directory',
  '# never exists, and the error names a path inside the builder rather than the cause.',
  '# Measured: three separate build failures from one rewrite of this file.',
  `FROM ${base}`,
  'WORKDIR /app',
  'COPY . .',
  '# Installs only if there is something to install, so a dependency-free project stays fast.',
  'RUN if [ -f package-lock.json ]; then npm ci --omit=dev; fi',
  '# The platform injects PORT; EXPOSE is documentation, not a binding.',
  'EXPOSE 8080',
  'CMD ["node", "src/server.js"]',
  '',
].join('\n');

const NODE_SERVER = [
  "import { createServer } from 'node:http';",
  '',
  '/**',
  ' * The port comes from the environment.',
  ' *',
  " * The deployment sets PORT and probes it. Binding a hardcoded port instead is the difference",
  ' * between a service that comes up and one that restarts forever.',
  ' */',
  'const port = Number(process.env.PORT) || 8080;',
  '',
  'export const server = createServer((req, res) => {',
  '  // A health endpoint from the first commit, so "is it up" is answerable before there is',
  '  // anything else to ask.',
  "  if (req.url === '/health') {",
  "    res.writeHead(200, { 'content-type': 'application/json' });",
  "    return res.end(JSON.stringify({ status: 'ok' }));",
  '  }',
  "  res.writeHead(404, { 'content-type': 'application/json' });",
  "  res.end(JSON.stringify({ error: 'Not found' }));",
  '});',
  '',
  '// Not started on import, so a test can bind an ephemeral port instead.',
  'if (process.argv[1]?.endsWith("server.js")) {',
  '  server.listen(port, () => console.log(`listening on ${port}`));',
  '}',
  '',
].join('\n');

const NODE_TEST = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert';",
  "import { server } from '../src/server.js';",
  '',
  '// Port 0 lets the OS choose, so tests never collide with anything already listening.',
  "test('health endpoint answers', async () => {",
  '  await new Promise((resolve) => server.listen(0, resolve));',
  '  const { port } = server.address();',
  '  const res = await fetch(`http://127.0.0.1:${port}/health`);',
  '  assert.strictEqual(res.status, 200);',
  "  assert.deepStrictEqual(await res.json(), { status: 'ok' });",
  '  server.close();',
  '});',
  '',
].join('\n');

const NODE_PACKAGE = (name: string) => `${JSON.stringify({
  name,
  version: '0.1.0',
  private: true,
  type: 'module',
  main: 'src/server.js',
  // The runtime's own runner. There is a package registry in the cluster, but a project that needs
  // nothing installed to run its tests is one less thing that can fail.
  scripts: { test: 'node --test test/*.test.js', start: 'node src/server.js' },
}, null, 2)}\n`;

const README = (name: string, kind: string) => [
  `# ${name}`,
  '',
  `A ${kind} scaffolded by Koala.`,
  '',
  '## Running it',
  '',
  '```sh',
  'npm test      # node --test',
  'npm start     # listens on $PORT, default 8080',
  '```',
  '',
  'Pushing to the default branch builds an image and deploys it. `/health` is what the',
  'deployment checks.',
  '',
].join('\n');

const MCP_SERVER = `import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

/**
 * The tools this server offers.
 *
 * Add to this list and the server advertises them; nothing else needs changing. \`inputSchema\` is
 * JSON Schema, which is what a caller reads to know how to call the tool.
 */
const TOOLS = [
  {
    name: 'echo',
    description: 'Returns whatever it is given. Replace this with a real tool.',
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string', description: 'Anything at all.' } },
      required: ['message'],
    },
    run: async ({ message }) => \`You said: \${message}\`,
  },
];

const PROTOCOL_VERSION = '2025-06-18';

/** A JSON-RPC reply. Every response is 200 — errors travel in the body, per JSON-RPC. */
const reply = (res, id, payload, sessionId) => {
  res.writeHead(200, {
    'content-type': 'application/json',
    // Streamable HTTP is not stateless: the client sends this back on every later call.
    ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
  });
  res.end(JSON.stringify({ jsonrpc: '2.0', id, ...payload }));
};

const server = createServer(async (req, res) => {
  // The platform probes this to decide whether the deployment is healthy.
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok' }));
  }

  if (req.url !== '/mcp' || req.method !== 'POST') {
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Not found' }));
  }

  let body = '';
  for await (const chunk of req) body += chunk;

  let message;
  try {
    message = JSON.parse(body);
  } catch {
    return reply(res, 0, { error: { code: -32700, message: 'Parse error' } });
  }
  const id = message.id ?? 0;

  if (message.method === 'initialize') {
    return reply(res, id, {
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'NAME_PLACEHOLDER', version: '0.1.0' },
      },
    }, randomUUID());
  }

  if (message.method === 'tools/list') {
    // Without \`run\`, which is this server's business and not the caller's.
    return reply(res, id, {
      result: { tools: TOOLS.map(({ run, ...tool }) => tool) },
    });
  }

  if (message.method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === message.params?.name);
    if (!tool) {
      return reply(res, id, { error: { code: -32602, message: \`No tool named "\${message.params?.name}"\` } });
    }
    try {
      const text = await tool.run(message.params?.arguments ?? {});
      // Content is an ARRAY of typed parts; a caller joins the text ones.
      return reply(res, id, { result: { content: [{ type: 'text', text: String(text) }] } });
    } catch (err) {
      // isError rather than a JSON-RPC error: the call reached the tool and the tool failed, which
      // is something the caller can act on.
      return reply(res, id, {
        result: { content: [{ type: 'text', text: String(err?.message ?? err) }], isError: true },
      });
    }
  }

  // A notification has no id and expects no reply.
  if (id === 0 && message.method?.startsWith('notifications/')) {
    res.writeHead(202);
    return res.end();
  }

  return reply(res, id, { error: { code: -32601, message: \`Unknown method "\${message.method}"\` } });
});

// PORT decides whether this is a service at all: a server that ignores it binds the wrong port,
// the readiness probe never passes, and the deployment restarts forever.
const port = Number(process.env.PORT) || 8080;
server.listen(port, () => console.log(\`MCP server listening on \${port}\`));
`;

const MCP_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * What the platform's registry actually calls. If these pass, it can introspect this server and
 * offer its tools to an agent; if they fail, it records the server as unreachable with no tools.
 */
const call = async (method, params = {}) => {
  const res = await fetch(\`http://127.0.0.1:\${process.env.PORT || 8080}/mcp\`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return { res, body: await res.json() };
};

test('initialize answers with a protocol version and a session', async () => {
  const { res, body } = await call('initialize', {});
  assert.equal(res.status, 200);
  assert.ok(body.result.protocolVersion, 'the client reads this');
  assert.ok(res.headers.get('mcp-session-id'), 'sent back on every later call');
});

test('tools/list is not empty', async () => {
  // A server with no tools is indistinguishable from a broken one to anything that lists it.
  const { body } = await call('tools/list');
  assert.ok(body.result.tools.length > 0);
  assert.ok(body.result.tools[0].inputSchema, 'a caller needs this to know how to call it');
});

test('tools/call returns text content', async () => {
  const { body } = await call('tools/call', { name: 'echo', arguments: { message: 'hi' } });
  assert.equal(body.result.content[0].type, 'text');
  assert.match(body.result.content[0].text, /hi/);
});

test('an unknown tool is an error, not a crash', async () => {
  const { res, body } = await call('tools/call', { name: 'nope', arguments: {} });
  assert.equal(res.status, 200, 'errors travel in the body, per JSON-RPC');
  assert.ok(body.error);
});
`;

export const NODE_SERVICE_FILES = [
  { path: 'Dockerfile', content: NODE_DOCKERFILE(NODE_BASE_IMAGE) },
  { path: 'package.json', content: NODE_PACKAGE('{{projectName}}') },
  { path: 'src/server.js', content: NODE_SERVER },
  { path: 'test/server.test.js', content: NODE_TEST },
  { path: 'README.md', content: README('{{projectName}}', 'service') },
];

export const MCP_SERVER_FILES = [
  { path: 'Dockerfile', content: NODE_DOCKERFILE(NODE_BASE_IMAGE) },
  { path: 'package.json', content: NODE_PACKAGE('{{projectName}}') },
  { path: 'src/server.js', content: MCP_SERVER.replace('NAME_PLACEHOLDER', '{{projectName}}') },
  { path: 'test/server.test.js', content: MCP_TEST },
  { path: 'README.md', content: README('{{projectName}}', 'service') },
];

export const LIBRARY_FILES = [
  { path: 'package.json', content: NODE_PACKAGE('{{projectName}}') },
  { path: 'README.md', content: README('{{projectName}}', 'library') },
];

const UI_PREVIEW_PORT = 8080;

export const UI_PLAYWRIGHT_CONFIG = `import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e-results/artifacts',
  use: { baseURL: 'http://127.0.0.1:${UI_PREVIEW_PORT}', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port ${UI_PREVIEW_PORT} --strictPort',
    url: 'http://127.0.0.1:${UI_PREVIEW_PORT}',
    reuseExistingServer: false,
    timeout: 2_147_483_647,
  },
});
`;

export const UI_E2E_EXAMPLE = `import { test, expect } from '@playwright/test';

test('the app opens and counts a click', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /count/i }).click();
  await expect(page.getByRole('button', { name: 'Count: 1' })).toBeVisible();
});
`;

const UI_APP_README = `# {{projectName}}

Interactive Vite + React user interface application.

## Browser tests

Changes a person would see come with a browser test in \`e2e/\` (TypeScript Playwright; \`e2e/app.spec.ts\` shows
the shape). Run them with:

\`\`\`
koala-e2e e2e
\`\`\`

\`koala-e2e\` installs the packages if they are missing, builds the app and serves it with \`playwright.config.ts\`'s
\`webServer\`, then runs the specs in Chromium and says \`koala-e2e: PASSED\` or \`koala-e2e: FAILED\`. Screenshots and
traces of failures land in \`e2e-results/\`. Keep \`@playwright/test\` at ${PLAYWRIGHT_VERSION}: that is the Chromium
the workspace has. A task checks them with:

\`\`\`
"checks": { "e2e": { "specs": ["e2e/<the spec>.spec.ts"] } }
\`\`\`
`;

export const UI_APP_FILES = [
  {
    path: 'package.json',
    content: JSON.stringify({
      name: '{{projectName}}',
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'vite',
        build: 'vite build',
        preview: 'vite preview',
        'test:e2e': 'koala-e2e',
      },
      dependencies: {
        react: '^19.0.0',
        'react-dom': '^19.0.0',
      },
      devDependencies: {
        '@playwright/test': PLAYWRIGHT_VERSION,
        '@vitejs/plugin-react': '^4.3.4',
        typescript: '^5.7.2',
        vite: '^6.0.7',
      },
    }, null, 2),
  },
  {
    path: 'vite.config.ts',
    content: `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
  preview: {
    host: '0.0.0.0',
    port: 8080,
  },
});
`,
  },
  {
    path: 'index.html',
    content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{{projectName}}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
  },
  {
    path: 'src/main.tsx',
    content: `import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
`,
  },
  {
    path: 'src/App.tsx',
    content: `import React, { useState } from 'react';

export function App() {
  const [count, setCount] = useState(0);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: '2rem', maxWidth: '800px', margin: '0 auto' }}>
      <h1>{{projectName}}</h1>
      <p>Frontend user interface application.</p>
      <button
        type="button"
        onClick={() => setCount((c) => c + 1)}
        style={{ padding: '0.5rem 1rem', fontSize: '1rem', cursor: 'pointer' }}
      >
        Count: {count}
      </button>
    </main>
  );
}
`,
  },
  {
    path: 'src/index.css',
    content: `body {
  margin: 0;
  background-color: #0f172a;
  color: #f8fafc;
}
`,
  },
  {
    path: 'Dockerfile',
    content: `FROM ${NODE_BASE_IMAGE} AS build
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
`,
  },
  {
    path: 'README.md',
    content: UI_APP_README,
  },
  { path: '.gitignore', content: 'node_modules/\ndist/\ne2e-results/\ntest-results/\n' },
  { path: WORKSPACE_FILE, content: writeWorkspaceFile({ needs: [E2E_RUNNER] }) },
  { path: 'playwright.config.ts', content: UI_PLAYWRIGHT_CONFIG },
  { path: 'e2e/app.spec.ts', content: UI_E2E_EXAMPLE },
];

export const RESEARCH_PAPER_FILES = [
  {
    path: 'paper.md',
    content: `# {{projectName}}

## Abstract
Brief overview summarizing the background, methodology, experimental findings, and conclusions.

## Introduction
Problem statement, operational context, and core research objectives.

## Methodology
Investigation tooling, experimental setup, datasets, and execution environment.

## Analysis & Findings
Detailed experimental results, verified empirical data, comparative metrics, and trade-offs.

## Limitations & Non-Goals
Operational bounds and constraints of this work.

## Conclusion
Key takeaways and recommended future directions.

## References
Cited academic publications, repositories, cluster documentation, and benchmark traces.
`,
  },
  {
    path: 'metadata.json',
    content: JSON.stringify({
      title: '{{projectName}}',
      kind: 'research-paper',
      status: 'draft',
      citations: [],
    }, null, 2),
  },
  {
    path: 'README.md',
    content: `# {{projectName}}\n\nResearch paper and technical synthesis document.\n`,
  },
];

export const DECISION_BRIEF_FILES = [
  {
    path: 'brief.md',
    content: `# Decision Brief: {{projectName}}

## Context & Problem Statement
The operational problem or technical architecture change requiring an explicit decision.

## Decision Drivers & Constraints
Evaluation criteria, non-functional requirements, latency/budget bounds, and prerequisites.

## Options Considered
Detailed breakdown of candidate approaches evaluated.

## Tradeoff Matrix
Multi-variable comparative analysis (see matrix.csv for scored criteria).

## Recommendation
Unambiguous recommendation backed by empirical evidence and comparative analysis.

## Implementation Plan & Risks
Execution milestones, backward compatibility guarantees, and fallback procedures.
`,
  },
  {
    path: 'matrix.csv',
    content: `Option,Feasibility,Impact,Cost,Risk,Confidence,Recommendation
Option A (Recommended),High,High,Low,Low,High,Selected
Option B,Medium,Medium,Medium,Medium,Medium,Alternative
`,
  },
  {
    path: 'README.md',
    content: `# Decision Brief: {{projectName}}\n\nEvaluates architectural options and documents rationale.\n`,
  },
];

export const DATASET_FILES = [
  {
    path: 'schema.json',
    content: JSON.stringify({
      $schema: 'http://json-schema.org/draft-07/schema#',
      title: '{{projectName}}Record',
      type: 'object',
      properties: {
        id: { type: 'string' },
        timestamp: { type: 'string' },
        source: { type: 'string' },
        data: { type: 'object' },
      },
      required: ['id', 'timestamp', 'source', 'data'],
    }, null, 2),
  },
  {
    path: 'dataset.jsonl',
    content: `{"id":"sample-001","timestamp":"2026-01-01T00:00:00Z","source":"bootstrap","data":{"verified":true}}\n`,
  },
  {
    path: 'README.md',
    content: `# {{projectName}} Dataset\n\nCurated and validated data records with schema provenance.\n`,
  },
];

export const BENCHMARK_FILES = [
  {
    path: 'benchmark.js',
    content: `import { performance } from 'node:perf_hooks';

console.log('Running benchmark suite for {{projectName}}...');
const start = performance.now();
// Simulated workload
let accum = 0;
for (let i = 0; i < 100_000; i++) {
  accum += Math.sqrt(i);
}
const elapsed = performance.now() - start;
console.log(\`Benchmark completed in \${elapsed.toFixed(2)}ms (checksum: \${accum.toFixed(0)})\`);
`,
  },
  {
    path: 'package.json',
    content: JSON.stringify({
      name: '{{projectName}}',
      version: '1.0.0',
      type: 'module',
      scripts: {
        test: 'node benchmark.js',
        bench: 'node benchmark.js',
      },
    }, null, 2),
  },
  {
    path: 'README.md',
    content: `# Benchmark: {{projectName}}\n\nReproducible performance benchmarks and metrics suite.\n`,
  },
];

export const INVESTIGATION_FILES = [
  {
    path: 'report.md',
    content: `# Root Cause Investigation: {{projectName}}

## Executive Summary
Concise statement of the observed failure, performance regression, or unexpected behavior.

## Timeline of Events
Chronological sequence of logs, alerts, and state mutations.

## Symptoms & Diagnostic Evidence
Full log extracts, network captures, stack traces, and pod failure statuses.

## Root Cause Analysis
Technical explanation of the defect mechanism and five-whys analysis.

## Remediation & Preventative Action
Immediate fix applied and systemic guardrails established to prevent recurrence.
`,
  },
  {
    path: 'reproduction.sh',
    content: `#!/usr/bin/env bash
set -euo pipefail
echo "Reproducing failure case for {{projectName}}..."
`,
  },
  {
    path: 'README.md',
    content: `# Investigation: {{projectName}}\n\nRoot cause analysis and diagnostic evidence.\n`,
  },
];

const ODOO_DOCKERFILE = `FROM {{odooImage}}
USER root
COPY ./addons /mnt/extra-addons
RUN chown -R odoo:odoo /mnt/extra-addons
USER odoo
`;

const ODOO_README = (name: string) => `# ${name}

Odoo {{version}} Community addons, built on the Odoo {{version}} image Koala pins (\`{{odooImage}}\`), with \`addons/\` copied to \`/mnt/extra-addons\`.

- Every feature is a module, or a change to one, under \`addons/\` — see \`addons/README.md\`.
- How a change is checked: \`CHECKS.md\`.
- A push to \`main\` builds the image.
`;

const ODOO_ADDONS_README = `# Addons

One folder per module. A module's folder name is its technical name: lower case, words joined by underscores.

\`\`\`
addons/sale_delivery_note/
  __init__.py                 from . import models
  __manifest__.py             name, version '{{version}}.0.1.0.0', depends, data, license 'LGPL-3'
  models/__init__.py          from . import sale_order
  models/sale_order.py        class SaleOrder(models.Model): _inherit = 'sale.order'; a new field
  views/sale_order_views.xml  inherits the form view to show the field
  {{accessFile}}  access rules for any new model
  tests/__init__.py           from . import test_sale_order
  tests/test_sale_order.py    TransactionCase tests of what the module adds
\`\`\`

- Extend existing models with \`_inherit\`; never edit Odoo's own modules.
- Every file listed under \`data\` in the manifest has to exist, and every new model needs an access rule.
- Every module has tests in \`tests/\` for what it adds; \`odoo-check\` runs only the modules you name.
- Odoo's own source is in the workspace at \`/usr/lib/python3/dist-packages/odoo\`; read the model or view you extend
  there rather than trusting memory of another version.

## Odoo {{version}}

{{versionNotes}}
`;

const ODOO_CHECKS = `# How work on this project is checked

Run from the repository root:

\`\`\`
odoo-check <module>[,<module>] addons
\`\`\`

It installs the named modules into a fresh, throwaway Odoo {{version}} database, runs their tests, and ends with
\`odoo-check: PASSED\` or \`odoo-check: FAILED\`. Name every module the work added or changed, and the modules that
depend on them.

Changes a person would see — a field, a view, a menu, a button — come with a browser test in \`e2e/\`
(TypeScript Playwright; \`e2e/signs-in.spec.ts\` shows the shape). Run it with:

\`\`\`
odoo-e2e <module>[,<module>] e2e
\`\`\`

It installs the modules into a throwaway Odoo it serves on localhost, signs in there as \`ODOO_LOGIN\` /
\`ODOO_PASSWORD\` (that throwaway database's own admin, never a real one), runs the specs in Chromium, and ends with
\`odoo-e2e: PASSED\` or \`odoo-e2e: FAILED\`. When a test fails it prints what the page showed at that moment — the
buttons with their labels and names, the fields with their values, any dialog or notification — so a selector that
matched nothing shows what was there instead. Screenshots, traces and videos of failures land in \`e2e-results/\`.

While writing a spec, run it with \`odoo-e2e --keep <module>[,<module>] <spec>\`: the Odoo it serves stays up, so the
next run takes seconds rather than a fresh install. It upgrades the modules in place when anything under
\`addons/\` changed, and starts over when the module list changes. \`odoo-e2e --stop\` ends it. Run once without
\`--keep\` before you are done, since that is what the checks run.

Write specs with the helpers in \`e2e/odoo.ts\` rather than guessing at Odoo {{version}}'s markup: \`signIn\`,
\`openAction(page, 'sale.action_quotations_with_onboarding', { newRecord: true })\`, \`fill\` and \`choose\` (a
many2one, optionally creating the record) and \`tick\` and \`pick\` by field name, \`addLine\` for a one2many,
\`save\` (returns the record id), \`press\` for a form button by its method name, \`smartButton\`, and \`reportHtml\`
to read a printed report as HTML. Import \`test\` and \`expect\` from \`./odoo\` too: they give each step ten seconds
rather than the whole test's minute and record what the page showed when a test fails.

A task whose work a person would see carries the browser tests as its check, so each test is reported on its own and
a failure keeps what the browser saw:

\`\`\`
"checks": { "e2e": { "specs": ["e2e/<the spec>.spec.ts"] } }
\`\`\`

That serves every module under \`addons/\` the same way (\`koala-e2e <specs>\`).

Specs sign in as a test user, \`koala-e2e\`, with the admin's rights but not the admin's record: \`signIn\` reads it
from \`ODOO_LOGIN\` / \`ODOO_PASSWORD\`, in the checks and in the preview alike. Never edit the Administrator (user 2) or
any record a spec did not make to stand in for one: make the user, partner or product the test needs.

Every build that reaches the preview slot runs all of \`e2e/\` again there, against a copy of the live data, signed
in as that same test user. The
result shows on the release's card as advice; the person still decides whether to cut over. Outgoing mail and
scheduled jobs are off in a preview, and what the tests change there is thrown away. Write specs that hold on real
data: make the records a test looks at, rather than counting on them being there.

Changes under \`deploy/chart/\` (the Helm chart this project deploys with) are checked with:

\`\`\`
helm lint deploy/chart && helm template check deploy/chart --set image.repository=check --set slots.a.tag=x > /dev/null
\`\`\`

The chart keeps two slots, a and b, on one PostgreSQL; the platform decides which is live and which tag each runs, so
leave \`live\`, \`slots\`, \`image\` and \`preview\` to it. It gives the project its address by reading the ConfigMap
\`koala-web\` in \`templates/web.yaml\`, which names the Services to send people to, so keep that file and add no Ingress.

A piece of work is done when:
- \`odoo-check\` says PASSED for every module it touched, and \`odoo-e2e\` for its browser tests when it has any;
- each module's tests cover what the work added (a new field is set and read back, a new rule is enforced);
- the manifest lists every data file, and every new model has an access rule.

A judge runs the same command against the claimed commit and reads the tests, not only the result.
`;

export const ODOO_PLAYWRIGHT_CONFIG = `import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e-results/artifacts',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: process.env.BASE_URL,
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
});
`;

export const ODOO_E2E_EXAMPLE = `import { test, expect, signIn } from './odoo';

test('a person signs in and reaches the Odoo home', async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(/\\/odoo/);
  await expect(page.locator('.o_main_navbar')).toBeVisible();
});
`;

export const ODOO_18_VARS = {
  odooImage: 'odoo:18.0@sha256:580af0e1c1d7bd791bb085400faaf1d56be091ea91a8d0706fb73b5fa876c174',
  accessFile: 'security/ir.model.access.csv',
  versionNotes: [
    '- Access rules are `ir.model.access` rows: `id,name,model_id:id,group_id:id,perm_read,perm_write,perm_create,perm_unlink`, with `model_id:id` written `model_<model_with_underscores>`. Record rules are `ir.rule` records.',
    '- SQL constraints are `_sql_constraints` on the model.',
  ].join('\n'),
};

export const ODOO_20_VARS = {
  odooImage: 'ghcr.io/luno89/nowrinkles/odoo:20.0-84ec12a2b2f4@sha256:d4f8d483a2d849bbda8d82be77d520c9ddf3a179127f50f9aefa9f14f977f368',
  accessFile: 'security/ir.access.csv',
  versionNotes: [
    'Odoo 20 changed things that Odoo 18 and older did differently; write it the Odoo 20 way:',
    '- Access rules are `ir.access` rows in `security/ir.access.csv`: `id,name,model_id,group_id/id,operation,domain`. `model_id` is the model\'s name (`sale.order`), `operation` is letters of `crud` (`r`, `cru`, `crud`), and `domain` is empty or a domain limiting the records the rule allows. `ir.model.access` and `ir.rule` no longer exist: a record rule is an `ir.access` row with a domain.',
    '- SQL constraints are `models.Constraint(\'unique(field)\', \'message\')` attributes on the model (`_name_unique = models.Constraint(...)`); `_sql_constraints` is ignored.',
    '- A user\'s groups are `group_ids` (not `groups_id`).',
  ].join('\n'),
};

export const ODOO_ADDONS_FILES = [
  { path: 'Dockerfile', content: ODOO_DOCKERFILE },
  { path: 'README.md', content: ODOO_README('{{projectName}}') },
  { path: 'addons/README.md', content: ODOO_ADDONS_README },
  { path: 'CHECKS.md', content: ODOO_CHECKS },
  { path: '.gitignore', content: '__pycache__/\n*.pyc\ne2e-results/\n' },
  { path: 'playwright.config.ts', content: ODOO_PLAYWRIGHT_CONFIG },
  { path: 'e2e/signs-in.spec.ts', content: ODOO_E2E_EXAMPLE },
  { path: ODOO_E2E_HELPERS_PATH, content: ODOO_E2E_HELPERS },
  ...ODOO_CHART_FILES,
];
