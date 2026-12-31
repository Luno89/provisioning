import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { localCommands, removeSteps, runSteps, StepFailed, untilFound, waiting, type Step } from '@koala/provision';
import { containerProvider, containersOn, type ContainerContext, memoryReporter, throwawayLabel } from '@koala/provision/testing';
import { minioHealthUrl } from '../../platform/index.js';
import { MINIO_TEST_IMAGE, startMinio } from '../testing/real-minio.js';
import { minioStep } from './minio-step.js';

const ctx: ContainerContext = { commands: localCommands(process.env) };
const made: Array<() => Promise<void>> = [];
afterEach(async () => { for (const undo of made.splice(0)) await undo(); });

describe('MinIO, started by its one step', () => {
  it('answers the health check Koala watches MinIO with, and stopping removes its container', async () => {
    const minio = await startMinio();
    made.push(() => minio.stop());
    expect((await fetch(minioHealthUrl(minio.settings))).ok).toBe(true);
    await minio.stop();
    expect(await containersOn(ctx.commands).status(minio.name)).toBeUndefined();
  });

  it('is not taken as answering while MinIO says it lives and refuses every file, as it does until it has its drives', async () => {
    const unwritable = ['/d2', '/d3', '/d4'];
    const container = containerProvider({
      name: `koala-minio-test-${randomUUID().slice(0, 8)}`, image: MINIO_TEST_IMAGE,
      run: [...throwawayLabel(), '-p', '127.0.0.1::9000', '-e', 'MINIO_BROWSER=off', '--tmpfs', '/d1', ...unwritable.flatMap((drive) => ['--tmpfs', `${drive}:ro`])],
      command: ['server', '/d1', ...unwritable], publish: [9000],
    });
    const place = () => ({ endPoint: '127.0.0.1', port: container.published(9000), useSSL: false });
    const step: Step<ContainerContext> = minioStep(container, place);
    made.push(() => removeSteps([step], ctx, memoryReporter()));
    const quiet = { line: () => undefined };
    await container.start(ctx, quiet);
    await untilFound('MinIO to say it lives', async () => {
      const running = await container.running(ctx);
      if (!running.done) return waiting(running.why);
      const { endPoint, port } = place();
      const said = await fetch(`http://${endPoint}:${port}/minio/health/live`);
      return said.ok ? true : waiting(`it answered ${said.status}`);
    }, () => container.ended(ctx, quiet));

    expect((await fetch(`http://127.0.0.1:${container.published(9000)}/`)).status).toBe(503);
    expect(await step.check(ctx, quiet)).toEqual({ done: false, why: 'it does not answer: it answered 503' });
  });

  it('fails as soon as MinIO exits, saying what it said', async () => {
    const container = containerProvider({ name: `koala-minio-test-${randomUUID().slice(0, 8)}`, image: MINIO_TEST_IMAGE, run: [...throwawayLabel(), '-p', '127.0.0.1::9000'], command: ['server'], publish: [9000] });
    const step: Step<ContainerContext> = minioStep(container, () => ({ endPoint: '127.0.0.1', port: container.published(9000), useSSL: false }));
    made.push(() => removeSteps([step], ctx, memoryReporter()));
    const failure: unknown = await runSteps([step], ctx, memoryReporter()).then(() => undefined, (err: unknown) => err);
    expect(failure).toBeInstanceOf(StepFailed);
    expect((failure as StepFailed).why).toMatch(new RegExp(`^MinIO, the file store, to answer: ${container.name} exited with [1-9]`));
    expect((failure as StepFailed).tail.join('\n')).toMatch(/server/i);
  });
});
