export const failedStep = (step: string, exit: (code: number) => void = process.exit) => (err: unknown): void => {
  console.error(`[${step}] failed:`, err);
  exit(1);
};
