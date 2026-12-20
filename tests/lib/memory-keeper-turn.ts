import { answerFrom, type CheckScript, type ScriptAnswer, type ScriptRequest } from '../../apps/backend/src/checks/index.js';
import { PLATFORM_PERSONAS } from '../../apps/backend/src/extensions/platform/personas.js';

export const KEEPS_NOTHING = 'Nothing here needs remembering beyond what the project already holds.';

const keeperOpening = (): string => {
  const prompt = PLATFORM_PERSONAS.find((persona) => persona.slug === 'memory-keeper')?.prompt;
  const opening = prompt?.split('\n')[0]?.match(/^[^.]+\./)?.[0];
  if (!opening) throw new Error('the memory keeper has no prompt whose first sentence names it, for the script to know its turn by');
  return opening.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
};

const KEEPER_TURN: CheckScript = { rules: [{ when: { offered: ['save_memory'], system: keeperOpening() }, reply: { say: KEEPS_NOTHING } }] };

export function keeperAnswer(request: ScriptRequest): ScriptAnswer | undefined {
  const outcome = answerFrom(KEEPER_TURN, request, { tasks: [], leaves: [], world: {} });
  return 'answer' in outcome ? outcome.answer : undefined;
}
