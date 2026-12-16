export const checksToRun = (all: readonly string[], passed: readonly string[], named: readonly string[]): { checks: string[] } | { refused: string } => {
  const unknown = named.filter((check) => !all.includes(check));
  if (unknown.length > 0) return { refused: `the soak runs no check ${unknown.join(', ')}; its checks are ${all.join(', ')}` };
  return { checks: named.length > 0 ? all.filter((check) => named.includes(check)) : all.filter((check) => !passed.includes(check)) };
};
