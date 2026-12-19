import { defineConfig } from 'vitest/config';
import { swcPlugin } from './vitest.config';

// Unit tests only: no PostgreSQL or Redis is started.
export default defineConfig({
  plugins: [swcPlugin],
  test: {
    environment: 'node',
    include: ['test/unit/**/*.test.ts'],
  },
});
