/**
 * changelog.ts — 《雾里棋》版本更新日志（唯一数据源）。
 *
 * 维护约定：
 * - 每次发布新版本时，在 CHANGELOG 最前面追加一条新记录，并同步更新 CURRENT_VERSION；
 * - 版本号按 v1.0 → v1.1 → v1.2 … 递增；历史记录只追加、不删除；
 * - 每条记录按「规则 / 体验 / AI / 美术 / 工程」分类，用简洁的一句话说明改动。
 */

export type ChangeCategory = '规则' | '体验' | 'AI' | '美术' | '工程';

export type ChangelogChange = {
  category: ChangeCategory;
  text: string;
};

export type ChangelogEntry = {
  version: string;
  /** 发布日期或版本标记（如「初版发布」）。 */
  date: string;
  /** 版本别名/阶段标签，例如「当前版本」「初版」。 */
  tag: string;
  title: string;
  summary: string;
  changes: ChangelogChange[];
};

export const CURRENT_VERSION = 'v1.1';
export const RULES_VERSION = 'v1.0';

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: 'v1.1',
    date: '2026-12-20',
    tag: '当前版本',
    title: '雾起 · 更名与全面焕新',
    summary:
      '更名《雾里棋》并重做「雾隐山水」视觉；加入规则手札、版本日志与三档 AI 难度，同时落地查行列与死斗规则更新。',
    changes: [
      {
        category: '规则',
        text: '查行列规则更新：询问目标所在行时，询问者必须同时公开自己所在列；询问目标所在列时，同时公开自己所在行。',
      },
      {
        category: '规则',
        text: '死斗规则更新：死斗中不能进行搜区和查行列，只能使用「了」「走 2 步」「普通攻击」。',
      },
      {
        category: '体验',
        text: '单人模式移除人类隐私交接屏：轮到人类时直接进入选位/回合页，AI 连续行动结束后显示「AI 已全部行动完毕」提示条。',
      },
      {
        category: '体验',
        text: '主界面「雾里棋」大字右上方新增「?」规则手札：流程速览、雾中信息、5 种普通操作、15 种技能、领域与 2×2 死斗、伤害/无敌/补刀与雾中诀窍。',
      },
      {
        category: '体验',
        text: '移除主界面下方的技能图鉴长列表；顶栏新增版本更新日志入口（当前版本 v1.1）。',
      },
      {
        category: 'AI',
        text: '新增 简单 / 普通 / 困难 三档 AI 难度，可在设置页为所有 AI 座位统一选择，默认普通。',
      },
      {
        category: 'AI',
        text: '新增公开暴露度 selfExposure：仅由公开事件重放得到「其他人眼中的自己」，用于评估查行列、重击、尖刺等主动公开位置的代价。',
      },
      {
        category: 'AI',
        text: '困难 AI 重做：综合击杀期望、按暴露度加权的威胁、下回合可攻击范围、资源成本与连续「了」节奏；改进无敌时机、领域空放规避、补刀取舍与长局收束，避免无限避战。',
      },
      {
        category: 'AI',
        text: 'AI 位置认知完善：公开攻击未命中会排除空格，隐藏移动按规则扩散可能范围；死斗中 AI 不再评估搜区/查行列。',
      },
      {
        category: '美术',
        text: '游戏更名为《雾里棋》，启用「雾隐山水 · 灯下藏子」美术主题：墨青雾色、霜白茶白与暖灯金，配合磨砂雾面玻璃、流动雾带与楷体大标题。',
      },
      {
        category: '美术',
        text: '全新品牌徽记与 favicon；重新设计棋子（雾中石灯）、棋盘格、高亮提示、交接/AI/结算/裁判界面与移动端适配。',
      },
      {
        category: '工程',
        text: '单文件构建产物移至项目根目录 index.html（不再生成 dist/），package 更名为 wuli-chess；测试扩充至 10 个测试文件 / 128 个用例。',
      },
    ],
  },
  {
    version: 'v1.0',
    date: '初版发布',
    tag: '初版',
    title: '夜局 · 初版上线',
    summary:
      '《暗棋棋盘》首个完整版本：在深色夜局中完成全部规则、15 种技能、领域/2×2 死斗与信息对称 AI。',
    changes: [
      {
        category: '规则',
        text: '完整规则实现：2~6 人本地热座、机器裁判、5 种普通操作、全部 15 种技能、领域触发的 2×2 死斗、眩晕与额外/跳过回合、0.5 扣血与无敌交互。',
      },
      {
        category: '规则',
        text: '隐藏信息与公开日志：秘密选位、走 2 步公开出发点、金刀公开日志不显示技能名、搜区/查行列/手电与隐秘规则。',
      },
      {
        category: 'AI',
        text: '信息对称的本地 AI 玩家：只读取公开日志、自己的位置与状态，自动完成选位、回合行动、补刀、额外回合与死斗决策。',
      },
      {
        category: '体验',
        text: '隐私交接屏、全屏 AI 遮罩、秘密选位页、裁判面板、行动面板预览、公开日志与结算页；支持桌面与移动端。',
      },
      {
        category: '美术',
        text: '深色「夜局 + 鎏金」视觉：鎏金/青碧等玩家席位配色、发光棋子、暗夜玻璃面板与响应式布局。',
      },
      {
        category: '工程',
        text: 'TypeScript + Vite + Vitest 工程体系与离线单文件构建；覆盖全部规则、技能交互与 AI 自对弈的自动化测试。',
      },
    ],
  },
];

/** 返回最新一条更新日志（即当前版本）。 */
export function latestChangelog(): ChangelogEntry {
  return CHANGELOG[0];
}
