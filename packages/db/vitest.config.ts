import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@sentinel/db',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
