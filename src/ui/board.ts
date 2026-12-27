/** 棋盘渲染：6×6 主棋盘与 2×2 死斗棋盘（秘密选位、当前玩家行动、裁判全知）。 */

import {
  BOARD_SIZE,
  COL_LETTERS,
  Coord,
  DUEL_SIZE,
  GameState,
  LineType,
  PlayerState,
  Quadrant,
  ReplayPlayerSnapshot,
  ReplaySnapshot,
  activePosition,
  allCoords,
  coordKey,
  coordsEqual,
  getAlivePlayers,
  getPlayerIndex,
  quadrantOf,
} from '../engine/state';
import { cx, escapeHtml } from './dom';
import { isReplayDuelSnapshot } from './replayFx';
import { colorVars, stackGridStyle, tokenMarkup } from './theme';
import type { BattleFx } from './types';

export type HighlightTone = 'move' | 'attack' | 'info' | 'curse';

export type BoardHighlight = {
  tone: HighlightTone;
  selected?: boolean;
  /** 默认 true 渲染为可点击目标；false 仅作范围预览（不可点击，如重击/尖刺/大压）。 */
  interactive?: boolean;
};

/**
 * 公开棋盘临时标记（只显示一轮）：
 * - attacks：被攻击过的格子 key（渲染「×」）；
 * - deaths：阵亡玩家公开位置 key → 公开显示的棋子。
 */
export type BoardPublicMarks = {
  attacks: Set<string>;
  curses: Set<string>;
  deaths: Map<string, Array<{ name: string; seatIndex: number }>>;
};

function publicMarkHtml(
  key: string,
  marks?: BoardPublicMarks,
): {
  x: string;
  curse: string;
  tokens: string;
  tokenCount: number;
  hasAttack: boolean;
  hasCurse: boolean;
  hasDeath: boolean;
} {
  const hasAttack = marks?.attacks.has(key) ?? false;
  const hasCurse = marks?.curses.has(key) ?? false;
  const deaths = marks?.deaths.get(key) ?? [];
  const tokens = deaths
    .map((item) =>
      tokenMarkup(item.name, item.seatIndex, {
        size: 'md',
        title: `${item.name}：已阵亡于此格 ${key}（公开显示一轮）`,
        extraClass: 'token--fallen',
      }),
    )
    .join('');
  const x = hasAttack
    ? `<span class="cell-attack-mark" aria-label="被攻击的格子" title="本轮被攻击的格子">×</span>`
    : '';
  // 被诅咒格只保留紫色框/紫色底，不再显示「咒」文字标记。
  const curse = '';
  return { x, curse, tokens, tokenCount: deaths.length, hasAttack, hasCurse, hasDeath: deaths.length > 0 };
}

function boardShell(
  gridHtml: string,
  size: number,
  extraClass = '',
  style = '',
  label = '6×6 棋盘',
  fxHtml = '',
): string {
  const letters = COL_LETTERS.slice(0, size);
  const rows = Array.from({ length: size }, (_, index) => index + 1);
  const frameStyle = `--board-size:${size};${style ? style : ''}`;
  return `
    <div class="board-frame${size === DUEL_SIZE ? ' board-frame--duel' : ''} ${extraClass}" style="${frameStyle}">
      <div class="board-top" aria-hidden="true">
        <span class="board-corner"></span>
        <div class="col-labels${size === DUEL_SIZE ? ' col-labels--duel' : ''}">
          ${letters.map((letter) => `<span>${letter}</span>`).join('')}
        </div>
      </div>
      <div class="board-main">
        <div class="row-labels${size === DUEL_SIZE ? ' row-labels--duel' : ''}" aria-hidden="true">
          ${rows.map((row) => `<span>${row}</span>`).join('')}
        </div>
        <div class="board-grid${size === DUEL_SIZE ? ' board-grid--duel' : ''}" role="group" aria-label="${label}">
          ${gridHtml}
          ${fxHtml}
        </div>
      </div>
    </div>
  `;
}

function cellCoordHtml(key: string): string {
  return `<span class="cell-coord" aria-hidden="true">${key}</span>`;
}

function cellQuadrantHtml(coord: Coord, size: number): string {
  if (size !== DUEL_SIZE) return '';
  return `<span class="duel-quadrant" aria-hidden="true">${quadrantOf(coord, size)}</span>`;
}

/**
 * 生成给“对手观察者”看的公开版战斗效果：
 * 人机/热座中其他玩家的行动只允许呈现公开日志已经公开的信息。
 * - 隐藏移动（了/走 2 步/疾跑）、秘密学习、无敌/眩晕/领域等不公开行动者坐标的效果一律不显示；
 * - 普通攻击/金刀/弓箭/补刀等只保留公开的攻击目标格，去掉会泄露攻击者真实位置的起点连线；
 * - 金刀/补刀在公开日志中不出现技能名，改用普通攻击的目标格效果；
 * - 呐喊广播坐标、手电光束、重击/尖刺公开自身位置、大压公开攻击格属于公开信息，可保留对应部分。
 */
export function sanitizeBattleFxForPublic(fx: BattleFx | null | undefined): BattleFx | null {
  if (!fx) return null;
  // 公开版不携带任何被动/触发标签（例如隐秘、足力健、回马枪），避免泄露秘密技能。
  const base: BattleFx = { ...fx };
  delete base.tags;
  switch (base.actionType) {
    case 'shout':
      return { ...base, skillId: null, cells: base.cells.map((cell) => ({ ...cell })) };
    case 'flashlight':
      return { ...base, skillId: null, from: null, to: null, target: null, cells: [] };
    case 'heavyStrike':
    case 'spikes':
      return {
        ...base,
        skillId: null,
        cells: base.cells.map((cell) => ({ ...cell })),
        killedIds: [...base.killedIds],
      };
    case 'crush':
      // 只公开被攻击的格子，不公开使用者位置。
      return {
        ...base,
        skillId: null,
        from: null,
        to: null,
        target: null,
        cells: base.cells.map((cell) => ({ ...cell })),
        killedIds: [...base.killedIds],
      };
    case 'normalAttack':
    case 'goldenBlade':
    case 'finisherAttack':
    case 'bow':
    case 'curse': {
      // 金刀/补刀在公开日志里不显示技能名，按普通攻击的目标格效果展示，避免泄露秘密技能。
      const publicType =
        base.actionType === 'goldenBlade' || base.actionType === 'finisherAttack'
          ? 'normalAttack'
          : base.actionType;
      return {
        ...base,
        actionType: publicType,
        skillId: null,
        from: null,
        to: null,
        target: base.target ? { ...base.target } : null,
        cells: base.cells.map((cell) => ({ ...cell })),
        killedIds: [...base.killedIds],
      };
    }
    default:
      // le / walkTwo / sprint / learnSkill / skipLearnSkill / invincible / stun / domain / 信息行动：
      // 都会通过起点/终点/站位暴露未公开的坐标，对手视角不显示动态效果。
      return null;
  }
}

/** 战斗动态效果覆盖层：基于行动前后公开可见的位置与目标格，只播放一次。 */
export function renderBattleFxLayer(fx: BattleFx | null | undefined, size: number): string {
  if (!fx) return '';
  const isDuelBoard = size === DUEL_SIZE;
  if (fx.boardSize !== size || fx.inDuel !== isDuelBoard) return '';
  const pctX = (coord: Coord): number => ((coord.col + 0.5) / size) * 100;
  const pctY = (coord: Coord): number => ((coord.row - 0.5) / size) * 100;
  const styleAt = (coord: Coord): string => `left:${pctX(coord)}%;top:${pctY(coord)}%;`;
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  const angleRad = (from: Coord, to: Coord): number => Math.atan2(to.row - from.row, to.col - from.col);
  const svgWrap = (inner: string): string =>
    `<svg class="fx-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${inner}</svg>`;
  const tags = new Set(fx.tags ?? []);
  const parts: string[] = [];

  // 所有被攻击/影响的格子：脉冲光环（按顺序略微错开）。
  for (let index = 0; index < fx.cells.length; index += 1) {
    parts.push(`<span class="fx-cell-pulse" style="${styleAt(fx.cells[index])};--fx-i:${index};"></span>`);
  }

  // 手电光束：横/竖贯穿所选行或列 + 镜头光晕（仅自己/回放可见起点）。
  if (fx.actionType === 'flashlight' && fx.lineIndex !== undefined && fx.lineType) {
    if (fx.lineType === 'row') {
      const top = ((fx.lineIndex + 0.5) / size) * 100;
      parts.push(`<span class="fx-beam fx-beam--row" style="top:${top}%;"></span>`);
    } else {
      const left = ((fx.lineIndex + 0.5) / size) * 100;
      parts.push(`<span class="fx-beam fx-beam--col" style="left:${left}%;"></span>`);
    }
  }
  if (fx.actionType === 'flashlight' && fx.from) {
    parts.push(
      `<span class="fx-beam-flare" style="${styleAt(fx.from)}"></span>`,
      `<span class="fx-floating-label fx-floating-label--flashlight" style="${styleAt(fx.from)}">手电！</span>`,
    );
  }
  // 额外公开光束（薛定谔查行列：目标行/列 + 行动者行/列）。
  for (const beam of fx.beams ?? []) {
    if (beam.lineType === 'row') {
      const top = ((beam.lineIndex + 0.5) / size) * 100;
      parts.push(
        `<span class="fx-beam fx-beam--row fx-beam--${beam.tone ?? 'target'}" style="top:${top}%;"></span>`,
      );
    } else {
      const left = ((beam.lineIndex + 0.5) / size) * 100;
      parts.push(
        `<span class="fx-beam fx-beam--col fx-beam--${beam.tone ?? 'target'}" style="left:${left}%;"></span>`,
      );
    }
  }

  // 位移轨迹（了 / 走 2 步 / 疾跑）+ 被动特化。
  if ((fx.actionType === 'le' || fx.actionType === 'walkTwo' || fx.actionType === 'sprint') && fx.from && fx.to) {
    const from = fx.from;
    const to = fx.to;
    parts.push(
      svgWrap(
        `<line class="fx-trail fx-trail--${fx.actionType}" x1="${pctX(from)}" y1="${pctY(from)}" x2="${pctX(to)}" y2="${pctY(to)}" />`,
      ),
    );
    if (fx.actionType === 'sprint') {
      for (let i = 1; i <= 4; i += 1) {
        const t = i / 5;
        parts.push(
          `<span class="fx-ghost" style="left:${lerp(pctX(from), pctX(to), t)}%;top:${lerp(pctY(from), pctY(to), t)}%;--gi:${i};"></span>`,
        );
      }
    }
    if (tags.has('footStrength')) {
      [0.25, 0.55, 0.85].forEach((t, index) => {
        parts.push(
          `<span class="fx-footprint" style="left:${lerp(pctX(from), pctX(to), t)}%;top:${lerp(pctY(from), pctY(to), t)}%;--fi:${index};"></span>`,
        );
      });
      parts.push(
        `<span class="fx-floating-label fx-floating-label--speed" style="${styleAt(to)}">足力健 · 2 格</span>`,
      );
    }
    if (tags.has('returnSpear') && fx.actionType === 'walkTwo') {
      parts.push(
        `<span class="fx-spear" style="${styleAt(from)}"><i></i></span>`,
        `<span class="fx-floating-label fx-floating-label--spear" style="${styleAt(from)}">回马枪！</span>`,
      );
    }
    if (tags.has('stealth')) {
      parts.push(
        `<span class="fx-stealth-wisp" style="${styleAt(from)}"><i></i><i></i><i></i></span>`,
        `<span class="fx-stealth-wisp fx-stealth-wisp--end" style="${styleAt(to)}"><i></i><i></i><i></i></span>`,
      );
    }
  }

  // 定向打击连线（普通攻击 / 补刀 / 金刀 / 弓箭 / 诅咒 / 大压 / 回马枪）。
  const lineTarget: Coord | null = fx.target ?? (fx.cells.length === 1 ? fx.cells[0] : null);
  if (
    fx.from &&
    lineTarget &&
    (fx.actionType === 'normalAttack' ||
      fx.actionType === 'finisherAttack' ||
      fx.actionType === 'goldenBlade' ||
      fx.actionType === 'bow' ||
      fx.actionType === 'curse' ||
      fx.actionType === 'crush' ||
      fx.actionType === 'walkTwo')
  ) {
    parts.push(
      svgWrap(
        `<line class="fx-strike fx-strike--${fx.actionType}" x1="${pctX(fx.from)}" y1="${pctY(fx.from)}" x2="${pctX(lineTarget)}" y2="${pctY(lineTarget)}" />`,
      ),
    );
  }

  // 普通攻击：命中爆裂。
  if (fx.actionType === 'normalAttack' && lineTarget) {
    parts.push(
      `<span class="fx-hit-burst" style="${styleAt(lineTarget)}"><i></i><i></i><i></i><i></i><i></i><i></i></span>`,
    );
  }

  // 补刀：交叉二连斩。
  if (fx.actionType === 'finisherAttack' && lineTarget) {
    parts.push(
      `<span class="fx-double-slash" style="${styleAt(lineTarget)}"><i></i><i></i></span>`,
      `<span class="fx-hit-burst fx-hit-burst--finisher" style="${styleAt(lineTarget)}"><i></i><i></i><i></i><i></i><i></i><i></i></span>`,
    );
  }

  // 金刀：金色弯月刀光。
  if (fx.actionType === 'goldenBlade' && fx.from && lineTarget) {
    const rot = angleRad(fx.from, lineTarget);
    parts.push(
      `<span class="fx-gold-arc" style="${styleAt(lineTarget)};--rot:${rot}rad"><i></i><i></i></span>`,
    );
  }

  // 弓箭：从行动者飞向目标格的箭矢 + 命中冲击。
  if (fx.actionType === 'bow' && fx.from && fx.target) {
    const from = fx.from;
    const target = fx.target;
    const rot = angleRad(from, target);
    parts.push(
      `<span class="fx-arrow" style="--fx:${pctX(from)}%;--fy:${pctY(from)}%;--tx:${pctX(target)}%;--ty:${pctY(target)}%;--rot:${rot}rad"><i class="fx-arrow-shaft"></i><i class="fx-arrow-head"></i><i class="fx-arrow-fletch"></i></span>`,
      `<span class="fx-arrow-hit" style="${styleAt(target)}"><i></i><i></i></span>`,
    );
  }

  // 诅咒：目标格整格染成紫色并浮现咒印。
  if (fx.actionType === 'curse' && fx.target) {
    parts.push(`<span class="fx-curse-cell" style="${styleAt(fx.target)}"><i></i><i></i></span>`);
  }

  // 重击：以行动者为中心的地震冲击波 + 12 道放射裂纹。
  if (fx.actionType === 'heavyStrike' && fx.from) {
    const from = fx.from;
    parts.push(`<span class="fx-shockwave" style="${styleAt(from)}"><i></i><i></i><i></i></span>`);
    const cx = pctX(from);
    const cy = pctY(from);
    const span = 100 / size;
    const clamp = (value: number): number => Math.max(0, Math.min(100, value));
    const rays = Array.from({ length: 12 }, (_, index) => {
      const angle = ((index * 30 - 90) * Math.PI) / 180;
      const r1 = span * 0.5;
      const r2 = span * (index % 2 === 0 ? 1.45 : 1.05);
      return `<line class="fx-heavy-ray" x1="${clamp(cx + Math.cos(angle) * r1).toFixed(2)}" y1="${clamp(cy + Math.sin(angle) * r1).toFixed(2)}" x2="${clamp(cx + Math.cos(angle) * r2).toFixed(2)}" y2="${clamp(cy + Math.sin(angle) * r2).toFixed(2)}" pathLength="1" style="--ri:${index};" />`;
    }).join('');
    parts.push(svgWrap(`<g class="fx-heavy-rays">${rays}</g>`));
    if (!isDuelBoard) parts.push(`<span class="fx-impact" style="${styleAt(from)}"></span>`);
  }

  // 尖刺：每个被攻击格冒出多根尖刺。
  if (fx.actionType === 'spikes') {
    for (const cell of fx.cells) {
      parts.push(
        `<span class="fx-spike-patch" style="${styleAt(cell)}"><i></i><i></i><i></i><i></i></span>`,
      );
    }
    if (fx.from && !isDuelBoard) {
      parts.push(`<span class="fx-impact" style="${styleAt(fx.from)}"></span>`);
    }
  }

  // 大压：朝指定方向推出三道压力箭头，末端产生重压冲击。
  if (fx.actionType === 'crush' && fx.from && fx.direction) {
    const deg = { right: 0, down: 90, left: 180, up: -90 }[fx.direction];
    parts.push(
      `<span class="fx-crush-wave" style="${styleAt(fx.from)};--rot:${deg}deg"><i></i><i></i><i></i></span>`,
    );
    const last = fx.cells[fx.cells.length - 1];
    if (last) {
      parts.push(`<span class="fx-crush-impact" style="${styleAt(last)}"><i></i><i></i></span>`);
    }
  }

  // 以行动者为中心的光环 / 呐喊 / 护盾 / 眩晕 / 领域 / 学习奖励 / 信息扫描。
  if (fx.from) {
    if (fx.actionType === 'shout') {
      parts.push(
        `<span class="fx-shout" style="${styleAt(fx.from)}"><i></i><i></i><i></i></span>`,
        `<span class="fx-floating-label fx-floating-label--shout" style="${styleAt(fx.from)}">呐喊！</span>`,
      );
    }
    if (fx.actionType === 'invincible') {
      parts.push(
        `<span class="fx-shield" style="${styleAt(fx.from)}"><i></i></span>`,
        `<span class="fx-floating-label fx-floating-label--shield" style="${styleAt(fx.from)}">无敌！</span>`,
      );
    }
    if (fx.actionType === 'stun') {
      parts.push(
        `<span class="fx-stun-ring" style="${styleAt(fx.from)}"></span>`,
        `<span class="fx-stun-orbit" style="${styleAt(fx.from)}"><i>✦</i><i>✦</i><i>✦</i></span>`,
        `<span class="fx-floating-label fx-floating-label--stun" style="${styleAt(fx.from)}">眩晕！</span>`,
      );
    }
    if (fx.actionType === 'domain') {
      const zoneWidth = (3 / size) * 100;
      const zoneLeft = ((fx.from.col - 1) / size) * 100;
      const zoneTop = ((fx.from.row - 2) / size) * 100;
      parts.push(
        `<span class="fx-domain-zone" style="left:${zoneLeft}%;top:${zoneTop}%;width:${zoneWidth}%;height:${zoneWidth}%;"><i></i></span>`,
        `<span class="fx-domain-ripple" style="${styleAt(fx.from)}"></span>`,
        `<span class="fx-floating-label fx-floating-label--domain" style="${styleAt(fx.from)}">领域展开！</span>`,
      );
    }
    if (fx.actionType === 'pick' || fx.actionType === 'duelPick') {
      parts.push(
        `<span class="fx-pick-ring" style="${styleAt(fx.from)}"></span>`,
        `<span class="fx-floating-label fx-floating-label--pick" style="${styleAt(fx.from)}">${
          fx.actionType === 'duelPick' ? '死斗选位' : '秘密选位'
        }</span>`,
      );
    }
    if (fx.actionType === 'learnSkill' || fx.actionType === 'skipLearnSkill') {
      parts.push(
        `<span class="fx-learn" style="${styleAt(fx.from)}"><i></i><i></i><i></i></span>`,
        `<span class="fx-floating-label fx-floating-label--learn" style="${styleAt(fx.from)}">${
          fx.actionType === 'learnSkill' ? '秘密学习新技能' : '保留技能'
        }</span>`,
      );
    }
    if (fx.actionType === 'searchArea' || fx.actionType === 'inspectLine') {
      parts.push(
        `<span class="fx-scan" style="${styleAt(fx.from)}"><i></i><i></i><i></i></span>`,
        `<span class="fx-floating-label fx-floating-label--info" style="${styleAt(fx.from)}">${
          fx.actionType === 'searchArea' ? '搜区！' : '查行列！'
        }</span>`,
      );
    }
    if (fx.actionType === 'declineFinisher') {
      parts.push(
        `<span class="fx-floating-label fx-floating-label--info" style="${styleAt(fx.from)}">放弃补刀</span>`,
      );
    }
  }

  // 不公开行动者位置的信息行动 / 制杖模式效果：扫描环与浮标放在公开结果区域。
  if (fx.infoAt) {
    const defaultLabels: Partial<Record<BattleFx['actionType'], string>> = {
      searchArea: '搜区！',
      inspectLine: '查行列！',
      flashlight: '手电！',
      craftStaff: '制杖！',
      dismantleStaff: '拆杖！',
    };
    const label = fx.infoLabel ?? defaultLabels[fx.actionType];
    if (
      fx.actionType === 'searchArea' ||
      fx.actionType === 'inspectLine' ||
      fx.actionType === 'craftStaff'
    ) {
      parts.push(`<span class="fx-scan" style="${styleAt(fx.infoAt)}"><i></i><i></i><i></i></span>`);
    }
    if (fx.actionType === 'dismantleStaff') {
      parts.push(
        `<span class="fx-hit-burst" style="${styleAt(fx.infoAt)}"><i></i><i></i><i></i><i></i><i></i><i></i></span>`,
      );
    }
    if (label) {
      parts.push(
        `<span class="fx-floating-label fx-floating-label--info" style="${styleAt(fx.infoAt)}">${escapeHtml(label)}</span>`,
      );
    }
  }

  if (fx.killedIds.length > 0) {
    parts.push(`<span class="fx-kill-flash"></span>`);
  }

  return `<div class="board-fx-layer" data-fx="${fx.actionType}" style="--fx-size:${size};" aria-hidden="true">${parts.join('')}</div>`;
}

// ---------------------------------------------------------------------------
// 秘密选位棋盘（主棋盘 6×6 或死斗 2×2）
// ---------------------------------------------------------------------------

export function renderPickBoard(
  selected: Coord | null,
  picker: { name: string; seatIndex: number },
  size: number = BOARD_SIZE,
  marks?: BoardPublicMarks,
  fx?: BattleFx | null,
): string {
  const cells: string[] = [];
  const isDuel = size === DUEL_SIZE;

  for (let row = 1; row <= size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const coord: Coord = { row, col };
      const key = coordKey(coord);
      const isSelected = coordsEqual(selected, coord);
      const token = isSelected
        ? tokenMarkup(picker.name, picker.seatIndex, {
            size: 'lg',
            title: `${picker.name} 的${isDuel ? '死斗' : '初始'}位置：${key}`,
          })
        : '';
      const publicMarks = publicMarkHtml(key, marks);
      const stackCount = publicMarks.tokenCount + (token ? 1 : 0);

      cells.push(`
        <button
          type="button"
          class="${cx('cell', 'cell--pick', isSelected && 'is-selected', publicMarks.hasAttack && 'has-attack-mark', publicMarks.hasCurse && 'has-curse-mark', publicMarks.hasDeath && 'has-death-mark')}"
          data-action="pick-cell"
          data-coord="${key}"
          data-focus-key="pick-${key}"
          aria-label="选择 ${key} 作为${isDuel ? '死斗' : '初始'}位置"
          aria-pressed="${isSelected}"
        >
          ${cellQuadrantHtml(coord, size)}
          ${cellCoordHtml(key)}
          ${publicMarks.x}${publicMarks.curse}
          <span class="cell-content cell-content--stack" style="${stackGridStyle(stackCount)}">${publicMarks.tokens}${token}</span>
        </button>
      `);
    }
  }

  return boardShell(
    cells.join(''),
    size,
    'board-frame--pick',
    colorVars(picker.seatIndex),
    `${isDuel ? '选择死斗站位的 2×2 地图' : `选择初始位置的 ${size}×${size} 棋盘`}`,
    renderBattleFxLayer(fx, size),
  );
}

// ---------------------------------------------------------------------------
// 当前玩家行动棋盘：只渲染自己的棋子，不把其他玩家放进 DOM
// ---------------------------------------------------------------------------

export function renderTurnBoard(
  actor: PlayerState,
  seatIndex: number,
  highlights: Map<string, BoardHighlight>,
  previewKeys?: Set<string>,
  size: number = BOARD_SIZE,
  marks?: BoardPublicMarks,
  fx?: BattleFx | null,
  /** 经典模式缩圈（v3.2）：已缩掉的格子与下一批即将缩掉的格子（仅主棋盘；死斗 2×2 不受影响）。 */
  shrink?: { removedKeys?: Set<string>; shrinkPreviewKeys?: Set<string> },
): string {
  const ownPos = activePosition(actor);
  if (!ownPos) return '';
  const cells: string[] = [];
  const isDuelBoard = size === DUEL_SIZE;

  for (const coord of allCoords(size)) {
    const key = coordKey(coord);
    const highlight = highlights.get(key);
    const isPreview = previewKeys?.has(key) ?? false;
    const isRemoved = !isDuelBoard && (shrink?.removedKeys?.has(key) ?? false);
    const isShrinkPreview =
      !isDuelBoard && !isRemoved && (shrink?.shrinkPreviewKeys?.has(key) ?? false);
    const isOwn = coordsEqual(ownPos, coord);
    const token = isOwn
      ? tokenMarkup(actor.name, seatIndex, {
          size: 'lg',
          self: true,
          title: `你的位置：${key}`,
        })
      : '';
    const publicMarks = publicMarkHtml(key, marks);
    const stackCount = publicMarks.tokenCount + (token ? 1 : 0);
    const content = `${cellQuadrantHtml(coord, size)}${cellCoordHtml(key)}${publicMarks.x}${publicMarks.curse}<span class="cell-content cell-content--stack" style="${stackGridStyle(stackCount)}">${publicMarks.tokens}${token}</span>`;

    if (highlight && highlight.interactive !== false && !isRemoved) {
      const toneLabel =
        highlight.tone === 'attack'
          ? '攻击'
          : highlight.tone === 'curse'
            ? '诅咒'
            : highlight.tone === 'info'
              ? '选择'
              : '移动';
      cells.push(`
        <button
          type="button"
          class="${cx(
            'cell',
            'cell--target',
            `hl-${highlight.tone}`,
            isPreview && 'is-preview',
            isShrinkPreview && 'is-shrink-preview',
            isOwn && 'is-own',
            highlight.selected && 'is-selected',
            publicMarks.hasAttack && 'has-attack-mark',
            publicMarks.hasCurse && 'has-curse-mark',
            publicMarks.hasDeath && 'has-death-mark',
          )}"
          data-action="board-target"
          data-coord="${key}"
          data-focus-key="cell-${key}"
          aria-label="${toneLabel}目标格 ${key}${isOwn ? '（你当前所在格）' : ''}"
          aria-pressed="${highlight.selected === true}"
        >
          ${content}
        </button>
      `);
    } else if (highlight) {
      // 范围预览：不可点击。
      cells.push(`
        <div
          class="${cx(
            'cell',
            'cell--preview',
            'is-preview',
            `hl-${highlight.tone}`,
            isShrinkPreview && 'is-shrink-preview',
            isRemoved && 'is-removed',
            isOwn && 'is-own',
            highlight.selected && 'is-selected',
            publicMarks.hasAttack && 'has-attack-mark',
            publicMarks.hasCurse && 'has-curse-mark',
            publicMarks.hasDeath && 'has-death-mark',
          )}"
          data-coord="${key}"
          aria-label="${key}（技能范围）"
        >
          ${content}
        </div>
      `);
    } else {
      cells.push(`
        <div class="${cx('cell', isPreview && 'is-preview', isShrinkPreview && 'is-shrink-preview', isRemoved && 'is-removed', isOwn && 'is-own', publicMarks.hasAttack && 'has-attack-mark', publicMarks.hasCurse && 'has-curse-mark', publicMarks.hasDeath && 'has-death-mark')}" data-coord="${key}">
          ${content}
        </div>
      `);
    }
  }

  return boardShell(
    cells.join(''),
    size,
    'board-frame--turn',
    colorVars(seatIndex),
    size === DUEL_SIZE
      ? '2×2 死斗棋盘，仅显示你的位置与合法目标格'
      : `${size}×${size} 雾中棋盘，仅显示你的位置与合法目标格`,
    renderBattleFxLayer(fx, size),
  );
}

// ---------------------------------------------------------------------------
// 裁判全知棋盘
// ---------------------------------------------------------------------------

export function buildTokensByCoord(
  state: GameState,
): Map<string, Array<{ player: PlayerState; seatIndex: number }>> {
  const map = new Map<string, Array<{ player: PlayerState; seatIndex: number }>>();
  const wantDuel = state.phase === 'duel';
  for (const player of getAlivePlayers(state)) {
    if (player.inDuel !== wantDuel) continue;
    const pos = activePosition(player);
    if (!pos) continue;
    const key = coordKey(pos);
    const list = map.get(key) ?? [];
    list.push({ player, seatIndex: getPlayerIndex(state, player.id) });
    map.set(key, list);
  }
  return map;
}

export function renderRefereeBoard(state: GameState): string {
  const isDuel = state.phase === 'duel' && !!state.duel;
  const size = isDuel ? DUEL_SIZE : state.boardSize;
  const byCoord = buildTokensByCoord(state);
  const cells: string[] = [];

  for (const coord of allCoords(size)) {
    const key = coordKey(coord);
    const occupants = byCoord.get(key) ?? [];
    const tokens = occupants
      .map(({ player, seatIndex }) =>
        tokenMarkup(player.name, seatIndex, {
          size: 'sm',
          title: `${player.name}：${key}`,
        }),
      )
      .join('');
    cells.push(`
      <div class="${cx(
        'cell',
        'cell--referee',
        occupants.length > 0 && 'is-occupied',
        occupants.length >= 5 && 'is-crowded',
      )}" data-coord="${key}">
        ${cellQuadrantHtml(coord, size)}
        ${cellCoordHtml(key)}
        <span class="cell-content cell-content--stack" style="${stackGridStyle(occupants.length)}">${tokens}</span>
      </div>
    `);
  }

  return boardShell(
    cells.join(''),
    size,
    'board-frame--referee',
    '',
    isDuel ? '裁判视角：死斗参与者 2×2 真实站位' : '裁判视角：全部存活玩家真实位置',
  );
}

/**
 * 从回放快照中提取当前棋盘（主棋盘或死斗 2×2）仍在显示期内的公开临时标记：
 * 攻击「×」与阵亡玩家位置公开，显示规则与局内完全一致（按快照的回合序号判断一轮）。
 */
export function replayMarksForSnapshot(
  snapshot: ReplaySnapshot,
  isDuel: boolean,
): BoardPublicMarks | undefined {
  const scope = isDuel ? 'duel' : 'main';
  const marks = snapshot.boardMarks.filter(
    (mark) => mark.scope === scope && snapshot.turnNumber < mark.expiresAtTurn,
  );
  if (marks.length === 0) return undefined;
  const attacks = new Set<string>();
  const curses = new Set<string>();
  const deaths = new Map<string, Array<{ name: string; seatIndex: number }>>();
  for (const mark of marks) {
    const key = coordKey(mark.coord);
    if (mark.kind === 'attack') {
      attacks.add(key);
    } else if (mark.kind === 'curse') {
      curses.add(key);
    } else if (mark.playerId) {
      const seatIndex = snapshot.players.findIndex((player) => player.id === mark.playerId);
      const player = snapshot.players[seatIndex];
      if (!player) continue;
      const list = deaths.get(key) ?? [];
      list.push({ name: player.name, seatIndex });
      deaths.set(key, list);
    }
  }
  if (attacks.size === 0 && curses.size === 0 && deaths.size === 0) return undefined;
  return { attacks, curses, deaths };
}

/**
 * 对局回放棋盘：按任意一步的状态快照渲染全部存活玩家的真实位置，
 * 并遵循与局内相同的显示原则：攻击格显示「×」、阵亡玩家位置公开显示一轮。
 * 死斗阶段（选位中出现死斗站位或死斗进行中）使用 2×2 棋盘；其余时候使用 N×N 主棋盘。
 */
export type InfoBoardHighlight =
  | {
      kind: 'quadrant';
      quadrant: Quadrant;
      label: string;
      tone?: 'target' | 'actor';
    }
  | {
      kind: 'line';
      lineType: LineType;
      /** 行/列均为 0 起的序号（与 infoRules 的 index 约定一致）。 */
      index: number;
      label: string;
      tone?: 'target' | 'actor';
    };

/**
 * 搜区 / 查行列的信息结果标注层：
 * - 搜区：高亮被搜玩家所在分区并标注玩家名；
 * - 查行列：同时高亮被问目标所在的行/列与询问者公开的相反行/列。
 * 使用 `.board-fx-layer` 类，配合 render() 的旧层移除逻辑在每一步重新播放。
 */
export function renderInfoHighlightLayer(highlights: InfoBoardHighlight[], size: number): string {
  if (highlights.length === 0) return '';
  const parts = highlights
    .map((item) => {
      let left = 0;
      let top = 0;
      let width = 100;
      let height = 100;
      if (item.kind === 'quadrant') {
        const half = size / 2;
        const topHalf = item.quadrant === '左上' || item.quadrant === '右上';
        const leftHalf = item.quadrant === '左上' || item.quadrant === '左下';
        left = leftHalf ? 0 : (half / size) * 100;
        top = topHalf ? 0 : (half / size) * 100;
        width = (half / size) * 100;
        height = (half / size) * 100;
      } else if (item.lineType === 'row') {
        top = (item.index / size) * 100;
        height = 100 / size;
      } else {
        left = (item.index / size) * 100;
        width = 100 / size;
      }
      return `<span class="info-highlight info-highlight--${item.kind} info-highlight--${item.tone ?? 'target'}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%;"><b>${escapeHtml(item.label)}</b></span>`;
    })
    .join('');
  // 不使用 `.board-fx-layer`：该层在每次 render 前会被清除，导致局内每次报告回答都重播闪烁动画。
  return `<div class="info-highlight-layer" data-fx="info" style="--fx-size:${size};" aria-hidden="true">${parts}</div>`;
}

export function renderReplayBoard(
  snapshot: ReplaySnapshot,
  marks?: BoardPublicMarks,
  fx?: BattleFx | null,
  infoHtml = '',
): string {
  const isDuel = isReplayDuelSnapshot(snapshot);
  const size = isDuel ? DUEL_SIZE : snapshot.boardSize;
  const publicMarks = marks ?? replayMarksForSnapshot(snapshot, isDuel);
  // 经典模式缩圈（v3.2）：主棋盘已缩掉的格子（斜纹）与下一批将缩掉的格子（琥珀虚线）。
  const removedKeys = isDuel ? new Set<string>() : new Set((snapshot.removedCells ?? []).map(coordKey));
  const shrinkPreviewKeys = isDuel
    ? new Set<string>()
    : new Set((snapshot.nextShrinkCells ?? []).map(coordKey));
  const byCoord = new Map<string, Array<{ player: ReplayPlayerSnapshot; seatIndex: number }>>();

  snapshot.players.forEach((player, seatIndex) => {
    if (!player.alive) return;
    const pos = isDuel
      ? player.inDuel
        ? player.duelPosition
        : undefined
      : player.inDuel
        ? undefined
        : player.position;
    if (!pos) return;
    const key = coordKey(pos);
    const list = byCoord.get(key) ?? [];
    list.push({ player, seatIndex });
    byCoord.set(key, list);
  });

  const cells: string[] = [];
  for (const coord of allCoords(size)) {
    const key = coordKey(coord);
    const occupants = byCoord.get(key) ?? [];
    const mark = publicMarkHtml(key, publicMarks);
    const tokens = occupants
      .map(({ player, seatIndex }) =>
        tokenMarkup(player.name, seatIndex, {
          size: 'sm',
          title: `${player.name}：${key}`,
        }),
      )
      .join('');
    const replayStackCount = occupants.length + (publicMarks?.deaths.get(key)?.length ?? 0);
    const isRemoved = removedKeys.has(key);
    cells.push(`
      <div class="${cx(
        'cell',
        'cell--referee',
        occupants.length > 0 && 'is-occupied',
        occupants.length >= 5 && 'is-crowded',
        mark.hasAttack && 'has-attack-mark',
        mark.hasCurse && 'has-curse-mark',
        mark.hasDeath && 'has-death-mark',
        isRemoved && 'is-removed',
        !isRemoved && shrinkPreviewKeys.has(key) && 'is-shrink-preview',
      )}" data-coord="${key}">
        ${cellQuadrantHtml(coord, size)}
        ${cellCoordHtml(key)}
        ${mark.x}${mark.curse}
        <span class="cell-content cell-content--stack" style="${stackGridStyle(replayStackCount)}">${mark.tokens}${tokens}</span>
      </div>
    `);
  }

  return boardShell(
    cells.join(''),
    size,
    'board-frame--referee board-frame--replay',
    '',
    isDuel ? '对局回放：死斗 2×2 真实站位' : '对局回放：全部存活玩家真实位置',
    `${renderBattleFxLayer(fx, size)}${infoHtml}`,
  );
}

export type SpectateFxTone =
  | 'attack'
  | 'curse'
  | 'death'
  | 'move'
  | 'staff'
  | 'reveal'
  | 'shrink';
export type SpectateFxMark = { coord: Coord; tone: SpectateFxTone };

/**
 * 仅剩 AI 玩家时的观战/自动对局动态效果层：按快照差异高亮本步发生变化的格子，
 * 并显示本步操作结果标签。复用 `.board-fx-layer` 类，使每次 render 都会重新播放动画。
 */
export function renderSpectateFxLayer(
  marks: SpectateFxMark[],
  size: number,
  label?: string,
): string {
  if (marks.length === 0 && !label) return '';
  const seen = new Set<string>();
  const cells = marks
    .filter((mark) => {
      if (mark.coord.row < 1 || mark.coord.row > size || mark.coord.col < 0 || mark.coord.col >= size) {
        return false;
      }
      const key = `${mark.tone}:${coordKey(mark.coord)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((mark) => {
      const left = (mark.coord.col / size) * 100;
      const top = ((mark.coord.row - 1) / size) * 100;
      const width = 100 / size;
      return `<span class="spectate-fx-cell spectate-fx-cell--${mark.tone}" style="left:${left}%;top:${top}%;width:${width}%;height:${width}%;"></span>`;
    })
    .join('');
  return `<div class="board-fx-layer spectate-fx-layer" data-fx="spectate" style="--fx-size:${size};" aria-hidden="true">${cells}${
    label ? `<span class="spectate-fx-label">${escapeHtml(label)}</span>` : ''
  }</div>`;
}

/** 对局结束时展示全部玩家（含已淘汰者）最后所在位置的公开棋盘。 */
export function renderFinalRevealBoard(state: GameState): string {
  const size = state.boardSize;
  const byCoord = new Map<string, Array<{ player: PlayerState; seatIndex: number; dead: boolean }>>();
  state.players.forEach((player, seatIndex) => {
    if (!player.position) return;
    const key = coordKey(player.position);
    const list = byCoord.get(key) ?? [];
    list.push({ player, seatIndex, dead: !player.alive });
    byCoord.set(key, list);
  });

  const cells: string[] = [];
  for (const coord of allCoords(size)) {
    const key = coordKey(coord);
    const occupants = byCoord.get(key) ?? [];
    const hasDead = occupants.some((item) => item.dead);
    const tokens = occupants
      .map(({ player, seatIndex, dead }) =>
        tokenMarkup(player.name, seatIndex, {
          size: 'sm',
          title: `${player.name}：${key}${dead ? '（已淘汰）' : ''}`,
          extraClass: dead ? 'token--fallen' : '',
        }),
      )
      .join('');
    cells.push(`
      <div class="${cx(
        'cell',
        'cell--referee',
        occupants.length > 0 && 'is-occupied',
        hasDead && 'cell--fallen',
        occupants.length >= 5 && 'is-crowded',
      )}" data-coord="${key}">
        ${cellCoordHtml(key)}
        <span class="cell-content cell-content--stack" style="${stackGridStyle(occupants.length)}">${tokens}</span>
      </div>
    `);
  }

  return boardShell(
    cells.join(''),
    size,
    'board-frame--referee board-frame--final',
    '',
    `对局结束：全部玩家位置（${size}×${size}）`,
  );
}
