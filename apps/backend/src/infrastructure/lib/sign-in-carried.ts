import { posix } from 'node:path';
import { at, listAt, recordAt, textAt } from '../../platform/lib/json-shapes.js';
import type { SignInBundle } from './sign-in-spec.js';

type InThePod = Pick<SignInBundle, 'secretName' | 'secretData' | 'env' | 'mounts' | 'image'>;

export const needsNothingInThePod = ({ env, mounts, image }: Pick<InThePod, 'env' | 'mounts' | 'image'>): boolean => env.length === 0 && mounts.length === 0 && !image;

const holds = (secret: string, wanted: Readonly<Record<string, string>>): boolean => {
  if (!secret.trim()) return false;
  const held = recordAt(JSON.parse(secret), 'data');
  return Object.entries(wanted).every(([key, value]) => held[key] === Buffer.from(value).toString('base64'));
};

const reads = (container: unknown, { secretName, env }: InThePod): boolean => env.every(({ name, secretKey, value }) =>
  listAt(container, 'env').some((entry) => {
    if (textAt(entry, 'name') !== name) return false;
    if (!secretKey) return (textAt(entry, 'value') ?? '') === (value ?? '');
    const from = at(entry, 'valueFrom', 'secretKeyRef');
    return textAt(from, 'name') === secretName && textAt(from, 'key') === secretKey;
  }));

const mountsFiles = (pod: unknown, { secretName, mounts }: InThePod): boolean => mounts.every(({ secretKey, path }) =>
  listAt(pod, 'volumes').some((volume) => textAt(volume, 'secret', 'secretName') === secretName
    && listAt(volume, 'secret', 'items').some((item) => textAt(item, 'key') === secretKey && textAt(item, 'path') === posix.basename(path))));

const runsItsImage = (container: unknown, { image }: InThePod): boolean => !image || textAt(container, 'image') === image;

export function carriesSignIn(bundle: InThePod, secret: string, deployments: string): boolean {
  if (!holds(secret, bundle.secretData)) return false;
  return listAt(JSON.parse(deployments), 'items')
    .map((deployment) => at(deployment, 'spec', 'template', 'spec'))
    .some((pod) => mountsFiles(pod, bundle) && listAt(pod, 'containers').some((container) => runsItsImage(container, bundle) && reads(container, bundle)));
}
