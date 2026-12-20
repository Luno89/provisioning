import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { answerFrom, SCRIPTED_MODEL, scriptedFrames, type CheckScript, type ScriptContext, type ScriptMessage, type ScriptRequest } from '../../apps/backend/src/checks/index.js';
import { keeperAnswer } from './memory-keeper-turn.js';

export interface ScriptedModelServer {
  baseUrl: string;
  key: string;
  answered(): number[];
  keeperTurns(): number;
  misses(): string[];
  close(): Promise<void>;
}

const NO_CONTEXT: ScriptContext = { tasks: [], leaves: [], world: {} };

const bodyOf = async (req: IncomingMessage): Promise<string> => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts).toString('utf8');
};

export async function serveScript(script: CheckScript, options: { listen: string; advertise?: string; context?: () => Promise<ScriptContext> }): Promise<ScriptedModelServer> {
  const key = randomBytes(24).toString('base64url');
  let keeperTurns = 0;
  const answered: number[] = [];
  const misses: string[] = [];
  const server = createServer((req, res) => {
    void (async () => {
      const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.headers.authorization !== `Bearer ${key}`) return json(401, { error: { message: 'that is not this script\'s key' } });
      if (req.method === 'GET' && req.url === '/v1/models') return json(200, { object: 'list', data: [{ id: SCRIPTED_MODEL, object: 'model' }] });
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return json(404, { error: { message: `nothing is served at ${req.method} ${req.url}` } });
      const text = await bodyOf(req);
      const parsed = JSON.parse(text) as { messages?: ScriptMessage[]; tools?: { function?: { name?: string } }[] };
      const request: ScriptRequest = {
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        tools: (parsed.tools ?? []).map((tool) => tool.function?.name ?? '').filter(Boolean),
      };
      const keeper = keeperAnswer(request);
      const outcome = keeper ? { answer: keeper } : answerFrom(script, request, options.context ? await options.context() : NO_CONTEXT);
      if ('miss' in outcome) {
        misses.push(outcome.miss);
        return json(422, { error: { message: outcome.miss } });
      }
      if ('rule' in outcome) answered.push(outcome.rule);
      else keeperTurns += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      for (const frame of scriptedFrames(outcome.answer, text.length, (index) => `call_${answered.length + keeperTurns}_${index}`)) {
        if (res.destroyed) return undefined;
        res.write(frame.data);
        if (frame.pauseMs) await new Promise((resolve) => setTimeout(resolve, frame.pauseMs));
      }
      res.end();
      return undefined;
    })().catch((err: Error) => {
      misses.push(`the scripted model failed to answer: ${err.message}`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: err.message } }));
      else res.destroy(err);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, options.listen, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://${options.advertise ?? options.listen}:${port}/v1`,
    key,
    answered: () => [...answered],
    keeperTurns: () => keeperTurns,
    misses: () => [...misses],
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}
