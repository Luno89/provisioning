export interface HidesAsked {
  told(folders: readonly string[]): void;
  failed(why: Error): void;
}

type Answer = { folders: readonly string[] } | { why: Error };

export class PersonHides {
  private turn = 0;
  private answer: Answer | undefined;
  private readonly waiting = new Set<() => void>();

  asking(): HidesAsked {
    this.turn += 1;
    const asked = this.turn;
    this.answer = undefined;
    const settle = (answer: Answer): void => {
      if (asked !== this.turn) return;
      this.answer = answer;
      const heard = [...this.waiting];
      this.waiting.clear();
      for (const hear of heard) hear();
    };
    return { told: (folders) => settle({ folders }), failed: (why) => settle({ why }) };
  }

  async now(): Promise<readonly string[]> {
    while (this.answer === undefined) await new Promise<void>((heard) => { this.waiting.add(heard); });
    if ('why' in this.answer) throw new Error(`which folders you hid on this machine is not known, so nothing is started: ${this.answer.why.message}`);
    return this.answer.folders;
  }
}
