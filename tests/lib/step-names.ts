export const RUN_LOG_FILES = ['tests/last-passed.json', 'tests/LAST-PASSED.md', 'tests/test-failures.json'];

export const shortName = (script: string): string => script.replace(/^test:/, '');
