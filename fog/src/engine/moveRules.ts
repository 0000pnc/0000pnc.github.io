/**
 * moveRules.ts — 移动类规则：
 * - 普通操作 1「了」（足力健可改为走 2 格）；
 * - 普通操作 2「走 2 步」；
 * - 技能「疾跑」（至多 6 格）。
 *
 * 约定：
 * - 移动只看终点是否可由规定步数的正交单位步到达，路径不检查其他玩家，
 *   因此可以穿过其他玩家、停在同格（初始位置也可以重叠）。
 * - 「走 2 步」（普通操作 2）允许每一步改变方向（拐弯），但禁止第二步折返回出发点
 *   （终点不能等于出发格）。走 2 步的公开信息是【出发位置】，落点不公开。
 * - 足力健的「了」走 2 格是「了」的变体，不属于普通操作「走 2 步」；
 *   v2.0 起同样禁止第二步折返回出发点（终点不能等于出发格）。
 * - 死斗 2×2 中技能与被动全部失效：不能触发足力健，移动只使用 2×2 边界。
 * - 疾跑：终点与出发点曼哈顿距离 ≤ 6 即可（可拐弯、可不走满、可穿过/重叠）；
 *   原地也可通过「走出再折返」实现；出发位置与落点均不公开。
 * - 足力健只改变「了」的步数，不改变「了」的性质：
 *   仍然计入连续「了」，仍然不公开位置，仍然受连续「了」限制。
 * - v3.2 规则更新：缩到 2×2 后（主棋盘仅剩中央 2×2）以及死斗 2×2 中，不能连续两次使用「了」
 *   （连续「了」上限由 2 次降为 1 次）；其余棋盘仍为最多连续 2 次。
 */

import {
  BOARD_SIZE,
  Coord,
  PlayerState,
  activePosition,
  allCoords,
  boardSizeFor,
  coordsEqual,
  isInsideBoard,
  manhattan,
  orthogonalNeighbors,
} from './state';
import { playerHasSkill } from './skillRules';

export const SPRINT_MAX_STEPS = 6;

/** 普通「了」的全部合法落点：上下左右相邻 1 格。 */
export function getOneStepDestinations(from: Coord, size: number = BOARD_SIZE): Coord[] {
  return orthogonalNeighbors(from, size);
}

/** 「走 2 步」/ 足力健「了」的全部合法落点：恰好两步正交移动的所有终点。 */
export function getTwoStepDestinations(from: Coord, size: number = BOARD_SIZE): Coord[] {
  const destinations = new Map<string, Coord>();
  for (const middle of orthogonalNeighbors(from, size)) {
    for (const destination of orthogonalNeighbors(middle, size)) {
      destinations.set(`${destination.row},${destination.col}`, destination);
    }
  }
  return [...destinations.values()];
}

/**
 * 普通操作「走 2 步」的全部合法落点：恰好两步可达且不能回到出发格。
 * （2×2 死斗中只剩对角格；主棋盘上为恰好 2 步可达的其他格子。）
 */
export function getWalkTwoDestinations(from: Coord, size: number = BOARD_SIZE): Coord[] {
  return getTwoStepDestinations(from, size).filter((destination) => !coordsEqual(destination, from));
}

/** 从 from 出发，沿上下左右恰好走 2 步（可拐弯）能否到达 to。 */
export function isTwoStepReachable(from: Coord, to: Coord, size: number = BOARD_SIZE): boolean {
  return getTwoStepDestinations(from, size).some((destination) => coordsEqual(destination, to));
}

export function isOneStepReachable(from: Coord, to: Coord): boolean {
  const rowDelta = Math.abs(from.row - to.row);
  const colDelta = Math.abs(from.col - to.col);
  return rowDelta + colDelta === 1;
}

/** 连续「了」上限：普通主棋盘 2 次；缩到 2×2 后的主棋盘与死斗 2×2 均为 1 次（不能连续两次「了」）。 */
export function maxConsecutiveLe(player: Pick<PlayerState, 'inDuel'>, twoByTwoBoard = false): number {
  return player.inDuel || twoByTwoBoard ? 1 : 2;
}

/** 当前是否还能使用普通「了」（按是否处于 2×2 规则判断）。 */
export function canUseLe(
  player: Pick<PlayerState, 'inDuel' | 'consecutiveLeCount'>,
  twoByTwoBoard = false,
): boolean {
  return player.consecutiveLeCount < maxConsecutiveLe(player, twoByTwoBoard);
}

/**
 * 校验「了」。
 * @param footStrengthTwo 是否以足力健效果走 2 格（仅足力健拥有者、非死斗状态可用）
 * @param size 当前棋盘尺寸（主棋盘为自定义 N，死斗 2）
 * @param options.twoByTwoBoard 主棋盘是否已缩到 2×2（死斗由 player.inDuel 自动识别）
 * @returns 合法返回 null，否则返回面向玩家的中文错误信息。
 */
export function validateLe(
  player: PlayerState,
  to: Coord,
  footStrengthTwo: boolean,
  size: number = boardSizeFor(player),
  options: { twoByTwoBoard?: boolean } = {},
): string | null {
  const from = activePosition(player);
  if (!from) return '尚未选择初始位置，无法移动。';
  if (!isInsideBoard(to, size)) return '目标格不在棋盘内。';

  const limit = maxConsecutiveLe(player, options.twoByTwoBoard === true);
  if (player.consecutiveLeCount >= limit) {
    return limit === 1
      ? '缩到 2×2 后或死斗中不能连续两次使用「了」，本回合请选择其他行动。'
      : '不能连续三个自己的回合使用「了」，本回合请选择其他行动。';
  }

  if (footStrengthTwo) {
    if (player.inDuel) {
      return '死斗中被动技能无效，不能触发「足力健」。';
    }
    if (!playerHasSkill(player, 'footStrength')) {
      return '只有拥有「足力健」的玩家才能用「了」走 2 格。';
    }
    if (player.footStrengthUsedLastTurn) {
      return '「足力健」不能连续两个自己的回合都触发走 2 格。';
    }
    if (coordsEqual(to, from)) {
      return '足力健的「了」走 2 格也不能停在出发格，必须移动到其他格子。';
    }
    if (!isTwoStepReachable(from, to, size)) {
      return '足力健的「了」只能走到恰好 2 步可达的格子（可拐弯，不能回到出发格）。';
    }
    return null;
  }

  if (!isOneStepReachable(from, to)) {
    return '「了」只能走到上下左右相邻的 1 格。';
  }
  return null;
}

/** 校验普通操作 2「走 2 步」。 */
export function validateWalkTwo(
  player: PlayerState,
  to: Coord,
  size: number = boardSizeFor(player),
): string | null {
  const from = activePosition(player);
  if (!from) return '尚未选择初始位置，无法移动。';
  if (!isInsideBoard(to, size)) return '目标格不在棋盘内。';
  if (coordsEqual(to, from)) {
    return '「走 2 步」不能停在出发格，必须移动到其他格子。';
  }
  if (!isTwoStepReachable(from, to, size)) {
    return '「走 2 步」必须沿上下左右恰好走 2 步（可以拐弯）。';
  }
  return null;
}

/** 足力健玩家本回合是否可以选择「了」走 2 格（死斗中被动无效；连续「了」上限与普通「了」一致）。 */
export function canUseFootStrengthTwo(player: PlayerState, twoByTwoBoard = false): boolean {
  return (
    player.alive &&
    !player.inDuel &&
    playerHasSkill(player, 'footStrength') &&
    player.consecutiveLeCount < maxConsecutiveLe(player, twoByTwoBoard) &&
    !player.footStrengthUsedLastTurn
  );
}

/**
 * 疾跑的全部合法落点：与当前所在格曼哈顿距离 ≤ 6 的棋盘内格子。
 * 因为允许拐弯与穿过其他玩家，最短路径长度就是曼哈顿距离（6×6 内不会超过 10）。
 */
export function getSprintDestinations(player: PlayerState): Coord[] {
  const from = activePosition(player);
  if (!from) return [];
  return allCoords(boardSizeFor(player)).filter((coord) => manhattan(from, coord) <= SPRINT_MAX_STEPS);
}

/** 校验技能「疾跑」。 */
export function validateSprint(player: PlayerState, to: Coord): string | null {
  const from = activePosition(player);
  if (!from) return '尚未选择初始位置，无法移动。';
  if (player.inDuel) return '死斗中所有技能不可用（包括被动技能）。';
  if (!isInsideBoard(to, boardSizeFor(player))) return '目标格不在棋盘内。';
  if (manhattan(from, to) > SPRINT_MAX_STEPS) {
    return '「疾跑」一回合最多移动 6 格（可拐弯、可不走满）。';
  }
  return null;
}

/**
 * 返回移动类操作对应的全部可选落点，供 UI 高亮使用。
 * 不合法的操作返回空数组。
 */
export function getMoveDestinations(
  player: PlayerState,
  kind: 'le' | 'leFootStrength' | 'walkTwo' | 'sprint',
  options: { twoByTwoBoard?: boolean } = {},
): Coord[] {
  const from = activePosition(player);
  if (!from) return [];
  const size = boardSizeFor(player);

  if (kind === 'le') {
    if (!canUseLe(player, options.twoByTwoBoard === true)) return [];
    return getOneStepDestinations(from, size);
  }
  if (kind === 'walkTwo') {
    return getWalkTwoDestinations(from, size);
  }
  if (kind === 'sprint') {
    return player.inDuel ? [] : getSprintDestinations(player);
  }
  // 足力健走 2 格（v2.0 起同样不能回到出发格）
  if (!canUseFootStrengthTwo(player, options.twoByTwoBoard === true)) return [];
  return getWalkTwoDestinations(from, size);
}
