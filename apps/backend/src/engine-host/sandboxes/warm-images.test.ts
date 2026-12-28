import { describe, it, expect, vi } from 'vitest';
import { type Persona, type ToolDefinition } from '@koala/agent-engine';
import { ENGINE_TOOL_SEEDS } from '../tools/engine-tool-seeds.js';
import { createWorkspaceImages, sayWaiting } from './warm-images.js';
import type { ImageStanding } from './image-builder.js';
import { seededAgents } from '../../extensions/seeds.js';

const tools = (): ToolDefinition[] => [...ENGINE_TOOL_SEEDS];

const personas = (): Persona[] => seededAgents();

function builder(over: { standing?: ImageStanding } = {}) {
  const started: string[] = [];
  const standing = over.standing ?? { state: 'unbuilt' as const, reference: 'registry/koala:abc' };

  return {
    started,
    images: {
      standing: vi.fn(async () => standing),
      start: vi.fn(async (plan: { fingerprint: string }) => {
        if (standing.state !== 'unbuilt') return standing;
        started.push(plan.fingerprint);
        return { state: 'building' as const, reference: standing.reference };
      }),
    },
  };
}

describe('getting workspace images built before a run needs them', () => {
  it('starts one build per distinct image, not one per persona', async () => {
    const { images, started } = builder();
    const workspace = createWorkspaceImages({ images, personas: async () => personas(), tools: async () => tools() });

    const warmed = await workspace.warm();

    expect(warmed.length).toBeGreaterThan(0);
    expect(new Set(started).size).toBe(started.length);
    expect(warmed.every((image) => image.state === 'building')).toBe(true);
  });

  it('leaves personas that need no machine out of it entirely', async () => {
    const { images } = builder();
    const workspace = createWorkspaceImages({
      images,
      personas: async () => personas().filter((persona) => ['koala', 'planner'].includes(persona.slug)),
      tools: async () => tools(),
    });

    expect(await workspace.warm()).toEqual([]);
    expect(images.start).not.toHaveBeenCalled();
  });

  it('starts nothing when the image is already there', async () => {
    const { images } = builder({ standing: { state: 'ready', reference: 'registry/koala:abc' } });
    const workspace = createWorkspaceImages({ images, personas: async () => personas(), tools: async () => tools() });

    const warmed = await workspace.warm();

    expect(warmed.every((image) => image.state === 'ready')).toBe(true);
  });

  it('reports a build it could not start rather than throwing the boot, saying why on each image', async () => {
    const images = {
      standing: vi.fn(async () => ({ state: 'unbuilt' as const, reference: '' })),
      start: vi.fn(async () => { throw new Error('the registry is not up'); }),
    };
    const workspace = createWorkspaceImages({ images, personas: async () => personas(), tools: async () => tools() });

    const warmed = await workspace.warm();

    expect(warmed.length).toBeGreaterThan(0);
    expect(warmed.every((image) => image.state === 'failed' && image.detail === 'the registry is not up')).toBe(true);
  });

  it('shows an agent whose workspace cannot be planned as failed, with why, instead of leaving it out', async () => {
    const images = builder().images;
    const needing = tools().map((tool) => ({ ...tool, needs: ['no-such-dependency'] }));
    const workspace = createWorkspaceImages({ images, personas: async () => personas(), tools: async () => needing });

    const warmed = await workspace.warm();

    const failed = warmed.filter((image) => image.state === 'failed');
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]!.detail).toMatch(/^its workspace could not be planned: .*no-such-dependency/);
  });
});

describe('the workspace images something still plans, which are kept', () => {
  const needing = (needs: Record<string, string[]>, ownerId = 'ann'): Persona[] =>
    personas().map((persona) => ({ ...persona, ownerId, ...(needs[persona.slug] ? { needs: needs[persona.slug] } : {}) }));
  const wantedBy = (agents: Persona[], over: Partial<Parameters<typeof createWorkspaceImages>[0]> = {}) =>
    createWorkspaceImages({ images: builder().images, personas: async (ownerId) => (ownerId ? agents.filter((persona) => persona.ownerId === ownerId) : agents), tools: async () => tools(), ...over }).wanted();
  const who = (images: { who: string }[]) => images.map((image) => image.who);

  it('are the one each agent that needs something installed runs in, and the one its trees share', async () => {
    const ann = needing({ executor: ['playwright'], judge: ['jq'] });
    const { images, started } = builder();
    await createWorkspaceImages({ images, personas: async () => ann.filter((persona) => persona.slug === 'executor'), tools: async () => tools() }).warm();
    const wanted = await wantedBy(ann);
    expect(who(wanted)).toHaveLength(3);
    expect(new Set(who(wanted))).toEqual(new Set(['executor', 'judge', 'tree workspaces']));
    expect(wanted).toContainEqual({ fingerprint: started[0], who: 'executor' });
  });

  it('are none for agents that run on a base image as it is, since nothing was built for them', async () => {
    expect(await wantedBy(needing({}))).toEqual([]);
  });

  it('are each listed once when two people\'s agents run in the same one, beside what only one of them needs', async () => {
    const ann = needing({ executor: ['playwright'] });
    const alone = await wantedBy(ann);
    expect(alone.length).toBeGreaterThan(0);
    expect(await wantedBy([...ann, ...needing({ executor: ['playwright'] }, 'bo')])).toEqual(alone);
    const differing = await wantedBy([...ann, ...needing({ executor: ['jq'] }, 'bo')]);
    expect(differing.slice(0, alone.length)).toEqual(alone);
    expect(differing.length).toBeGreaterThan(alone.length);
  });

  it('include those of a person who keeps no agent of their own', async () => {
    const theirs = needing({ executor: ['playwright'] }, 'cy');
    const onlyWhenAsked = async (ownerId?: string) => (ownerId === 'cy' ? theirs : []);
    expect(await wantedBy([], { personas: onlyWhenAsked })).toEqual([]);
    expect(who(await wantedBy([], { personas: onlyWhenAsked, owners: async () => ['cy'] }))).toContain('executor');
  });

  it('leave out an agent whose workspace cannot be planned, and keep the rest', async () => {
    expect(who(await wantedBy(needing({ executor: ['playwright'], judge: ['no-such-dependency'] })))).toEqual(['executor']);
  });
});

describe('what a run is told while it waits', () => {
  it('says an image is building, and for whom', () => {
    expect(sayWaiting({ agent: 'executor', fingerprint: 'abc', state: 'building', reference: 'r' }))
      .toContain('Building the workspace image for executor');
  });

  it('says why a build failed', () => {
    expect(sayWaiting({ agent: 'executor', fingerprint: 'abc', state: 'failed', reference: 'r', detail: 'no registry' }))
      .toContain('no registry');
  });

  it('says nothing when the image is ready, so a normal run is quiet', () => {
    expect(sayWaiting({ agent: 'executor', fingerprint: 'abc', state: 'ready', reference: 'r' })).toBeUndefined();
    expect(sayWaiting(undefined)).toBeUndefined();
  });

  it('tells a run about its own persona\'s image', async () => {
    const { images } = builder({ standing: { state: 'building', reference: 'registry/koala:abc' } });
    const workspace = createWorkspaceImages({ images, personas: async () => personas(), tools: async () => tools() });

    expect(await workspace.waiting('user-1', 'executor')).toContain('Building the workspace image for executor');
    expect(await workspace.waiting('user-1', 'koala')).toBeUndefined();
    expect(await workspace.waiting('user-1', 'nobody')).toBeUndefined();
  });
});
