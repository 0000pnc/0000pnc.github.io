# 波兰棋 · Polish Chess

> 九色阵营，一盘棋。**波兰球 / Countryballs 主题** · 白色卡通界面 · React · TypeScript · Vite · 独立规则引擎 · GitHub Pages 可部署的本地双人网页棋类游戏。

当前版本 **v0.2**：完成工程骨架、完整蓝方规则引擎、全部蓝方 12 种棋子（含合成棋大英帝国、变身棋德意志第三帝国）、黄方测试镜像阵营、本地双人对弈界面、规则手册、自动化测试与合集入口。

界面与棋子采用**波兰球 / Countryballs 美术**：暖白色背景配云朵、彩色圆点与围观对局的波兰球插画。棋子的眼睛改为更接近常见波兰球的“正常”画法（白色椭圆眼眶 + 居中黑色瞳孔，不做夸张斜视和高光），同时完整保留各国专属元素：美国王冠、英国礼帽、法国贝雷帽、西班牙小红花、意大利罗勒叶、爱尔兰三叶草、奥地利阿尔卑斯帽、德国军帽、匈牙利小胡子、大英帝国王冠与单片眼镜；德意志第三帝国使用钢铁灰球体、黑白红饰带与无徽记钢盔，不包含任何纳粹符号。**黄方席位的棋子在对局中倒着摆放**，以示对手；操作台为便于阅读仍正向显示选中的棋子。页面气泡统一为直白中文：“来下一盘波兰棋！”“该你啦！”“冲呀！”“好棋！”等。

**最新规则与说明调整**：

- **匈牙利**：向前 1 格为推，只能走到空格，不能吃子；向前斜角 1 格只能吃子，落点必须是可吃的敌方棋子，不能走到空格。正前方被敌人占据且斜前方为空时，匈牙利无法行动。引擎用 `allowCapture: false` 与 `captureOnly: true` 区分这两种限制。
- **德意志第三帝国同样忽略己方奥地利**：奥地利不再挡住第三帝国；第三帝国可以穿过友方奥地利，也可以停在奥地利格与它重叠，两者不能互相吃；敌方奥地利仍照常阻挡并可在落点被吃。引擎中“忽略奥地利”的阻挡豁免与可重叠定义对同时适用于 `germany` 与 `third_reich`。
- **概括后的棋子说明**：`PieceDefinition.details` 从 49 条长说明精简为 30 条短要点（每枚 2–4 条），只保留走法、吃子、合成 / 变身条件与关键限制；完整的边界情况集中在“特殊规则与裁定”与 `RULES.md`。
- **规则手册重写**：游戏内手册分为「快速上手」「棋子图鉴」「特殊规则与裁定」三页：快速上手用步骤卡片、关键词表、结算流程图和胜负清单；“特殊规则”统一按“结论 → 要点 → 例子”排版，不再是大段密集文字。`RULES.md` 也按相同结构重写。

## 立即游玩

- **推荐**：在仓库根目录打开 `index.html`（桌游合集），点击「波兰棋」卡片进入 `波兰棋/index.html`。
- 也可以直接打开 **`波兰棋/index.html`**：这是构建后的单文件自包含页面（JS / CSS / 图标全部内联），离线可玩，无需 Node.js 或常驻服务器。
- 在游戏页可随时打开「规则手册」，查看规则速览、蓝方 12 种棋子与第 13 章常理化裁定。
- 当前版本为**本地双人轮流操作**，同一设备上双方轮流走子；先手在开局时随机决定。

## 当前状态

| 模块 | 状态 |
| --- | --- |
| 工程骨架（Vite + React + TS） | 已完成 |
| 坐标、棋子定义与实例、统一棋盘状态 | 已完成 |
| 推 / 跳 / 技能型走法、前序格阻挡、到与吃 | 已完成 |
| 占位、特殊重叠、整格一致判定 | 已完成 |
| 法国主动技能（英国传送 / 大英帝国传送）、威胁切换走法 | 已完成 |
| 意大利同线扩展、德国与德意志第三帝国忽略奥地利 | 已完成 |
| 德国 → 德意志第三帝国变身与历史追踪 | 已完成 |
| 英国 + 爱尔兰 → 大英帝国自动合成 | 已完成 |
| 第三帝国同线直接消灭与连锁结算 | 已完成 |
| 回合切换、随机先手、认输、无合法操作判和 | 已完成 |
| 蓝方 12 种棋子与初始布局 | 已完成 |
| 黄方正式规则 | **尚未录入**；当前为“黄方测试镜像阵营”（见下） |
| 其余七个阵营 | 设置页保留入口，规则待补 |
| 对局界面、操作选择、对局记录、规则手册 | 已完成（白色波兰球卡通主题） |
| 波兰球棋子美术、国家元素、黄方倒置棋子、吉祥物与卡通背景 | 已完成（内联 SVG / CSS，无外部图片依赖） |
| 可读版规则手册（快速上手 / 棋子图鉴 / 特殊规则） | 已完成 |
| 自动化测试 | 7 个文件，69 项断言全部通过 |
| GitHub Pages 部署配置 | 已配置（单文件产物 + Actions 工作流） |
| 联网 / 房间 / 断线重连 | 仅定义接口（`src/network/interface.ts`），尚未实现 |

### 关于“黄方测试阵营”

规则书只给出蓝方的完整棋子规则与布局，另一方的正式棋子、布局尚待补充。为了让双方可以实际对弈并验证引擎的所有机制，本版本提供**黄方测试阵营**：

- 使用与蓝方相同的 12 种棋子蓝图，但生成**独立的定义 ID**（`yellow:*`），不是把蓝方定义直接复制使用；
- 位于棋盘上侧，初始布局按蓝方布局上下镜像，走法按上侧座位朝向旋转（前 = 行号减少）；
- 设置页、玩家条、规则手册与记录中均明确标注“测试镜像”；
- 正式黄方规则到位后，只需替换 `src/game/pieces/yellow.ts` 与 `src/game/pieces/factions.ts` 中黄色阵营的配置，无需改动引擎、棋盘组件或界面。

测试模式下允许双方选择相同阵营：黄方席位仍位于上侧，使用镜像布局与旋转朝向，棋子底色表示阵营，外圈光环区分蓝 / 黄席位；不能把两方棋子放在同两行。

## 运行与构建

环境：Node.js `22.12+`、`24` 或 `26+`，npm。

```bash
cd 波兰棋
npm install        # 首次安装依赖
npm run dev        # 开发服务器：http://127.0.0.1:5178
npm test           # Vitest：7 个测试文件，69 项断言
npm run typecheck  # TypeScript 严格类型检查（含测试）
npm run build      # 类型检查 + Vite 单文件构建 + 生成 波兰棋/index.html
npm run preview    # 预览构建产物
```

> `npm run build` 会重新生成 `波兰棋/index.html`，不会改动仓库根目录的合集导航页 `index.html`，也不会留下 `dist/`。

## 工程结构

```text
波兰棋/
├── index.html                 构建后的单文件游戏（自包含，可离线打开）
├── src/
│   ├── index.html             页面模板
│   ├── main.tsx               React 入口
│   ├── App.tsx                Hash 路由（#/ 设置页、#/game?... 对局页）
│   ├── game/                  ★ 完全独立于界面的规则引擎
│   │   ├── core/
│   │   │   ├── types.ts       全部核心类型（定义、实例、操作、事件、状态）
│   │   │   ├── constants.ts   棋盘尺寸、方向集合、结算安全阀
│   │   │   ├── coordinates.ts 坐标转换、阵营视角旋转、中间格
│   │   │   └── state.ts       初始状态、深拷贝、占位与实例辅助、座位布局
│   │   ├── movement/
│   │   │   ├── generators.ts  走法与主动技能候选选项生成、条件走法
│   │   │   ├── push.ts        推走法前序格与阻挡豁免
│   │   │   ├── jump.ts        跳与射线目标几何
│   │   │   ├── occupancy.ts   整格一致占位、重叠、吃子判定
│   │   │   └── stateBridge.ts 只读棋盘访问桥
│   │   ├── engine/
│   │   │   ├── engine.ts      公共入口：applyAction / applyOption / resignGame
│   │   │   ├── actions.ts     合法操作入口、校验、分组
│   │   │   ├── threat.ts      法国受威胁标志位不动点
│   │   │   ├── events.ts      事件文案与操作摘要
│   │   │   ├── resolution.ts  基础操作、自动机制、被动队列、终局、回合切换
│   │   │   └── victory.ts     王棋与同时死亡判定
│   │   ├── pieces/
│   │   │   ├── blue.ts        蓝方棋子蓝图与工厂、被动/技能稳定 ID
│   │   │   ├── yellow.ts      黄方测试镜像定义（正式规则待替换）
│   │   │   ├── definitions.ts 定义注册表、重叠对、合成/变身查询
│   │   │   └── factions.ts    九阵营配置、初始布局、颜色与状态
│   │   ├── mechanics/
│   │   │   ├── fusion.ts      英国 + 爱尔兰自动合成
│   │   │   ├── transformation.ts 德国变身与历史条件
│   │   │   └── passiveSkills.ts 重叠历史记录、第三帝国同线直接消灭
│   │   ├── setup/
│   │   │   └── initialBoard.ts 开局配置辅助
│   │   └── uiData.ts          规则手册与页面的裁定说明数据
│   ├── components/
│   │   ├── Board/Board.tsx
│   │   ├── Piece/Countryball.tsx    ★ 波兰球 SVG 插画（国旗、眼睛、国家元素 / 配饰与标签）
│   │   ├── Piece/PieceToken.tsx     棋子底座光环与座位归属
│   │   ├── Background/CountryballBackdrop.tsx 白色卡通背景与吉祥物气泡
│   │   ├── GamePanel/PlayerBar.tsx
│   │   ├── ActionPanel/ActionPanel.tsx、ActionChooser.tsx
│   │   ├── HistoryPanel/HistoryPanel.tsx
│   │   ├── RulesModal/RulesModal.tsx
│   │   └── Modal/Modal.tsx
│   ├── pages/HomePage.tsx、GamePage.tsx
│   ├── styles/               base / countryball / home / game / board / panels / modal
│   └── network/interface.ts  联网扩展预留接口
├── tests/                    coordinates / movement / occupancy / skills /
│                             transformation / thirdReich / victory + helpers
├── scripts/finalize-build.mjs
├── vite.config.ts            root=src、base='./'、单文件内联
├── vitest.config.ts
├── RULES.md                 引擎对齐版规则书与全部裁定
└── package.json
```

**分层原则**：`game/` 不导入任何 React / DOM 模块，可以单独测试；`components/` 只负责显示与交互；界面只提交标准 `GameAction`，合法性校验、吃子、事件、被动连锁与胜负全部由引擎裁决。

## 结算流程

```text
玩家提交操作
  → validateAction（回合 / 归属 / 走法或技能 / 前序格阻挡 / 目标占位 / 吃子限制）
  → 执行基础操作（PieceMoved、PieceCaptured、PieceDied[吃子]）
  → 记录重叠历史
  → 自动合成（FusionOccurred）与德国变身（TransformationOccurred）
  → 再次记录重叠历史（直至稳定）
  → 事件驱动被动：对方第三帝国检查本次移动的最终棋子
      → PassiveTriggered、PieceDied[passive_direct]（不产生 PieceCaptured）
  → evaluateVictory（统一判定）
  → 未结束则切换回合；下一方无合法操作判和
  → 写入对局记录（含完整事件）
```

第 13 章的具体裁定（重叠、德国变身、被动连锁与循环、王棋同时死亡、技能占位等）详见 [`RULES.md`](./RULES.md)，游戏内“规则手册 → 第 13 章裁定”展示了同一组结论。所有裁定都有对应自动化测试。

## GitHub Pages 部署

产物是单个 `波兰棋/index.html`，使用相对路径，不依赖根路径、History 路由或常驻服务器；路由使用 Hash，刷新不会 404。

### 方式 A：从分支直接发布（最简单）

1. 将整个仓库推送到 GitHub。
2. 仓库 **Settings → Pages → Build and deployment**：Source 选择 **Deploy from a branch**，Branch 选择 `main`，目录选择 `/(root)`。
3. 等待发布完成：`https://<用户名>.github.io/<仓库名>/` 显示桌游合集；点击「波兰棋」进入 `.../波兰棋/`。
4. 以后修改源码后，在 `波兰棋/` 执行 `npm run build`，提交并推送生成的 `波兰棋/index.html` 即可。

站内全部链接均为相对路径：根目录 `index.html` → `./波兰棋/index.html`；游戏页返回合集 → `../index.html`（`<用户名>.github.io` 个人主页仓库与任意项目仓库子路径都适用）。

### 方式 B：GitHub Actions 自动构建部署

仓库根目录已提供 `.github/workflows/deploy.yml`：

- 在 `波兰棋/` 执行 `npm ci`、`npm test`、`npm run build`；
- 只收集静态站点文件（根 `index.html`、`.nojekyll`、`fog/index.html`、`波兰棋/index.html`）到 `_site` 并上传 Pages 产物；
- 推送到 `main` 或在 Actions 页手动触发即可。

使用 Actions 时，在仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。两种方式任选其一，不要同时启用互相覆盖。

## 验证记录（本机）

- `npm test`：7 个测试文件、69 项断言全部通过；
- `npm run typecheck` / `tsc --noEmit`：无类型错误；
- `vite build` + `scripts/finalize-build.mjs`：生成 `波兰棋/index.html`（约 391 kB，gzip 约 112 kB，单文件无外部资源）；
- 浏览器实际验证：合集页入口与波兰球卡片（中文气泡“来下一盘波兰棋！”）、设置页九阵营选择、带国家元素的波兰球棋子、倒置的黄方棋子与正向的操作台选中棋子、匈牙利“向前 1 格（不能吃子）”标签与 3 条精简说明、重写后的规则手册三页签；桌面、平板与移动布局均已检查，控制台无错误、无横向溢出。多操作方式选择器、认输、再来一局等交互沿用此前验证，规则引擎继续通过全部 69 项自动化测试。

## 已知边界

- 没有 AI 对手、联网同步、存档读档、悔棋与观战；这些属于后续阶段。
- 黄方是测试镜像，不代表正式黄方规则；其余七个阵营仅展示，不能开局。
- 结算安全阀只用于发现引擎缺陷：触发时报告“引擎异常”，不会擅自按游戏规则判罚或改规则。当前规则集必然终止，不会触发。
- 波兰球棋子与背景全部由内联 SVG / CSS 绘制，未使用外部图片素材。`components/Piece/Countryball.tsx` 按国家定义国旗球体、国家元素与配饰；眼睛样式集中在 `Eyes()` 中，便于以后单独调整而不会误删国家元素。未来新增阵营时只需在此扩展对应国家的球体画法并复用 `PieceToken`，不影响规则引擎。德意志第三帝国棋子刻意避开任何纳粹符号，使用无徽记钢盔与钢铁灰球体。
