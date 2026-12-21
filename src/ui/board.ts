/** 棋盘渲染：6×6 主棋盘与 2×2 死斗棋盘（秘密选位、当前玩家行动、裁判全知）。 */

import {
  BOARD_SIZE,
  COL_LETTERS,
  Coord,
  DUEL_SIZE,
  GameState,
  PlayerState,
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
import { cx } from './dom';
import { colorVars, tokenMarkup } from './theme';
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
  deaths: Map<string, Array<{ name: string; seatIndex: number }>>;
};

function publicMarkHtml(
  key: string,
  marks?: BoardPublicMarks,
): { x: string; tokens: string; hasAttack: boolean; hasDeath: boolean } {
  const hasAttack = marks?.attacks.has(key) ?? false;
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
  return { x, tokens, hasAttack, hasDeath: deaths.length > 0 };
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
  switch (fx.actionType) {
    case 'shout':
      return { ...fx, skillId: null, cells: fx.cells.map((cell) => ({ ...cell })) };
    case 'flashlight':
      return { ...fx, skillId: null, from: null, to: null, target: null, cells: [] };
    case 'heavyStrike':
    case 'spikes':
      return {
        ...fx,
        skillId: null,
        cells: fx.cells.map((cell) => ({ ...cell })),
        killedIds: [...fx.killedIds],
      };
    case 'crush':
      // 只公开被攻击的格子，不公开使用者位置。
      return {
        ...fx,
        skillId: null,
        from: null,
        to: null,
        target: null,
        cells: fx.cells.map((cell) => ({ ...cell })),
        killedIds: [...fx.killedIds],
      };
    case 'normalAttack':
    case 'goldenBlade':
    case 'finisherAttack':
    case 'bow':
    case 'curse': {
      // 金刀/补刀在公开日志里不显示技能名，按普通攻击的目标格效果展示，避免泄露秘密技能。
      const publicType =
        fx.actionType === 'goldenBlade' || fx.actionType === 'finisherAttack'
          ? 'normalAttack'
          : fx.actionType;
      return {
        ...fx,
        actionType: publicType,
        skillId: null,
        from: null,
        to: null,
        target: fx.target ? { ...fx.target } : null,
        cells: fx.cells.map((cell) => ({ ...cell })),
        killedIds: [...fx.killedIds],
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
  const parts: string[] = [];

  // 所有被攻击/影响的格子：脉冲光环。
  for (const cell of fx.cells) {
    parts.push(`<span class="fx-cell-pulse" style="${styleAt(cell)}"></span>`);
  }

  // 手电光束：横/竖贯穿所选行或列。
  if (fx.actionType === 'flashlight' && fx.lineIndex !== undefined && fx.lineType) {
    if (fx.lineType === 'row') {
      const top = ((fx.lineIndex + 0.5) / size) * 100;
      parts.push(`<span class="fx-beam fx-beam--row" style="top:${top}%;"></span>`);
    } else {
      const left = ((fx.lineIndex + 0.5) / size) * 100;
      parts.push(`<span class="fx-beam fx-beam--col" style="left:${left}%;"></span>`);
    }
  }

  // 位移轨迹（了 / 走 2 步 / 疾跑）。
  if ((fx.actionType === 'le' || fx.actionType === 'walkTwo' || fx.actionType === 'sprint') && fx.from && fx.to) {
    parts.push(
      `<svg class="fx-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line class="fx-trail fx-trail--${fx.actionType}" x1="${pctX(fx.from)}" y1="${pctY(fx.from)}" x2="${pctX(fx.to)}" y2="${pctY(fx.to)}" />
      </svg>`,
    );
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
      `<svg class="fx-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line class="fx-strike fx-strike--${fx.actionType}" x1="${pctX(fx.from)}" y1="${pctY(fx.from)}" x2="${pctX(lineTarget)}" y2="${pctY(lineTarget)}" />
      </svg>`,
    );
  }

  // 以行动者为中心的光环 / 呐喊 / 护盾 / 学习奖励。
  if (fx.from) {
    if (fx.actionType === 'shout') {
      parts.push(
        `<span class="fx-shout" style="${styleAt(fx.from)}"><i></i><i></i><i></i></span>`,
        `<span class="fx-floating-label fx-floating-label--shout" style="${styleAt(fx.from)}">呐喊！</span>`,
      );
    }
    if (fx.actionType === 'invincible') {
      parts.push(`<span class="fx-shield" style="${styleAt(fx.from)}"></span>`);
    }
    if (fx.actionType === 'stun') {
      parts.push(
        `<span class="fx-stun-ring" style="${styleAt(fx.from)}"></span>`,
        `<span class="fx-floating-label fx-floating-label--stun" style="${styleAt(fx.from)}">眩晕！</span>`,
      );
    }
    if (fx.actionType === 'domain') {
      parts.push(`<span class="fx-domain-ripple" style="${styleAt(fx.from)}"></span>`);
    }
    if (fx.actionType === 'learnSkill' || fx.actionType === 'skipLearnSkill') {
      parts.push(
        `<span class="fx-learn" style="${styleAt(fx.from)}"><i></i><i></i><i></i></span>`,
        `<span class="fx-floating-label fx-floating-label--learn" style="${styleAt(fx.from)}">${
          fx.actionType === 'learnSkill' ? '秘密学习新技能' : '保留技能'
        }</span>`,
      );
    }
    if (fx.actionType === 'curse' && fx.target) {
      parts.push(`<span class="fx-curse-mark" style="${styleAt(fx.target)}">咒</span>`);
    }
    if (
      (fx.actionType === 'heavyStrike' || fx.actionType === 'spikes') &&
      !isDuelBoard
    ) {
      parts.push(`<span class="fx-impact" style="${styleAt(fx.from)}"></span>`);
    }
  }

  if (fx.killedIds.length > 0) {
    parts.push(`<span class="fx-kill-flash"></span>`);
  }

  return `<div class="board-fx-layer" data-fx="${fx.actionType}" aria-hidden="true">${parts.join('')}</div>`;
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

      cells.push(`
        <button
          type="button"
          class="${cx('cell', 'cell--pick', isSelected && 'is-selected', publicMarks.hasAttack && 'has-attack-mark', publicMarks.hasDeath && 'has-death-mark')}"
          data-action="pick-cell"
          data-coord="${key}"
          data-focus-key="pick-${key}"
          aria-label="选择 ${key} 作为${isDuel ? '死斗' : '初始'}位置"
          aria-pressed="${isSelected}"
        >
          ${cellQuadrantHtml(coord, size)}
          ${cellCoordHtml(key)}
          ${publicMarks.x}
          <span class="cell-content">${publicMarks.tokens}${token}</span>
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
): string {
  const ownPos = activePosition(actor);
  if (!ownPos) return '';
  const cells: string[] = [];

  for (const coord of allCoords(size)) {
    const key = coordKey(coord);
    const highlight = highlights.get(key);
    const isPreview = previewKeys?.has(key) ?? false;
    const isOwn = coordsEqual(ownPos, coord);
    const token = isOwn
      ? tokenMarkup(actor.name, seatIndex, {
          size: 'lg',
          self: true,
          title: `你的位置：${key}`,
        })
      : '';
    const publicMarks = publicMarkHtml(key, marks);
    const content = `${cellQuadrantHtml(coord, size)}${cellCoordHtml(key)}${publicMarks.x}<span class="cell-content">${publicMarks.tokens}${token}</span>`;

    if (highlight && highlight.interactive !== false) {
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
            isOwn && 'is-own',
            highlight.selected && 'is-selected',
            publicMarks.hasAttack && 'has-attack-mark',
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
            isOwn && 'is-own',
            highlight.selected && 'is-selected',
            publicMarks.hasAttack && 'has-attack-mark',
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
        <div class="${cx('cell', isPreview && 'is-preview', isOwn && 'is-own', publicMarks.hasAttack && 'has-attack-mark', publicMarks.hasDeath && 'has-death-mark')}" data-coord="${key}">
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
        <span class="cell-content cell-content--stack">${tokens}</span>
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
  const deaths = new Map<string, Array<{ name: string; seatIndex: number }>>();
  for (const mark of marks) {
    const key = coordKey(mark.coord);
    if (mark.kind === 'attack') {
      attacks.add(key);
    } else if (mark.playerId) {
      const seatIndex = snapshot.players.findIndex((player) => player.id === mark.playerId);
      const player = snapshot.players[seatIndex];
      if (!player) continue;
      const list = deaths.get(key) ?? [];
      list.push({ name: player.name, seatIndex });
      deaths.set(key, list);
    }
  }
  if (attacks.size === 0 && deaths.size === 0) return undefined;
  return { attacks, deaths };
}

/**
 * 对局回放棋盘：按任意一步的状态快照渲染全部存活玩家的真实位置，
 * 并遵循与局内相同的显示原则：攻击格显示「×」、阵亡玩家位置公开显示一轮。
 * 死斗阶段（选位中出现死斗站位或死斗进行中）使用 2×2 棋盘；其余时候使用 N×N 主棋盘。
 */
export function renderReplayBoard(snapshot: ReplaySnapshot, marks?: BoardPublicMarks): string {
  const hasDuelPositions = snapshot.players.some((player) => player.inDuel && !!player.duelPosition);
  const isDuel = !!snapshot.duel && (snapshot.duel.stage === 'active' || hasDuelPositions);
  const size = isDuel ? DUEL_SIZE : snapshot.boardSize;
  const publicMarks = marks ?? replayMarksForSnapshot(snapshot, isDuel);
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
    cells.push(`
      <div class="${cx(
        'cell',
        'cell--referee',
        occupants.length > 0 && 'is-occupied',
        occupants.length >= 5 && 'is-crowded',
        mark.hasAttack && 'has-attack-mark',
        mark.hasDeath && 'has-death-mark',
      )}" data-coord="${key}">
        ${cellQuadrantHtml(coord, size)}
        ${cellCoordHtml(key)}
        ${mark.x}
        <span class="cell-content cell-content--stack">${mark.tokens}${tokens}</span>
      </div>
    `);
  }

  return boardShell(
    cells.join(''),
    size,
    'board-frame--referee board-frame--replay',
    '',
    isDuel ? '对局回放：死斗 2×2 真实站位' : '对局回放：全部存活玩家真实位置',
  );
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
        <span class="cell-content cell-content--stack">${tokens}</span>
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
