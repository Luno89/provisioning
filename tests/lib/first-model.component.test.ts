import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { builtFrontend, koalaServing } from './built-frontend.js';
import { firstModelAsked } from './first-model.js';
import { visiting } from './visited-page.js';
import { drawn, type Watched } from './watched-page.js';

const built = mkdtempSync(join(tmpdir(), 'koala-frontend-'));
beforeAll(async () => { await builtFrontend(built); });
afterAll(() => { rmSync(built, { recursive: true, force: true }); });

const QWEN = { id: 'qwen', name: 'Qwen', provider: 'custom', model: 'qwen' };

const koalaOf = (defaultModelId: string | null): Record<string, unknown> => ({
  '/api/auth/me': { id: 'u1', email: 'owner@koala.test', permissions: { use: true } },
  '/api/auth/projects-on': { url: null },
  '/api/identity/instance': { instance: null, servesTenants: true },
  '/api/clusters': [],
  '/api/deployments': [],
  '/api/credentials': { providers: [] },
  '/api/pending-approvals': [],
  '/api/home': { needsYou: { count: 0, lines: [], unread: [] }, checkedAt: '2026-12-30T09:00:00.000Z' },
  '/api/running': { items: [], bench: { paused: false }, keeper: { paused: false, held: 0 } },
  '/api/mesh/local-agents': [],
  '/api/models': defaultModelId ? [QWEN] : [],
  '/api/models/default': { defaultModelId, globalModelOverride: false },
  '/api/talk': { projects: [] },
  '/api/trees': [],
  '/api/projects': [],
  '/api/projects/deleted': [{ id: 'p1', name: 'Old shop', deletedAt: '2026-12-29T09:00:00.000Z', keptUntil: '2027-01-28T09:00:00.000Z' }],
});

const signedIn = (defaultModelId: string | null, look: (watching: Watched) => Promise<void>): Promise<void> =>
  visiting(koalaServing(built, koalaOf(defaultModelId)), look);

const at = (watching: Watched): string => new URL(watching.page.url()).hash;

describe('an owner asked for a first model, on the frontend as it is built today', () => {
  it('sees it among the first steps on Home, and goes on to another page without answering', async () => {
    await signedIn(null, async (watching) => {
      expect(await firstModelAsked(watching, null)).toBe('the owner has no default model: Home asks for one among its first steps, and they went on to Projects without answering');
      expect(at(watching)).toBe('#/projects');
      await drawn(watching, 'the project they deleted, on Projects', watching.page.getByRole('listitem', { name: 'Old shop' }));
      expect(watching.problems).toEqual([]);
    });
  });

  it('is asked nothing once they have a default model, and Home names what Koala thinks with', async () => {
    await signedIn(QWEN.id, async (watching) => {
      expect(await firstModelAsked(watching, QWEN.id)).toBe('the owner\'s default model is qwen: Home names what Koala thinks with and asks for nothing');
      expect(at(watching)).toBe('#/home');
      expect(watching.problems).toEqual([]);
    });
  });

  it('refuses a Home that asks while there is a default model, one that does not ask while there is none, and a dialog in the way', async () => {
    await signedIn(null, async (watching) => {
      await expect(firstModelAsked(watching, 'qwen')).rejects.toThrow('the page is at rest without it');
    });
    await signedIn(QWEN.id, async (watching) => {
      await expect(firstModelAsked(watching, null)).rejects.toThrow('the page is at rest without it');
    });
    await signedIn(null, async (watching) => {
      await watching.page.evaluate('document.body.insertAdjacentHTML("beforeend", "<div role=dialog aria-label=Model style=\'position:fixed;inset:0;z-index:99\'></div>")');
      await expect(firstModelAsked(watching, null)).rejects.toThrow('covered by dialog "Model"');
    });
  });
});
