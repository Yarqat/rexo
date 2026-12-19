import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');

/**
 * The Docker image is built from this directory alone, with its own
 * lockfile. These checks catch the lockfile drifting from package.json and
 * the Dockerfile losing the properties the contract asks for.
 */
describe('packaging', () => {
  const pkg = JSON.parse(read('package.json')) as {
    name: string;
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };

  it('is named @rexo/api and has every script the contract requires', () => {
    expect(pkg.name).toBe('@rexo/api');
    for (const script of ['dev', 'build', 'start', 'lint', 'typecheck', 'test']) {
      expect(pkg.scripts[script], script).toBeTruthy();
    }
  });

  it('pins every dependency to an exact version', () => {
    for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('does not depend on other workspace packages', () => {
    const all = JSON.stringify({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(all).not.toContain('workspace:');
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => n.startsWith('@rexo/'))).toEqual([]);
  });

  it('keeps the image lockfile in step with package.json', () => {
    const lock = read('pnpm-lock.yaml');
    const importer = lock.slice(lock.indexOf('importers:'), lock.indexOf('\npackages:'));
    const locked: Record<string, string> = {};
    for (const match of importer.matchAll(/^ {6}'?([^\s':]+(?:\/[^\s':]+)?)'?:\n {8}specifier: (\S+)$/gm)) {
      locked[match[1] ?? ''] = match[2] ?? '';
    }
    expect(locked, 'refresh apps/api/pnpm-lock.yaml as described at the top of the Dockerfile').toEqual({ ...pkg.dependencies, ...pkg.devDependencies });
  });

  it('builds a multi-stage image that runs as a non-root user on port 4000 and migrates before starting', () => {
    const dockerfile = read('Dockerfile');
    expect(dockerfile.match(/^FROM /gm)?.length).toBeGreaterThanOrEqual(3);
    expect(dockerfile).toMatch(/^ARG NODE_IMAGE=node:22-/m);
    expect(dockerfile).not.toMatch(/:latest/);
    expect(dockerfile).toMatch(/^USER rexo$/m);
    expect(dockerfile).toMatch(/^EXPOSE 4000$/m);
    expect(dockerfile).toContain('--frozen-lockfile');
    expect(dockerfile).not.toMatch(/(?<!p)npm (install|ci)|yarn /);
    expect(dockerfile).not.toMatch(/COPY \.\.\//);
    // The last USER instruction is the unprivileged one.
    expect(dockerfile.match(/^USER .*$/gm)?.at(-1)).toBe('USER rexo');

    const entrypoint = read('docker-entrypoint.sh');
    expect(entrypoint).toContain('set -Eeuo pipefail');
    expect(entrypoint.indexOf('migrate deploy')).toBeGreaterThan(0);
    expect(entrypoint.indexOf('migrate deploy')).toBeLessThan(entrypoint.indexOf('exec node dist/main.js'));
  });

  it('never mentions a real secret in the example environment', () => {
    const example = read('.env.example');
    expect(example).toMatch(/^REXO_SECRET_KEY=0{64}$/m);
    expect(example).not.toMatch(/REXO_BOOTSTRAP_TOKEN=[0-9a-f]{32,}/);
  });
});
