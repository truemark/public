import {defineConfig} from 'vitest/config';

export default defineConfig({
  test: {
    // Only the TypeScript sources; tsc emits *.test.js next to them.
    include: ['lib/**/*.test.ts'],
    // A cold synth bundles the handlers and can pass the 10s default on CI.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
