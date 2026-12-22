/**
 * Electron 패키징용 독립 제어 서버 번들러 (server.ts -> dist-server/server.mjs)
 * 패키징된 Windows .exe 안에서 tsx 없이 Node/Electron 내장 런타임으로 바로 실행됩니다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const outDir = path.resolve(process.cwd(), 'dist-server');
fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.resolve(process.cwd(), 'server.ts')],
  outfile: path.join(outDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'bundle',
  external: ['vite', 'esbuild', 'electron'],
  banner: {
    js: [
      "import { createRequire as __mg9CreateRequire } from 'node:module';",
      'const require = __mg9CreateRequire(import.meta.url);',
    ].join('\n'),
  },
  define: {
    'process.env.NODE_ENV': '"production"',
  },
});

const stat = fs.statSync(path.join(outDir, 'server.mjs'));
console.log(
  `[build:server] dist-server/server.mjs 번들 완료 (${(stat.size / 1024).toFixed(1)} KB)`
);
