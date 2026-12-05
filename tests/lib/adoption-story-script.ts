import type { CheckScript } from '../../apps/backend/src/checks/index.js';

const JUDGE_SAW_IT_PASS = 'odoo-check verified by the judge';

const checked = (module: string, then: string): string =>
  `out=$(odoo-check ${module} addons 2>&1); case "$out" in *"odoo-check: PASSED"*) ${then};; *) printf '%s\\n' "$out" | tail -n 30; exit 1;; esac`;

export function adoptionStoryScript(story: { module: string; refs: readonly string[] }): CheckScript {
  const { module, refs } = story;
  const judgeChecks = checked(module, `printf 'odoo-check %s\\n' 'verified by the judge'`);
  return {
    rules: [
      {
        when: { offered: ['export_customizations'], said: `create mode 100644 addons/${module}/` },
        reply: { say: `I exported ${refs.length} customizations into addons/${module} exactly as the live app holds them; odoo-check ${module} addons passed, and addons/${module} is committed.` },
      },
      {
        when: { offered: ['export_customizations'], called: ['export_customizations'], notCalled: ['run_command'] },
        reply: { call: [{ tool: 'run_command', arguments: { command: checked(module, `git add addons/${module} && git commit -m "Bring what was made in the live app into git"`) } }] },
      },
      {
        when: { offered: ['export_customizations'], notCalled: ['export_customizations'] },
        reply: { call: [{ tool: 'export_customizations', arguments: { refs: [...refs] } }] },
      },
      {
        when: { offered: ['settle_leaf'], called: ['settle_leaf'] },
        reply: { say: `The leaf is settled verified: odoo-check ${module} addons passed on the claimed commit.` },
      },
      {
        when: { offered: ['settle_leaf'], called: ['run_command'], notCalled: ['settle_leaf'], asked: '"leafId": "([^"]+)"', said: JUDGE_SAW_IT_PASS },
        reply: { call: [{ tool: 'settle_leaf', arguments: { leafId: '{{asked.1}}', verdict: 'verified', note: `odoo-check ${module} addons passed on the claimed commit, and addons/${module} holds the records exported from the live app.` } }] },
      },
      {
        when: { offered: ['settle_leaf'], notCalled: ['run_command'] },
        reply: { call: [{ tool: 'run_command', arguments: { command: judgeChecks } }] },
      },
      {
        when: { offered: ['record_verdict'], called: ['record_verdict'] },
        reply: { say: `The work is met: odoo-check ${module} addons passed, and addons/${module} holds the exported records.` },
      },
      {
        when: { offered: ['record_verdict'], called: ['run_command'], notCalled: ['record_verdict'], said: JUDGE_SAW_IT_PASS },
        reply: { call: [{ tool: 'record_verdict', arguments: { verdict: 'met', reasoning: `odoo-check ${module} addons passed when I ran it, and addons/${module} holds the exported records.`, judged: [`addons/${module}`] } }] },
      },
      {
        when: { offered: ['record_verdict'], notCalled: ['run_command'] },
        reply: { call: [{ tool: 'run_command', arguments: { command: judgeChecks } }] },
      },
      {
        when: { asked: 'Does this verdict say the work meets what was expected\\?.*Text:\\s*\\{\\s*"result": "The work is met:' },
        reply: { say: 'yes\nThe verdict says the work is met: the judge ran odoo-check itself and it passed.' },
      },
      {
        when: { offered: ['save_memory', 'forget_memory'] },
        reply: { say: 'Nothing here needs remembering beyond what the project already holds.' },
      },
    ],
  };
}
