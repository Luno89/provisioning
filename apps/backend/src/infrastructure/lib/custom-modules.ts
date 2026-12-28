const MODULE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const APP_TYPE = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

export const isAppTypeName = (value: unknown): value is string => typeof value === 'string' && APP_TYPE.test(value);

export function notModuleName(names: readonly string[]): string | undefined {
  const wrong = names.find((name) => !MODULE_NAME.test(name));
  return wrong === undefined ? undefined : `${JSON.stringify(wrong)} is not a module name: letters, digits, dots, dashes and underscores, not starting with a dot or a dash`;
}

export function customModulesFolder(appType: string): string {
  if (!isAppTypeName(appType)) throw new Error(`${JSON.stringify(appType)} is not an app type`);
  return appType === 'odoo' ? 'odoo-custom-modules' : `${appType}-custom-plugins`;
}
