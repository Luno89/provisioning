import { randomUUID } from 'node:crypto';
import type { ModelServerAppType } from '../../platform/index.js';
import { imageParserProbeCommand, parseProbedToolParsers } from '../lib/image-parser-probe.js';
import type { ImageParserProbe } from './ToolCallParsers.js';

export interface ClusterImageParserProbeDeps {
  kubectl: (argv: string[]) => Promise<string>;
  namespace?: string | undefined;
  podName?: (() => string) | undefined;
}

const NO_SERVICE_ACCOUNT_TOKEN = JSON.stringify({ spec: { automountServiceAccountToken: false } });

export function imageParserProbeOnCluster(deps: ClusterImageParserProbeDeps): ImageParserProbe {
  const namespace = deps.namespace ?? 'koala-models';
  const podName = deps.podName ?? (() => `koala-parser-probe-${randomUUID().slice(0, 8)}`);
  return {
    async read(image: string, appType: ModelServerAppType): Promise<string[]> {
      const command = imageParserProbeCommand(appType);
      if (!command) return [];
      const argv = [
        'run',
        podName(),
        '-n',
        namespace,
        '--rm',
        '--attach',
        '--quiet',
        '--restart=Never',
        `--image=${image}`,
        `--overrides=${NO_SERVICE_ACCOUNT_TOKEN}`,
        '--',
        ...command,
      ];
      const output = await deps.kubectl(argv);
      return parseProbedToolParsers(output, image);
    },
  };
}
