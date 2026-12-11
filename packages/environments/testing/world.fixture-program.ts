import { localCommands, runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { fileRecord, gatedRecord } from './world-test-steps.js';
import { appliedStep, runFolderStep, runOf } from '../src/index.js';

const [root = '', checkout = '', files = ''] = process.argv.slice(2);
const run = await runOf(process.pid, root, checkout);
const records = [fileRecord(files, 'first'), gatedRecord(files, 'second'), fileRecord(files, 'third')];
await runSteps([runFolderStep(run), ...await Promise.all(records.map((record) => appliedStep(run, record)))], { commands: localCommands(process.env) }, memoryReporter());
