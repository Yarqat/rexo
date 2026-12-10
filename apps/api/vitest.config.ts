import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// NestJS relies on decorator metadata (constructor and @Body() parameter
// types). Vitest's default transformer does not emit it, so SWC compiles
// the TypeScript here.
export const swcPlugin = swc.vite({
  module: { type: 'es6' },
  jsc: {
    target: 'es2022',
    parser: { syntax: 'typescript', decorators: true },
    transform: { legacyDecorator: true, decoratorMetadata: true },
    keepClassNames: true,
  },
});

export default defineConfig({
  plugins: [swcPlugin],
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Starts a throwaway PostgreSQL and Redis for the integration tests.
    globalSetup: ['test/integration/global-setup.ts'],
    testTimeout: 60000,
    hookTimeout: 120000,
    pool: 'forks',
    // Each integration file gets its own database, so files can run side by side.
    fileParallelism: true,
    maxWorkers: 4,
  },
});
