import crypto from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePrivate } from '@koala/engine-core/files';
import { DEV, devRootPlan, envFileText, readEnvFile } from '../instances/index.js';
import { finishScript } from './finish-script.js';
import { writeMissingKeys } from './rotate-keys.js';

const here = dirname(fileURLToPath(import.meta.url));

export interface DevRootPlaces {
  out: string;
  dataDir: string;
  backendEnv: string;
  say: (line: string) => void;
}

export function randomSetupCode(): string {
  return crypto.randomBytes(12).toString('base64url');
}

export async function writeDevRootSettings(places: DevRootPlaces, newSetupCode: () => string = randomSetupCode): Promise<void> {
  await writeMissingKeys(places.backendEnv, places.say);
  const before = await readFile(resolve(places.out, 'root.env'), 'utf8').then(readEnvFile).catch(() => ({} as Record<string, string>));
  const plan = devRootPlan({
    mongoUri: DEV.mongo,
    setupCode: before.ADMIN_SETUP_CODE || newSetupCode(),
    temporalCa: resolve(places.dataDir, 'temporal-tls/ca.crt'),
    dataDir: places.dataDir,
  });
  await mkdir(places.out, { recursive: true });
  await writePrivate(resolve(places.out, 'root.env'), envFileText(plan.rootEnv));
  await writePrivate(resolve(places.out, 'urls.env'), envFileText({ ROOT_WEB: plan.rootUrl, INSTANCE_WEB: plan.instanceUrl }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void finishScript(writeDevRootSettings({ out: resolve(here, '../../data/dev'), dataDir: resolve(here, '../../data'), backendEnv: resolve(here, '../../.env'), say: (line) => console.log(`  ${line}`) }), 'dev: root\'s settings could not be written');
}
