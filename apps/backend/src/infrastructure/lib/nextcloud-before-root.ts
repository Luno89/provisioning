import { NEXTCLOUD_IMAGE } from 'cdktf-infra/nextcloud-images';
import { listAt, textAt } from '../../platform/lib/json-shapes.js';

const KOALAS_NEXTCLOUD = NEXTCLOUD_IMAGE.slice(0, NEXTCLOUD_IMAGE.lastIndexOf(':') + 1);
const VERSION = /:(\d+)\./.exec(NEXTCLOUD_IMAGE)?.[1];

export async function nextcloudBeforeRoot(
  kubectl: (args: string[]) => Promise<string>,
  app: { name: string; namespace: string; appType?: string | undefined },
): Promise<string | undefined> {
  if (app.appType !== 'nextcloud') return undefined;
  const deployments = listAt(JSON.parse(await kubectl(['get', 'deployments', '-n', app.namespace, '-o', 'json'])) as unknown, 'items');
  const image = deployments
    .flatMap((deployment) => listAt(deployment, 'spec', 'template', 'spec', 'containers'))
    .filter((container) => textAt(container, 'name') === 'nextcloud')
    .map((container) => textAt(container, 'image') ?? '')
    .find((one) => !one.startsWith(KOALAS_NEXTCLOUD));
  if (image === undefined) return undefined;
  return `${app.name} runs ${image}, a Nextcloud from before Koala signed people in to it, and Nextcloud moves its files up only one major version at a time, so Koala leaves it and its files as they are. `
    + `To have Nextcloud ${VERSION} with sign-in through Koala, deploy a new Nextcloud under another name, copy your files over, and remove this one once they are there`;
}
