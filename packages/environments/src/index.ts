export { DEPENDENCY_MODULES, describedBy, descriptionOf, RecordRefused, registerDescription, stepOf, type Description, type RemovableWhenAbsent, type StepRecord, type WorldContext } from './registry.js';
export { defineDependency, recordOf, type Dependency, type DependencyStep } from './dependency.js';
export { alive, childScopeEnv, DISK_TESTS, RUN_PARENT_VARIABLE, runEnv, runFolder, runOf, runOfEnv, runStamp, RUN_VARIABLE, statNow, statOf, TESTS_FOLDER, thisProcessRun, WORLD_VARIABLE, vmFolderOf, runDiskFolderOf, type TestRun } from './run.js';
export { appliedOf, appliedStep, leftStepOf, recordApplied, recordApplying, runFolderStep, sameRecord, type AppliedState, type Recorded } from './applied.js';
export { planSaid, planWorld, type GoneRun, type PlannedAction } from './plan.js';
export { processEnded } from './held.js';
