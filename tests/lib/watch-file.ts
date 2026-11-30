import { existsSync, readFileSync, watch } from 'node:fs';
import { basename, dirname } from 'node:path';

export function untilFileSays(file: string, pattern: RegExp, ended: Promise<string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const said = (): string | undefined => {
      if (!existsSync(file)) return undefined;
      return readFileSync(file, 'utf8').split('\n').find((line) => pattern.test(line));
    };
    let done = false;
    const watcher = watch(dirname(file), (_event, name) => {
      if (done || (name !== null && name !== basename(file))) return;
      const line = said();
      if (line !== undefined) finish(() => resolve(line));
    });
    const finish = (settle: () => void) => {
      done = true;
      watcher.close();
      settle();
    };
    void ended.then((why) => { if (!done) finish(() => reject(new Error(`${file} never said ${pattern}: ${why}`))); });
    const already = said();
    if (already !== undefined) finish(() => resolve(already));
  });
}
