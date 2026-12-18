import type { CatalogueEntry } from '../../api/deployments';

export const FIRST_STEP = 1;
export const LAST_STEP = 6;

export const isModelApp = (appType: string): boolean =>
  appType === 'vllm' || appType === 'tabbyapi' || appType === 'radiance';

export function unnamedModel(asked: { appType: string; vllmModel: string; tabbyModel: string; radianceModel: string; radianceFile: string }): string | undefined {
  if (asked.appType === 'vllm') return asked.vllmModel.trim() ? undefined : 'vLLM';
  if (asked.appType === 'tabbyapi') return asked.tabbyModel.trim() ? undefined : 'TabbyAPI';
  if (asked.appType === 'radiance') return asked.radianceModel.trim() && asked.radianceFile.trim() ? undefined : 'Radiance';
  return undefined;
}

export const hasDatabase = (appType: string, catalogue: readonly CatalogueEntry[] = []): boolean =>
  Boolean(catalogue.find((c) => c.id === appType)?.uiDefaults?.hasDatabase);

const picksDatabase = (appType: string, catalogue: readonly CatalogueEntry[]): boolean =>
  hasDatabase(appType, catalogue) && !catalogue.find((c) => c.id === appType)?.uiDefaults?.pinned;

/**
 * A catalogue app (built-in or a user's own custom spec) deploys entirely from its stored AppSpec
 * — image, ports, env, volumes are never read from the wizard, so steps 2-5 (strategy, model
 * search, image/tag, database) would show fields that are silently ignored if submitted. Skip
 * straight to the confirm step.
 */
export function nextStep(
  step: number, appType: string, isCatalogueApp = false, catalogue: readonly CatalogueEntry[] = [],
): number {
  if (isCatalogueApp) return step === 1 ? LAST_STEP : Math.min(step + 1, LAST_STEP);
  if (step === 2) return isModelApp(appType) ? 3 : 4;
  if (step === 3) return 4;
  if (step === 4 && !picksDatabase(appType, catalogue)) return 6;
  return Math.min(step + 1, LAST_STEP);
}

export function prevStep(
  step: number, appType: string, isCatalogueApp = false, catalogue: readonly CatalogueEntry[] = [],
): number {
  if (isCatalogueApp) return step === LAST_STEP ? 1 : Math.max(step - 1, FIRST_STEP);
  if (step === 4) return isModelApp(appType) ? 3 : 2;
  if (step === 3) return 2;
  if (step === 6 && !picksDatabase(appType, catalogue)) return 4;
  return Math.max(step - 1, FIRST_STEP);
}
