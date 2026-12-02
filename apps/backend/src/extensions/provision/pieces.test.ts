import { describe, expect, it } from 'vitest';
import type { Client } from '@temporalio/client';
import { CancelledFailure } from '@temporalio/common';
import type { ProvisionPieceInput } from '../../infrastructure/index.js';
import { provisionPiecesOn } from './pieces.js';

const PIECE: ProvisionPieceInput = { ownerId: 'bo', recordId: 'provision-desk~1', target: { kind: 'koala', clusterId: 'desk' }, revision: 7, piece: 'gitea' };

function heldPiece(cancelRefused?: Error) {
  let end!: (value: unknown) => void;
  let fail!: (err: Error) => void;
  const result = new Promise<unknown>((done, failed) => { end = done; fail = failed; });
  const cancels: string[] = [];
  const handle = {
    workflowId: 'piece-1',
    result: () => result,
    cancel: async () => {
      cancels.push('cancel');
      if (cancelRefused) throw cancelRefused;
      fail(Object.assign(new Error('Workflow execution cancelled'), { name: 'WorkflowFailedError' }));
    },
  };
  const client = { workflow: { start: async () => handle } } as unknown as Client;
  return { pieces: provisionPiecesOn({ client: async () => client, queue: 'q' }), cancels, end };
}

describe('a piece of a setup, followed from the tool that started it', () => {
  it('is up when its workflow says so', async () => {
    const held = heldPiece();
    const running = held.pieces.run(PIECE);
    held.end({ ok: true });
    expect(await running).toEqual({ ok: true });
    expect(held.cancels).toEqual([]);
  });

  it('cancels the piece\'s workflow when its run is stopped, and says the run was stopped', async () => {
    const held = heldPiece();
    const stop = new AbortController();
    const running = held.pieces.run(PIECE, stop.signal);
    stop.abort('the run was stopped');
    expect(await running).toEqual({ ok: false, why: 'the run was stopped' });
    expect(held.cancels).toEqual(['cancel']);
  });

  it('leaves the piece\'s workflow to the attempt run again when only this attempt is over, and follows it to its end', async () => {
    const held = heldPiece();
    const over = new AbortController();
    const running = held.pieces.run(PIECE, over.signal);
    over.abort(new CancelledFailure('NOT_FOUND'));
    held.end({ ok: true });
    expect(await running).toEqual({ ok: true });
    expect(held.cancels).toEqual([]);
  });

  it('fails saying why when the piece\'s workflow could not be cancelled as its run stopped', async () => {
    const held = heldPiece(new Error('Temporal is not answering'));
    const stop = new AbortController();
    stop.abort('the run was stopped');
    const running = held.pieces.run(PIECE, stop.signal);
    held.end({ ok: true });
    await expect(running).rejects.toThrow(/piece-1 could not be cancelled when the run was stopped/);
  });
});
