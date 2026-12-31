import { koalaAsked, type Asks } from '../koalas.js';
import type { CliIo } from '../signed-in.js';
import { ON_A_KOALA, TAKES_A_KOALA, type Answer, type Command } from './command.js';

export interface App {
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

export const appsOf = async (ask: Asks): Promise<App[]> => ask<App[]>('/deployments');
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

export const APPS: readonly Command[] = [
  { name: 'apps list', takes: TAKES_A_KOALA, about: 'a Koala\'s apps and how each is', words: 0, options: ON_A_KOALA, run: (io, given) => apps(io, given.text('koala')) },
];
