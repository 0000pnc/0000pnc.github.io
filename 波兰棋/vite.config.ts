import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  // 页面模板位于 src/index.html；开发服务器以 src 为根。
  root: 'src',
  // 全部使用相对路径，仓库部署在 /仓库名/ 子路径或直接双击 index.html 都能运行。
  base: './',
  publicDir: false,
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
    port: 5178,
  },
  preview: {
    host: '127.0.0.1',
    port: 4178,
  },
});
