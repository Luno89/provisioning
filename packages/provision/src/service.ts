import { failureOf, stillDown } from '@koala/engine-core/failures';
import { untilFound, type Probing } from '@koala/engine-core/probed';
import { Hopeless, type Source } from '@koala/engine-core/until';
import type { Progress, Step, StepState } from './steps.js';

export interface ServiceContext {
  probing?: Probing;
}

export interface Provider<Context> {
  running(ctx: Context): Promise<StepState>;
  start(ctx: Context, progress: Progress, unanswered?: string): Promise<void>;
  ended(ctx: Context, progress: Progress): Promise<string | undefined>;
  heard?(ctx: Context, progress: Progress): Source<unknown>;
  ending?(ctx: Context): Promise<string>;
  remove?(ctx: Context, progress: Progress): Promise<void>;
}

export interface Service<Context> {
  id: string;
  title: string;
  provider: Provider<Context>;
  answers: (ctx: Context) => Promise<StepState>;
}

const NOT_ANSWERING = 'it does not answer: ';

async function answered<Context>(ctx: Context, service: Service<Context>): Promise<StepState> {
  try {
    return await service.answers(ctx);
  } catch (err) {
    const failure = failureOf(err);
    if (failure.kind === 'final') throw new Hopeless(failure.reason, { cause: err });
    return { done: false, why: `${NOT_ANSWERING}${failure.reason}` };
  }
}

async function stateOf<Context>(ctx: Context, service: Service<Context>): Promise<StepState> {
  const running = await service.provider.running(ctx);
  return running.done ? answered(ctx, service) : running;
}

export type ServiceStep<Context> = Step<Context> & Required<Pick<Step<Context>, 'ended'>>;

export function serviceStep<Context extends ServiceContext>(service: Service<Context>): ServiceStep<Context> {
  const { provider } = service;
  const step: ServiceStep<Context> = {
    id: service.id,
    title: service.title,
    check: (ctx) => stateOf(ctx, service),
    ended: (ctx, progress) => provider.ended(ctx, progress),
    async apply(ctx, progress) {
      const running = await provider.running(ctx);
      const answer = running.done ? await answered(ctx, service) : undefined;
      await provider.start(ctx, progress, answer && !answer.done ? answer.why.replace(NOT_ANSWERING, '') : undefined);
      await untilFound(
        `${service.title} to answer`,
        async () => {
          const state = await (provider.ending ? Promise.race([stateOf(ctx, service), provider.ending(ctx).then((why) => { throw new Hopeless(`${service.title} to answer: ${why}`); })]) : stateOf(ctx, service));
          if (!state.done) throw stillDown(state.why);
          return true;
        },
        () => provider.ended(ctx, progress),
        ctx.probing,
        provider.heard?.(ctx, progress),
      );
    },
  };
  const remove = provider.remove?.bind(provider);
  return remove ? { ...step, remove } : step;
}
