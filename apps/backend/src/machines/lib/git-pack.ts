export interface RefUpdate {
  old: string;
  next: string;
  ref: string;
}

export type PushCommands = { ok: true; updates: RefUpdate[]; end: number } | { ok: false; why: string; incomplete?: true };

export interface CommandsReader {
  read(chunk: Buffer): PushCommands;
}

const ENDED_EARLY = { ok: false, why: 'the push ended before its commands did', incomplete: true } as const;
const CUT_SHORT = 'a command in the push is cut short';

export function commandsReader(): CommandsReader {
  const updates: RefUpdate[] = [];
  let pending: Buffer[] = [];
  let held = 0;
  let taken = 0;
  let size: number | undefined;
  let settled: PushCommands | undefined;

  const step = (body: Buffer, at: number): { at: number; commands?: PushCommands } => {
    if (size === undefined) {
      if (at + 4 > body.length) return { at, commands: ENDED_EARLY };
      const named = Number.parseInt(body.subarray(at, at + 4).toString('ascii'), 16);
      if (!Number.isFinite(named)) return { at, commands: { ok: false, why: 'the push does not start with git\'s commands' } };
      if (named === 0) return { at: at + 4, commands: { ok: true, updates, end: taken + at + 4 } };
      if (named < 4) return { at, commands: { ok: false, why: CUT_SHORT } };
      size = named;
    }
    if (at + size > body.length) return { at, commands: { ok: false, why: CUT_SHORT, incomplete: true } };
    const line = body.subarray(at + 4, at + size).toString('utf8').split('\0')[0]!.replace(/\n$/, '');
    const [old, next, ref, ...rest] = line.split(' ');
    if (!old || !next || !ref || rest.length) return { at, commands: { ok: false, why: `the push has a command git does not send: ${line.slice(0, 80)}` } };
    updates.push({ old, next, ref });
    const after = at + size;
    size = undefined;
    return { at: after };
  };

  return {
    read(chunk) {
      if (settled) return settled;
      pending.push(chunk);
      held += chunk.length;
      if (held < (size ?? 4)) return size === undefined ? ENDED_EARLY : { ok: false, why: CUT_SHORT, incomplete: true };
      const body = pending.length === 1 ? pending[0]! : Buffer.concat(pending, held);
      let at = 0;
      for (;;) {
        const stepped = step(body, at);
        at = stepped.at;
        if (!stepped.commands) continue;
        if (stepped.commands.ok || !stepped.commands.incomplete) settled = stepped.commands;
        else {
          pending = [body.subarray(at)];
          held = body.length - at;
          taken += at;
        }
        return stepped.commands;
      }
    },
  };
}

export function pushCommands(body: Buffer): PushCommands {
  return commandsReader().read(body);
}
