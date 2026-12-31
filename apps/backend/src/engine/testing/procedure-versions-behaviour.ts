import { beforeEach, describe, expect, it } from 'vitest';
import { EXAMPLE_PROCEDURE, readProcedure, RESEARCH_V2, type Procedure } from '@koala/agent-engine/procedure';
import type { Database } from '../../platform/lib/db-interface.js';
import { contentNameOf } from '../../platform/lib/canonical.js';
import { procedureContents } from '../lib/definition-versions.js';
import type { ProcedureService } from '../services/ProcedureService.js';
import { byPerson, procedureServiceOn } from './procedure-service.js';

const OWNER = 'u1';
const ID = 'quick-answer';
const by = byPerson(OWNER);
const TOOL = { kind: 'agent' as const, agent: 'agent-builder', runId: 'run-1' };
const EXAMPLE = EXAMPLE_PROCEDURE as unknown as Procedure;
const named = (name: string): Procedure => ({ ...EXAMPLE, name });
const nameOf = (source: Procedure): string => {
  const read = readProcedure(JSON.stringify(source));
  if (!read.ok) throw new Error('the example no longer reads');
  return contentNameOf(procedureContents(read.procedure));
};

export function procedureVersionsBehaviour(make: () => Promise<Database>): void {
  let db: Database;
  let service: ProcedureService;
  let minute = 0;

  beforeEach(async () => {
    db = await make();
    minute = 0;
    service = procedureServiceOn(db, { now: () => `2026-12-29T10:${String(minute++).padStart(2, '0')}:00.000Z` });
  });

  const saved = async (source: Procedure, from?: string, over: Parameters<ProcedureService['save']>[3] | object = {}) => {
    const outcome = await service.save(OWNER, source.id, source, { by, ...(from ? { from } : {}), ...over });
    if (!outcome.saved) throw new Error(`not saved: ${JSON.stringify(outcome)}`);
    return outcome;
  };

  describe('every save of a procedure is a version that is kept', () => {
    it('keeps who saved it, when, what it was made from and what changed, each openable as it was', async () => {
      const first = await saved(named('One'));
      const second = await saved(named('Two'), first.contentName);
      expect([first.procedure.version, second.procedure.version]).toEqual(['1', '2']);
      expect(first.contentName).toBe(nameOf(named('One')));

      expect(await service.versions(OWNER, ID)).toEqual([
        { number: 2, name: second.contentName, at: '2026-12-29T10:01:00.000Z', by, from: first.contentName, changed: ['The name went from "One" to "Two"'] },
        { number: 1, name: first.contentName, at: '2026-12-29T10:00:00.000Z', by, changed: ['It is new'] },
      ]);
      expect(await service.version(OWNER, ID, '1')).toMatchObject({ name: first.contentName, version: { number: 1 }, contents: { id: ID, name: 'One' } });
      expect((await service.version(OWNER, ID, first.contentName))?.contents).toEqual((await service.version(OWNER, ID, '1'))?.contents);
      expect(await service.version(OWNER, ID, '9')).toBeUndefined();
      expect(await service.version(OWNER, ID, 'f'.repeat(64))).toBeUndefined();
      expect(await service.version('u2', ID, first.contentName)).toBeUndefined();
      expect(await service.version(OWNER, 'other', first.contentName)).toBeUndefined();
    });

    it('goes on counting after the copy was deleted, and still opens what was deleted', async () => {
      const first = await saved(named('One'));
      expect(await service.remove(OWNER, ID)).toBe(true);
      expect((await service.versions(OWNER, ID)).map((version) => version.number)).toEqual([1]);
      expect(await service.version(OWNER, ID, first.contentName)).toMatchObject({ contents: { name: 'One' } });
      expect(await service.deleted(OWNER)).toEqual([{ id: ID, last: 1, at: '2026-12-29T10:00:00.000Z' }]);

      expect((await saved(named('Again'))).procedure.version).toBe('2');
      expect(await service.deleted(OWNER)).toEqual([]);
    });

    it('numbers a first copy of a built-in after the built-in, says it came from it, and can still open the built-in it came from', async () => {
      const builtIn = (await service.get(OWNER, 'research'))!;
      const copy = await saved({ ...RESEARCH_V2, name: 'Mine' }, builtIn.contentName);
      expect(copy.procedure.version).toBe('6');
      expect((await service.versions(OWNER, 'research')).map((version) => [version.number, version.from])).toEqual([[6, builtIn.contentName]]);
      expect(await service.version(OWNER, 'research', builtIn.contentName)).toMatchObject({ contents: { name: RESEARCH_V2.name } });
    });

    it('keeps, as it stood, a copy written before versions were kept, before it is replaced or deleted', async () => {
      const before = { ...named('Old'), version: '4' };
      await db.engine.saveProcedure({ id: ID, ownerId: OWNER, version: '4', source: JSON.stringify(before), updatedAt: '2026-01-01T00:00:00.000Z' });
      expect((await saved(named('New'), nameOf(before))).procedure.version).toBe('5');
      expect((await service.versions(OWNER, ID)).map((version) => [version.number, version.by.kind])).toEqual([[5, 'person'], [4, 'kept']]);
      expect(await service.version(OWNER, ID, '4')).toMatchObject({ contents: { name: 'Old' } });
    });

    it('keeps a copy that can no longer be read too, and lets it be replaced from what the person sees instead of it', async () => {
      await db.engine.saveProcedure({ id: 'research', ownerId: OWNER, version: '7', source: 'not json {', updatedAt: '2026-01-01T00:00:00.000Z' });
      const builtIn = (await service.get(OWNER, 'research'))!;
      expect(builtIn.mine).toBe(false);
      expect((await saved({ ...RESEARCH_V2, name: 'Mine' }, builtIn.contentName)).procedure.version).toBe('8');
      expect((await service.version(OWNER, 'research', '7'))?.contents).toEqual({ unreadable: 'not json {' });
    });
  });

  describe('a save says which version it was edited from', () => {
    it('is refused when another save came since, saying who saved what, and nothing is lost', async () => {
      const first = await saved(named('One'));
      const second = await service.save(OWNER, ID, named('Koala\'s'), { by: TOOL, from: first.contentName });
      if (!second.saved) throw new Error('the tool\'s save was refused');

      const late = await service.save(OWNER, ID, named('Mine'), { by, from: first.contentName });
      expect(late).toMatchObject({
        saved: false, problems: [],
        movedOn: {
          error: 'This procedure was saved again since the version you edited: version 2 is the newest. Nothing of yours was saved.',
          newest: { number: 2, name: second.contentName, mine: true },
          since: [{ number: 2, by: TOOL, changed: ['The name went from "One" to "Koala\'s"'] }],
        },
      });
      expect((await service.get(OWNER, ID))?.procedure.name).toBe('Koala\'s');
      expect((await saved(named('Mine'), second.contentName)).procedure.version).toBe('3');
    });

    it('is refused when it does not say, once there is one to have edited', async () => {
      expect(await service.save(OWNER, 'research', RESEARCH_V2, { by })).toMatchObject({ saved: false, movedOn: { error: 'Say which version you edited: version 5 is the newest. Nothing of yours was saved.', newest: { number: 5, mine: false } } });
      const first = await saved(named('One'));
      expect(await service.save(OWNER, ID, named('Two'), { by })).toMatchObject({ saved: false, movedOn: { newest: { number: 1, name: first.contentName } } });
    });

    it('is refused when what was edited has been deleted since, saying so', async () => {
      const first = await saved(named('One'));
      await service.remove(OWNER, ID);
      const late = await service.save(OWNER, ID, named('Two'), { by, from: first.contentName });
      expect(late).toMatchObject({ saved: false, movedOn: { error: 'Your copy was deleted since you opened it. Nothing of yours was saved.', since: [] } });
      expect(late.saved ? undefined : late.movedOn?.newest).toBeUndefined();
    });

    it('takes the number a model read as well as a name', async () => {
      await saved(named('One'));
      expect(await service.save(OWNER, ID, named('Two'), { by: TOOL, from: 1 })).toMatchObject({ saved: true, procedure: { version: '2' } });
      expect(await service.save(OWNER, ID, named('Three'), { by: TOOL, from: 1 })).toMatchObject({ saved: false, movedOn: { since: [{ number: 2 }] } });
    });

    it('answers the same save sent twice with the version it made, instead of refusing or saving it again', async () => {
      const first = await saved(named('One'));
      const again = await saved(named('One'));
      const second = await saved(named('Two'), first.contentName);
      const repeated = await saved(named('Two'), first.contentName);
      expect([again.procedure.version, second.procedure.version, repeated.procedure.version]).toEqual(['1', '2', '2']);
      expect(await service.versions(OWNER, ID)).toHaveLength(2);
    });

    it('lets one of two saves made at the same time in, and refuses the other', async () => {
      const first = await saved(named('One'));
      const outcomes = await Promise.all(['Left', 'Right'].map((name) => service.save(OWNER, ID, named(name), { by, from: first.contentName })));
      expect(outcomes.map((outcome) => outcome.saved).sort()).toEqual([false, true]);
      expect(await service.versions(OWNER, ID)).toHaveLength(2);
    });

    it('makes no version when nothing changed, and says so, restoring what is already there too', async () => {
      const first = await saved(named('One'));
      const again = await service.save(OWNER, ID, named('One'), { by: TOOL, from: first.contentName });
      expect(again).toMatchObject({ saved: true, unchanged: true, procedure: { version: '1' }, contentName: first.contentName });
      expect(await service.restore(OWNER, ID, '1', { by, from: first.contentName })).toMatchObject({ saved: true, unchanged: true, procedure: { version: '1' } });
      expect(await service.versions(OWNER, ID)).toHaveLength(1);
      expect(await saved(named('Two'), first.contentName)).not.toHaveProperty('unchanged');
    });

    it('still makes a person their own copy of a built-in they have not changed yet', async () => {
      const builtIn = (await service.get(OWNER, 'research'))!;
      expect(await saved(builtIn.procedure, builtIn.contentName)).not.toHaveProperty('unchanged');
      expect(await service.get(OWNER, 'research')).toMatchObject({ mine: true, contentName: builtIn.contentName });
    });
  });

  describe('comparing and restoring', () => {
    it('says what changed between two versions, in words and line by line', async () => {
      const first = await saved(named('One'));
      await saved(named('Two'), first.contentName);
      const compared = await service.compare(OWNER, ID, '1', '2');
      expect(compared).toMatchObject({ before: { number: 1, name: first.contentName }, after: { number: 2 }, changed: ['The name went from "One" to "Two"'] });
      expect(compared?.before.text).toContain('"name": "One"');
      expect(compared?.after.text).toContain('"name": "Two"');
      expect(await service.compare(OWNER, ID, '1', '7')).toBeUndefined();
    });

    it('restores by saving the old contents again as a new version, and rewrites nothing', async () => {
      const first = await saved(named('One'));
      const second = await saved(named('Two'), first.contentName);
      const restored = await service.restore(OWNER, ID, '1', { by, from: second.contentName });
      expect(restored).toMatchObject({ saved: true, contentName: first.contentName, procedure: { version: '3', name: 'One' } });
      expect((await service.versions(OWNER, ID)).map((version) => [version.number, version.name, version.restores])).toEqual([[3, first.contentName, 1], [2, second.contentName, undefined], [1, first.contentName, undefined]]);
      expect(await service.restore(OWNER, ID, '9', { by, from: first.contentName })).toBeUndefined();
      expect(await service.restore(OWNER, ID, '2', { by, from: second.contentName })).toMatchObject({ saved: false, movedOn: { newest: { number: 3 } } });
    });

    it('brings back a deleted copy', async () => {
      await saved(named('One'));
      await service.remove(OWNER, ID);
      expect(await service.restore(OWNER, ID, '1', { by })).toMatchObject({ saved: true, procedure: { version: '2', name: 'One' } });
      expect(await service.get(OWNER, ID)).toMatchObject({ mine: true });
    });

    it('does not restore what no longer checks clean, saying what is wrong', async () => {
      await db.engine.saveProcedure({ id: ID, ownerId: OWNER, version: '1', source: 'not json {', updatedAt: '2026-01-01T00:00:00.000Z' });
      await saved(named('One'));
      const refused = await service.restore(OWNER, ID, '1', { by, from: nameOf(named('One')) });
      expect(refused).toMatchObject({ saved: false });
      expect(refused?.saved === false && refused.problems[0]?.message).toMatch(/needs "schema": 2/);
    });
  });
}
