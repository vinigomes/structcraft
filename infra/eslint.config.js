import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Mesmas regras da raiz; a raiz ignora infra/ porque os tipos do CDK só existem aqui.
export default tseslint.config(
  { ignores: ['node_modules/**', 'cdk.out/**'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
);
