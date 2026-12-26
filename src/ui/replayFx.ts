/**
 * 回放动态效果构造：把回放的每一步（执行后快照 + 上一快照 + 真实行动）
 * 还原成与战斗时相同格式的 BattleFx，供 renderReplayBoard 播放一次。
 * 对局已经结束，回放公开显示真实起点/落点/技能，因此这里不需要公开化过滤。
 */

import {
  DUEL_SIZE,
  Direction,
  LineType,
  ReplayPlayerSnapshot,
  ReplaySnapshot,
  ReplayStep,
  Coord,
} from '../engine/state';
import type { BattleFx, BattleFxTag } from './types';

/** 与 renderReplayBoard 使用同一判断：当前快照是否显示 2×2 死斗棋盘。 */
export function isReplayDuelSnapshot(snapshot: ReplaySnapshot): boolean {
  const hasDuelPositions = snapshot.players.some((player) => player.inDuel && !!player.duelPosition);
  return !!snapshot.duel && (snapshot.duel.stage === 'active' || hasDuelPositions);
}

function snapshotPosition(snapshot: ReplaySnapshot, playerId: string): Coord | null {
  const player = snapshot.players.find((item) => item.id === playerId);
  return replayPlayerPosition(player);
}

function replayPlayerPosition(player: ReplayPlayerSnapshot | undefined): Coord | null {
  if (!player) return null;
  const coord = player.inDuel ? player.duelPosition : player.position;
  return coord ? { ...coord } : null;
}

function isInside(coord: Coord, size: number): boolean {
  return coord.row >= 1 && coord.row <= size && coord.col >= 0 && coord.col < size;
}

function killedBetween(prev: ReplaySnapshot | null, next: ReplaySnapshot): string[] {
  if (!prev) return [];
  const killed: string[] = [];
  for (const player of next.players) {
    const before = prev.players.find((item) => item.id === player.id);
    if (before?.alive && !player.alive) killed.push(player.id);
  }
  return killed;
}

/** 根据回放步骤构造一次动态效果；无可用信息时返回 null。 */
export function buildReplayBattleFx(
  step: ReplayStep,
  prevSnapshot: ReplaySnapshot | null,
): BattleFx | null {
  const snapshot = step.snapshot;

  // 选位步骤：使用专用的 pick / duelPick 效果（选位光环 +「秘密选位 / 死斗选位」浮标），
  // 不能复用「领域」效果，否则回放里会被误显示为「领域展开！」。
  if (step.kind === 'pick' || step.kind === 'duelPick') {
    const coord = snapshotPosition(snapshot, step.actorId);
    const isDuel = step.kind === 'duelPick' || isReplayDuelSnapshot(snapshot);
    const boardSize = isDuel ? DUEL_SIZE : snapshot.boardSize;
    if (!coord || !isInside(coord, boardSize)) return null;
    return {
      actionType: step.kind === 'duelPick' ? 'duelPick' : 'pick',
      actorId: step.actorId,
      actorName: step.actorName,
      skillId: null,
      inDuel: isDuel,
      boardSize,
      from: { ...coord },
      to: null,
      target: { ...coord },
      cells: [{ ...coord }],
      killedIds: [],
    };
  }

  const action = step.action;
  if (!action) return null;

  const currIsDuel = isReplayDuelSnapshot(snapshot);
  const prevIsDuel = prevSnapshot ? isReplayDuelSnapshot(prevSnapshot) : false;
  const boardSize = currIsDuel ? DUEL_SIZE : snapshot.boardSize;
  const killedIds = killedBetween(prevSnapshot, snapshot);
  const actorAfter = snapshot.players.find((player) => player.id === step.actorId);
  const actorBefore = prevSnapshot?.players.find((player) => player.id === step.actorId);
  const tags: BattleFxTag[] = [];
  if (
    actorBefore?.skills.some((entry) => entry.skillId === 'stealth') &&
    (action.type === 'le' || action.type === 'walkTwo' || action.type === 'sprint')
  ) {
    tags.push('stealth');
  }
  if (
    action.type === 'walkTwo' &&
    actorBefore?.skills.some((entry) => entry.skillId === 'returnSpear')
  ) {
    tags.push('returnSpear');
  }
  if (action.type === 'le' && action.footStrengthTwo) tags.push('footStrength');
  const actorBase = {
    actionType: action.type,
    actorId: step.actorId,
    actorName: step.actorName,
    skillId: actorAfter?.skillId ?? null,
    inDuel: currIsDuel,
    boardSize,
    killedIds,
    ...(tags.length > 0 ? { tags } : {}),
  };

  // 死斗结束回到主棋盘 / 进入死斗棋盘（前后棋盘维度不同）：
  // 两个棋盘上的坐标不可直接相连，只保留击杀闪光，避免画出跨棋盘的错误轨迹。
  if (prevIsDuel !== currIsDuel) {
    if (killedIds.length === 0) return null;
    return { ...actorBase, from: null, to: null, target: null, cells: [] };
  }

  const from = prevSnapshot ? snapshotPosition(prevSnapshot, step.actorId) : null;
  let to: Coord | null = null;
  let target: Coord | null = null;
  let cells: Coord[] = [];
  let lineType: LineType | undefined;
  let lineIndex: number | undefined;
  let direction: Direction | undefined;

  switch (action.type) {
    case 'le':
    case 'walkTwo':
    case 'sprint':
      to = { ...action.to };
      cells = [{ ...action.to }];
      break;
    case 'shout':
      target = from ? { ...from } : null;
      cells = from ? [{ ...from }] : [];
      break;
    case 'flashlight':
      lineType = action.lineType;
      lineIndex = action.index;
      break;
    case 'heavyStrike':
      if (from) {
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            if (dr === 0 && dc === 0) continue;
            const cell = { row: from.row + dr, col: from.col + dc };
            if (isInside(cell, boardSize)) cells.push(cell);
          }
        }
      }
      break;
    case 'spikes': {
      const offsets = [
        [-2, 0],
        [-1, 0],
        [1, 0],
        [2, 0],
        [0, -2],
        [0, -1],
        [0, 1],
        [0, 2],
      ];
      if (from) {
        for (const [dr, dc] of offsets) {
          const cell = { row: from.row + dr, col: from.col + dc };
          if (isInside(cell, boardSize)) cells.push(cell);
        }
      }
      break;
    }
    case 'crush': {
      direction = action.direction;
      const delta: Record<Direction, [number, number]> = {
        up: [-1, 0],
        right: [0, 1],
        down: [1, 0],
        left: [0, -1],
      };
      const [dr, dc] = delta[action.direction];
      if (from) {
        for (let dist = 1; dist <= 3; dist += 1) {
          const cell = { row: from.row + dr * dist, col: from.col + dc * dist };
          if (isInside(cell, boardSize)) cells.push(cell);
        }
      }
      break;
    }
    case 'domain':
      if (from) {
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            const cell = { row: from.row + dr, col: from.col + dc };
            if (isInside(cell, boardSize)) cells.push(cell);
          }
        }
      }
      break;
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow':
    case 'curse':
      target = { ...action.target };
      cells = [{ ...action.target }];
      break;
    case 'invincible':
    case 'stun':
    case 'learnSkill':
    case 'skipLearnSkill':
    case 'searchArea':
    case 'inspectLine':
    case 'declineFinisher':
      cells = from ? [{ ...from }] : [];
      break;
  }

  return {
    ...actorBase,
    from,
    to,
    target,
    cells,
    ...(lineType ? { lineType } : {}),
    ...(lineIndex !== undefined ? { lineIndex } : {}),
    ...(direction ? { direction } : {}),
  };
}
