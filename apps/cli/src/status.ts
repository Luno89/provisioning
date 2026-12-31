import { appsOf, type App } from './commands/apps.js';
import type { Answer } from './commands/command.js';
import { modelsOf } from './commands/models.js';
import { koalaAsked, koalaLine } from './koalas.js';
import type { CliIo } from './signed-in.js';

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
