import { afterEach, describe, expect, it, vi } from 'vitest';
import { finishScript, type ScriptIo } from './finish-script.js';

function heard() {
  const said = { out: [] as string[], err: [] as string[], exits: [] as number[] };
  const io: ScriptIo = { out: (text) => said.out.push(text), err: (text) => said.err.push(text), exit: (code) => said.exits.push(code) };
  return { said, io };
}

describe('a script ending', () => {
  it('prints what its work answered and ends well', async () => {
    const { said, io } = heard();
    await finishScript(Promise.resolve('/repo/.rclone-runtime.conf'), 'the rclone config could not be written', io);
    expect(said).toEqual({ out: ['/repo/.rclone-runtime.conf'], err: [], exits: [0] });
  });

  it('prints nothing when its work answered nothing, and ends well', async () => {
    const { said, io } = heard();
    await finishScript(Promise.resolve(), 'dev: root\'s settings could not be written', io);
    expect(said).toEqual({ out: [], err: [], exits: [0] });
  });

  it('says what failed and why, and ends failed', async () => {
    const { said, io } = heard();
    await finishScript(Promise.reject(new Error('no account has connected Google Drive')), 'the rclone config could not be written', io);
    expect(said).toEqual({ out: [], err: ['the rclone config could not be written: no account has connected Google Drive\n'], exits: [1] });
  });

  describe('by default, as a script run on its own', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('writes to the process\'s own output and error, and ends the process with its code', async () => {
      const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      await finishScript(Promise.resolve('/repo/.rclone-runtime.conf'), 'the rclone config could not be written');
      await finishScript(Promise.reject(new Error('no account has connected Google Drive')), 'the rclone config could not be written');
      expect(out).toHaveBeenCalledWith('/repo/.rclone-runtime.conf');
      expect(err).toHaveBeenCalledWith('the rclone config could not be written: no account has connected Google Drive\n');
      expect(exit.mock.calls).toEqual([[0], [1]]);
    });
  });
});
