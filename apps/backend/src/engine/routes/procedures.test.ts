import { Router } from 'express';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { EXAMPLE_PROCEDURE, RESEARCH_V2, type TrackRecord } from '@koala/agent-engine/procedure';
import type { ProcedureService } from '../services/ProcedureService.js';
import { TEST_USER } from '../../platform/routes/test-harness.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { projectsOnly } from '../../platform/index.js';
import { COLLABORATOR_REACHES } from '../../projects/index.js';
import type { MovedOn } from '../services/DefinitionVersions.js';
import { proceduresRouter } from './procedures.js';

const NAME = 'a'.repeat(64);
const MOVED_ON: MovedOn = {
  error: 'This procedure was saved again since the version you edited: version 6 is the newest. Nothing of yours was saved.',
  newest: { number: 6, name: 'b', mine: true },
  since: [{ number: 6, name: 'b', at: 'then', by: { kind: 'agent', agent: 'agent-builder', runId: 'r1' }, changed: ['renamed'] }],
};

let procedures: ReturnType<typeof mock<ProcedureService>>;
let app: InProcessRoutes;

beforeEach(async () => {
  procedures = mock<ProcedureService>();
  app = await routesInProcess({ prefix: '/api/procedures', router: () => proceduresRouter({ procedures }) });
});

describe('/api/procedures', () => {
  it('lists the procedures the signed-in person can see, and the ones they deleted whose versions are kept', async () => {
    procedures.list.calledWith(TEST_USER.id).mockResolvedValue({ procedures: [], unreadable: [] });
    procedures.deleted.calledWith(TEST_USER.id).mockResolvedValue([{ id: 'old', last: 3, at: 'then' }]);
    expect(await app.get('/api/procedures')).toMatchObject({ status: 200, data: { procedures: [], unreadable: [], deleted: [{ id: 'old', last: 3, at: 'then' }] } });
  });

  it('reads one in full with the name of its contents, and says when there is none', async () => {
    procedures.get.calledWith(TEST_USER.id, 'research').mockResolvedValue({ procedure: RESEARCH_V2, mine: false, contentName: NAME });
    expect(await app.get('/api/procedures/research')).toMatchObject({ status: 200, data: { procedure: { id: 'research' }, mine: false, contentName: NAME } });
    expect(await app.get('/api/procedures/ghost')).toMatchObject({ status: 404, data: { error: 'There is no procedure with that id' } });
  });

  it('checks the body without saving it, and answers the problems', async () => {
    procedures.check.mockResolvedValue([{ severity: 'error', message: 'no way out', node: 'turn' }]);
    expect(await app.post('/api/procedures/check', EXAMPLE_PROCEDURE)).toMatchObject({ status: 200, data: { problems: [{ node: 'turn' }] } });
    expect(procedures.check).toHaveBeenCalledWith(TEST_USER.id, JSON.parse(JSON.stringify(EXAMPLE_PROCEDURE)));
    expect(procedures.save).not.toHaveBeenCalled();
  });

  it('saves the body under the id in the address as the signed-in person, from the version they edited, and answers the procedure with its problems', async () => {
    procedures.save.mockResolvedValue({ saved: true, procedure: RESEARCH_V2, contentName: NAME, problems: [{ severity: 'warning', message: 'long' }] });
    expect(await app.put(`/api/procedures/quick-answer?from=${NAME}`, EXAMPLE_PROCEDURE)).toMatchObject({ status: 200, data: { procedure: { id: 'research' }, contentName: NAME, problems: [{ message: 'long' }] } });
    expect(procedures.save).toHaveBeenCalledWith(TEST_USER.id, 'quick-answer', JSON.parse(JSON.stringify(EXAMPLE_PROCEDURE)), { by: { kind: 'person', id: TEST_USER.id }, from: NAME });
  });

  it('refuses a save made from a version that is no longer the newest, saying who saved what since', async () => {
    procedures.save.mockResolvedValue({ saved: false, problems: [], movedOn: MOVED_ON });
    expect(await app.put(`/api/procedures/quick-answer?from=${NAME}`, EXAMPLE_PROCEDURE)).toMatchObject({ status: 409, data: MOVED_ON });
    procedures.saveBuilderCode.mockResolvedValue({ saved: false, problems: [], movedOn: MOVED_ON });
    expect(await app.put(`/api/procedures/quick-answer/builder?from=${NAME}`, { code: 'x' })).toMatchObject({ status: 409, data: MOVED_ON });
  });

  it('lists the versions of a procedure, newest first as the service gives them', async () => {
    procedures.versions.calledWith(TEST_USER.id, 'research').mockResolvedValue(MOVED_ON.since);
    expect(await app.get('/api/procedures/research/versions')).toMatchObject({ status: 200, data: { versions: MOVED_ON.since } });
  });

  it('opens one version by its number or by the name of its contents, and says when there is none', async () => {
    procedures.version.calledWith(TEST_USER.id, 'research', '6').mockResolvedValue({ name: NAME, contents: { id: 'research' } });
    expect(await app.get('/api/procedures/research/versions/6')).toMatchObject({ status: 200, data: { name: NAME, contents: { id: 'research' } } });
    expect(await app.get('/api/procedures/research/versions/99')).toMatchObject({ status: 404, data: { error: 'There is no such version of that procedure' } });
  });

  it('compares two versions, and says when one is missing or not named', async () => {
    const comparison = { before: { number: 5, name: 'a', text: 'x' }, after: { number: 6, name: 'b', text: 'y' }, changed: ['renamed'] };
    procedures.compare.calledWith(TEST_USER.id, 'research', '5', '6').mockResolvedValue(comparison);
    expect(await app.get('/api/procedures/research/versions/compare?before=5&after=6')).toMatchObject({ status: 200, data: comparison });
    expect(await app.get('/api/procedures/research/versions/compare?before=5&after=99')).toMatchObject({ status: 404, data: { error: 'There is no such version of that procedure' } });
    expect(await app.get('/api/procedures/research/versions/compare?before=5')).toMatchObject({ status: 400, data: { error: 'Say which two versions to compare, as "before" and "after"' } });
  });

  it('restores an old version as a new one, refused like any other save when the newest has moved on', async () => {
    procedures.restore.mockResolvedValueOnce({ saved: true, procedure: RESEARCH_V2, contentName: NAME, problems: [] });
    expect(await app.post(`/api/procedures/research/versions/2/restore?from=${NAME}`, {})).toMatchObject({ status: 200, data: { procedure: { id: 'research' }, contentName: NAME } });
    expect(procedures.restore).toHaveBeenCalledWith(TEST_USER.id, 'research', '2', { by: { kind: 'person', id: TEST_USER.id }, from: NAME });

    procedures.restore.mockResolvedValueOnce({ saved: false, problems: [], movedOn: MOVED_ON });
    expect(await app.post('/api/procedures/research/versions/2/restore', {})).toMatchObject({ status: 409, data: MOVED_ON });
    procedures.restore.mockResolvedValueOnce({ saved: false, problems: [{ severity: 'error', message: 'calls a tool that is gone' }] });
    expect(await app.post('/api/procedures/research/versions/2/restore', {})).toMatchObject({ status: 400, data: { error: 'That version does not check clean today', problems: [{ message: 'calls a tool that is gone' }] } });
    procedures.restore.mockResolvedValueOnce(undefined);
    expect(await app.post('/api/procedures/research/versions/99/restore', {})).toMatchObject({ status: 404 });
  });

  it('gives a collaborator on the owner\'s Koala none of a procedure\'s versions, and restores nothing for them', async () => {
    const guarded = await routesInProcess({
      prefix: '/api', user: { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] }, claims: { role: 'instance', instanceOwnerId: 'ann' },
      router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann')).use('/procedures', proceduresRouter({ procedures })),
    });
    expect((await guarded.get('/api/procedures/research/versions')).status).toBe(403);
    expect((await guarded.get('/api/procedures/research/versions/6')).status).toBe(403);
    expect((await guarded.get('/api/procedures/research/versions/compare?before=5&after=6')).status).toBe(403);
    expect((await guarded.post('/api/procedures/research/versions/2/restore', {})).status).toBe(403);
    expect(procedures.restore).not.toHaveBeenCalled();
  });

  it('refuses a procedure that does not check clean, with its problems', async () => {
    procedures.save.mockResolvedValue({ saved: false, problems: [{ severity: 'error', message: 'no way out' }] });
    expect(await app.put('/api/procedures/quick-answer', EXAMPLE_PROCEDURE)).toMatchObject({ status: 400, data: { error: 'The procedure does not check clean', problems: [{ message: 'no way out' }] } });
  });

  it('saves builder code under the id in the address, and refuses code that does not make a procedure', async () => {
    procedures.saveBuilderCode.mockResolvedValueOnce({ saved: true, procedure: RESEARCH_V2, contentName: NAME, problems: [] });
    expect(await app.put('/api/procedures/quick-answer/builder', { code: 'p.start()' })).toMatchObject({ status: 200, data: { procedure: { id: 'research' }, contentName: NAME } });
    expect(procedures.saveBuilderCode).toHaveBeenCalledWith(TEST_USER.id, 'quick-answer', 'p.start()', { by: { kind: 'person', id: TEST_USER.id } });

    procedures.saveBuilderCode.mockResolvedValueOnce({ saved: false, problems: [{ severity: 'error', message: 'line 1, column 1: nope' }] });
    expect(await app.put('/api/procedures/quick-answer/builder', { code: 'x' })).toMatchObject({ status: 400, data: { error: 'The builder code does not make a procedure that checks clean', problems: [{ message: 'line 1, column 1: nope' }] } });
  });

  it('reports each model\'s track record on a procedure', async () => {
    const records: TrackRecord[] = [];
    procedures.trackRecords.calledWith(TEST_USER.id, 'research').mockResolvedValue(records);
    expect(await app.get('/api/procedures/research/track-record')).toMatchObject({ status: 200, data: { records: [] } });
  });

  it('deletes the person\'s own copy, and says when they have none', async () => {
    procedures.remove.calledWith(TEST_USER.id, 'research').mockResolvedValue(true);
    procedures.remove.calledWith(TEST_USER.id, 'ghost').mockResolvedValue(false);
    expect(await app.delete('/api/procedures/research')).toMatchObject({ status: 200, data: { ok: true } });
    expect(await app.delete('/api/procedures/ghost')).toMatchObject({ status: 404, data: { error: 'You have no copy of that procedure to delete' } });
  });
});
