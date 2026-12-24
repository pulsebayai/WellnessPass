import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**', '**/dist/**', '**/.next/**', '**/.expo/**', '**/coverage/**',
      '**/android/**', '**/ios/**', 'supabase/functions/**', 'supabase/tests/functions/**',
      '**/playwright-report/**', '**/test-results/**', '**/next-env.d.ts', '**/expo-env.d.ts',
      '**/dist-web/**', '**/.vercel/**', 'scripts/web-app/static/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
);
