import { build } from 'esbuild';

await build({
  entryPoints: {
    main: 'src/main/main.ts',
    preload: 'src/preload/preload.ts',
    'oracle-probe': 'src/main/connections/oracle-probe.ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  packages: 'external',
  outdir: 'dist/electron',
  outExtension: { '.js': '.cjs' },
});
