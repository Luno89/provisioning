import type { WipeScope } from '@koala/provision';

export function wipeScoped(scope: WipeScope, takes: string, own: readonly string[] = []): (names: readonly string[]) => string[] {
  const { mark } = scope;
  if (mark === '') throw new Error(`a wipe scoped by an empty stamp would ${takes}; name the stamp, or no scope to wipe everything`);
  return (names) => names.filter((name) => !own.includes(name) && (mark === undefined || name.startsWith(mark))).sort();
}
