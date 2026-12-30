import { cp, readdir, rm, stat } from 'node:fs/promises';
import { build as bundle } from 'esbuild';
import { build as website } from 'vite';

/* Bundles the three Lambda functions and the website into dist/. */

await rm('dist', { recursive: true, force: true });

const lambda = (name) =>
  bundle({
    entryPoints: { index: `api/src/${name}.lambda.ts` },
    outdir: `dist/${name}`,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    minify: true,
    legalComments: 'none',
    // some AWS libraries still call require()
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });

await Promise.all([lambda('api'), lambda('draw'), lambda('stop'), website({ root: 'web', configFile: 'web/vite.config.ts', logLevel: 'warn' })]);
await cp('engine/catalog', 'dist/draw/catalog', { recursive: true });

for (const name of ['api', 'draw', 'stop']) console.log(`dist/${name}/index.mjs  ${Math.ceil((await stat(`dist/${name}/index.mjs`)).size / 1024)} KB`);
for (const file of await readdir('dist/web/assets')) console.log(`dist/web/assets/${file}  ${Math.ceil((await stat(`dist/web/assets/${file}`)).size / 1024)} KB`);
