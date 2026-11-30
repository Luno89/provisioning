export interface DailyStage { id: string; name: string }

export interface StagePassed { id: string; minutes: number; at: string }

export type DailyResume =
  | { done: true }
  | { from: string; fresh: true; why?: string }
  | { from: string; restore: string };

export const snapshotAfter = (stage: string): string => `after-${stage}`;

export function dailyResume(stages: readonly DailyStage[], passed: readonly StagePassed[], vm: { alive: boolean }): DailyResume {
  const done = new Set(passed.map((stage) => stage.id));
  const kept = stages.findIndex((stage) => !done.has(stage.id));
  if (kept === -1) return { done: true };
  const first = stages[0]!.id;
  if (kept === 0) return { from: first, fresh: true };
  if (!vm.alive) return { from: first, fresh: true, why: 'the root VM from the stages that passed is gone' };
  return { from: stages[kept]!.id, restore: snapshotAfter(stages[kept - 1]!.id) };
}

export interface DailyVm {
  state: { name: string; workDir: string; port: number; k3sApiPort: number; username: string; monitorPath: string };
  snapshot(label: string): Promise<void>;
  restore(label: string): Promise<void>;
  destroy(): Promise<void>;
}

export interface RunnableStage<Vm extends DailyVm = DailyVm> extends DailyStage {
  run(vm: Vm): Promise<void>;
}

export interface DailyDeps<Vm extends DailyVm> {
  passed: readonly StagePassed[];
  vmState?: Vm['state'] | undefined;
  attach(state: Vm['state']): Promise<Vm | undefined>;
  create(): Promise<Vm>;
  save(passed: StagePassed[], vmState: Vm['state']): void;
  say(line: string): void;
  now(): number;
}

const minutes = (from: number, to: number): number => Math.round((to - from) / 6000) / 10;

export async function runDaily<Vm extends DailyVm>(stages: readonly RunnableStage<Vm>[], deps: DailyDeps<Vm>): Promise<boolean> {
  let vm = deps.vmState ? await deps.attach(deps.vmState) : undefined;
  const resume = dailyResume(stages, deps.passed, { alive: vm !== undefined });
  if ('done' in resume) {
    deps.say('Every stage of the daily run has passed on this commit.');
    return true;
  }
  let passed: StagePassed[];
  if ('fresh' in resume) {
    if (resume.why) deps.say(`Starting again with a fresh root: ${resume.why}.`);
    if (vm) await vm.destroy();
    vm = await deps.create();
    passed = [];
  } else {
    await vm!.restore(resume.restore);
    deps.say(`Root is back as it was ${resume.restore.replace(/^after-/, 'after ')}; carrying on.`);
    passed = deps.passed.filter((one) => stages.findIndex((stage) => stage.id === one.id) < stages.findIndex((stage) => stage.id === resume.from));
  }
  const running = vm!;
  deps.save(passed, running.state);
  for (const stage of stages.slice(stages.findIndex((one) => one.id === resume.from))) {
    deps.say(`▶ ${stage.name}`);
    const started = deps.now();
    try {
      await stage.run(running);
    } catch (error) {
      deps.say(`✗ ${stage.name}: ${(error as Error).message} (${minutes(started, deps.now())} min)`);
      return false;
    }
    await running.snapshot(snapshotAfter(stage.id));
    passed = [...passed, { id: stage.id, minutes: minutes(started, deps.now()), at: new Date(deps.now()).toISOString() }];
    deps.save(passed, running.state);
    deps.say(`✓ ${stage.name} (${minutes(started, deps.now())} min)`);
  }
  return true;
}
