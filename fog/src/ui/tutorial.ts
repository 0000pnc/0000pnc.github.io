/**
 * tutorial.ts — 三种模式的新手互动教程（数据、流程与渲染）。
 *
 * 入口替换主界面原「雾中藏子」图案美术；每课先自动演示一遍正确点击顺序，
 * 再让玩家亲手完成同样的操作。教程覆盖各模式普通操作、全部技能、死亡结算与多人模式。
 */

import type { Coord, Direction, SkillId } from '../engine/state';
import { SKILLS } from '../engine/skillRules';
import { renderBattleFxLayer } from './board';
import { escapeHtml } from './dom';
import { icon, SKILL_ICONS, type IconName } from './icons';
import { colorVars, stackGridStyle, tokenMarkup } from './theme';
import type { BattleFx, BattleFxBeam, BattleFxTag, GameMode } from './types';

export type TutorialControlKind = 'op' | 'skill' | 'option' | 'target' | 'ghost';

export type TutorialControlDef = {
  id: string;
  label: string;
  icon?: IconName;
  kind?: TutorialControlKind;
  sub?: string;
  disabled?: boolean;
};

export type TutorialStep = {
  control?: string;
  cell?: string;
};

export type TutorialMarkKind =
  | 'attack'
  | 'curse'
  | 'preview'
  | 'search'
  | 'line'
  | 'safe'
  | 'danger'
  | 'removed'
  | 'domain'
  | 'move'
  | 'effect';

export type TutorialCellMark = {
  coord: string;
  kind: TutorialMarkKind;
  label?: string;
};

export type TutorialToken = {
  short: string;
  name: string;
  seat: number;
  coord: string;
  self?: boolean;
  fallen?: boolean;
  possible?: boolean;
  note?: string;
};

export type TutorialStaffCell = {
  coord: string;
  owners: number[];
};

export type TutorialResult = {
  title: string;
  text: string;
  tokens?: TutorialToken[];
  marks?: TutorialCellMark[];
  staffCells?: TutorialStaffCell[];
  boardSize?: number;
  log?: string[];
};

export type TutorialLesson = {
  id: string;
  chapter: string;
  badge: string;
  title: string;
  intro: string;
  rule: string;
  boardSize?: number;
  tokens: TutorialToken[];
  marks?: TutorialCellMark[];
  staffCells?: TutorialStaffCell[];
  controls: TutorialControlDef[];
  steps: TutorialStep[];
  result: TutorialResult;
};

export type TutorialDef = {
  mode: GameMode;
  label: string;
  title: string;
  intro: string;
  lessons: TutorialLesson[];
};

export type TutorialPhase = 'demo' | 'practice' | 'done' | 'finished';

export type TutorialState = {
  mode: GameMode;
  lessonIndex: number;
  phase: TutorialPhase;
  demoStepIndex: number;
  stepIndex: number;
  picks: string[];
  completed: string[];
  feedback: { tone: 'ok' | 'error'; text: string } | null;
};

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const OP_META = {
  le: { label: '了', icon: 'le', sub: '上下左右走 1 格 · 位置不公开' },
  walkTwo: { label: '走 2 步', icon: 'walkTwo', sub: '公开出发位置 · 不公开落点' },
  searchArea: { label: '搜区', icon: 'searchArea', sub: '询问对手所在分区' },
  inspectLine: { label: '查行列', icon: 'inspectLine', sub: '询问对手所在行 / 列' },
  normalAttack: { label: '普通攻击', icon: 'normalAttack', sub: '自己或上下左右相邻 1 格' },
  shout: { label: '呐喊', icon: 'shout', sub: '公开真实坐标 · 攒胜利点数' },
} as const;

type OpId = keyof typeof OP_META;

function op(id: OpId, overrides: Partial<TutorialControlDef> = {}): TutorialControlDef {
  const meta = OP_META[id];
  return { id, label: meta.label, icon: meta.icon as IconName, kind: 'op', sub: meta.sub, ...overrides };
}

function skill(id: SkillId, sub?: string): TutorialControlDef {
  return {
    id,
    label: SKILLS[id].name,
    icon: SKILL_ICONS[id],
    kind: 'skill',
    sub: sub ?? SKILLS[id].tagline,
  };
}

function btn(
  id: string,
  label: string,
  options: Partial<TutorialControlDef> = {},
): TutorialControlDef {
  return { id, label, kind: 'option', ...options };
}

function you(coord: string, note?: string, extra: Partial<TutorialToken> = {}): TutorialToken {
  return { short: '你', name: '玩家（你）', seat: 0, coord, self: true, note, ...extra };
}

function opp(
  short: string,
  seat: number,
  coord: string,
  note?: string,
  extra: Partial<TutorialToken> = {},
): TutorialToken {
  return { short, name: `对手${short}`, seat, coord, note, ...extra };
}

const oppA = (coord: string, note?: string, extra: Partial<TutorialToken> = {}): TutorialToken =>
  opp('甲', 1, coord, note, extra);
const oppB = (coord: string, note?: string, extra: Partial<TutorialToken> = {}): TutorialToken =>
  opp('乙', 2, coord, note, extra);

function fallen(token: TutorialToken, note = '已淘汰'): TutorialToken {
  return { ...token, fallen: true, note };
}

function possible(coord: string, note = '可能位置'): TutorialToken {
  return { short: '?', name: '可能位置', seat: 0, coord, possible: true, note };
}

function parseKey(key: string): { row: number; col: number } {
  return { row: Number(key[0]), col: key.charCodeAt(1) - 97 };
}

function keyOf(row: number, col: number): string {
  return `${row}${String.fromCharCode(97 + col)}`;
}

function rowMarks(row: number, size = 6, kind: TutorialMarkKind = 'line'): TutorialCellMark[] {
  return Array.from({ length: size }, (_, col) => ({ coord: keyOf(row, col), kind }));
}

function colMarks(col: number, size = 6, kind: TutorialMarkKind = 'line'): TutorialCellMark[] {
  return Array.from({ length: size }, (_, row) => ({ coord: keyOf(row + 1, col), kind }));
}

function ringMarks(center: string, size = 6, kind: TutorialMarkKind = 'attack'): TutorialCellMark[] {
  const { row, col } = parseKey(center);
  const out: TutorialCellMark[] = [];
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      if (dr === 0 && dc === 0) continue;
      const r = row + dr;
      const c = col + dc;
      if (r < 1 || r > size || c < 0 || c >= size) continue;
      out.push({ coord: keyOf(r, c), kind });
    }
  }
  return out;
}

function crossMarks(center: string, size = 6, kind: TutorialMarkKind = 'attack'): TutorialCellMark[] {
  const { row, col } = parseKey(center);
  const out: TutorialCellMark[] = [];
  for (const [dr, dc] of [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const) {
    for (const dist of [1, 2]) {
      const r = row + dr * dist;
      const c = col + dc * dist;
      if (r < 1 || r > size || c < 0 || c >= size) continue;
      out.push({ coord: keyOf(r, c), kind });
    }
  }
  return out;
}

function quadrantMarks(q: 'tl' | 'tr' | 'bl' | 'br', size = 6): TutorialCellMark[] {
  const half = size / 2;
  const out: TutorialCellMark[] = [];
  for (let row = 1; row <= size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const top = row <= half;
      const left = col < half;
      if ((q === 'tl' && top && left) || (q === 'tr' && top && !left) || (q === 'bl' && !top && left) || (q === 'br' && !top && !left)) {
        out.push({ coord: keyOf(row, col), kind: 'search' });
      }
    }
  }
  return out;
}

function mergeMarks(...groups: Array<TutorialCellMark[] | undefined>): TutorialCellMark[] {
  const map = new Map<string, TutorialCellMark>();
  for (const group of groups) {
    for (const mark of group ?? []) map.set(`${mark.coord}:${mark.kind}`, mark);
  }
  return [...map.values()];
}

// ---------------------------------------------------------------------------
// 经典模式教程（2~6 人热座）
// ---------------------------------------------------------------------------

const CLASSIC_LESSONS: TutorialLesson[] = [
  {
    id: 'classic-multi',
    chapter: '入门与多人模式',
    badge: '多人模式',
    title: '多人热座、秘密选位与隐私交接',
    intro: '2~6 人共用一台设备：每位玩家依次在隐私交接屏后秘密选位，再按同一顺序行动。',
    rule: '多人模式中，轮到某位玩家选位或行动前会先出现隐私交接屏，由本人点击确认后查看自己的秘密信息；也可以把部分座位设为 AI 对手。选位顺序就是行动顺序。',
    tokens: [],
    controls: [
      btn('handoff', '确认交接：我准备好了', { icon: 'lock' }),
      btn('confirmPick', '确认选位', { icon: 'check' }),
      btn('handoffNext', '交给下一位玩家', { icon: 'users' }),
    ],
    steps: [{ control: 'handoff' }, { cell: '2b' }, { control: 'confirmPick' }, { control: 'handoffNext' }],
    result: {
      title: '多人模式开局完成',
      text: '你已秘密选择 2b。对手甲与对手乙将依次在交接屏后选位；对局按选位顺序轮流行动。轮到谁，谁在交接屏后查看自己的秘密信息并操作。',
      tokens: [you('2b'), oppA('4e'), oppB('1d')],
      marks: [{ coord: '2b', kind: 'safe', label: '你的秘密位置' }],
      log: ['选位完成：行动顺序为 你 → 对手甲 → 对手乙。', '对局开始，由你先行动。'],
    },
  },
  {
    id: 'classic-le',
    chapter: '普通操作',
    badge: '普通操作',
    title: '了：悄悄走 1 格',
    intro: '「了」是最常用的隐藏移动：上下左右走 1 格，不公开自己的位置。',
    rule: '「了」只能走到上下左右相邻且未被缩圈移除的格子；通常最多连续 2 个自己的回合使用，缩到 2×2 后与死斗中不能连续两次使用。',
    tokens: [you('2b'), oppA('4e')],
    controls: [op('le')],
    steps: [{ control: 'le' }, { cell: '2c' }],
    result: {
      title: '「了」执行成功',
      text: '你从 2b 悄悄走到 2c。公开日志只记录你执行了「了」，不会公开你的落点。',
      tokens: [you('2c'), oppA('4e')],
      marks: [{ coord: '2c', kind: 'move' }],
      log: ['你 执行了普通操作「了」，位置未公开。'],
    },
  },
  {
    id: 'classic-walkTwo',
    chapter: '普通操作',
    badge: '普通操作',
    title: '走 2 步：公开出发位置，藏住落点',
    intro: '「走 2 步」恰好移动两格，可以拐弯，但不能回到出发格。',
    rule: '「走 2 步」会公开出发位置，但不公开落点；可以穿过或与其他玩家重叠，路径上不能有已被缩掉的格子。使用后会清空连续「了」计数。',
    tokens: [you('2b'), oppA('4e')],
    controls: [op('walkTwo')],
    steps: [{ control: 'walkTwo' }, { cell: '2d' }],
    result: {
      title: '「走 2 步」执行成功',
      text: '你从 2b 走到 2d。所有人只听到出发位置是 2b，不知道你停在了 2d。',
      tokens: [you('2d'), oppA('4e')],
      marks: mergeMarks(rowMarks(2, 6, 'effect'), [{ coord: '2d', kind: 'move' }]),
      log: ['你 执行了普通操作「走 2 步」，出发位置为 2b。'],
    },
  },
  {
    id: 'classic-normalAttack',
    chapter: '普通操作',
    badge: '普通操作',
    title: '普通攻击：打自己或相邻 1 格',
    intro: '普通攻击可以攻击自己所在格或上下左右相邻格；攻击自己所在空格会自伤。',
    rule: '普通攻击命中格内所有其他存活玩家；被攻击的格子会公开显示红色「×」。普通攻击未命中且拥有「补刀」时可以立即再攻击一次。',
    tokens: [you('2b'), oppA('2c')],
    controls: [op('normalAttack')],
    steps: [{ control: 'normalAttack' }, { cell: '2c' }],
    result: {
      title: '对手甲被淘汰',
      text: '你攻击相邻的 2c，对手甲被淘汰并在 2c 公开显示阵亡棋子（只显示一轮）。',
      tokens: [you('2b'), fallen(oppA('2c'))],
      marks: [{ coord: '2c', kind: 'attack' }],
      log: ['你 普通攻击 2c：对手甲被淘汰。'],
    },
  },
  {
    id: 'classic-searchArea',
    chapter: '普通操作',
    badge: '普通操作',
    title: '搜区：缩小对手所在范围',
    intro: '棋盘按十字分为四个 3×3 分区；搜区会让目标报告自己所在的 quadrant（分区）。',
    rule: '搜区只能指定非隐秘的存活对手，对方必须如实报告自己所在的四分之一分区；每名玩家每局最多搜区 5 次。',
    tokens: [you('2b'), oppA('4e')],
    controls: [op('searchArea'), btn('target-oppA', '指定目标：对手甲', { icon: 'users', kind: 'target' })],
    steps: [{ control: 'searchArea' }, { control: 'target-oppA' }],
    result: {
      title: '对手甲报告：右下分区',
      text: '对手甲的可能位置从整张棋盘缩小到右下分区（第 4~6 行、d~f 列）。',
      tokens: [you('2b'), oppA('4e')],
      marks: quadrantMarks('br'),
      log: ['你 对 对手甲 执行「搜区」：对手甲报告位于右下分区（剩余 5/5 次）。'],
    },
  },
  {
    id: 'classic-inspectLine',
    chapter: '普通操作',
    badge: '普通操作',
    title: '查行列：问一行，也公开自己的一列',
    intro: '选择目标与「问所在行 / 问所在列」，目标会报告自己的行或列；同时你也会公开自己相反方向的信息。',
    rule: '问行时，公开日志会同时公开你所在的列；问列时，会同时公开你所在的行。把两次查行列的信息拼起来，常能锁定对手坐标。',
    tokens: [you('2b'), oppA('4e')],
    controls: [
      op('inspectLine'),
      btn('target-oppA', '指定目标：对手甲', { icon: 'users', kind: 'target' }),
      btn('askRow', '问：所在行', { icon: 'inspectLine' }),
      btn('askCol', '问：所在列', { icon: 'inspectLine' }),
    ],
    steps: [{ control: 'inspectLine' }, { control: 'target-oppA' }, { control: 'askRow' }],
    result: {
      title: '对手甲在第 4 行；你公开了第 b 列',
      text: '对手甲报告在第 4 行（整行高亮）。因为问的是行，你也同时公开了自己位于第 b 列。',
      tokens: [you('2b'), oppA('4e')],
      marks: mergeMarks(rowMarks(4), colMarks(1, 6, 'search')),
      log: ['你 询问 对手甲 所在行：对手甲报告第 4 行；同时公开你位于第 b 列。'],
    },
  },
  {
    id: 'classic-shout',
    chapter: '普通操作',
    badge: '普通操作',
    title: '呐喊：公开位置，换取胜利点数',
    intro: '先完成 1 次普通攻击，之后即可「呐喊」：公开自己的真实坐标并累计胜利点数。',
    rule: '连续使用「呐喊」从第 2 次起每次获得 1 个胜利点数；达到 3 点（拥有「眩晕」的玩家需要 4 点）立即获胜。使用其他行动不会清空已获得的胜利点数。',
    tokens: [you('2b'), oppA('4e')],
    controls: [op('shout', { sub: '已满足 1 次普通攻击前置' })],
    steps: [{ control: 'shout' }],
    result: {
      title: '呐喊成功：胜利点数 1/3',
      text: '你公开了自己位于 2b，并获得 1 个胜利点数。再连续呐喊两次即可凑满 3 点直接获胜。',
      tokens: [you('2b', '已公开 · 1/3 胜点'), oppA('4e')],
      marks: [{ coord: '2b', kind: 'line' }],
      log: ['你 执行「呐喊」，公开自己的位置 2b，获得 1 个胜利点数（1/3）。'],
    },
  },
  {
    id: 'classic-flashlight',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '手电：照出一整行或一整列',
    intro: '选择一个行或列，该线上所有存活玩家都必须公开自己的真实坐标。',
    rule: '手电无使用次数限制，且会公开包括你自己在内的位置；被隐秘保护的玩家不能成为搜区/查行列目标，但手电仍然可以照出他。',
    tokens: [you('2b'), oppA('4d')],
    controls: [skill('flashlight'), btn('row-4', '选择第 4 行'), btn('col-d', '选择 d 列')],
    steps: [{ control: 'flashlight' }, { control: 'row-4' }],
    result: {
      title: '第 4 行被照亮',
      text: '手电照出对手甲位于 4d；你如实报告自己不在第 4 行。',
      tokens: [you('2b'), oppA('4d', '已公开')],
      marks: rowMarks(4),
      log: ['你 使用手电照射第 4 行：对手甲位于 4d，你不在该行。'],
    },
  },
  {
    id: 'classic-heavyStrike',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '重击：攻击周围一圈 8 格',
    intro: '重击攻击自己周围 8 格（不含自己所在格），但必须公开自己的位置。',
    rule: '重击每局 1 次；行动前公开你的位置，随后公开被攻击的周围 8 格与结果。',
    tokens: [you('2b'), oppA('3c')],
    controls: [skill('heavyStrike'), btn('confirm', '确认发动（公开位置 2b）', { icon: 'check' })],
    steps: [{ control: 'heavyStrike' }, { control: 'confirm' }],
    result: {
      title: '重击命中对手甲',
      text: '你公开自己位于 2b，周围 8 格全部受到攻击，位于 3c 的对手甲被淘汰。',
      tokens: [you('2b', '位置已公开'), fallen(oppA('3c'))],
      marks: ringMarks('2b'),
      log: ['你 使用重击（公开位置 2b），攻击周围 8 格：对手甲被淘汰。'],
    },
  },
  {
    id: 'classic-goldenBlade',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '金刀：攻击斜对角相邻 1 格',
    intro: '金刀只能攻击斜对角相邻的一格，共 6 次；公开日志只显示目标格与结果。',
    rule: '金刀不公开你的位置，也不会公开你的出手方向；适合在斜角位置威胁对手。',
    tokens: [you('2b'), oppA('3c')],
    controls: [skill('goldenBlade')],
    steps: [{ control: 'goldenBlade' }, { cell: '3c' }],
    result: {
      title: '金刀命中 3c',
      text: '斜对角的 3c 被金刀命中，对手甲被淘汰；公开日志只显示「使用金刀攻击目标格 3c」。',
      tokens: [you('2b'), fallen(oppA('3c'))],
      marks: [{ coord: '3c', kind: 'attack' }],
      log: ['你 使用金刀攻击目标格 3c：对手甲被淘汰。'],
    },
  },
  {
    id: 'classic-bow',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '弓箭：攻击棋盘任意一格',
    intro: '弓箭只有 1 次，但可以攻击棋盘上的任意一格；攻击自己所在格时按普通攻击规则结算。',
    rule: '弓箭适合在锁定对手坐标或排除到最后一格时使用；只把至少可能命中对手的格子作为目标。',
    tokens: [you('2b'), oppA('4e')],
    controls: [skill('bow')],
    steps: [{ control: 'bow' }, { cell: '4e' }],
    result: {
      title: '弓箭命中 4e',
      text: '你隔着整张棋盘射中 4e，对手甲被淘汰。',
      tokens: [you('2b'), fallen(oppA('4e'))],
      marks: [{ coord: '4e', kind: 'attack' }],
      log: ['你 使用弓箭攻击 4e：对手甲被淘汰。'],
    },
  },
  {
    id: 'classic-curse',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '诅咒：隔着棋盘扣半血',
    intro: '诅咒可以指定任意一格：格内其他存活玩家各扣 0.5 血；若自己格内没有别人，则自己扣 0.5 血。',
    rule: '诅咒共 4 次，公开目标格与结果；无敌可以挡下诅咒。两次扣半即可淘汰一名玩家。',
    tokens: [you('2b'), oppA('4e')],
    controls: [skill('curse')],
    steps: [{ control: 'curse' }, { cell: '4e' }],
    result: {
      title: '对手甲扣半血',
      text: '对手甲在 4e 被诅咒命中，血量从 1 降到 0.5；再中一次诅咒就会淘汰。',
      tokens: [you('2b'), oppA('4e', '血量 0.5')],
      marks: [{ coord: '4e', kind: 'curse' }],
      log: ['你 使用「诅咒」指定 4e：对手甲扣 0.5 血（剩余 0.5）。'],
    },
  },
  {
    id: 'classic-footStrength',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '足力健：让「了」一次走 2 格',
    intro: '足力健是被动技能：使用「了」时可以切换为走 2 格，但不能连续两个自己的回合都触发。',
    rule: '足力健的 2 格「了」不能回到出发格，仍然计入连续「了」；死斗中失效。',
    tokens: [you('2b'), oppA('4e')],
    controls: [
      op('le'),
      { ...skill('footStrength', '被动 · 选择后让本次「了」走 2 格'), label: '足力健：走 2 格' },
    ],
    steps: [{ control: 'le' }, { control: 'footStrength' }, { cell: '2d' }],
    result: {
      title: '足力健触发：悄悄走 2 格',
      text: '你以「了」从 2b 隐蔽移动到 2d（直线两格）；位置仍然不公开。',
      tokens: [you('2d'), oppA('4e')],
      marks: rowMarks(2, 6, 'effect'),
      log: ['你 触发足力健，以「了」移动 2 格（位置未公开）。'],
    },
  },
  {
    id: 'classic-sprint',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '疾跑：一回合移动至多 6 格',
    intro: '疾跑可以移动至多 6 格，可拐弯、可不走满、可穿过或与其他玩家重叠。',
    rule: '疾跑共 2 次，不公开出发位置与落点，并清空连续「了」计数；死斗中不可用。',
    tokens: [you('2b'), oppA('5e')],
    controls: [skill('sprint')],
    steps: [{ control: 'sprint' }, { cell: '5d' }],
    result: {
      title: '疾跑完成',
      text: '你移动到 5d（与 2b 的曼哈顿距离为 5，不超过 6）；对手只看到你使用了疾跑。',
      tokens: [you('5d'), oppA('5e')],
      marks: [{ coord: '5d', kind: 'move' }],
      log: ['你 使用疾跑移动到 5d（位置未公开）。'],
    },
  },
  {
    id: 'classic-stun',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '眩晕：跳过对手回合并连续行动',
    intro: '眩晕仅双人模式可用：对手接下来的 2 个回合被跳过，你立即获得 2 个额外行动回合。',
    rule: '眩晕共 2 次；再次使用会把额外回合与跳过回合刷新为 2，而不是叠加。拥有眩晕的玩家需要 4 个胜利点数才能靠呐喊获胜。',
    tokens: [you('2b'), oppA('4e')],
    controls: [skill('stun', '2 次 · 仅双人')],
    steps: [{ control: 'stun' }],
    result: {
      title: '眩晕生效',
      text: '对手接下来 2 个回合被跳过，你立刻获得 2 个额外行动回合，形成连续行动。',
      tokens: [you('2b', '额外 2 回合'), oppA('4e', '跳过 2 回合')],
      log: ['你 使用「眩晕」：对手接下来 2 个回合被跳过，你获得 2 个额外行动回合。'],
    },
  },
  {
    id: 'classic-spikes',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '尖刺：十字方向 8 格攻击',
    intro: '尖刺同时攻击上下左右距离 1 和 2 的十字 8 格（不含自己所在格），需公开自己的位置。',
    rule: '尖刺每局 1 次；从自己所在格向四个方向延伸两格，共 8 个目标格，全部公开。',
    tokens: [you('2b'), oppA('2d')],
    controls: [skill('spikes'), btn('confirm', '确认发动（公开位置 2b）', { icon: 'check' })],
    steps: [{ control: 'spikes' }, { control: 'confirm' }],
    result: {
      title: '尖刺命中对手甲',
      text: '你公开位置 2b，尖刺覆盖十字 8 格，位于右侧两格 2d 的对手甲被淘汰。',
      tokens: [you('2b', '位置已公开'), fallen(oppA('2d'))],
      marks: crossMarks('2b'),
      log: ['你 使用尖刺（公开位置 2b），攻击十字 8 格：对手甲被淘汰。'],
    },
  },
  {
    id: 'classic-crush',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '大压：选择一个方向砸下 3 格',
    intro: '大压选择上下左右一个方向，攻击该方向距离 1~3 的三格（不含自己所在格）。',
    rule: '大压共 2 次；公开被攻击的三格与结果，不需要公开自己的位置。',
    tokens: [you('2b'), oppA('4b')],
    controls: [skill('crush'), btn('dir-down', '选择方向：向下', { icon: 'crush' })],
    steps: [{ control: 'crush' }, { control: 'dir-down' }],
    result: {
      title: '大压命中 4b',
      text: '你选择向下的方向，3b、4b、5b 被攻击；位于 4b 的对手甲被淘汰。',
      tokens: [you('2b'), fallen(oppA('4b'))],
      marks: [
        { coord: '3b', kind: 'attack' },
        { coord: '4b', kind: 'attack' },
        { coord: '5b', kind: 'attack' },
      ],
      log: ['你 使用大压（方向向下），攻击 3b、4b、5b：对手甲被淘汰。'],
    },
  },
  {
    id: 'classic-finisher',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '补刀：普攻落空后再打一次',
    intro: '补刀是触发技能：普通攻击没有命中任何其他玩家时，可以立即再普通攻击一次。',
    rule: '补刀不可连锁、不占用额外回合；死斗中失效。先故意打空一格，触发补刀后再攻击真正的目标。',
    tokens: [you('2b'), oppA('2c')],
    controls: [
      op('normalAttack'),
      {
        id: 'finisher',
        label: '发动补刀：再普通攻击一次',
        icon: 'finisher',
        kind: 'skill',
        sub: '4 次 · 触发',
      },
      btn('finisher-pass', '放弃补刀'),
    ],
    steps: [
      { control: 'normalAttack' },
      { cell: '3b' },
      { control: 'finisher' },
      { cell: '2c' },
    ],
    result: {
      title: '补刀命中对手甲',
      text: '第一次普通攻击 3b 落空，触发补刀；第二次普通攻击 2c 命中并淘汰对手甲。',
      tokens: [you('2b'), fallen(oppA('2c'))],
      marks: [
        { coord: '3b', kind: 'preview' },
        { coord: '2c', kind: 'attack' },
      ],
      log: ['你 普通攻击 3b 未命中，触发「补刀」。', '你 补刀普通攻击 2c：对手甲被淘汰。'],
    },
  },
  {
    id: 'classic-invincible',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '无敌：连续 5 个自己的回合免疫伤害',
    intro: '使用当回合立即免疫所有伤害，并连续免疫 5 个自己的回合（含当前回合），第 6 个自己的回合开始前失效。',
    rule: '无敌每局 1 次，可挡普通攻击、技能、诅咒、领域扣半与死斗伤害；不免疫被缩圈淘汰与规则扣血。',
    tokens: [you('2b'), oppA('4e')],
    controls: [skill('invincible')],
    steps: [{ control: 'invincible' }],
    result: {
      title: '无敌生效：剩余 5 回合',
      text: '金色护盾已覆盖你；接下来的 5 个自己的回合内，所有伤害都会被挡下。',
      tokens: [you('2b', '无敌 5 回合'), oppA('4e')],
      marks: [{ coord: '2b', kind: 'safe' }],
      log: ['你 使用「无敌」：接下来 5 个自己的回合免疫所有伤害。'],
    },
  },
  {
    id: 'classic-domain',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '领域：把 3×3 内的玩家拉入死斗',
    intro: '以自己为中心的 3×3 范围内所有存活玩家被拉入 2×2 死斗，自己固定先手。',
    rule: '领域无使用次数限制；若范围内只有自己，则自己扣 0.5 血（无敌可挡）。死斗中所有技能失效，只能使用「了」「走 2 步」或普通攻击，且不能进行搜区、查行列与呐喊。',
    tokens: [you('2b'), oppA('3c')],
    controls: [skill('domain'), btn('duel-pick', '死斗选位：1a（秘密）', { icon: 'lock' })],
    steps: [{ control: 'domain' }, { control: 'duel-pick' }],
    result: {
      boardSize: 2,
      title: '进入 2×2 死斗',
      text: '对手甲在 3×3 范围内，与你一起进入 2×2 死斗。你固定先手并秘密选择 1a；死斗里只能「了」「走 2 步」或普通攻击。',
      tokens: [you('1a'), oppA('2b')],
      marks: [{ coord: '1a', kind: 'safe', label: '你先手' }],
      log: ['你 发动「领域」：对手甲被拉入 2×2 死斗；你固定先手。', '死斗选位完成（不公开）。'],
    },
  },
  {
    id: 'classic-returnSpear',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '回马枪：走 2 步时回刺出发点',
    intro: '回马枪是被动技能：进行普通操作「走 2 步」时，同时攻击出发点格内的其他玩家。',
    rule: '回马枪对足力健的 2 格「了」与疾跑不生效；死斗中失效。和对手同格时，走 2 步离开也能反杀。',
    tokens: [you('2b'), oppA('2b', '与你同格')],
    controls: [op('walkTwo'), { ...skill('returnSpear', '被动 · 走 2 步时自动触发'), disabled: true }],
    steps: [{ control: 'walkTwo' }, { cell: '2d' }],
    result: {
      title: '回马枪淘汰对手甲',
      text: '你从 2b 走 2 步到 2d，同时回马枪攻击出发点 2b，淘汰了同格的对手甲。',
      tokens: [you('2d'), fallen(oppA('2b'))],
      marks: [{ coord: '2b', kind: 'attack' }],
      log: ['你 执行「走 2 步」，出发位置为 2b。', '回马枪攻击出发点 2b：对手甲被淘汰。'],
    },
  },
  {
    id: 'classic-stealth',
    chapter: '技能 · 全部 15 个',
    badge: '技能',
    title: '隐秘：不能被搜区与查行列指定',
    intro: '隐秘是被动技能：对手不能对你使用搜区或查行列，但手电仍然可以照出你的位置。',
    rule: '隐秘不免疫手电、攻击与诅咒；死斗中失效。对隐秘对手，直接改用手电或范围技能锁定。',
    tokens: [you('2b'), oppA('4d', '隐秘')],
    controls: [
      { ...skill('stealth', '被动 · 不能被搜区/查行列指定'), disabled: true },
      op('searchArea', { disabled: true, sub: '对隐秘对手无效（已禁用）' }),
      skill('flashlight'),
      btn('row-4', '选择第 4 行'),
    ],
    steps: [{ control: 'flashlight' }, { control: 'row-4' }],
    result: {
      title: '手电照出隐秘对手',
      text: '搜区与查行列无法指定隐秘的对手甲，但你用手电照射第 4 行，仍能让他公开位置 4d。',
      tokens: [you('2b'), oppA('4d', '被手电照出')],
      marks: rowMarks(4),
      log: ['你 使用手电照射第 4 行：对手甲位于 4d（隐秘不免疫手电）。'],
    },
  },
  {
    id: 'classic-death',
    chapter: '死亡与结算',
    badge: '死亡结算',
    title: '击杀、阵亡公开、雾散与结算',
    intro: '淘汰最后一名对手后对局结束：先公开阵亡位置与雾散信息，再进入结算页。',
    rule: '被淘汰的玩家会在倒下位置公开显示棋子（只显示一轮）；随后进入雾散公开页展示全部玩家最后位置，确认后进入结算页。结算页可以查看完整对局回放与公开复盘。',
    tokens: [you('2b'), oppA('2c')],
    controls: [op('normalAttack'), btn('settle', '确认进入结算', { icon: 'crown' })],
    steps: [{ control: 'normalAttack' }, { cell: '2c' }, { control: 'settle' }],
    result: {
      title: '对局结束：你获胜！',
      text: '对手甲在 2c 被淘汰并公开阵亡标记，场上只剩你一名存活者。雾散后进入结算页：你可以查看本局名次、回放与机器裁判记录。',
      tokens: [you('2b', '胜利者'), fallen(oppA('2c'))],
      marks: [{ coord: '2c', kind: 'attack' }],
      log: ['你 普通攻击 2c：对手甲被淘汰。', '场上只剩 你 一名存活者：对局结束，你获胜！'],
    },
  },
];

// ---------------------------------------------------------------------------
// 薛定谔模式教程（2~8 人同屏报告）
// ---------------------------------------------------------------------------

function schroReportControls(): TutorialControlDef[] {
  return [
    btn('report-you-out', '你报告：不在目标格'),
    btn('report-a-out', '对手甲报告：不在目标格'),
    btn('report-a-in', '对手甲报告：在目标格'),
    btn('report-b-in', '对手乙报告：在目标格'),
  ];
}

const SCHRO_LESSONS: TutorialLesson[] = [
  {
    id: 'schro-multi',
    chapter: '入门与多人模式',
    badge: '多人模式',
    title: '多人同屏：所有报告由本人完成',
    intro: '2~8 人共用同一块屏幕，没有隐私交接屏；每次行动涉及的信息，都由对应玩家本人依次报告。',
    rule: '报告必须与自己的可能位置集合自洽：例如你不可能位于 3c，就不能报告「在 3c」。不自洽者扣 0.5 血并重新报告；报错致死则行动取消并换人。',
    tokens: [you('2b'), oppA('4e'), oppB('3c')],
    controls: [op('normalAttack'), ...schroReportControls()],
    steps: [
      { control: 'normalAttack' },
      { cell: '3c' },
      { control: 'report-you-out' },
      { control: 'report-a-out' },
      { control: 'report-b-in' },
    ],
    result: {
      title: '三次报告完成，对手乙被淘汰',
      text: '普通攻击 3c：你报告不在 3c、对手甲报告不在 3c、对手乙报告在 3c。对手乙被淘汰；所有人都能看到每一步报告。',
      tokens: [you('2b'), oppA('4e'), fallen(oppB('3c'))],
      marks: [{ coord: '3c', kind: 'attack' }],
      log: ['你 对 3c 执行普通攻击：你报告不在，对手甲报告不在，对手乙报告在。', '对手乙 被淘汰。'],
    },
  },
  {
    id: 'schro-le',
    chapter: '普通操作',
    badge: '普通操作',
    title: '了：按可能位置集合向外扩张',
    intro: '薛定谔模式没有真实坐标：使用「了」无需报告，所有人的可能位置集合都会按移动规则向外扩张一步。',
    rule: '「了」上下左右走 1 格并排除被缩掉的格子；通常最多连续 2 次，缩到中央 2×2 后不能连续两次使用。',
    tokens: [you('2b'), oppA('4e')],
    controls: [op('le', { sub: '无需报告坐标' })],
    steps: [{ control: 'le' }],
    result: {
      title: '你的可能位置向外扩张',
      text: '「了」之后，你的可能位置从 2b 扩张到上下左右相邻格（1b、2a、2c、3b 等）；对手无法确定你的真实位置。',
      tokens: [possible('1b'), possible('2a'), possible('2c'), possible('3b'), you('2b', '原可能位置')],
      marks: [],
      log: ['你 执行普通操作「了」（位置未公开，可能位置集合向外扩张）。'],
    },
  },
  {
    id: 'schro-walkTwo',
    chapter: '普通操作',
    badge: '普通操作',
    title: '走 2 步：报出发点，不报落点',
    intro: '「走 2 步」需要如实报出自己的出发位置，但落点保持私密，所有人都只知道你可能到达的落点集合。',
    rule: '走 2 步恰好两格、不能回到出发格；公开出发点后，你的可能位置变为出发点两步可达且不在原点的格子。',
    tokens: [you('2b'), oppA('4e')],
    controls: [op('walkTwo')],
    steps: [{ control: 'walkTwo' }, { cell: '2b' }, { cell: '2d' }],
    result: {
      title: '「走 2 步」完成',
      text: '你报出出发点 2b 并选择落点 2d；对手只看到你从 2b 出发，可能落在两步可达的若干格之一。',
      tokens: [possible('2d', '可能落点'), possible('4b'), possible('1c'), possible('3c'), you('2d', '假设落点')],
      marks: [{ coord: '2b', kind: 'line', label: '公开出发点' }],
      log: ['你 执行普通操作「走 2 步」，出发位置为 2b（落点未公开）。'],
    },
  },
  {
    id: 'schro-normalAttack',
    chapter: '普通操作',
    badge: '普通操作',
    title: '普通攻击：目标格的玩家逐一报告',
    intro: '选择目标格后，所有存活玩家依次报告自己是否在目标格；报告「在」的玩家会被命中。',
    rule: '普通攻击只能选择自己或上下左右相邻格，但在薛定谔模式中，你只能报出与自己的可能位置集合自洽的坐标，再由其他玩家依次报告。',
    tokens: [you('2b'), oppA('3c')],
    controls: [op('normalAttack'), btn('report-you-out', '你报告：不在目标格'), btn('report-a-in', '对手甲报告：在目标格')],
    steps: [
      { control: 'normalAttack' },
      { cell: '3c' },
      { control: 'report-you-out' },
      { control: 'report-a-in' },
    ],
    result: {
      title: '对手甲被普通攻击淘汰',
      text: '你报告不在 3c，对手甲报告在 3c；目标格内的其他存活玩家被淘汰。',
      tokens: [you('2b'), fallen(oppA('3c'))],
      marks: [{ coord: '3c', kind: 'attack' }],
      log: ['你 对 3c 执行普通攻击：你报告不在，对手甲报告在。', '对手甲 被淘汰。'],
    },
  },
  {
    id: 'schro-searchArea',
    chapter: '普通操作',
    badge: '普通操作',
    title: '搜区：目标本人报告所在分区',
    intro: '选择一名非隐秘对手后，由对方本人报告自己所在的四分之一分区。',
    rule: '搜区每局最多 5 次；目标必须如实报告，且报告结果会成为所有人的公开信息。所有其他存活玩家都隐秘时不能发起搜区。',
    tokens: [you('2b'), oppA('4e')],
    controls: [
      op('searchArea'),
      btn('target-oppA', '指定目标：对手甲', { icon: 'users', kind: 'target' }),
      btn('report-br', '对手甲报告：右下分区'),
    ],
    steps: [{ control: 'searchArea' }, { control: 'target-oppA' }, { control: 'report-br' }],
    result: {
      title: '对手甲报告：右下分区',
      text: '对手甲的可能位置缩小到右下分区（第 4~6 行、d~f 列），你的可能位置不受影响。',
      tokens: [you('2b'), oppA('4e', '右下分区')],
      marks: quadrantMarks('br'),
      log: ['你 对 对手甲 执行「搜区」：对手甲报告位于右下分区。'],
    },
  },
  {
    id: 'schro-inspectLine',
    chapter: '普通操作',
    badge: '普通操作',
    title: '查行列：目标报行/列，你报告相反列/行',
    intro: '询问目标所在行时，目标报告自己的行，同时你必须报告自己所在的列；询问列时则相反。',
    rule: '报告必须与自己的可能位置集合自洽；不自洽扣 0.5 血并重报。目标报告错时同样受罚。',
    tokens: [you('2b'), oppA('4e')],
    controls: [
      op('inspectLine'),
      btn('target-oppA', '指定目标：对手甲', { icon: 'users', kind: 'target' }),
      btn('askRow', '问：所在行', { icon: 'inspectLine' }),
      btn('askCol', '问：所在列', { icon: 'inspectLine' }),
      btn('report-row-4', '对手甲报告：第 4 行'),
      btn('report-col-b', '你报告：第 b 列'),
    ],
    steps: [
      { control: 'inspectLine' },
      { control: 'target-oppA' },
      { control: 'askRow' },
      { control: 'report-row-4' },
      { control: 'report-col-b' },
    ],
    result: {
      title: '对手甲在第 4 行，你在第 b 列',
      text: '对手甲报告第 4 行（整行高亮）；你报告自己的第 b 列（紫框高亮）。双方的可能位置集合同时收窄。',
      tokens: [you('2b', 'b 列'), oppA('4e', '第 4 行')],
      marks: mergeMarks(rowMarks(4), colMarks(1, 6, 'search')),
      log: ['你 对 对手甲 执行「查行列」（问行）：对手甲报告第 4 行，你报告第 b 列。'],
    },
  },
  {
    id: 'schro-shout',
    chapter: '普通操作',
    badge: '普通操作',
    title: '呐喊：从可能位置中报出真实坐标',
    intro: '先完成 1 次普通攻击；之后「呐喊」时，你必须从自己的可能位置中报出一个真实坐标并公开它。',
    rule: '连续呐喊从第 2 次起每次获得 1 个胜利点数，达到 3 点（眩晕玩家 4 点）直接获胜；报出的坐标必须仍在自己的可能位置集合内。',
    tokens: [you('2b'), oppA('4e')],
    controls: [op('shout', { sub: '已满足 1 次普通攻击前置' }), btn('shout-2b', '报告真实位置：2b')],
    steps: [{ control: 'shout' }, { control: 'shout-2b' }],
    result: {
      title: '呐喊成功：胜利点数 1/3',
      text: '你报告真实位置 2b，所有玩家都知道了你的位置，你获得 1 个胜利点数。',
      tokens: [you('2b', '已公开 · 1/3 胜点'), oppA('4e')],
      marks: [{ coord: '2b', kind: 'line' }],
      log: ['你 执行「呐喊」，公开自己的位置 2b，获得 1 个胜利点数（1/3）。'],
    },
  },
  {
    id: 'schro-flashlight',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '手电：所有玩家逐一报告是否在线上',
    intro: '手电选择一行或一列后，所有存活玩家依次报告自己是否在该线上；在线上的人必须报出真实坐标。',
    rule: '手电无次数限制，且不依赖你的位置；隐秘对手同样必须对手电报告。',
    tokens: [you('2b'), oppA('4d')],
    controls: [skill('flashlight'), btn('row-4', '选择第 4 行'), btn('col-d', '选择 d 列'), btn('report-line', '报告：对手甲在第 4 行（4d）')],
    steps: [{ control: 'flashlight' }, { control: 'row-4' }, { control: 'report-line' }],
    result: {
      title: '第 4 行被照亮',
      text: '对手甲报告自己位于第 4 行（4d）；你报告自己不在该行。',
      tokens: [you('2b'), oppA('4d', '已公开')],
      marks: rowMarks(4),
      log: ['你 使用手电照射第 4 行：对手甲报告位于 4d，你报告不在该行。'],
    },
  },
  {
    id: 'schro-heavyStrike',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '重击：报出坐标，攻击周围 8 格',
    intro: '使用重击时，行动者先报出一个与自身可能位置集合自洽的坐标，再攻击该坐标周围 8 格。',
    rule: '重击每局 1 次；所有玩家逐一报告自己是否在范围内，报告在范围内的人全部被淘汰。',
    tokens: [you('2b'), possible('3b'), oppA('3c')],
    controls: [skill('heavyStrike'), btn('report-hit', '对手甲报告：在范围内（3c）')],
    steps: [{ control: 'heavyStrike' }, { cell: '3b' }, { control: 'report-hit' }],
    result: {
      title: '重击命中对手甲',
      text: '你报告自己位于 3b，重击覆盖 3b 周围 8 格；对手甲报告位于 3c，被淘汰。',
      tokens: [you('3b', '报告位置'), fallen(oppA('3c'))],
      marks: ringMarks('3b'),
      log: ['你 使用重击，报告自己位于 3b，攻击周围 8 格。', '对手甲报告在范围内（3c），被淘汰。'],
    },
  },
  {
    id: 'schro-goldenBlade',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '金刀：斜对角 1 格，公开目标格',
    intro: '金刀攻击斜对角相邻的 1 格；所有玩家逐一报告自己是否在目标格，公开日志只显示目标格与结果。',
    rule: '金刀共 6 次，不公开你的位置；目标报告「在」即被淘汰。',
    tokens: [you('2b'), oppA('3c')],
    controls: [skill('goldenBlade'), btn('report-in', '对手甲报告：在目标格 3c')],
    steps: [{ control: 'goldenBlade' }, { cell: '3c' }, { control: 'report-in' }],
    result: {
      title: '金刀命中 3c',
      text: '你使用金刀攻击斜对角的 3c，对手甲报告在 3c，被淘汰。',
      tokens: [you('2b'), fallen(oppA('3c'))],
      marks: [{ coord: '3c', kind: 'attack' }],
      log: ['你 使用金刀攻击目标格 3c：对手甲报告在 3c，被淘汰。'],
    },
  },
  {
    id: 'schro-bow',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '弓箭：任意一格，逐一报告',
    intro: '弓箭只有 1 次，可攻击棋盘上任意一格；目标格的玩家逐一报告是否在格内。',
    rule: '攻击自己所在格时按普通攻击规则结算；报告「在」的目标全部被淘汰。',
    tokens: [you('2b'), oppA('4e')],
    controls: [skill('bow'), btn('report-in', '对手甲报告：在目标格 4e')],
    steps: [{ control: 'bow' }, { cell: '4e' }, { control: 'report-in' }],
    result: {
      title: '弓箭命中 4e',
      text: '你使用弓箭攻击 4e，对手甲报告在 4e，被淘汰。',
      tokens: [you('2b'), fallen(oppA('4e'))],
      marks: [{ coord: '4e', kind: 'attack' }],
      log: ['你 使用弓箭攻击 4e：对手甲报告在 4e，被淘汰。'],
    },
  },
  {
    id: 'schro-curse',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '诅咒：目标格内报告在格内的玩家扣半血',
    intro: '指定任意一格，所有存活玩家依次报告是否在格内；报告在格内的其他玩家各扣 0.5 血。',
    rule: '诅咒共 4 次；格内只有自己时自己扣 0.5 血；两次扣半淘汰，无敌可挡。',
    tokens: [you('2b'), oppA('4e')],
    controls: [skill('curse'), btn('report-in', '对手甲报告：在目标格 4e')],
    steps: [{ control: 'curse' }, { cell: '4e' }, { control: 'report-in' }],
    result: {
      title: '对手甲扣半血',
      text: '对手甲报告在 4e，被诅咒命中扣 0.5 血（剩余 0.5）；再中一次诅咒即淘汰。',
      tokens: [you('2b'), oppA('4e', '血量 0.5')],
      marks: [{ coord: '4e', kind: 'curse' }],
      log: ['你 使用「诅咒」指定 4e：对手甲报告在 4e，扣 0.5 血（剩余 0.5）。'],
    },
  },
  {
    id: 'schro-sprint',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '疾跑：可能位置扩散到 6 格以内',
    intro: '疾跑无需报告位置：你的可能位置集合会扩散到所有曼哈顿距离不超过 6 的格子。',
    rule: '疾跑共 2 次，不公开出发位置与落点，并清空连续「了」计数；死斗中不可用。',
    tokens: [you('2b'), oppA('5e')],
    controls: [skill('sprint')],
    steps: [{ control: 'sprint' }, { cell: '5d' }],
    result: {
      title: '疾跑完成（落点未公开）',
      text: '你的可能位置扩散到 6 格以内；实际落点 5d 不公开，对手只知道你可能在范围内任意一格。',
      tokens: [possible('5d', '可能落点之一'), possible('1b'), possible('4e'), oppA('5e')],
      marks: [{ coord: '5d', kind: 'move' }],
      log: ['你 使用疾跑（移动至多 6 格，位置未公开）。'],
    },
  },
  {
    id: 'schro-stun',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '眩晕：仅双人，跳过对手两回合',
    intro: '眩晕仅双人模式可用：对手接下来的 2 个回合被跳过，你立即获得 2 个额外行动回合。',
    rule: '眩晕共 2 次；再次使用刷新为 2 而不是叠加。拥有眩晕的玩家靠呐喊获胜需要 4 个胜利点数。',
    tokens: [you('2b'), oppA('4e')],
    controls: [skill('stun', '2 次 · 仅双人')],
    steps: [{ control: 'stun' }],
    result: {
      title: '眩晕生效',
      text: '对手接下来 2 个回合被跳过，你立即获得 2 个额外行动回合。',
      tokens: [you('2b', '额外 2 回合'), oppA('4e', '跳过 2 回合')],
      log: ['你 使用「眩晕」：对手接下来 2 个回合被跳过，你获得 2 个额外行动回合。'],
    },
  },
  {
    id: 'schro-spikes',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '尖刺：报出坐标，攻击十字 8 格',
    intro: '行动者先报出一个与自身可能位置自洽的坐标，再攻击该坐标上下左右距离 1 和 2 的十字 8 格。',
    rule: '尖刺每局 1 次；所有玩家逐一报告是否在范围内，范围内的人全部被淘汰。',
    tokens: [you('2b'), oppA('2d')],
    controls: [skill('spikes'), btn('report-hit', '对手甲报告：在范围内（2d）')],
    steps: [{ control: 'spikes' }, { cell: '2b' }, { control: 'report-hit' }],
    result: {
      title: '尖刺命中对手甲',
      text: '你报告自己位于 2b，尖刺覆盖十字 8 格；对手甲报告位于 2d，被淘汰。',
      tokens: [you('2b', '报告位置'), fallen(oppA('2d'))],
      marks: crossMarks('2b'),
      log: ['你 使用尖刺，报告自己位于 2b，攻击十字 8 格。', '对手甲报告在范围内（2d），被淘汰。'],
    },
  },
  {
    id: 'schro-crush',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '大压：报出被攻击格，逐一报告',
    intro: '大压由行动者报出被攻击的格子（同一直线连续 1~3 格），再由所有玩家逐一报告是否在范围内。',
    rule: '大压共 2 次；报告在范围内的玩家全部被淘汰，无敌可挡。',
    tokens: [you('2b'), oppA('4b')],
    controls: [skill('crush'), btn('report-hit', '对手甲报告：在范围内（4b）')],
    steps: [
      { control: 'crush' },
      { cell: '3b' },
      { cell: '4b' },
      { cell: '5b' },
      { control: 'report-hit' },
    ],
    result: {
      title: '大压命中对手甲',
      text: '你报出被攻击格 3b、4b、5b；对手甲报告在 4b，被淘汰。',
      tokens: [you('2b'), fallen(oppA('4b'))],
      marks: [
        { coord: '3b', kind: 'attack' },
        { coord: '4b', kind: 'attack' },
        { coord: '5b', kind: 'attack' },
      ],
      log: ['你 使用大压，报出被攻击格 3b、4b、5b。', '对手甲报告在范围内（4b），被淘汰。'],
    },
  },
  {
    id: 'schro-finisher',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '补刀：普通攻击落空后再打一次',
    intro: '普通攻击未命中任何其他玩家时，可立即再进行一次普通攻击（仍需逐一报告）。',
    rule: '补刀共 4 次，不可连锁、不占用额外回合；死斗中失效。',
    tokens: [you('2b'), oppA('2c')],
    controls: [
      op('normalAttack'),
      {
        id: 'finisher',
        label: '发动补刀：再普通攻击一次',
        icon: 'finisher',
        kind: 'skill',
        sub: '4 次 · 触发',
      },
      btn('finisher-pass', '放弃补刀'),
      btn('report-you-out', '你报告：不在目标格'),
      btn('report-a-out', '对手甲报告：不在目标格'),
      btn('report-a-in', '对手甲报告：在目标格'),
    ],
    steps: [
      { control: 'normalAttack' },
      { cell: '3b' },
      { control: 'report-you-out' },
      { control: 'report-a-out' },
      { control: 'finisher' },
      { cell: '2c' },
      { control: 'report-a-in' },
    ],
    result: {
      title: '补刀命中对手甲',
      text: '第一次普通攻击 3b：你和对手甲都报告不在，落空并触发补刀；第二次攻击 2c，对手甲报告在 2c，被淘汰。',
      tokens: [you('2b'), fallen(oppA('2c'))],
      marks: [
        { coord: '3b', kind: 'preview' },
        { coord: '2c', kind: 'attack' },
      ],
      log: ['你 对 3b 普通攻击：双方都报告不在，未命中，触发「补刀」。', '你 补刀普通攻击 2c：对手甲报告在 2c，被淘汰。'],
    },
  },
  {
    id: 'schro-invincible',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '无敌：5 个自己的回合免疫伤害',
    intro: '无敌每局 1 次：使用当回合起连续 5 个自己的回合免疫所有伤害。',
    rule: '可挡普通攻击、技能、诅咒、领域扣半与死斗伤害；第 6 个自己的回合开始前失效，不免疫规则扣血与缩圈淘汰。',
    tokens: [you('2b'), oppA('4e')],
    controls: [skill('invincible')],
    steps: [{ control: 'invincible' }],
    result: {
      title: '无敌生效：剩余 5 回合',
      text: '金色护盾已覆盖你；接下来的 5 个自己的回合内，所有伤害都会被挡下。',
      tokens: [you('2b', '无敌 5 回合'), oppA('4e')],
      marks: [{ coord: '2b', kind: 'safe' }],
      log: ['你 使用「无敌」：接下来 5 个自己的回合免疫所有伤害。'],
    },
  },
  {
    id: 'schro-returnSpear',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '回马枪：报出发点时攻击出发点',
    intro: '回马枪是被动技能：进行普通操作「走 2 步」时，同时攻击出发点格内的其他玩家。',
    rule: '走 2 步时你必须报出出发点；报告出发点的同时，站在出发点的其他玩家会被回马枪命中。回马枪对足力健的 2 格「了」与疾跑不生效。',
    tokens: [you('2b'), oppA('2b', '与你同格的对手')],
    controls: [op('walkTwo'), { ...skill('returnSpear', '被动 · 走 2 步时自动触发'), disabled: true }],
    steps: [{ control: 'walkTwo' }, { cell: '2b' }],
    result: {
      title: '回马枪淘汰对手甲',
      text: '你执行「走 2 步」并报出出发点 2b；回马枪攻击出发点，同格的对手甲被淘汰，你的落点仍然保密。',
      tokens: [possible('2d', '可能落点'), fallen(oppA('2b'))],
      marks: [{ coord: '2b', kind: 'attack' }],
      log: ['你 执行「走 2 步」，出发位置为 2b。', '回马枪攻击出发点 2b：对手甲被淘汰。'],
    },
  },
  {
    id: 'schro-stealth',
    chapter: '技能 · 全部 13 个',
    badge: '技能',
    title: '隐秘：搜区/查行列不可指定，但手电可以',
    intro: '隐秘对手不能被搜区或查行列指定为目标，但手电仍然可以让他报告位置。',
    rule: '隐秘不免疫攻击与诅咒；死斗中失效。遇到隐秘对手时，改用手电或范围技能。',
    tokens: [you('2b'), oppA('4d', '隐秘')],
    controls: [
      { ...skill('stealth', '被动 · 不能被搜区/查行列指定'), disabled: true },
      op('searchArea', { disabled: true, sub: '对隐秘对手无效（已禁用）' }),
      skill('flashlight'),
      btn('row-4', '选择第 4 行'),
      btn('report-line', '对手甲报告：在第 4 行（4d）'),
    ],
    steps: [{ control: 'flashlight' }, { control: 'row-4' }, { control: 'report-line' }],
    result: {
      title: '手电照出隐秘对手',
      text: '搜区无法指定隐秘的对手甲；你改用手电照射第 4 行，对手甲仍须报告自己位于 4d。',
      tokens: [you('2b'), oppA('4d', '被手电照出')],
      marks: rowMarks(4),
      log: ['你 使用手电照射第 4 行：对手甲报告位于 4d（隐秘不免疫手电）。'],
    },
  },
  {
    id: 'schro-death',
    chapter: '死亡与结算',
    badge: '死亡结算',
    title: '淘汰、阵亡公开标记与结算',
    intro: '淘汰最后一名对手后，先公开阵亡标记，再进入雾散公开与结算页。',
    rule: '被淘汰玩家在阵亡格写入只显示一回合的公开标记；雾散页公开全部最后位置；结算页可查看完整回放（右侧直接列出每步的可行集合与血量）。缩圈淘汰或报错致死同样进入结算。',
    tokens: [you('2b'), oppA('2c')],
    controls: [
      op('normalAttack'),
      btn('report-you-out', '你报告：不在目标格'),
      btn('report-a-in', '对手甲报告：在目标格'),
      btn('settle', '确认进入结算', { icon: 'crown' }),
    ],
    steps: [
      { control: 'normalAttack' },
      { cell: '2c' },
      { control: 'report-you-out' },
      { control: 'report-a-in' },
      { control: 'settle' },
    ],
    result: {
      title: '对局结束：你获胜！',
      text: '对手甲在 2c 被淘汰并留下只显示一回合的阵亡公开标记；场上只剩你一名存活者。雾散后进入结算页，可查看回放与每一步的可行集合。',
      tokens: [you('2b', '胜利者'), fallen(oppA('2c'))],
      marks: [{ coord: '2c', kind: 'attack' }],
      log: ['你 对 2c 普通攻击：对手甲报告在 2c，被淘汰。', '场上只剩 你 一名存活者：对局结束，你获胜！'],
    },
  },
];

// ---------------------------------------------------------------------------
// 制杖模式教程（2~4 人 3×3 高度棋盘）
// ---------------------------------------------------------------------------

const STAFF_LESSONS: TutorialLesson[] = [
  {
    id: 'staff-multi',
    chapter: '入门与多人模式',
    badge: '多人模式',
    title: '多人热座、隐私交接与强制「了」交接',
    intro: '2~4 人共用一台设备：选位与行动前都要在隐私交接屏后确认；制杖触发他人强制「了」时，也要把设备交给对方秘密选择落点。',
    rule: '每名玩家秘密选择 3×3 上的初始位置；轮到谁，谁在交接屏后行动。制杖让其他玩家强制「了」时，对方公开坐标后由本人交接并秘密选择落点。',
    tokens: [],
    staffCells: [],
    controls: [
      btn('handoff', '确认交接：查看我的秘密位置', { icon: 'lock' }),
      btn('confirmPick', '确认选位', { icon: 'check' }),
      btn('handoffNext', '把设备交给下一位玩家', { icon: 'users' }),
    ],
    steps: [{ control: 'handoff' }, { cell: '2b' }, { control: 'confirmPick' }, { control: 'handoffNext' }],
    result: {
      title: '多人模式开局完成',
      text: '你已秘密选择 2b。对手甲与对手乙依次选位；之后按选位顺序轮流行动，强制「了」时由被公开坐标的玩家本人交接选择落点。',
      tokens: [you('2b'), oppA('3a'), oppB('1c')],
      staffCells: [],
      log: ['选位完成：行动顺序为 你 → 对手甲 → 对手乙。', '对局开始，由你先行动。'],
    },
  },
  {
    id: 'staff-le',
    chapter: '普通操作',
    badge: '普通操作',
    title: '了：在高度限制内走 1 格',
    intro: '「了」上下左右走 1 格，不公开位置；目标格必须可停留（空地或自己的杖格），且高度不超过当前高度 +1。',
    rule: '你只能停在空地或拥有自己杖的格子；每步最多把高度提升 1 格，下降不限。高度 ≥2 的格子可被任意对手拆杖，站上去要小心。',
    boardSize: 3,
    tokens: [you('2b'), oppA('3a')],
    staffCells: [],
    controls: [op('le')],
    steps: [{ control: 'le' }, { cell: '2c' }],
    result: {
      title: '「了」执行成功',
      text: '你从 2b 走到 2c。公开日志只记录你执行了「了」，不公开落点。',
      tokens: [you('2c'), oppA('3a')],
      staffCells: [],
      marks: [{ coord: '2c', kind: 'move' }],
      log: ['你 执行普通操作「了」（位置未公开）。'],
    },
  },
  {
    id: 'staff-walkTwo',
    chapter: '普通操作',
    badge: '普通操作',
    title: '走 2 步：经过中间格与高度限制',
    intro: '「走 2 步」恰好走两格、两步方向不能相反；中间格与落点都要可停留且高度不超过当前 +1。',
    rule: '走 2 步公开出发位置、不公开落点；可以穿过或与其他玩家重叠，但不能回到出发格。',
    boardSize: 3,
    tokens: [you('2b'), oppA('3a')],
    staffCells: [{ coord: '3b', owners: [0] }],
    controls: [op('walkTwo')],
    steps: [{ control: 'walkTwo' }, { cell: '3c' }],
    result: {
      title: '「走 2 步」执行成功',
      text: '你从 2b 出发，经过自己高度 1 的 3b，到达 3c。公开日志只公开出发位置 2b。',
      tokens: [you('3c'), oppA('3a')],
      staffCells: [{ coord: '3b', owners: [0] }],
      marks: [{ coord: '3c', kind: 'move' }],
      log: ['你 执行普通操作「走 2 步」，出发位置为 2b。'],
    },
  },
  {
    id: 'staff-normalAttack',
    chapter: '普通操作',
    badge: '普通操作',
    title: '普通攻击：高度不高于自己才能打',
    intro: '普通攻击只能打自己或上下左右相邻、且高度不高于自己所在格的格子；攻击自己所在空格会自伤。',
    rule: '你站在高度 1 的自有杖格 2b 上，可以攻击同样高度 1 的 2c；若目标格更高则打不到。',
    boardSize: 3,
    tokens: [you('2b'), oppA('2c')],
    staffCells: [
      { coord: '2b', owners: [0] },
      { coord: '2c', owners: [1] },
    ],
    controls: [op('normalAttack')],
    steps: [{ control: 'normalAttack' }, { cell: '2c' }],
    result: {
      title: '对手甲被淘汰',
      text: '2c 高度 1 不高于你的 2b，普通攻击命中站在 2c 的对手甲。',
      tokens: [you('2b'), fallen(oppA('2c'))],
      staffCells: [
        { coord: '2b', owners: [0] },
        { coord: '2c', owners: [1] },
      ],
      marks: [{ coord: '2c', kind: 'attack' }],
      log: ['你 普通攻击 2c：对手甲被淘汰。'],
    },
  },
  {
    id: 'staff-curse',
    chapter: '固定技能',
    badge: '技能 · 诅咒',
    title: '诅咒：任意格，扣 1/初始人数 血',
    intro: '本局是 2 人局，所以每次诅咒命中扣 0.5 血；N 人局每次扣 1/初始人数，N 次诅咒才能淘汰。',
    rule: '诅咒可以指定任意一格：格内其他存活玩家各扣 1/初始人数 血（2 人 0.5、3 人 1/3、4 人 0.25）；若自己格内没有别人，则自己扣同等血量。',
    boardSize: 3,
    tokens: [you('2b'), oppA('2c')],
    staffCells: [],
    controls: [skill('curse', '无限制 · 2 人局每次 0.5')],
    steps: [{ control: 'curse' }, { cell: '2c' }],
    result: {
      title: '对手甲扣 0.5 血',
      text: '对手甲在 2c 被诅咒命中，血量从 1 降到 0.5；再中一次诅咒即淘汰。',
      tokens: [you('2b'), oppA('2c', '血量 0.5')],
      staffCells: [],
      marks: [{ coord: '2c', kind: 'curse' }],
      log: ['你 使用「诅咒」指定 2c：对手甲扣 0.5 血（剩余 0.5）。'],
    },
  },
  {
    id: 'staff-craftStaff',
    chapter: '固定技能',
    badge: '技能 · 制杖',
    title: '制杖：叠高，并把空地上的对手逼出来',
    intro: '在脚下或周围 8 格制 1 根自己的杖；若目标原本是空地，站在上面的其他玩家会公开坐标并立刻暗中「了」一次。',
    rule: '杖的归属公开，同格可叠加（杖数 = 高度）。在对手领地叠杖可让你也能停留/经过该格，但高度 ≥2 的塔会被任意对手拆杖秒杀。',
    boardSize: 3,
    tokens: [you('2b'), oppA('3b'), oppB('3a')],
    staffCells: [],
    controls: [
      skill('craftStaff'),
      btn('forced-le', '对手甲强制「了」→ 3c（秘密）', { icon: 'le' }),
    ],
    steps: [{ control: 'craftStaff' }, { cell: '3b' }, { control: 'forced-le' }],
    result: {
      title: '制杖成功；对手甲被逼出',
      text: '你在空地 3b 制杖（高度 0 → 1）。站在 3b 的对手甲坐标被公开，并立即强制暗中「了」到 3c；你在 2b 的落点仍然保密。',
      tokens: [you('2b'), oppA('3c', '被逼出后隐藏'), oppB('3a')],
      staffCells: [{ coord: '3b', owners: [0] }],
      marks: [{ coord: '3b', kind: 'safe', label: '你的杖' }],
      log: ['你 在 3b 制杖（高度 0 → 1）。', '对手甲站在 3b 的空地，坐标公开，并立刻暗中执行一次「了」（没有合法落点则死亡）。'],
    },
  },
  {
    id: 'staff-dismantleStaff',
    chapter: '固定技能',
    badge: '技能 · 拆杖',
    title: '拆杖：清空高度 ≥ 2 的格子并杀死格上所有人',
    intro: '任意选择一格高度至少为 2 的格子，清除该格全部杖，并杀死站在上面的所有玩家（包括自己）。',
    rule: '高度不足 2 的格子不能拆；拆杖不要求你在附近。站在高度 ≥2 的塔上非常危险，随时可能被对手拆杖秒杀。',
    boardSize: 3,
    tokens: [you('2b'), oppA('2c')],
    staffCells: [{ coord: '2c', owners: [1, 1] }],
    controls: [skill('dismantleStaff')],
    steps: [{ control: 'dismantleStaff' }, { cell: '2c' }],
    result: {
      title: '拆杖击杀对手甲',
      text: '2c 高度为 2，你拆掉该格全部杖，站在上面的对手甲被淘汰。',
      tokens: [you('2b'), fallen(oppA('2c'))],
      staffCells: [],
      marks: [{ coord: '2c', kind: 'attack' }],
      log: ['你 在 2c 拆杖（清除 2 根杖）：站在该格的对手甲死亡。'],
    },
  },
  {
    id: 'staff-death',
    chapter: '死亡与结算',
    badge: '死亡结算',
    title: '淘汰、最后存活与结算',
    intro: '制杖模式中死亡是永久的：被淘汰后不再回到场上；只剩一名存活者时对局结束并进入结算。',
    rule: '最后一名存活者获胜；淘汰玩家在倒下位置公开显示；结算页可查看完整回放（显示全部杖、玩家位置与强制「了」过程）。',
    boardSize: 3,
    tokens: [you('2b'), oppA('2c')],
    staffCells: [{ coord: '2b', owners: [0] }],
    controls: [op('normalAttack'), btn('settle', '确认进入结算', { icon: 'crown' })],
    steps: [{ control: 'normalAttack' }, { cell: '2c' }, { control: 'settle' }],
    result: {
      title: '对局结束：你获胜！',
      text: '你以高度 1 攻击 2c 淘汰最后的对手甲，场上只剩你一名存活者。进入结算页后可查看完整回放与裁判记录。',
      tokens: [you('2b', '胜利者'), fallen(oppA('2c'))],
      staffCells: [{ coord: '2b', owners: [0] }],
      marks: [{ coord: '2c', kind: 'attack' }],
      log: ['你 普通攻击 2c：对手甲被淘汰。', '场上只剩 你 一名存活者：对局结束，你获胜！'],
    },
  },
];

export const TUTORIALS: Record<GameMode, TutorialDef> = {
  classic: {
    mode: 'classic',
    label: '经典模式',
    title: '经典模式新手教程',
    intro: '学会 6 种普通操作与 15 个技能，再亲手完成一次击杀与死亡结算。每课先看演示，再自己操作一遍。',
    lessons: CLASSIC_LESSONS,
  },
  schrodinger: {
    mode: 'schrodinger',
    label: '薛定谔模式',
    title: '薛定谔模式新手教程',
    intro: '学会单屏报告、可能位置集合、6 种普通操作与 13 个技能。每课先看演示，再自己操作一遍。',
    lessons: SCHRO_LESSONS,
  },
  staff: {
    mode: 'staff',
    label: '制杖模式',
    title: '制杖模式新手教程',
    intro: '学会 3×3 高度棋盘上的 了 / 走 2 步 / 普通攻击，以及诅咒、制杖、拆杖与死亡结算。',
    lessons: STAFF_LESSONS,
  },
};

export function getTutorialDef(mode: GameMode): TutorialDef {
  return TUTORIALS[mode];
}

export function defaultTutorialBoardSize(mode: GameMode): number {
  return mode === 'staff' ? 3 : 6;
}

export function createTutorialState(mode: GameMode): TutorialState {
  const def = TUTORIALS[mode];
  return {
    mode,
    lessonIndex: 0,
    phase: def.lessons.length > 0 ? 'demo' : 'finished',
    demoStepIndex: 0,
    stepIndex: 0,
    picks: [],
    completed: [],
    feedback: null,
  };
}

export function currentTutorialLesson(state: TutorialState): TutorialLesson {
  const def = TUTORIALS[state.mode];
  return def.lessons[Math.max(0, Math.min(def.lessons.length - 1, state.lessonIndex))];
}

/** 当前应展示/操作的步骤（演示时取 demoStepIndex，练习时取 stepIndex）。 */
export function tutorialExpectedStep(state: TutorialState): TutorialStep | null {
  if (state.phase === 'demo') {
    const lesson = currentTutorialLesson(state);
    return lesson.steps[state.demoStepIndex] ?? null;
  }
  if (state.phase === 'practice') {
    const lesson = currentTutorialLesson(state);
    return lesson.steps[state.stepIndex] ?? null;
  }
  return null;
}

export function tutorialStepLabel(lesson: TutorialLesson, step: TutorialStep | null): string {
  if (!step) return '';
  if (step.control) {
    const control = lesson.controls.find((item) => item.id === step.control);
    return control ? `点击「${control.label}」` : `点击「${step.control}」`;
  }
  if (step.cell) return `点击棋盘格 ${step.cell.toUpperCase()}`;
  return '';
}

export function tutorialCurrentStepCount(state: TutorialState): number {
  return currentTutorialLesson(state).steps.length;
}

export function tutorialCurrentStepIndex(state: TutorialState): number {
  return state.phase === 'demo' ? state.demoStepIndex : state.phase === 'practice' ? state.stepIndex : 0;
}

/** 点击一个操作/选项按钮。演示阶段或完成后忽略点击。 */
export function applyTutorialControl(state: TutorialState, controlId: string): TutorialState {
  if (state.phase !== 'practice') return state;
  const lesson = currentTutorialLesson(state);
  const expected = lesson.steps[state.stepIndex];
  if (!expected) return state;
  const control = lesson.controls.find((item) => item.id === controlId);
  if (!control || control.disabled) return state;
  if (expected.control !== controlId) {
    const wantControl = expected.control
      ? lesson.controls.find((item) => item.id === expected.control)
      : null;
    const hint = expected.control
      ? `现在请点击「${wantControl?.label ?? expected.control}」`
      : `现在请在棋盘上点击 ${expected.cell?.toUpperCase()}`;
    return {
      ...state,
      feedback: { tone: 'error', text: `还不对哦：${hint}。` },
    };
  }
  return finishTutorialStep(state, `control:${controlId}`);
}

/** 点击棋盘格。演示阶段或完成后忽略点击。 */
export function applyTutorialCell(state: TutorialState, cellKey: string): TutorialState {
  if (state.phase !== 'practice') return state;
  const lesson = currentTutorialLesson(state);
  const expected = lesson.steps[state.stepIndex];
  if (!expected) return state;
  const normalized = cellKey.toLowerCase();
  if (expected.cell?.toLowerCase() !== normalized) {
    const hint = expected.cell
      ? `现在请点击棋盘格 ${expected.cell.toUpperCase()}`
      : '现在请先点击上方的操作按钮';
    return {
      ...state,
      feedback: { tone: 'error', text: `还不对哦：${hint}。` },
    };
  }
  return finishTutorialStep(state, `cell:${normalized}`);
}

function finishTutorialStep(state: TutorialState, pick: string): TutorialState {
  const lesson = currentTutorialLesson(state);
  const picks = [...state.picks, pick];
  const nextIndex = state.stepIndex + 1;
  if (nextIndex >= lesson.steps.length) {
    const completed = state.completed.includes(lesson.id)
      ? state.completed
      : [...state.completed, lesson.id];
    return {
      ...state,
      picks,
      stepIndex: nextIndex,
      phase: 'done',
      feedback: { tone: 'ok', text: `本课完成：${lesson.result.title}` },
      completed,
    };
  }
  const nextStep = lesson.steps[nextIndex];
  return {
    ...state,
    picks,
    stepIndex: nextIndex,
    feedback: { tone: 'ok', text: `正确！下一步：${tutorialStepLabel(lesson, nextStep)}` },
  };
}

export function tutorialAdvanceLesson(state: TutorialState): TutorialState {
  const def = TUTORIALS[state.mode];
  if (state.phase !== 'done') return state;
  if (state.lessonIndex + 1 >= def.lessons.length) {
    return { ...state, phase: 'finished', feedback: null };
  }
  return {
    ...state,
    lessonIndex: state.lessonIndex + 1,
    phase: 'demo',
    demoStepIndex: 0,
    stepIndex: 0,
    picks: [],
    feedback: null,
  };
}

export function tutorialPreviousLesson(state: TutorialState): TutorialState {
  if (state.lessonIndex <= 0) return state;
  return {
    ...state,
    lessonIndex: state.lessonIndex - 1,
    phase: 'demo',
    demoStepIndex: 0,
    stepIndex: 0,
    picks: [],
    feedback: null,
  };
}

export function tutorialSelectLesson(state: TutorialState, lessonIndex: number): TutorialState {
  const def = TUTORIALS[state.mode];
  if (!Number.isInteger(lessonIndex) || lessonIndex < 0 || lessonIndex >= def.lessons.length) {
    return state;
  }
  if (lessonIndex === state.lessonIndex && state.phase !== 'finished') return state;
  return {
    ...state,
    lessonIndex,
    phase: 'demo',
    demoStepIndex: 0,
    stepIndex: 0,
    picks: [],
    feedback: null,
  };
}

export function tutorialRetryLesson(state: TutorialState): TutorialState {
  return {
    ...state,
    phase: 'demo',
    demoStepIndex: 0,
    stepIndex: 0,
    picks: [],
    feedback: null,
  };
}

export function tutorialSwitchMode(state: TutorialState, mode: GameMode): TutorialState {
  if (mode === state.mode) return state;
  const next = createTutorialState(mode);
  return { ...next, completed: [] };
}

// ---------------------------------------------------------------------------
// 教程动作动画（复用局内 / 回放的战斗动态效果层）
// ---------------------------------------------------------------------------

const TUTORIAL_FX_ACTION_IDS = new Set<string>([
  'le',
  'walkTwo',
  'normalAttack',
  'searchArea',
  'inspectLine',
  'shout',
  'flashlight',
  'heavyStrike',
  'goldenBlade',
  'bow',
  'curse',
  'sprint',
  'stun',
  'spikes',
  'crush',
  'invincible',
  'domain',
  'craftStaff',
  'dismantleStaff',
]);

function pickTutorialFxActionId(stepControls: string[]): string | null {
  if (
    stepControls.includes('normalAttack') &&
    stepControls.some((id) => id === 'finisher' || id === 'finisher-go')
  ) {
    return 'finisherAttack';
  }
  for (const id of stepControls) {
    if (TUTORIAL_FX_ACTION_IDS.has(id)) return id;
  }
  return null;
}

function sameCoord(a: Coord | null, b: Coord | null): boolean {
  return Boolean(a && b && a.row === b.row && a.col === b.col);
}

function lineFromMarkKind(
  marks: TutorialCellMark[],
  kind: TutorialMarkKind,
): { lineType: 'row' | 'col'; index: number } | null {
  const coords = marks.filter((mark) => mark.kind === kind).map((mark) => parseKey(mark.coord));
  if (coords.length < 2) return null;
  if (coords.every((coord) => coord.row === coords[0].row)) {
    return { lineType: 'row', index: coords[0].row - 1 };
  }
  if (coords.every((coord) => coord.col === coords[0].col)) {
    return { lineType: 'col', index: coords[0].col };
  }
  return null;
}

function makeTutorialFx(
  actionType: BattleFx['actionType'],
  size: number,
  partial: Partial<BattleFx>,
): BattleFx {
  return {
    actionType,
    actorId: 'tutorial-you',
    actorName: '你',
    skillId: null,
    inDuel: size === 2,
    boardSize: size,
    from: null,
    to: null,
    target: null,
    cells: [],
    killedIds: [],
    ...partial,
  };
}

/**
 * 根据课程步骤与结果推导本课的战斗动态效果（与正式对局 / 回放共用同一套 FX 层）：
 * - 移动（了 / 走 2 步 / 疾跑 / 足力健）：位移轨迹、足印、疾跑残影、回马枪；
 * - 攻击（普通攻击 / 补刀 / 金刀 / 弓箭 / 诅咒 / 重击 / 尖刺 / 大压）：连线、箭矢、刀光、冲击波、尖刺、压力箭头、击杀闪光；
 * - 技能与信息行动（手电 / 搜区 / 查行列 / 呐喊 / 无敌 / 眩晕 / 领域 / 制杖 / 拆杖）：光束、扫描、护盾、眩晕星轨、领域展开、制杖光柱与拆杖星爆。
 */
function buildTutorialBattleFx(
  lesson: TutorialLesson,
  mode: GameMode,
  displaySize: number,
  isResultBoard: boolean,
): BattleFx | null {
  const baseSize = lesson.boardSize ?? defaultTutorialBoardSize(mode);
  const result = lesson.result;
  const resultTokens = result.tokens ?? lesson.tokens;
  const initialSelf = lesson.tokens.find((token) => token.self);
  const killedIds = resultTokens.some((token) => token.fallen) ? ['tutorial-target'] : [];
  // 领域等会把教学棋盘从 N×N 切换到 2×2：在 2×2 结果棋盘上播放死斗选位光环。
  if (isResultBoard && result.boardSize && result.boardSize !== baseSize && displaySize === 2) {
    const selfResult = resultTokens.find((token) => token.self);
    if (!selfResult) return null;
    return makeTutorialFx('duelPick', displaySize, {
      from: parseKey(selfResult.coord),
      killedIds: [],
    });
  }
  const stepControls = lesson.steps
    .map((step) => step.control)
    .filter((id): id is string => Boolean(id));
  const stepCells = lesson.steps
    .map((step) => step.cell)
    .filter((key): key is string => Boolean(key));
  const actionId = pickTutorialFxActionId(stepControls);
  const marks = result.marks ?? lesson.marks ?? [];
  const fromCoord = initialSelf ? parseKey(initialSelf.coord) : null;
  if (!actionId) {
    // 多人模式 / 选位等没有战斗动作的课程：在选中的格子上播放选位光环。
    const pickKey =
      stepCells[stepCells.length - 1] ??
      initialSelf?.coord ??
      resultTokens.find((token) => token.self)?.coord;
    if (!pickKey) return null;
    return makeTutorialFx('pick', displaySize, {
      from: parseKey(pickKey),
      killedIds: [],
    });
  }
  const lastCell = stepCells.length ? parseKey(stepCells[stepCells.length - 1]) : null;
  const oppToken =
    resultTokens.find((token) => !token.self && token.fallen) ??
    resultTokens.find((token) => !token.self);
  const oppCoord = oppToken ? parseKey(oppToken.coord) : null;
  const attackCells = marks
    .filter((mark) => mark.kind === 'attack')
    .map((mark) => parseKey(mark.coord));

  if (actionId === 'le' || actionId === 'walkTwo' || actionId === 'sprint') {
    let to: Coord | null = null;
    if (lastCell && !sameCoord(lastCell, fromCoord)) to = lastCell;
    if (!to && initialSelf) {
      const movedSelf = resultTokens.find(
        (token) => token.self && token.coord !== initialSelf.coord,
      );
      if (movedSelf) to = parseKey(movedSelf.coord);
    }
    if (!to) {
      const possibleToken = resultTokens.find((token) => token.possible);
      if (possibleToken) to = parseKey(possibleToken.coord);
    }
    if (!to) to = fromCoord;
    const tags: BattleFxTag[] = [];
    if (
      stepControls.includes('footStrength') ||
      lesson.controls.some((control) => control.id === 'footStrength')
    ) {
      tags.push('footStrength');
    }
    if (lesson.controls.some((control) => control.id === 'returnSpear')) {
      tags.push('returnSpear');
    }
    return makeTutorialFx(actionId, displaySize, {
      from: fromCoord,
      to,
      cells: to ? [to] : [],
      killedIds,
      tags,
    });
  }

  if (
    actionId === 'normalAttack' ||
    actionId === 'finisherAttack' ||
    actionId === 'goldenBlade' ||
    actionId === 'bow' ||
    actionId === 'curse'
  ) {
    const target =
      lastCell ?? oppCoord ?? (attackCells.length ? attackCells[attackCells.length - 1] : null);
    return makeTutorialFx(actionId, displaySize, {
      from: fromCoord,
      target,
      cells: attackCells.length ? attackCells : target ? [target] : [],
      killedIds,
    });
  }

  if (actionId === 'flashlight') {
    const line = lineFromMarkKind(marks, 'line');
    const lineCells = marks
      .filter((mark) => mark.kind === 'line')
      .map((mark) => parseKey(mark.coord));
    return makeTutorialFx('flashlight', displaySize, {
      from: fromCoord,
      cells: lineCells,
      killedIds,
      ...(line ? { lineType: line.lineType, lineIndex: line.index } : {}),
    });
  }

  if (actionId === 'searchArea') {
    // 扫区 / 查行列的扫描环与「搜区！」「查行列！」文字从行动者「你」所在格发出，而不是目标「甲」所在格。
    const searchCells = marks
      .filter((mark) => mark.kind === 'search')
      .map((mark) => parseKey(mark.coord));
    return makeTutorialFx('searchArea', displaySize, {
      from: fromCoord,
      cells: searchCells,
      killedIds: [],
    });
  }

  if (actionId === 'inspectLine') {
    const targetLine = lineFromMarkKind(marks, 'line');
    const actorLine = lineFromMarkKind(marks, 'search');
    const beams: BattleFxBeam[] = [];
    if (targetLine) {
      beams.push({ lineType: targetLine.lineType, lineIndex: targetLine.index, tone: 'target' });
    }
    if (actorLine) {
      beams.push({ lineType: actorLine.lineType, lineIndex: actorLine.index, tone: 'actor' });
    }
    return makeTutorialFx('inspectLine', displaySize, {
      from: fromCoord,
      cells: [],
      beams,
      killedIds: [],
    });
  }

  if (actionId === 'heavyStrike' || actionId === 'spikes' || actionId === 'crush') {
    const target =
      actionId === 'crush' && attackCells.length
        ? attackCells[attackCells.length - 1]
        : null;
    const directionId = stepControls.find((id) => id.startsWith('dir-'));
    let direction: Direction | undefined = directionId
      ? (directionId.slice(4) as Direction)
      : undefined;
    // 薛定谔模式的大压由行动者报出被攻击格，没有「方向」按钮：根据被攻击格相对自己的方向推导推力方向。
    if (actionId === 'crush' && !direction && fromCoord && attackCells.length) {
      const first = attackCells[0];
      if (first.row > fromCoord.row) direction = 'down';
      else if (first.row < fromCoord.row) direction = 'up';
      else if (first.col > fromCoord.col) direction = 'right';
      else if (first.col < fromCoord.col) direction = 'left';
    }
    return makeTutorialFx(actionId, displaySize, {
      from: fromCoord,
      target,
      cells: attackCells,
      ...(direction ? { direction } : {}),
      killedIds,
    });
  }

  if (
    actionId === 'domain' ||
    actionId === 'invincible' ||
    actionId === 'stun' ||
    actionId === 'shout'
  ) {
    return makeTutorialFx(actionId, displaySize, {
      from: fromCoord,
      cells: [],
      killedIds,
    });
  }

  if (actionId === 'craftStaff' || actionId === 'dismantleStaff') {
    const target = lastCell ?? (attackCells[0] ?? oppCoord);
    return makeTutorialFx(actionId, displaySize, {
      from: null,
      infoAt: target,
      cells: target ? [target] : [],
      killedIds,
    });
  }

  return null;
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

const MARK_SYMBOL: Record<TutorialMarkKind, string> = {
  attack: '×',
  curse: '',
  preview: '',
  search: '',
  line: '',
  safe: '✓',
  danger: '!',
  removed: '?',
  domain: '',
  move: '',
  effect: '',
};

type BoardTokenState = {
  tokens: TutorialToken[];
  marks: TutorialCellMark[];
  staffCells: TutorialStaffCell[];
  boardSize: number;
};

function renderTutorialBoard(
  state: TutorialState,
  lesson: TutorialLesson,
  options: { result?: TutorialResult | null; fx?: BattleFx | null },
): string {
  const mode = state.mode;
  const baseSize = options.result?.boardSize ?? lesson.boardSize ?? defaultTutorialBoardSize(mode);
  const boardSize = baseSize;
  const data: BoardTokenState = options.result
    ? {
        tokens: options.result.tokens ?? lesson.tokens,
        marks: options.result.marks ?? lesson.marks ?? [],
        staffCells: options.result.staffCells ?? lesson.staffCells ?? [],
        boardSize,
      }
    : {
        tokens: lesson.tokens,
        marks: lesson.marks ?? [],
        staffCells: lesson.staffCells ?? [],
        boardSize,
      };
  const expected = options.result ? null : tutorialExpectedStep(state);
  const expectedCell = expected?.cell?.toLowerCase() ?? null;
  const expectedControl = expected?.control ?? null;
  const isPixelStaff = mode === 'staff' && boardSize === 3;
  const maxTokenPx = boardSize <= 2 ? 60 : boardSize === 3 ? 44 : 34;
  const maxFontPx = boardSize <= 2 ? 24 : boardSize === 3 ? 20 : 15;
  const inBoard = (row: number, col: number): boolean =>
    row >= 1 && row <= boardSize && col >= 0 && col < boardSize;

  const markByCell = new Map<string, TutorialCellMark[]>();
  for (const mark of data.marks) {
    const list = markByCell.get(mark.coord) ?? [];
    list.push(mark);
    markByCell.set(mark.coord, list);
  }
  const tokenByCell = new Map<string, TutorialToken[]>();
  for (const token of data.tokens) {
    const list = tokenByCell.get(token.coord) ?? [];
    list.push(token);
    tokenByCell.set(token.coord, list);
  }
  const staffByCell = new Map<string, TutorialStaffCell>();
  for (const cell of data.staffCells) staffByCell.set(cell.coord, cell);

  const cells: string[] = [];
  for (let row = 1; row <= boardSize; row += 1) {
    for (let col = 0; col < boardSize; col += 1) {
      const key = keyOf(row, col);
      const cellMarks = markByCell.get(key) ?? [];
      const tokens = tokenByCell.get(key) ?? [];
      const staff = staffByCell.get(key);
      const markKinds = new Set(cellMarks.map((mark) => mark.kind));
      const noteTexts = tokens.map((token) => token.note).filter((note): note is string => Boolean(note));
      const picksCell = state.picks.includes(`cell:${key}`);
      const isExpected = options.result ? false : expectedCell === key;
      const markLabels = [...new Set(cellMarks.map((mark) => mark.label ?? MARK_SYMBOL[mark.kind]).filter(Boolean))];
      const tokenHtml = tokens
        .map((token) =>
          tokenMarkup(token.short, token.seat, {
            size: 'sm',
            self: token.self,
            extraClass: `${token.fallen ? 'token--fallen' : ''}${token.possible ? ' token--possible' : ''}`.trim(),
            title: `${token.name}：${token.coord}${token.note ? `（${token.note}）` : ''}${token.fallen ? '（已淘汰）' : ''}`,
          }),
        )
        .join('');
      const stackStyle = stackGridStyle(Math.max(1, tokens.length), {
        maxTokenPx,
        maxFontPx,
      });
      const staffHtml = staff
        ? `<span class="tut-staff-pips" aria-label="高度 ${staff.owners.length}">${staff.owners
            .map(
              (owner) =>
                `<i class="tut-staff-pip" style="${colorVars(owner)}"></i>`,
            )
            .join('')}<b>高度 ${staff.owners.length}</b></span>`
        : '';
      const disabled = options.result || state.phase !== 'practice';
      const cellClasses = [
        'tut-cell',
        markKinds.has('attack') && 'tut-cell--attack',
        markKinds.has('curse') && 'tut-cell--curse',
        markKinds.has('preview') && 'tut-cell--preview',
        markKinds.has('search') && 'tut-cell--search',
        markKinds.has('line') && 'tut-cell--line',
        markKinds.has('safe') && 'tut-cell--safe',
        markKinds.has('danger') && 'tut-cell--danger',
        markKinds.has('removed') && 'tut-cell--removed',
        markKinds.has('domain') && 'tut-cell--domain',
        markKinds.has('move') && 'tut-cell--move',
        markKinds.has('effect') && 'tut-cell--effect',
        isExpected && 'is-tut-expected',
        picksCell && 'is-picked',
        staff && 'has-staff',
        isPixelStaff && 'tut-cell--staff',
      ]
        .filter(Boolean)
        .join(' ');
      cells.push(`
        <button
          type="button"
          class="${cellClasses}"
          data-tut-cell="${key}"
          ${disabled ? 'disabled' : ''}
          aria-label="棋盘格 ${key}${isExpected ? '，当前需要点击' : ''}"
        >
          <span class="tut-cell-coord">${key}</span>
          ${markLabels.length ? `<span class="tut-cell-mark">${escapeHtml(markLabels.join(' '))}</span>` : ''}
          ${
            tokens.length
              ? `<span class="cell-content cell-content--stack tut-tokens${isPixelStaff ? ' tut-tokens--staff' : ''}" style="${stackStyle}">${tokenHtml}</span>`
              : ''
          }
          ${staffHtml}
          ${noteTexts.length ? `<span class="tut-cell-note">${escapeHtml([...new Set(noteTexts)].join(' · '))}</span>` : ''}
        </button>
      `);
    }
  }

  const cue = expectedControl
    ? `当前高亮：操作按钮「${lesson.controls.find((item) => item.id === expectedControl)?.label ?? expectedControl}」`
    : expectedCell
      ? `当前高亮：棋盘格 ${expectedCell.toUpperCase()}`
      : '';
  return `
    <div class="tut-board-wrap">
      <div class="tut-board-caption">
        <span>${icon('eye')} 教学视角：为了方便学习，棋盘会显示全部角色与标记</span>
        ${inBoard(1, 0) && cue ? `<b>${escapeHtml(cue)}</b>` : ''}
      </div>
      <div class="tut-board tut-board--${boardSize}${isPixelStaff ? ' tut-board--staff' : ''}" style="--tut-size:${boardSize}" role="group" aria-label="教学棋盘 ${boardSize}×${boardSize}">
        ${cells.join('')}
        ${options.fx ? renderBattleFxLayer(options.fx, boardSize) : ''}
      </div>
    </div>
  `;
}

function renderTutorialControl(
  state: TutorialState,
  control: TutorialControlDef,
): string {
  const expected = tutorialExpectedStep(state);
  const isExpected = !state.phase.startsWith('done') && expected?.control === control.id;
  const picked = state.picks.includes(`control:${control.id}`);
  const locked = state.phase !== 'practice' || control.disabled === true;
  const classes = [
    'tut-control',
    `tut-control--${control.kind ?? 'option'}`,
    isExpected && 'is-tut-expected',
    picked && 'is-picked',
    control.disabled && 'is-disabled',
  ]
    .filter(Boolean)
    .join(' ');
  return `
    <button
      type="button"
      class="${classes}"
      data-tut-control="${escapeHtml(control.id)}"
      ${locked ? 'disabled' : ''}
      aria-label="${escapeHtml(control.label)}${isExpected ? '，当前需要点击' : ''}"
    >
      ${control.icon ? `<span class="tut-control-icon">${icon(control.icon)}</span>` : ''}
      <span class="tut-control-text">
        <b>${escapeHtml(control.label)}</b>
        ${control.sub ? `<small>${escapeHtml(control.sub)}</small>` : ''}
      </span>
    </button>
  `;
}

function renderTutorialNav(state: TutorialState, def: TutorialDef): string {
  const groups: Array<{ chapter: string; items: Array<{ lesson: TutorialLesson; index: number }> }> = [];
  def.lessons.forEach((lesson, index) => {
    let group = groups.find((item) => item.chapter === lesson.chapter);
    if (!group) {
      group = { chapter: lesson.chapter, items: [] };
      groups.push(group);
    }
    group.items.push({ lesson, index });
  });
  return `
    <aside class="tutorial-nav" aria-label="教程目录">
      <div class="tutorial-nav-head">
        <span class="eyebrow">教程目录</span>
        <b>${state.completed.length} / ${def.lessons.length} 课已完成</b>
      </div>
      <div class="tutorial-nav-scroll">
        ${groups
          .map(
            (group) => `
              <section class="tutorial-nav-group">
                <h3>${escapeHtml(group.chapter)}</h3>
                <div class="tutorial-nav-list">
                  ${group.items
                    .map(({ lesson, index }) => {
                      const active = index === state.lessonIndex && state.phase !== 'finished';
                      const done = state.completed.includes(lesson.id);
                      return `<button
                        type="button"
                        class="tutorial-nav-item${active ? ' is-active' : ''}${done ? ' is-done' : ''}"
                        data-tut-action="select-lesson"
                        data-tut-lesson-index="${index}"
                        data-focus-key="tut-lesson-${index}"
                        aria-current="${active ? 'step' : 'false'}"
                      >
                        <span class="tutorial-nav-num">${done ? icon('check') : index + 1}</span>
                        <span class="tutorial-nav-title">${escapeHtml(lesson.title)}</span>
                      </button>`;
                    })
                    .join('')}
                </div>
              </section>
            `,
          )
          .join('')}
      </div>
    </aside>
  `;
}

function renderTutorialFinal(state: TutorialState): string {
  const def = TUTORIALS[state.mode];
  const otherModes = (['classic', 'schrodinger', 'staff'] as GameMode[]).filter(
    (mode) => mode !== state.mode,
  );
  return `
    <div class="tutorial-page tutorial-page--finished">
      <header class="tutorial-topbar">
        <div class="tutorial-heading">
          <span class="eyebrow">${icon('sparkles')} 新手教程 · ${def.label}</span>
          <h1>教程完成</h1>
          <p>${escapeHtml(def.title)} 的全部课程已经完成。</p>
        </div>
        <button type="button" class="btn btn-ghost" data-tut-action="exit" data-focus-key="tut-exit">
          ${icon('arrowRight')}<span>返回主界面</span>
        </button>
      </header>
      <section class="panel tutorial-finish-card">
        <div class="tutorial-finish-icon">${icon('crown')}</div>
        <h2>恭喜完成「${def.label}」新手教程！</h2>
        <p class="tutorial-finish-lead">你已亲手操作过 ${def.lessons.length} 课内容：普通操作、全部技能、死亡结算与多人模式。</p>
        <div class="tutorial-finish-prompt">
          ${icon('info')}
          <p><b>如有不理解之处，可以反复进行教程，或查看主界面的规则介绍。</b></p>
        </div>
        <div class="tutorial-finish-actions">
          <button type="button" class="btn btn-primary" data-tut-action="restart" data-focus-key="tut-restart">
            ${icon('restart')}<span>再学一遍</span>
          </button>
          <button type="button" class="btn btn-ghost" data-tut-action="rules" data-focus-key="tut-rules">
            ${icon('info')}<span>查看规则介绍</span>
          </button>
          <button type="button" class="btn btn-ghost" data-tut-action="exit" data-focus-key="tut-exit-2">
            ${icon('arrowRight')}<span>返回主界面</span>
          </button>
        </div>
        <div class="tutorial-switch-modes">
          <span>想看看其他模式的教程？</span>
          ${otherModes
            .map(
              (mode) =>
                `<button type="button" class="btn btn-ghost btn-sm" data-tut-action="switch-mode" data-tut-mode="${mode}">${icon('play')}<span>${TUTORIALS[mode].label}教程</span></button>`,
            )
            .join('')}
        </div>
      </section>
    </div>
  `;
}

export function renderTutorialView(state: TutorialState): string {
  if (state.phase === 'finished') return renderTutorialFinal(state);
  const def = TUTORIALS[state.mode];
  const lesson = currentTutorialLesson(state);
  const total = def.lessons.length;
  const index = Math.max(0, Math.min(total - 1, state.lessonIndex));
  const expected = tutorialExpectedStep(state);
  const stepCount = lesson.steps.length;
  const stepNo =
    state.phase === 'demo'
      ? state.demoStepIndex + 1
      : state.phase === 'practice'
        ? state.stepIndex + 1
        : stepCount;
  const phaseLabel =
    state.phase === 'demo'
      ? '演示中'
      : state.phase === 'practice'
        ? '轮到你操作'
        : '本课完成';
  const isDone = state.phase === 'done';
  const result = lesson.result;
  const baseBoardSize = lesson.boardSize ?? defaultTutorialBoardSize(state.mode);
  const resultBoardSize = result.boardSize ?? baseBoardSize;
  const boardSize = isDone ? resultBoardSize : baseBoardSize;
  const showDemoFx = state.phase === 'demo' && state.demoStepIndex >= lesson.steps.length - 1;
  const boardFx = isDone
    ? buildTutorialBattleFx(lesson, state.mode, boardSize, true)
    : showDemoFx
      ? buildTutorialBattleFx(lesson, state.mode, boardSize, false)
      : null;
  const boardOptions = { result: isDone ? result : null, fx: boardFx };
  const progress = Math.round(((state.completed.length) / total) * 100);
  const isLast = index + 1 >= total;

  const instruction =
    state.phase === 'demo'
      ? `正在演示（${stepNo} / ${stepCount}）：${tutorialStepLabel(lesson, expected)}`
      : state.phase === 'practice'
        ? `轮到你操作（${stepNo} / ${stepCount}）：${tutorialStepLabel(lesson, expected)}`
        : `本课完成：${result.title}`;

  const controlsHtml = lesson.controls.length
    ? `<div class="tut-controls" role="group" aria-label="本课可用操作">${lesson.controls
        .map((control) => renderTutorialControl(state, control))
        .join('')}</div>`
    : '';

  const resultHtml = isDone
    ? `
      <section class="tut-result" aria-live="polite">
        <div class="tut-result-head">
          <span class="tut-result-check">${icon('check')}</span>
          <div>
            <span class="eyebrow">操作完成</span>
            <h3>${escapeHtml(result.title)}</h3>
          </div>
        </div>
        <p class="tut-result-text">${escapeHtml(result.text)}</p>
        ${
          result.log && result.log.length
            ? `<ul class="tut-result-log">${result.log.map((line) => `<li>${icon('eye')}<span>${escapeHtml(line)}</span></li>`).join('')}</ul>`
            : ''
        }
        <div class="tut-result-actions">
          <button type="button" class="btn btn-ghost" data-tut-action="retry-lesson" data-focus-key="tut-retry">
            ${icon('restart')}<span>重看演示并再做一遍</span>
          </button>
          <button type="button" class="btn btn-primary" data-tut-action="next" data-focus-key="tut-next">
            ${icon(isLast ? 'crown' : 'arrowRight')}<span>${isLast ? '完成教程' : '进入下一课'}</span>
          </button>
        </div>
      </section>
    `
    : `
      <section class="tut-practice" aria-live="polite">
        <div class="tut-phase tut-phase--${state.phase}">
          <span class="tut-phase-chip">${state.phase === 'demo' ? icon('play') : icon('sparkles')} ${phaseLabel}</span>
          <b>${escapeHtml(instruction)}</b>
        </div>
        ${state.feedback ? `<p class="tut-feedback tut-feedback--${state.feedback.tone}">${escapeHtml(state.feedback.text)}</p>` : ''}
        ${controlsHtml}
      </section>
    `;

  return `
    <div class="tutorial-page">
      <header class="tutorial-topbar">
        <div class="tutorial-heading">
          <span class="eyebrow">${icon('sparkles')} 新手教程 · ${def.label}</span>
          <h1>${escapeHtml(def.title)}</h1>
          <p>${escapeHtml(def.intro)}</p>
        </div>
        <div class="tutorial-top-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-tut-action="retry-lesson" title="重看本课演示">
            ${icon('restart')}<span>重看演示</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-tut-action="exit" data-focus-key="tut-exit">
            ${icon('close')}<span>返回主界面</span>
          </button>
        </div>
      </header>

      <div class="tutorial-progress" aria-label="教程进度">
        <div class="tutorial-progress-bar"><span style="width:${progress}%"></span></div>
        <span>第 ${index + 1} / ${total} 课 · 已完成 ${state.completed.length} 课</span>
      </div>

      <div class="tutorial-layout">
        ${renderTutorialNav(state, def)}
        <main class="panel tutorial-stage">
          <div class="tutorial-stage-head">
            <div>
              <span class="eyebrow">${escapeHtml(lesson.chapter)} · ${escapeHtml(lesson.badge)}</span>
              <h2>${escapeHtml(lesson.title)}</h2>
            </div>
            <span class="tut-phase-chip tut-phase-chip--${state.phase}">${phaseLabel}</span>
          </div>
          <p class="tut-intro">${escapeHtml(lesson.intro)}</p>
          <div class="tut-rule">${icon('info')}<p>${escapeHtml(lesson.rule)}</p></div>
          ${renderTutorialBoard(state, lesson, boardOptions)}
          ${resultHtml}
          <div class="tutorial-stage-footer">
            <button type="button" class="btn btn-ghost btn-sm" data-tut-action="prev" ${index <= 0 ? 'disabled' : ''}>
              ${icon('chevronRight')}<span>上一课</span>
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-tut-action="next" ${isDone ? '' : 'disabled'}>
              <span>${isLast ? '完成教程' : '下一课'}</span>${icon('chevronRight')}
            </button>
          </div>
        </main>
      </div>
    </div>
  `;
}
