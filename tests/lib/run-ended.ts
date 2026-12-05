export type ClosedRun =
  | { temporal: string; result: { outcome: string; reason?: string | undefined } }
  | { temporal: string; error: string };

export function storyRunEnded(run: ClosedRun): string {
  const said = 'result' in run
    ? `ended ${run.result.outcome}${run.result.reason ? `: ${run.result.reason}` : ', giving no reason'}`
    : `gave no result: ${run.error}`;
  return `the tree's run ${said} (its workflow ${run.temporal.toLowerCase()}), with the story still unfinished`;
}
