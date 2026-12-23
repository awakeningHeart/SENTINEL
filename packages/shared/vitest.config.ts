import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@sentinel/shared',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
