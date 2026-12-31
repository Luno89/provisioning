export function clockFrom(happened: () => boolean, stepMs: number): () => number {
  let at = 0;
  return () => {
    if (happened()) at += stepMs;
    return at;
  };
}
