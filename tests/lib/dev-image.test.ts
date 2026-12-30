import { describe, expect, it } from 'vitest';
import { devImage, type DevImageSteps } from './dev-image.js';

const IMAGE = '127.0.0.1:5000/nowrinkles/app:dev';

function world(failing?: string): { order: string[]; said: string[]; steps: DevImageSteps } {
  const order: string[] = [];
  const said: string[] = [];
  const does = async (what: string): Promise<void> => {
    order.push(what);
    if (what === failing) throw new Error(`${what} failed`);
  };
  return {
    order, said,
    steps: {
      say: (line) => said.push(line),
      build: (repo, image, context, args) => does(`build ${image} of ${repo} from ${context} with ${args.filter((one) => one.startsWith('koala')).join()}`),
      push: (image) => does(`push ${image}`),
      parts: [
        { what: 'the images', sweep: async () => { await does('sweep the images'); return ['removed the image before']; } },
        { what: 'the registry', sweep: async () => { await does('sweep the registry'); return ['removed what it held']; } },
      ],
    },
  };
}

describe('the image the dev stack\'s pods start from', () => {
  it('is built naming its inputs, pushed, and only then is what it replaced removed, here and in the registry', async () => {
    const { order, said, steps } = world();
    await devImage('/code/koala', IMAGE, 'abc123', steps);
    expect(order).toEqual([`build ${IMAGE} of /code/koala from /code/koala with koala.dev.image-inputs=abc123`, `push ${IMAGE}`, 'sweep the images', 'sweep the registry']);
    expect(said).toEqual(['removed the image before', 'removed what it held']);
  });

  it('removes nothing where the push failed, since the pods still start from the one before', async () => {
    const { order, steps } = world(`push ${IMAGE}`);
    await expect(devImage('/code/koala', IMAGE, 'abc123', steps)).rejects.toThrow(`push ${IMAGE} failed`);
    expect(order.filter((one) => one.startsWith('sweep'))).toEqual([]);
  });

  it('is there to start from even where what it replaced could not be removed, which is said', async () => {
    const { said, steps } = world('sweep the registry');
    await devImage('/code/koala', IMAGE, 'abc123', steps);
    expect(said).toEqual(['removed the image before', 'the registry: not swept, sweep the registry failed']);
  });
});
