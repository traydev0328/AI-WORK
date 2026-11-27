import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'services/worker/test/unit/**/*.test.ts'],
    reporters: ['default', 'json'],
    outputFile: { json: 'evidence/reports/unit-tests.json' },
  },
});
