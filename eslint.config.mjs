import js from '@eslint/js';
import tsParser from '@typescript-eslint/parser';

export default [
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'] },
  {
    files: ['packages/**/*.{ts,js,mjs,cjs}', 'scripts/**/*.{js,mjs,cjs}', '*.mjs'],
    ...js.configs.recommended,
    languageOptions: { parser: tsParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } },
    rules: {
      ...js.configs.recommended.rules,
      // TypeScript checks names; legacy public signatures retain unused arguments.
      'no-undef': 'off',
      'no-unused-vars': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
];
