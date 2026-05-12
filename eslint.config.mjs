import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

// Notice we are just exporting a standard array now!
export default [
    // 1. Base JavaScript Rules
    eslint.configs.recommended,

    // 2. TypeScript Rules (Spreading the array)
    ...tseslint.configs.recommended,

    // 3. Sanchaya Custom Rules
    {
        rules: {
            '@typescript-eslint/no-explicit-any': 'warn',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                { argsIgnorePattern: '^_' },
            ],
        },
    },

    // 4. Prettier Config (MUST be last to override formatting rules)
    eslintConfigPrettier
];