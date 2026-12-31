import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CommandFailed, composeCommand, localCommands } from '@koala/provision';
import { failureOf } from '@koala/engine-core/failures';
import { untilFound, waiting } from '@koala/engine-core/probed';
import { temporalJwks } from '@koala/engine-core/temporal-auth';
import { Hopeless } from '@koala/engine-core/until';
import { temporalAnswers, type TemporalAt } from '@koala/environments/temporal';
import { loadKey } from '../platform/index.js';
import { testKeyEnv } from '../platform/testing/keys.js';
import { COMPOSE, REPO, rootServicesWorld } from '../platform/testing/root-services-world.js';
import { rootServices, rootServicesHere } from './root-services.js';

const env = { ...process.env, ...testKeyEnv('root-services-entry') };
const made: Array<() => Promise<void>> = [];
const commands = localCommands(process.env);
const quiet = { line: () => undefined };

afterEach(async () => {
  for (const down of made.splice(0)) await down();
});

function terminal(): { write: (text: string) => void; shown: () => string } {
  let text = '';
  return { write: (more) => { text += more; }, shown: () => text };
}

describe('npm run root-services, the entry dev and the host start root\'s services with', () => {
  it('runs root\'s services from the compose files of the checkout it is in, keeping Temporal\'s keys in its data folder', () => {
    const here = rootServicesHere();
    expect([here.temporal.files, here.mongo.files, here.headscale.files, here.registry.files]).toEqual(['temporal', 'mongo', 'headscale', 'registry'].map((name) => [`${REPO}/docker-compose.${name}.yml`]));
    expect([here.temporal.tlsDir, here.temporal.jwksFile]).toEqual([`${REPO}/apps/backend/data/temporal-tls`, `${REPO}/apps/backend/data/temporal-keys/temporal-jwks.json`]);
  });

  it('starts Temporal with its certificate and the platform\'s key, shows each step done, and shows each already done the next time', async () => {
    const { places, down } = await rootServicesWorld();
    made.push(down);

    const first = terminal();
    expect(await rootServices(['--compose', COMPOSE, 'temporal'], { places, env, terminal: first })).toBe(true);
    expect(first.shown()).toMatch(/\[1\] Temporal's certificate, signed by a CA of its own\n[\s\S]*  done\n\n\[2\] The key Temporal checks Koala's tokens with\n[\s\S]*  done\n\n\[3\] Temporal, answering over TLS\n[\s\S]*  done\n\n\[4\] Temporal's namespace \S+ and the search attributes Koala uses\n[\s\S]*  done\n$/);
    expect(JSON.parse(readFileSync(places.temporal.jwksFile, 'utf8'))).toEqual(temporalJwks(env.TEMPORAL_KEY!));

    const again = terminal();
    expect(await rootServices(['--compose', COMPOSE, 'temporal'], { places, env, terminal: again })).toBe(true);
    expect(again.shown().match(/ {2}already done\n/g)).toHaveLength(4);
  });

  it('says why a service could not start and answers that it failed, so the entry exits non-zero', async () => {
    const { places, down } = await rootServicesWorld();
    made.push(down);
    const taken: Server = createServer();
    const port = Number(new URL(places.headscale.url).port);
    await new Promise<void>((done) => taken.listen(port, '127.0.0.1', done));
    try {
      const shown = terminal();
      expect(await rootServices(['--compose', COMPOSE, 'headscale'], { places, env, terminal: shown })).toBe(false);
      expect(shown.shown()).toMatch(/\[1\] Headscale, the mesh's coordination server\n[\s\S]*  failed: .+\n$/);
    } finally {
      await new Promise((done) => taken.close(done));
    }
  });

  it('leaves nothing only root could remove once a run\'s folder is gone, as /tmp is after a reboot: docker never brings a test\'s Headscale back by itself, and starting it again makes no folder', async () => {
    const { places, program, folder, down } = await rootServicesWorld({ headscalePolicy: '{ "acls": [{ "action": "accept", "src": ["*"], "dst": ["*:*"] }] }\n' });
    made.push(down);
    expect(await rootServices(['--compose', COMPOSE, 'headscale'], { places, env, terminal: terminal() })).toBe(true);
    const container = (await commands.run(composeCommand({ program, files: places.headscale.files, project: places.project }, ['ps', '-q', 'headscale']), quiet)).stdout.trim();
    await commands.run({ command: 'docker', args: ['stop', container] }, quiet);
    const config = join(folder, 'headscale-config');
    rmSync(config, { recursive: true });

    await expect(commands.run({ command: 'docker', args: ['start', container] }, quiet)).rejects.toThrow(CommandFailed);
    expect(existsSync(config)).toBe(false);
    expect((await commands.run({ command: 'docker', args: ['inspect', '-f', '{{.HostConfig.RestartPolicy.Name}}', container] }, quiet)).stdout.trim()).toBe('no');
  });

  it('brings Mongo back when its container starts again, as it does when root reboots, where its keyfile from the first start refused to be written again', async () => {
    const { places, program, down } = await rootServicesWorld();
    made.push(down);
    const withMongo = { ...env, MONGO_ROOT_PASSWORD: 'root-services-mongo' };
    const first = terminal();
    expect(await rootServices(['--compose', COMPOSE, 'mongo'], { places, env: withMongo, terminal: first }), first.shown()).toBe(true);
    const container = (await commands.run(composeCommand({ program, files: places.mongo.files, project: places.project }, ['ps', '-q', 'mongodb']), quiet)).stdout.trim();
    await commands.run({ command: 'docker', args: ['restart', container] }, quiet);

    const again = terminal();
    expect(await rootServices(['--compose', COMPOSE, 'mongo'], { places, env: withMongo, terminal: again }), again.shown()).toBe(true);
  });

  it('starts Temporal\'s schema only once its Postgres answers over the network, however long that takes, never while Postgres\'s first boot sets up on its socket alone', async () => {
    const { places, folder, down } = await rootServicesWorld();
    made.push(down);
    const slowSetup = join(folder, 'slow-setup.sh');
    writeFileSync(slowSetup, 'sleep 60\n');
    const slow = join(folder, 'postgres-slow-setup.yml');
    writeFileSync(slow, `services:\n  postgresql:\n    volumes:\n      - ${slowSetup}:/docker-entrypoint-initdb.d/slow-setup.sh:ro,z\n`);

    const shown = terminal();
    expect(await rootServices(['--compose', COMPOSE, 'temporal'], { places: { ...places, temporal: { ...places.temporal, files: [...places.temporal.files, slow] } }, env, terminal: shown }), shown.shown()).toBe(true);
  });

  it('brings Temporal back authenticating Koala\'s tokens when Temporal starts before its key server or its Postgres, as dockerd does on a root reboot', async () => {
    const { places, program, down } = await rootServicesWorld();
    made.push(down);
    const first = terminal();
    expect(await rootServices(['--compose', COMPOSE, 'temporal'], { places, env, terminal: first }), first.shown()).toBe(true);
    const containerOf = async (service: string): Promise<string> =>
      (await commands.run(composeCommand({ program, files: places.temporal.files, project: places.project }, ['ps', '-q', service]), quiet)).stdout.trim();
    const [temporalId, keysId, postgresId] = await Promise.all(['temporal', 'temporal-keys', 'postgresql'].map(containerOf)) as [string, string, string];
    const temporalAt: TemporalAt = { ...places.temporal, key: () => loadKey(env, 'temporal') };
    const waitAfterLagging = async (siblingComes: string[], delayMs: number): Promise<void> => {
      const answer = temporalAnswers(temporalAt);
      let startSibling: Promise<unknown> | undefined;
      const timer = setTimeout(() => {
        startSibling = commands.run({ command: 'docker', args: siblingComes }, quiet);
      }, delayMs);
      try {
        await untilFound(
          'Temporal answering after its sibling starts',
          async () => {
            try {
              const state = await answer();
              return state.done ? true : waiting(state.why);
            } catch (err) {
              const failure = failureOf(err);
              if (failure.kind === 'final') throw new Hopeless(failure.reason, { cause: err });
              return waiting(failure.reason);
            }
          },
          async () => {
            const running = (await commands.run({ command: 'docker', args: ['inspect', '-f', '{{.State.Running}}', temporalId] }, quiet)).stdout.trim();
            if (running === 'true') return undefined;
            const code = (await commands.run({ command: 'docker', args: ['inspect', '-f', '{{.State.ExitCode}}', temporalId] }, quiet)).stdout.trim();
            return `temporal container exited with ${code} while waiting for its sibling`;
          },
        );
      } finally {
        clearTimeout(timer);
        if (startSibling) await startSibling;
      }
    };

    await commands.run({ command: 'docker', args: ['stop', temporalId, keysId] }, quiet);
    await commands.run({ command: 'docker', args: ['start', temporalId] }, quiet);
    await waitAfterLagging(['start', keysId], 2_000);

    await commands.run({ command: 'docker', args: ['stop', temporalId, postgresId] }, quiet);
    await commands.run({ command: 'docker', args: ['start', temporalId] }, quiet);
    await waitAfterLagging(['start', postgresId], 2_000);

    const recovered = '/var/lib/postgresql/data/recovered';
    const recovering = ['hot_standby = off', `promote_trigger_file = '${recovered}'`, "log_line_prefix = 'asked from %h '"];
    await commands.run({ command: 'docker', args: ['exec', postgresId, 'psql', '-U', 'temporal', ...recovering.flatMap((setting) => ['-c', `ALTER SYSTEM SET ${setting}`])] }, quiet);
    await commands.run({ command: 'docker', args: ['exec', '-u', 'postgres', postgresId, 'touch', '/var/lib/postgresql/data/standby.signal'] }, quiet);
    await commands.run({ command: 'docker', args: ['stop', temporalId, postgresId] }, quiet);
    await commands.run({ command: 'docker', args: ['start', temporalId, postgresId] }, quiet);
    await untilFound(
      'Postgres refusing Temporal while it recovers',
      async () => {
        const { stdout } = await commands.run({ command: 'sh', args: ['-c', 'docker logs "$1" 2>&1', 'logs', postgresId] }, quiet);
        return /^asked from (?!127\.0\.0\.1 |\[local\] )\S+ FATAL: +the database system is starting up$/m.test(stdout) ? true : waiting('Postgres has refused nobody but itself yet');
      },
      async () => {
        const ended = (await commands.run({ command: 'docker', args: ['inspect', '-f', '{{if not .State.Running}}{{.Name}} exited with {{.State.ExitCode}}{{end}}', temporalId, postgresId] }, quiet)).stdout.trim();
        return ended === '' ? undefined : ended;
      },
    );
    await waitAfterLagging(['exec', '-u', 'postgres', postgresId, 'touch', recovered], 0);
  });

  it('refuses to start anything without a compose program, saying what it takes', async () => {
    const { places, down } = await rootServicesWorld();
    made.push(down);
    await expect(rootServices(['temporal'], { places, env, terminal: terminal() })).rejects.toThrow(/^name the compose program to run them with; usage: root-services\.ts/);
  });
});
