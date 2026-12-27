import { ApplicationFailure } from '@temporalio/common';

export interface ResizeDiskArgs {
  name: string;
}

export interface ResizeDiskResult {
  status: string;
  msg: string;
}

export async function ResizeDiskActivity(args: ResizeDiskArgs): Promise<ResizeDiskResult> {
  throw ApplicationFailure.nonRetryable(
    `${args.name} was not resized: the resize was asked of an earlier Koala, which applied a size without the app's own settings; ask for it again`,
    'ResizeAskedOfEarlierKoala',
  );
}
