import { actedOn, koalaLine, type ReachedKoala } from './koalas.js';
import type { Answer } from './run.js';
import { clientOf, fromKoala, type CliIo } from './signed-in.js';

interface App {
  id: string;
  name: string;
  appType?: string;
  status: string;
  failure?: string;
  healthReason?: string;
  url?: string;
  localExposureUrl?: string;
  publicExposureUrl?: string;
}

interface Model {
  id: string;
  name: string;
  model: string;
  chatProblem?: string;
}

type Asks = <T>(route: string) => Promise<T>;

async function koalaAsked(io: CliIo, address: string | undefined): Promise<{ koala: ReachedKoala; ask: Asks }> {
  const { config, koala } = await actedOn(io, address);
  const token = await clientOf(io, config.rootUrl).koalaToken(config.accessToken, koala.id);
  return { koala, ask: (route) => fromKoala(io, koala.address, token, route) };
}

const appsOf = async (ask: Asks): Promise<App[]> => ask<App[]>('/deployments');
const opensAt = (app: App): string | undefined => app.publicExposureUrl ?? app.localExposureUrl ?? app.url;

const appLine = (app: App): string => {
  const why = app.failure ?? app.healthReason;
  const address = opensAt(app);
  return `${app.name}  ${app.appType ?? 'an app'}  ${app.status}${why ? `: ${why}` : ''}${address ? `  ${address}` : ''}`;
};

export async function apps(io: CliIo, address?: string | undefined): Promise<Answer> {
  const held = await appsOf((await koalaAsked(io, address)).ask);
  return {
    record: held.map((app) => ({ id: app.id, name: app.name, app: app.appType, status: app.status, failure: app.failure ?? app.healthReason, address: opensAt(app) })),
    lines: held.length ? held.map(appLine) : ['No apps are deployed there.'],
  };
}

const modelsOf = async (ask: Asks): Promise<{ held: Model[]; byDefault: string | null }> => {
  const [held, { defaultModelId }] = await Promise.all([ask<Model[]>('/models'), ask<{ defaultModelId: string | null }>('/models/default')]);
  return { held, byDefault: defaultModelId };
};

export async function models(io: CliIo, address?: string | undefined): Promise<Answer> {
  const { held, byDefault } = await modelsOf((await koalaAsked(io, address)).ask);
  return {
    record: held.map(({ id, name, model, chatProblem }) => ({ id, name, model, byDefault: id === byDefault, chatProblem })),
    lines: held.length ? held.map(({ id, name, model, chatProblem }) => `${id === byDefault ? '*' : ' '} ${name}  ${model}${chatProblem ? `  cannot chat: ${chatProblem}` : ''}`) : ['It has no models yet.'],
  };
}

const counted = (held: readonly App[]): string => {
  const by = Map.groupBy(held, (app) => app.status);
  return held.length ? ` (${[...by].map(([status, some]) => `${some.length} ${status}`).join(', ')})` : '';
};

export async function status(io: CliIo, address?: string | undefined): Promise<Answer> {
  const { koala, ask } = await koalaAsked(io, address);
  const person = await ask<{ id: string; email: string }>('/auth/me');
  const lines = [koalaLine(koala), `signed in there as ${person.email}`];
  const who = { id: person.id, email: person.email };
  if (!koala.yours) return { record: { koala, person: who }, lines };
  const [held, { held: known, byDefault }] = await Promise.all([appsOf(ask), modelsOf(ask)]);
  const preferred = known.find((model) => model.id === byDefault);
  return {
    record: { koala, person: who, apps: held.length, models: known.length, defaultModel: preferred?.id },
    lines: [...lines, `apps: ${held.length}${counted(held)}`, `models: ${known.length}${preferred ? `, ${preferred.name} by default` : ', none by default'}`],
  };
}
