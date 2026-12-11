export function tokenOf(given: { token: string }): () => string;
export function tokenOf(given: { token: string } | undefined): (() => string) | undefined;
export function tokenOf(given: { token: string } | undefined): (() => string) | undefined {
  return given ? () => given.token : undefined;
}

export class Signer {
  sign(text: string): string;
  sign(text: string, times: number): string;
  sign(text: string, times = 1): string {
    return text.repeat(times);
  }
}
