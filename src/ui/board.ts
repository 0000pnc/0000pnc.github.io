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

export type HighlightTone = 'move' | 'attack' | 'info' | 'curse';

export type BoardHighlight = {
  tone: HighlightTone;
  selected?: boolean;
  /** 默认 true 渲染为可点击目标；false 仅作范围预览（不可点击，如重击/尖刺/大压）。 */
  interactive?: boolean;
};

function boardShell(
  gridHtml: string,
  size: number,
  extraClass = '',
  style = '',
  label = '6×6 棋盘',
): string {
  const letters = COL_LETTERS.slice(0, size);
  const rows = Array.from({ length: size }, (_, index) => index + 1);
  return `
    <div class="board-frame${size === DUEL_SIZE ? ' board-frame--duel' : ''} ${extraClass}"${style ? ` style="${style}"` : ''}>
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

// ---------------------------------------------------------------------------
// 秘密选位棋盘（主棋盘 6×6 或死斗 2×2）
// ---------------------------------------------------------------------------

export function renderPickBoard(
  selected: Coord | null,
  picker: { name: string; seatIndex: number },
  size: number = BOARD_SIZE,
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

      cells.push(`
        <button
          type="button"
          class="${cx('cell', 'cell--pick', isSelected && 'is-selected')}"
          data-action="pick-cell"
          data-coord="${key}"
          data-focus-key="pick-${key}"
          aria-label="选择 ${key} 作为${isDuel ? '死斗' : '初始'}位置"
          aria-pressed="${isSelected}"
        >
          ${cellQuadrantHtml(coord, size)}
          ${cellCoordHtml(key)}
          <span class="cell-content">${token}</span>
        </button>
      `);
    }
  }

  return boardShell(
    cells.join(''),
    size,
    'board-frame--pick',
    colorVars(picker.seatIndex),
    `${isDuel ? '选择死斗站位的 2×2 地图' : '选择初始位置的 6×6 棋盘'}`,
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
    const content = `${cellQuadrantHtml(coord, size)}${cellCoordHtml(key)}<span class="cell-content">${token}</span>`;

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
          )}"
          data-coord="${key}"
          aria-label="${key}（技能范围）"
        >
          ${content}
        </div>
      `);
    } else {
      cells.push(`
        <div class="${cx('cell', isPreview && 'is-preview', isOwn && 'is-own')}" data-coord="${key}">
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
      : '6×6 雾中棋盘，仅显示你的位置与合法目标格',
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
  const size = isDuel ? DUEL_SIZE : BOARD_SIZE;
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
 * 对局回放棋盘：按任意一步的状态快照渲染全部存活玩家的真实位置。
 * 死斗阶段（选位中出现死斗站位或死斗进行中）使用 2×2 棋盘；其余时候使用 6×6 主棋盘。
 */
export function renderReplayBoard(snapshot: ReplaySnapshot): string {
  const hasDuelPositions = snapshot.players.some((player) => player.inDuel && !!player.duelPosition);
  const isDuel = !!snapshot.duel && (snapshot.duel.stage === 'active' || hasDuelPositions);
  const size = isDuel ? DUEL_SIZE : BOARD_SIZE;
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
    'board-frame--referee board-frame--replay',
    '',
    isDuel ? '对局回放：死斗 2×2 真实站位' : '对局回放：全部存活玩家真实位置',
  );
}
