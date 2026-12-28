// Run with pnpm test. Discover available suites so optional local workers do
// not leave an unmatched shell glob in a clean checkout.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const suites = ['tests', 'src/integrations', 'workers'].flatMap((directory) =>
  readdirSync(join(root, directory), { recursive: true })
    .filter((file) => file.endsWith('.test.mjs'))
    .map((file) => join(directory, file)),
).sort();

for (const args of [
  ['--test', ...suites],
  ['scripts/check-cjk-emphasis.mjs'],
  ['--experimental-strip-types', 'scripts/check-presence.mjs'],
]) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
