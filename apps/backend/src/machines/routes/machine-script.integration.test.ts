import path from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it } from 'vitest';
import { mountRouter, type Harness } from '../../platform/routes/test-harness.js';
import { MachineBundle } from '../services/MachineBundle.js';
import { machineScriptRoute } from './machine-script.js';

const REPO = path.resolve(import.meta.dirname, '../../../../..');
const sites: Harness[] = [];
afterEach(async () => { for (const site of sites.splice(0)) await site.close(); });

describe('the join command\'s script root serves', () => {
  it('is whole for a person with no account yet: the shared fetch in, the Koala they ask named, nothing left to fill in', async () => {
    const site = await mountRouter({ prefix: '/machine.sh', user: null, open: true, router: () => machineScriptRoute(new MachineBundle(REPO, path.join(REPO, 'unused')), 'https://app.koala.example') });
    sites.push(site);
    const answer = await axios.get<string>(site.url('/machine.sh'));
    expect(answer.headers['content-type']).toContain('text/x-shellscript');
    expect(answer.data).toContain('KOALA_URL="https://app.koala.example"');
    expect(answer.data).toMatch(/^fetched\(\) \{$/m);
    expect(answer.data).toMatch(/^\s+fetched "https:\/\/nodejs\.org\//m);
    expect(answer.data).not.toContain('__FETCHED__');
    expect(answer.data).not.toContain('__KOALA_URL__');
  });
});
