import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.next/**',
      '**/coverage/**',
      'packages/db/prisma/migrations/**',
      'packages/db/src/generated/**',
      // Généré par Next.js à chaque démarrage, non modifiable.
      'apps/web/next-env.d.ts',
    ],
  },

  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        // Découvre automatiquement le tsconfig.json de chaque workspace.
        // `allowDefaultProject` couvre les fichiers de configuration de la
        // racine, qui n'appartiennent à aucun workspace.
        projectService: {
          allowDefaultProject: ['vitest.config.mts', 'vitest.db.config.mts'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Pas de `any`, pas de `@ts-ignore`.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          // `@ts-expect-error` toléré uniquement s'il porte une justification.
          'ts-expect-error': 'allow-with-description',
          minimumDescriptionLength: 10,
        },
      ],

      // Ingestion et jobs sont massivement asynchrones : une promesse oubliée
      // est une trame perdue silencieusement.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',

      // Une variable inutilisée est tolérée si explicitement préfixée de `_`.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],

      // SECURITY.md §5 — les erreurs n'exposent jamais de charge utile brute.
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },

  // Outils en ligne de commande : leur sortie standard *est* leur interface.
  // Le seed y affiche les identifiants de démonstration, qui ne sont lisibles
  // qu'une fois — les taire les rendrait inutilisables.
  {
    files: ['packages/db/prisma/seed.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // Les fichiers de configuration JS ne sont pas couverts par un tsconfig.
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Outils Node en JavaScript pur (chaîne cartographique de la phase 6). Ils
  // tournent hors de tout workspace TypeScript, donc hors de la configuration
  // ci-dessus, et n'ont aucune raison de dépendre du paquet `globals` pour
  // une poignée d'identifiants stables depuis Node 18.
  {
    files: ['tools/**/*.mjs'],
    languageOptions: {
      globals: {
        Buffer: 'readonly',
        URL: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
      },
    },
    rules: {
      // La sortie standard de ces scripts *est* leur interface.
      'no-console': 'off',
    },
  },

  // Doit rester en dernier : neutralise les règles de style qui entrent en
  // conflit avec Prettier.
  prettier,
);
