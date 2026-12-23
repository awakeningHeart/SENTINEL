import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@sentinel/simulator',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
