import crypto from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePrivate } from '@koala/engine-core/files';
import { DEV, devRootPlan, envFileText, generateAppSigningKey, readEnvFile } from '../instances/index.js';
import { finishScript } from './finish-script.js';

const here = dirname(fileURLToPath(import.meta.url));

export interface DevRootPlaces {
  out: string;
  dataDir: string;
}

export function randomSetupCode(): string {
  return crypto.randomBytes(12).toString('base64url');
}

export function randomAppSigningKey(): string {
  return Buffer.from(generateAppSigningKey()).toString('base64');
}

export interface DevRootFresh {
  setupCode: () => string;
  appSigningKey: () => string;
}

const FRESH: DevRootFresh = { setupCode: randomSetupCode, appSigningKey: randomAppSigningKey };

export async function writeDevRootSettings(places: DevRootPlaces, fresh: DevRootFresh = FRESH): Promise<void> {
  const before = await readFile(resolve(places.out, 'root.env'), 'utf8').then(readEnvFile).catch(() => ({} as Record<string, string>));
  const plan = devRootPlan({
    mongoUri: DEV.mongo,
    setupCode: before.ADMIN_SETUP_CODE || fresh.setupCode(),
    appSigningKey: before.ROOT_APP_SIGNING_KEY || fresh.appSigningKey(),
    temporalCa: resolve(places.dataDir, 'temporal-tls/ca.crt'),
    dataDir: places.dataDir,
  });
  await mkdir(places.out, { recursive: true });
  await writePrivate(resolve(places.out, 'root.env'), envFileText(plan.rootEnv));
  await writePrivate(resolve(places.out, 'urls.env'), envFileText({ ROOT_WEB: plan.rootUrl, INSTANCE_WEB: plan.instanceUrl }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void finishScript(writeDevRootSettings({ out: resolve(here, '../../data/dev'), dataDir: resolve(here, '../../data') }), 'dev: root\'s settings could not be written');
}
