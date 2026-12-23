import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@sentinel/tiles',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
