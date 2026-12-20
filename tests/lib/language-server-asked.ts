import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

interface Message { id?: number; method?: string; params?: { version?: string; source?: string }; error?: { message: string } }

const workspace = process.argv[2];
if (workspace === undefined) throw new Error('name the workspace the language server is asked about');

const server = spawn('typescript-language-server', ['--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
const send = (message: object): void => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message });
  server.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};

let typescript = '';
let pending = Buffer.alloc(0);
const heard = (message: Message): void => {
  if (message.method === '$/typescriptVersion') {
    typescript = `${message.params?.source} ${message.params?.version}`;
    send({ id: 2, method: 'shutdown' });
  }
  if (message.id === 1 && message.error !== undefined) {
    console.log(`refused: ${message.error.message}`);
    send({ id: 2, method: 'shutdown' });
  } else if (message.id === 1) send({ method: 'initialized', params: {} });
  if (message.id === 2) send({ method: 'exit' });
};

server.stdout.on('data', (chunk: Buffer) => {
  pending = Buffer.concat([pending, chunk]);
  for (let head = pending.indexOf('\r\n\r\n'); head >= 0; head = pending.indexOf('\r\n\r\n')) {
    const length = Number(/Content-Length: (\d+)/.exec(pending.subarray(0, head).toString())?.[1]);
    if (pending.length < head + 4 + length) return;
    heard(JSON.parse(pending.subarray(head + 4, head + 4 + length).toString()) as Message);
    pending = pending.subarray(head + 4 + length);
  }
});

server.on('exit', (code) => {
  if (typescript === '') {
    console.log(`typescript-language-server ended (${code}) without saying which TypeScript it runs`);
    process.exitCode = 1;
    return;
  }
  console.log(typescript);
});

const uri = pathToFileURL(workspace).href;
send({ id: 1, method: 'initialize', params: { processId: process.pid, rootUri: uri, workspaceFolders: [{ uri, name: 'workspace' }], capabilities: {} } });
