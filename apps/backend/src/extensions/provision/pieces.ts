import type { Client } from '@temporalio/client';
import { stoppedByItsRun } from '@koala/engine-core';
import { endingOf, failureReason } from '../../platform/index.js';
import { pieceResultOf } from '../../infrastructure/index.js';
import { provisionPieceStart } from '../../workflows/provision-piece.js';
import type { ProvisionPieces } from './operations/handlers.js';
import { PROVISION_PIECE_WORKFLOW } from './names.js';

export interface PieceWorkflows {
  client: () => Promise<Client>;
  queue: string;
}

export function provisionPiecesOn(workflows: PieceWorkflows): ProvisionPieces {
  return {
    async run(piece, signal) {
      const handle = await (await workflows.client()).workflow.start(PROVISION_PIECE_WORKFLOW, provisionPieceStart(piece, workflows.queue));
      let cancelling: Promise<unknown> | undefined;
      const cancel = () => { if (stoppedByItsRun(signal)) cancelling ??= handle.cancel().then(() => undefined, (err: unknown) => err); };
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      const ended = await endingOf(handle).then((ending) => pieceResultOf(ending, stoppedByItsRun(signal), handle.workflowId)).finally(() => signal?.removeEventListener('abort', cancel));
      const refused = await cancelling;
      if (refused) throw new Error(`${handle.workflowId} could not be cancelled when the run was stopped: ${failureReason('FAILED', refused)}`, { cause: refused });
      return ended;
    },
  };
}
