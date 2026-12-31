# 江南桌游制造局 · 桌游作品合集

静态多游戏站点，可直接发布到 GitHub Pages。每个游戏是独立目录、独立构建、独立依赖，互不共享源码；仓库根目录的 `index.html` 是手写导航页。

## 站点结构

```text
默认项目/
├── index.html                 桌游合集导航页（手写，不被任何构建覆盖）
├── .nojekyll                  告诉 GitHub Pages 不使用 Jekyll
├── README.md                  本文件
├── fog/                       雾里棋（独立项目，构建产物为 fog/index.html）
├── 波兰棋/                     波兰棋（独立 React + TypeScript + Vite 项目）
│   ├── index.html             单文件自包含构建产物
│   ├── src/ tests/ scripts/   源码、测试、构建脚本
│   ├── RULES.md               规则书与第 13 章实现裁定
│   └── README.md              开发、架构与部署说明
└── .github/workflows/deploy.yml  GitHub Actions 自动测试并发布 Pages
```

## 当前游戏

| 游戏 | 入口 | 类型 | 状态 |
| --- | --- | --- | --- |
| 雾里棋 | `./fog/index.html` | 2–8 人隐藏信息桌游，含教程 / 回放 / 机器裁判 | 已上线 |
| 波兰棋 | `./波兰棋/index.html` | 波兰球主题白色卡通界面，九阵营规则引擎，本地双人对弈，特殊棋子与技能 | v0.2：蓝方完整、黄方测试镜像；其余七阵营规则待补 |

## 添加新游戏

1. 在仓库根目录新建独立文件夹（例如 `snake/`），把该项目的 `package.json`、源码、构建脚本与产物 `index.html` 全部放在其中。
2. 在根目录 `index.html` 的 `.game-grid` 中复制一张 `<a class="game-card">` 卡片，把 `href` 改为 `./snake/index.html` 并更新标题、介绍与标签；同时更新“全部游戏”旁的数量。
3. 不需要修改其他游戏的任何文件；所有游戏链接使用相对路径，因此无论部署在个人主页根路径还是项目子路径 `/仓库名/` 都能正常工作。
4. 如新增游戏包含需要构建的源码，记得把其构建步骤加入 `.github/workflows/deploy.yml`，并把产物复制到 `_site/` 的对应目录。

## 部署到 GitHub Pages

### 方式 A：分支直接发布

1. 推送仓库到 GitHub。
2. **Settings → Pages → Build and deployment**：Source 选 **Deploy from a branch**，Branch 选 `main`，目录选 `/(root)`。
3. 打开 `https://<用户名>.github.io/<仓库名>/` 即可看到合集页；点击卡片进入各游戏。
4. 以后修改某个游戏：进入该游戏目录重新构建，提交并推送变更后的产物 `index.html` 即可。

### 方式 B：GitHub Actions（推荐，自动测试）

`.github/workflows/deploy.yml` 会在推送到 `main` 或手动触发时：

1. 在 `波兰棋/` 中执行 `npm ci`、`npm test`、`npm run build`；
2. 把 `index.html`、`.nojekyll`、`fog/index.html`、`波兰棋/index.html` 收集到 `_site/`（不包含 `node_modules` 与源码）；
3. 上传并部署到 GitHub Pages。

启用方法：**Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。两种方式任选其一，不要同时启用。

## 验证说明

- 站点根目录导航页已包含「雾里棋」与「波兰棋」两张卡片，数量为 2 款。
- 波兰棋的测试、构建与浏览器验证记录见 [`波兰棋/README.md`](./波兰棋/README.md)。
