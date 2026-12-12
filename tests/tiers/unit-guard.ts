import { repoBatsTools, runsBats } from '../lib/shell-units.js';
import { guardLayer } from './guard.js';

let startsBats: ((program: string, args: readonly unknown[]) => boolean) | undefined;
const batsStarted = (program: string, args: readonly unknown[]): boolean => {
  if (!startsBats) {
    const tools = repoBatsTools();
    startsBats = 'missing' in tools ? () => false : runsBats(tools.bats);
  }
  return startsBats(program, args);
};

guardLayer({
  layer: 'unit',
  advice: 'it belongs in the component layer: name the file *.component.test.ts',
  refusesProgram: (program, args) => !batsStarted(program, args),
  refusesConnection: () => true,
  refusesListening: true,
});
