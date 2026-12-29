import {defineConfig} from 'vitest/config';

export default defineConfig({
  test: {
    // Only the TypeScript sources; tsc emits *.test.mjs and *.test.js next to them.
    include: ['src/**/*.test.mts', 'src/**/*.test.ts'],
  },
});
