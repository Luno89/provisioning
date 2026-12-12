export function countedInTheWorker(word: string): string {
  return `${word} counted`;
}

export function neverRun(word: string): string {
  return `${word} never`;
}

export async function countingWorkflow(word: string): Promise<string> {
  return countedInTheWorker(word);
}
