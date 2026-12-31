import { resolve } from 'node:path';
import { localCommands } from '@koala/provision';
import { containersOn } from '@koala/provision/testing/containers';
import { builtImage, imageBuildArgs } from './app-image.js';
import { sweepBuiltImages, sweptReport } from './built-images.js';
import { registryHeldStill, sweepDevRegistry } from './dev-registry.js';
import { sweepParts, type SweepPart } from './leftovers-sweep.js';

export interface DevImageSteps {
  say(line: string): void;
  build(repo: string, image: string, context: string, args: readonly string[], say: (line: string) => void): Promise<void>;
  push(image: string): Promise<void>;
  parts: readonly SweepPart[];
}

export async function devImage(repo: string, image: string, inputs: string, { say, build, push, parts }: DevImageSteps): Promise<void> {
  await build(repo, image, repo, imageBuildArgs('koala.dev.image-inputs', inputs), say);
  await push(image);
  for (const line of (await sweepParts(parts)).lines) say(line);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [repo, image, inputs] = process.argv.slice(2);
  if (!repo || !image || !inputs) throw new Error('say which checkout to build, the image\'s name and the inputs it is built from');
  const say = (line: string): void => console.log(line);
  await devImage(repo, image, inputs, {
    say, build: builtImage,
    push: (pushed) => registryHeldStill(() => containersOn(localCommands(process.env), { line: say }).push(pushed)),
    parts: [
      { what: 'the images Koala built here', sweep: async () => sweptReport(await sweepBuiltImages(repo, false), false) },
      { what: 'the dev stack\'s registry', sweep: () => sweepDevRegistry(repo, false) },
    ],
  });
}
