import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stagesOf } from './build-cache.js';

const DOCKERFILE = readFileSync(join(resolve(import.meta.dirname, '..', '..'), 'Dockerfile'), 'utf8');
const SOURCE = 'COPY --chown=node:node . .';
const AFTER_SOURCE = ['RUN npm run build -w apps/frontend', 'RUN mkdir -p apps/backend/data/logs'];

describe('the order the app image is built in', () => {
  const stages = stagesOf(DOCKERFILE);
  const image = stages.at(-1)!;

  it('puts everything it downloads before Koala\'s source, so a changed source file downloads nothing', () => {
    const afterSource = stages.filter((stage) => stage.steps.includes(SOURCE)).flatMap((stage) => stage.steps.slice(stage.steps.indexOf(SOURCE) + 1));
    expect(afterSource.length).toBeGreaterThan(0);
    expect(afterSource.filter((step) => step.startsWith('RUN ') && !AFTER_SOURCE.includes(step))).toEqual([]);
    expect(afterSource.filter((step) => step.startsWith('COPY ') && /--from=(?!frontend )/.test(step))).toEqual([]);
  });

  it('puts the system\'s packages and the docker command before the npm packages, so a changed package does not download them again', () => {
    const npm = image.steps.indexOf('RUN npm ci');
    const packages = image.steps.findIndex((step) => step.startsWith('RUN apt-get update'));
    const docker = image.steps.findIndex((step) => step.startsWith('COPY --from=docker:'));
    expect([packages, docker].every((at) => at >= 0 && at < npm)).toBe(true);
    expect(npm).toBeLessThan(image.steps.indexOf(SOURCE));
  });

  it('holds the tools, the source, the frontend and the entrypoint, and starts as it did', () => {
    expect(image.steps).toEqual(expect.arrayContaining([
      'COPY --chown=node:node --from=tools /tools/ ./bin/', SOURCE,
      'COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/entrypoint',
      'COPY --chown=node:node --from=frontend /app/apps/frontend/dist ./apps/frontend/dist',
    ]));
    expect(DOCKERFILE.trimEnd().split('\n').slice(-4)).toEqual([
      'ENV NODE_ENV=production PATH="/app/bin:${PATH}"', 'EXPOSE 3001', 'ENTRYPOINT ["tini", "--", "entrypoint"]', 'CMD ["backend"]',
    ]);
    expect(DOCKERFILE.split('\n').filter((line) => line.startsWith('USER ')).at(-1)).toBe('USER node');
  });
});
