import { type ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';

export const messagesOf = (code: string, plugins: Record<string, unknown>, rules: Record<string, unknown>, filename = 'sample.ts'): string[] => {
  const linter = new Linter({ configType: 'flat' });
  const messages = linter.verify(code, [{
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: plugins as Record<string, ESLint.Plugin>,
    rules: rules as Linter.RulesRecord,
  }], { filename });
  return messages.map((message) => message.message);
};
