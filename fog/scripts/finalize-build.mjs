/**
 * 把 Vite 单文件构建产物从临时目录 fog/.build-output/ 移到 fog/index.html（游戏在 GitHub Pages 上的 /fog/ 路径），
 * 然后清理临时目录；仓库不再保留 dist/ 文件夹。
 * 仓库根目录的 index.html 是独立维护的手写导航页，构建不会覆盖它。
 */
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 本脚本位于 fog/scripts/，上一级就是项目目录 fog/。
const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(projectRoot, '.build-output');
const builtFile = join(buildDir, 'index.html');
const targetFile = join(projectRoot, 'index.html');

if (!existsSync(builtFile)) {
  console.error('构建失败：未找到临时构建产物 .build-output/index.html');
  process.exit(1);
}

copyFileSync(builtFile, targetFile);
rmSync(buildDir, { recursive: true, force: true });

console.log('已生成自包含单文件：fog/index.html（已清理临时构建目录，无 dist/）');
