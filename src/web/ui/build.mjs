/**
 * Bundles the pages after `tsc` has checked them: the script and the style for the
 * browser, and the renderer for the server. So React and the rest are needed only here.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { build } from 'esbuild';

const from = 'src/web/ui';
const to = 'dist/src/web/ui';
const assets = `${to}/assets`;
rmSync(assets, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });

copyFileSync(`${from}/icon.svg`, `${assets}/icon.svg`);
copyFileSync(`${from}/beui/LICENSE`, `${assets}/beui-license.txt`);
copyFileSync(`${from}/evilcharts/LICENSE`, `${assets}/evilcharts-license.txt`);
for (const [font, script] of [
  ['vazirmatn', 'arabic'],
  ['vazirmatn', 'latin'],
  ['inter', 'latin'],
  ['plus-jakarta-sans', 'latin'],
]) {
  const folder = `node_modules/@fontsource-variable/${font}`;
  copyFileSync(
    `${folder}/files/${font}-${script}-wght-normal.woff2`,
    `${assets}/${font}-${script}.woff2`,
  );
  copyFileSync(`${folder}/LICENSE`, `${assets}/${font}-license.txt`);
}

const shared = {
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  // Persian stays Persian, not six characters for each letter.
  charset: 'utf8',
  jsx: 'automatic',
  legalComments: 'linked',
  logLevel: 'warning',
};
await build({
  ...shared,
  entryPoints: { app: `${from}/client.tsx` },
  outdir: assets,
  // The charts are a file of their own, for the pages that have some.
  splitting: true,
  chunkNames: '[name]-[hash]',
  define: { 'process.env.NODE_ENV': '"production"' },
});
execFileSync(
  'node_modules/.bin/tailwindcss',
  [
    '--input',
    `${from}/styles.css`,
    '--output',
    `${assets}/app.css`,
    '--minify',
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);

const hash = createHash('sha256');
for (const name of readdirSync(assets).sort()) {
  hash.update(readFileSync(`${assets}/${name}`));
}
await build({
  ...shared,
  entryPoints: [`${from}/render.tsx`],
  outfile: `${to}/render.js`,
  allowOverwrite: true,
  platform: 'node',
  // Only a browser draws them.
  external: ['*/evilcharts/charts.js'],
  // React asks for the modules of Node the old way.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  define: {
    'process.env.NODE_ENV': '"production"',
    ASSETS_VERSION: JSON.stringify(hash.digest('hex').slice(0, 12)),
  },
});
