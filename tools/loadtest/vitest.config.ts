import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@sentinel/loadtest',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
