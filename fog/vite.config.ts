import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  // 页面源模板在 src/index.html；开发服务器直接以 src 为根。
  root: 'src',
  base: './',
  publicDir: false,
  // 先把 JS/CSS 内联到临时目录 fog/.build-output/index.html；
  // 在 fog 目录执行 npm run build 后，由 scripts/finalize-build.mjs 将其移动到 fog/index.html 并清理临时目录。
  plugins: [viteSingleFile()],
  build: {
    target: 'es2022',
    outDir: '../.build-output',
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 2000,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
});
