import { confined } from '../confinement.js';

const [workspace = '', signInFolder = '', script = ''] = process.argv.slice(2);
const ran = await confined({ workspace, keeps: [signInFolder], hides: [] }).run({ command: 'sh', args: ['-c', script] });
process.stdout.write(JSON.stringify(ran));
