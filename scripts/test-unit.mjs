import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const temporary = mkdtempSync(join(tmpdir(), 'sql-studio-unit-'));
try {
  const output = join(temporary, 'phase11.test.cjs');
  await build({ entryPoints: ['tests/phase11.test.ts'], outfile: output, bundle: true, platform: 'node', target: 'node22' });
  const run = spawnSync(process.execPath, ['--test', output], { stdio: 'inherit' });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
