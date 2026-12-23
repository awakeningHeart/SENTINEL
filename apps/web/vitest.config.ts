import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@sentinel/web',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
