import { CommandFailed, shown, type Command, type Step, type StepState } from '@koala/provision';
import { ProcessNotStarted, SIGNALLED, type ProcessRun } from '@koala/engine-core/processes';
import { BWRAP } from '../../confinement.js';
import { confinementFault, faultSaid, USERNS_FILES, type ConfinementFault, type Tried } from '../../confinement-problem.js';
import { packageFamilyOf } from '../../package-family.js';
import { SILENT, type JoinContext } from '../context.js';
import { BUBBLEWRAP_MARKER } from '../k3s-files.js';

const PROFILE_KEPT = '/usr/share/apparmor/extra-profiles/bwrap-userns-restrict';
const PROFILE = '/etc/apparmor.d/bwrap-userns-restrict';

const triedOver = (ctx: JoinContext) => async (run: ProcessRun): Promise<Tried> => {
  if (!await ctx.host.executable(BWRAP)) throw new ProcessNotStarted(run, Object.assign(new Error(`${BWRAP} is not on this machine`), { code: 'ENOENT' }));
  try {
    return { ...await ctx.commands.run({ command: ctx.host.at(BWRAP), args: run.args }, SILENT), stderr: '' };
  } catch (err) {
    if (!(err instanceof CommandFailed) || 'notStarted' in err.ending) throw err;
    const ended = 'signal' in err.ending ? { code: SIGNALLED, signal: err.ending.signal } : { code: err.ending.code };
    return { ...ended, stdout: '', stderr: err.tail.join('\n') };
  }
};

export const bubblewrapFault = (ctx: JoinContext): Promise<ConfinementFault | undefined> =>
  confinementFault({ platform: ctx.host.platform, home: ctx.host.home, processes: { run: triedOver(ctx) }, read: ctx.host.read });

export async function bubblewrapSaid(ctx: JoinContext, fault: ConfinementFault): Promise<string> {
  return faultSaid(fault, packageFamilyOf(await ctx.host.read('/etc/os-release')));
}

export async function bubblewrapCommands(ctx: JoinContext, fault: ConfinementFault): Promise<Command[]> {
  const family = packageFamilyOf(await ctx.host.read('/etc/os-release'));
  const packaged = fault.kind === 'missing' || fault.kind === 'too-old';
  if (family === 'none' || (!packaged && fault.kind !== 'app-armor')) return [];
  const at = ctx.host.at;
  const noted: Command[] = fault.kind === 'missing' ? [{ command: 'install', args: ['-D', '-m', '644', '/dev/null', at(BUBBLEWRAP_MARKER)], sudo: true }] : [];
  if (family === 'dnf') return packaged ? [{ command: 'dnf', args: ['install', '-y', 'bubblewrap'], sudo: true }, ...noted] : [];
  const restricted = (await ctx.host.read(USERNS_FILES.appArmor))?.trim() === '1' && await ctx.host.read(PROFILE) === undefined;
  if (!restricted && !packaged) return [];
  return [
    { command: 'apt-get', args: ['update'], sudo: true },
    { command: 'apt-get', args: ['install', '-y', 'bubblewrap', ...(restricted ? ['apparmor-profiles'] : [])], sudo: true },
    ...(restricted ? [
      { command: 'install', args: ['-D', '-m', '644', at(PROFILE_KEPT), at(PROFILE)], sudo: true },
      { command: 'apparmor_parser', args: ['-r', at(PROFILE)], sudo: true },
    ] : []),
    ...noted,
  ];
}

export const sudoShown = (command: Command): string => shown(['sudo', command.command, ...(command.args ?? [])]);

export const bubblewrapStep = (commands: readonly Command[]): Step<JoinContext> => ({
  id: 'bubblewrap',
  title: 'Installing bubblewrap, which coding agents and Koala\'s commands run inside',
  check: async (ctx): Promise<StepState> => {
    const fault = await bubblewrapFault(ctx);
    return fault ? { done: false, why: await bubblewrapSaid(ctx, fault) } : { done: true };
  },
  apply: async (ctx, progress) => {
    for (const command of commands) await ctx.commands.run(command, progress);
  },
});
