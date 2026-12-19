import { Readable, Writable } from 'node:stream';
import { AgentSideConnection, ndJsonStream } from '@agentclientprotocol/sdk';
import type { Conversation } from '@koala/engine-core/testing/processes';
import { scriptedAgent, type AgentScript } from '../acp-script-agent.js';

export const scriptedProgram = (script: AgentScript) => (program: Conversation): Promise<number> => new Promise<number>((exited) => {
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      program.print(chunk.toString('utf8'));
      done();
    },
  });
  const stream = ndJsonStream(Writable.toWeb(output) as WritableStream<Uint8Array>, Readable.toWeb(program.input) as ReadableStream<Uint8Array>);
  const host = {
    printErr: (said: string) => { program.printErr(said); },
    exit: (code: number) => {
      exited(code);
      return new Promise<never>(() => undefined);
    },
  };
  const connection = new AgentSideConnection((agentSide) => scriptedAgent(script, agentSide, host), stream);
  void connection.closed.then(() => { exited(0); });
});
