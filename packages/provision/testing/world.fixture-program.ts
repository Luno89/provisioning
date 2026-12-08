import { localCommands } from '../src/local-commands.js';
import { runSteps } from '../src/steps.js';
import { memoryReporter } from './memory-reporter.js';
import { fileRecord, gatedRecord } from './world-test-steps.js';
import { appliedStep, runFolderStep, runOf } from './world.js';

const [root = '', checkout = '', files = ''] = process.argv.slice(2);
const run = await runOf(process.pid, root, checkout);
const records = [fileRecord(files, 'first'), gatedRecord(files, 'second'), fileRecord(files, 'third')];
await runSteps([runFolderStep(run), ...records.map((record) => appliedStep(run, record))], { commands: localCommands(process.env) }, memoryReporter());
