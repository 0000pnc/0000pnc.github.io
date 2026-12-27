/**
 * modeFx.ts — 薛定谔 / 制杖模式的回放与局内动态效果构造。
 *
 * 两种模式都把「最后一步快照 + 上一步快照」还原成与经典模式相同格式的 BattleFx：
 * - 薛定谔：手电（贯穿光束 + 扫过整行/列）、搜区（扫过分区全部格子 + 分区中心扫描环）、
 *   查行列（目标行/列与行动者行/列两条光束 + 扫描环）、攻击/诅咒/击杀（目标格脉冲 + 命中/击杀闪光）；
 *   不暴露行动者真实坐标（行动者坐标不公开，from 始终为 null）。
 * - 制杖：制杖/拆杖（目标格扫描环/碎裂 + 浮标）、攻击、诅咒、击杀；replay 中额外还原移动动画。
 */

import {
  Coord,
  LineType,
  Quadrant,
  allCoords,
  coordKey,
  quadrantOf,
} from '../engine/state';
import type {
  SchrodingerReplaySnapshot,
  SchrodingerReplayStep,
} from '../engine/schrodinger';
import type { StaffReplaySnapshot, StaffReplayStep } from '../engine/staff';
import type { BattleFx, BattleFxActionType } from './types';

function cloneCoord(coord: Coord): Coord {
  return { row: coord.row, col: coord.col };
}

function inside(coord: Coord, size: number): boolean {
  return coord.row >= 1 && coord.row <= size && coord.col >= 0 && coord.col < size;
}

function lineCells(size: number, lineType: LineType, index: number): Coord[] {
  return allCoords(size).filter((coord) =>
    lineType === 'row' ? coord.row === index + 1 : coord.col === index,
  );
}

function cellsOfQuadrant(size: number, quadrant: Quadrant): Coord[] {
  return allCoords(size).filter((coord) => quadrantOf(coord, size) === quadrant);
}

function centerOfCells(cells: Coord[]): Coord | null {
  if (cells.length === 0) return null;
  return cloneCoord(cells[Math.floor(cells.length / 2)]);
}

function parseCoord(text: string): Coord | null {
  const match = /^([1-9]\d?)([a-j])$/i.exec(text.trim());
  if (!match) return null;
  return { row: Number(match[1]), col: match[2].toLowerCase().charCodeAt(0) - 97 };
}

function killedIdsBetween(
  prevPlayers: ReadonlyArray<{ id: string; alive: boolean }> | null | undefined,
  currPlayers: ReadonlyArray<{ id: string; alive: boolean }>,
): string[] {
  if (!prevPlayers) return [];
  const killed: string[] = [];
  for (const player of currPlayers) {
    const before = prevPlayers.find((item) => item.id === player.id);
    if (before?.alive && !player.alive) killed.push(player.id);
  }
  return killed;
}

// ---------------------------------------------------------------------------
// 薛定谔模式
// ---------------------------------------------------------------------------

/** 从行动标签（如「普通攻击 2b」「大压 2a、2b」）解析攻击目标，用于连续攻击同一格时的动画兜底。 */
function schroFxFromLabel(
  label: string,
  size: number,
  base: Omit<BattleFx, 'actionType'>,
): BattleFx | null {
  const trimmed = label.trim();
  const crushMatch = /^大压\s+(.+)$/.exec(trimmed);
  if (crushMatch) {
    const cells = crushMatch[1]
      .split('、')
      .map(parseCoord)
      .filter((coord): coord is Coord => !!coord && inside(coord, size));
    if (cells.length === 0) return null;
    return { ...base, actionType: 'normalAttack', target: cloneCoord(cells[0]), cells };
  }
  const single = /^(普通攻击|金刀攻击|补刀|弓箭|诅咒|重击|尖刺|回马枪→)\s*([1-9]\d?[a-j])$/i.exec(trimmed);
  if (!single) return null;
  const center = parseCoord(single[2]);
  if (!center || !inside(center, size)) return null;
  if (single[1] === '诅咒') {
    return { ...base, actionType: 'curse', target: cloneCoord(center), cells: [cloneCoord(center)] };
  }
  let cells: Coord[] = [cloneCoord(center)];
  if (single[1] === '重击') {
    cells = [cloneCoord(center)];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        if (dr === 0 && dc === 0) continue;
        const cell = { row: center.row + dr, col: center.col + dc };
        if (inside(cell, size)) cells.push(cell);
      }
    }
  } else if (single[1] === '尖刺') {
    cells = [cloneCoord(center)];
    const offsets: Array<[number, number]> = [
      [-2, 0],
      [-1, 0],
      [1, 0],
      [2, 0],
      [0, -2],
      [0, -1],
      [0, 1],
      [0, 2],
    ];
    for (const [dr, dc] of offsets) {
      const cell = { row: center.row + dr, col: center.col + dc };
      if (inside(cell, size)) cells.push(cell);
    }
  }
  return { ...base, actionType: 'normalAttack', target: cloneCoord(center), cells };
}

/** 根据薛定谔回放步骤构造一次动态效果；无可用公开信息时返回 null。 */
export function buildSchroReplayBattleFx(
  step: SchrodingerReplayStep,
  prevSnapshot: SchrodingerReplaySnapshot | null,
): BattleFx | null {
  const snapshot = step.snapshot;
  const size = snapshot.boardSize;
  const base: Omit<BattleFx, 'actionType'> = {
    actorId: step.actorId ?? 'system',
    actorName: step.actorName ?? '系统',
    skillId: null,
    inDuel: false,
    boardSize: size,
    from: null,
    to: null,
    target: null,
    cells: [],
    killedIds: killedIdsBetween(prevSnapshot?.players, snapshot.players),
  };

  // 手电：贯穿整行/列的光束 + 被照格子的脉冲 + 公开浮标（不放置行动者光晕，避免暗示其真实位置）。
  const flash = snapshot.flashlightLine;
  if (flash) {
    const cells = lineCells(size, flash.lineType, flash.index);
    return {
      ...base,
      actionType: 'flashlight',
      lineType: flash.lineType,
      lineIndex: flash.index,
      cells,
      infoAt: centerOfCells(cells),
      infoLabel: '手电！',
    };
  }

  // 搜区 / 查行列：公开报告确认的分区或双方行列。
  const info = snapshot.infoHighlight;
  if (info) {
    if (info.kind === 'quadrant') {
      const cells = cellsOfQuadrant(size, info.quadrant);
      return {
        ...base,
        actionType: 'searchArea',
        cells,
        infoAt: centerOfCells(cells),
        infoLabel: '搜区！',
      };
    }
    const targetCells = lineCells(size, info.targetLineType, info.targetIndex);
    const actorCells = lineCells(size, info.actorLineType, info.actorIndex);
    const seen = new Set<string>();
    const cells = [...targetCells, ...actorCells].filter((coord) => {
      const key = coordKey(coord);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return {
      ...base,
      actionType: 'inspectLine',
      beams: [
        { lineType: info.targetLineType, lineIndex: info.targetIndex, tone: 'target' },
        { lineType: info.actorLineType, lineIndex: info.actorIndex, tone: 'actor' },
      ],
      cells,
      infoAt: centerOfCells(targetCells),
      infoLabel: '查行列！',
    };
  }

  // 攻击 / 诅咒 / 击杀：对比上一步快照找出本步新增的公开标记。
  const prevMarks = new Set(
    (prevSnapshot?.publicMarks ?? []).map(
      (mark) =>
        `${mark.kind}:${coordKey(mark.coord)}:${mark.playerId ?? mark.label ?? ''}:${mark.expiresAtTurn ?? ''}`,
    ),
  );
  const freshMarks = snapshot.publicMarks.filter(
    (mark) =>
      mark.kind !== 'reveal' &&
      !prevMarks.has(
        `${mark.kind}:${coordKey(mark.coord)}:${mark.playerId ?? mark.label ?? ''}:${mark.expiresAtTurn ?? ''}`,
      ),
  );
  const newDeaths = freshMarks.filter((mark) => mark.kind === 'death');
  const newCurses = freshMarks.filter((mark) => mark.kind === 'curse');
  const newAttacks = freshMarks.filter((mark) => mark.kind === 'attack');
  const markCoords = (marks: typeof freshMarks): Coord[] => {
    const seen = new Set<string>();
    const coords: Coord[] = [];
    for (const mark of marks) {
      const key = coordKey(mark.coord);
      if (seen.has(key)) continue;
      seen.add(key);
      coords.push(cloneCoord(mark.coord));
    }
    return coords;
  };
  if (newCurses.length > 0) {
    const cells = markCoords([...newCurses, ...newDeaths]);
    return { ...base, actionType: 'curse', target: cloneCoord(newCurses[0].coord), cells };
  }
  if (newAttacks.length > 0 || newDeaths.length > 0) {
    const cells = markCoords([...newAttacks, ...newDeaths]);
    return { ...base, actionType: 'normalAttack', target: cloneCoord(cells[0]), cells };
  }

  // 兜底：同一格被连续攻击（公开标记坐标未变化）时，从行动标签还原公开的攻击目标。
  if (step.kind === 'action' && step.label) {
    return schroFxFromLabel(step.label, size, base);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 制杖模式
// ---------------------------------------------------------------------------

type StaffFxOptions = {
  /**
   * 是否公开全部位置（回放 / 裁判面板为 true，可播放移动/选位动画）；
   * 局内为 false：只播放公开的杖变化、攻击目标、诅咒目标与阵亡，避免泄露隐藏位置。
   */
  publicAll?: boolean;
};

function markKey(mark: { kind: string; coord: Coord; playerId?: string; label?: string }): string {
  return `${mark.kind}:${coordKey(mark.coord)}:${mark.playerId ?? mark.label ?? ''}`;
}

/** 根据制杖回放步骤构造一次动态效果；无可用信息时返回 null。 */
export function buildStaffReplayBattleFx(
  step: StaffReplayStep,
  prevSnapshot: StaffReplaySnapshot | null,
  options: StaffFxOptions = {},
): BattleFx | null {
  const snapshot = step.snapshot;
  const size = 3;
  const publicAll = options.publicAll === true;
  const currActor = snapshot.players.find((player) => player.id === step.actorId);
  const prevActor = prevSnapshot?.players.find((player) => player.id === step.actorId);
  const to = currActor?.position ? cloneCoord(currActor.position) : null;
  const from = prevActor?.position ? cloneCoord(prevActor.position) : null;

  const base: Omit<BattleFx, 'actionType'> = {
    actorId: step.actorId,
    actorName: step.actorName,
    skillId: null,
    inDuel: false,
    boardSize: size,
    from: null,
    to: null,
    target: null,
    cells: [],
    killedIds: killedIdsBetween(prevSnapshot?.players, snapshot.players),
  };

  // 杖的高度变化（制杖 +1 / 拆杖 -1）属于公开信息。
  const changedStaff: Array<{ coord: Coord; delta: number }> = [];
  for (const coord of allCoords(size)) {
    const key = coordKey(coord);
    const before = prevSnapshot?.staff[key]?.length ?? 0;
    const after = snapshot.staff[key]?.length ?? 0;
    if (after !== before) changedStaff.push({ coord, delta: after - before });
  }
  const crafted = changedStaff.find((item) => item.delta > 0);
  const dismantled = changedStaff.find((item) => item.delta < 0);
  if (crafted) {
    return {
      ...base,
      actionType: 'craftStaff',
      from: publicAll ? from : null,
      to: publicAll ? to : null,
      target: cloneCoord(crafted.coord),
      cells: [cloneCoord(crafted.coord)],
      infoAt: cloneCoord(crafted.coord),
      infoLabel: '制杖！',
    };
  }
  if (dismantled) {
    return {
      ...base,
      actionType: 'dismantleStaff',
      from: publicAll ? from : null,
      target: cloneCoord(dismantled.coord),
      cells: [cloneCoord(dismantled.coord)],
      infoAt: cloneCoord(dismantled.coord),
      infoLabel: '拆杖！',
    };
  }

  // 公开棋盘标记（攻击 / 诅咒 / 阵亡）：只取本步新增或坐标变化的标记。
  const prevMarks = new Set((prevSnapshot?.boardMarks ?? []).map(markKey));
  const fresh = snapshot.boardMarks.filter(
    (mark) => mark.kind !== 'death' && !prevMarks.has(markKey(mark)),
  );
  const freshCurses = fresh.filter((mark) => mark.kind === 'curse');
  const freshAttacks = fresh.filter((mark) => mark.kind === 'attack');
  if (freshCurses.length > 0) {
    const target = cloneCoord(freshCurses[0].coord);
    return {
      ...base,
      actionType: 'curse',
      from: publicAll ? from : null,
      target,
      cells: [target],
    };
  }
  if (freshAttacks.length > 0) {
    const cells = freshAttacks.map((mark) => cloneCoord(mark.coord));
    const target = cells[0];
    return {
      ...base,
      actionType: 'normalAttack',
      from: publicAll && from && currActor?.position && coordKey(from) === coordKey(currActor.position)
        ? { ...from }
        : null,
      target,
      cells,
    };
  }
  // 兜底：同一格被连续攻击/诅咒（公开标记坐标未变化）时，从行动标签还原目标格。
  const labelAction = /^(普通攻击|诅咒)\s*→\s*([1-9]\d?[a-j])$/i.exec(step.label.trim());
  if (labelAction) {
    const target = parseCoord(labelAction[2]);
    if (target && inside(target, size)) {
      if (labelAction[1] === '诅咒') {
        return { ...base, actionType: 'curse', from: publicAll ? from : null, target, cells: [target] };
      }
      return {
        ...base,
        actionType: 'normalAttack',
        from: publicAll ? from : null,
        target,
        cells: [target],
      };
    }
  }

  // 被攻击/诅咒格保持不变但仍有玩家阵亡（例如空格挥击后对手在别处死亡）：只播放击杀闪光。
  if (base.killedIds.length > 0) {
    return { ...base, actionType: 'normalAttack', from: null, target: null, cells: [] };
  }

  // 以下仅在公开全部位置时（回放 / 裁判）播放移动与选位动画。
  if (!publicAll) return null;
  if (step.kind === 'pick') {
    if (!to) return null;
    return {
      ...base,
      actionType: 'pick',
      from: { ...to },
      target: { ...to },
      cells: [{ ...to }],
    };
  }
  if (from && to && coordKey(from) !== coordKey(to)) {
    // 区分「了」与「走 2 步」：普通「了」、强制「了」标签以「了」/「强制『了』」开头，走 2 步以「走 2 步」开头。
    const isWalkTwo = /^走\s*2\s*步/.test(step.label.trim());
    return {
      ...base,
      actionType: isWalkTwo ? 'walkTwo' : 'le',
      from,
      to,
      cells: [{ ...to }],
    };
  }
  return null;
}

/** 供测试/其它模块复用的标签解析。 */
export { parseCoord as parseFxCoord, schroFxFromLabel };
export type { BattleFxActionType };
