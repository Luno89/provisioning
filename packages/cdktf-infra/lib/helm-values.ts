export const helmValues = (values: unknown): string[] => [JSON.stringify(values).replaceAll("${", () => "$${")];
