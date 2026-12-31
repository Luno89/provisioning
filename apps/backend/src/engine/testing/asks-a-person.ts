import { PROCEDURE_SCHEMA, type Procedure } from '@koala/agent-engine/procedure';

const place = (id: string, kind: string, settings: Record<string, unknown>) => ({ id, kind, settings, position: { x: 0, y: 0 } });

export const ASKS_A_PERSON: Procedure = {
  schema: PROCEDURE_SCHEMA,
  id: 'asks-a-person',
  version: '1',
  name: 'Asks a person',
  describe: 'Asks the person which database to use, and ends with their answer.',
  budget: { maxRounds: 2 },
  start: 'ask',
  nodes: [
    place('ask', 'wait-for-person', { prompt: 'Which database?' }),
    place('done', 'finish', { outcome: 'ok' }),
    place('gaveUp', 'finish', { outcome: 'failed' }),
  ],
  wires: [
    { from: { node: 'ask', socket: 'answer' }, to: { node: 'done', socket: 'result' } },
    { from: { node: 'ask', socket: 'reason' }, to: { node: 'gaveUp', socket: 'reason' } },
  ],
  flow: [{ from: 'ask', exit: 'answered', to: 'done' }, { from: 'ask', exit: 'unanswered', to: 'gaveUp' }],
  groups: [],
};

export const ASKER = { slug: 'asker', name: 'Asker', description: 'Asks which database', version: '1', prompt: 'You ask.', guidance: '', returns: '', failures: [], procedure: ASKS_A_PERSON.id, tools: [], environment: {} };
