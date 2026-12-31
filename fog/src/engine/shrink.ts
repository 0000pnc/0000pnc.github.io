/**
 * shrink.ts — 缩圈（战场逐渐收缩到中央 2×2）的共享规则。
 *
 * 经典模式与薛定谔模式共用同一套批次：逐层（外→内）先缩 4 个角，再缩与角正交相邻的 8 格，
 * 再按中心对称每次缩 8 格；4×4 也会继续缩（先 4 角再剩余 8 格），最终保留中央 2×2。
 * 两个模式的触发节奏也一致：按初始行动顺序首位存活玩家的第 9 个自己的回合开始前首次缩圈，
 * 之后每 2 轮一批，提前两轮预警。
 */

import { Coord, allCoords, coordKey, orthogonalNeighbors } from './state';

/** 最终安全区边长（中央 2×2）。 */
export const SHRINK_FINAL_SIZE = 2;
/** 缩圈初始轮数：首位存活玩家的第 SHRINK_INITIAL_ROUNDS + 1 个自己的回合开始前首次缩圈。 */
export const SHRINK_INITIAL_ROUNDS = 8;
/** 每批缩圈之间的轮数间隔。 */
export const SHRINK_ROUND_STEP = 2;

/** 生成缩圈批次：逐层（外→内）先 4 个角，再与角正交相邻的 8 格，再每次 8 格；最终留下中央 2×2。 */
export function generateShrinkBatches(boardSize: number): Coord[][] {
  const batches: Coord[][] = [];
  // 4×4 也会继续缩圈：先缩 4 个角，再缩剩下 8 格，最终保留中央 2×2。
  const layers = Math.max(0, boardSize / 2 - 1);
  for (let layer = 0; layer < layers; layer += 1) {
    const min = 1 + layer;
    const max = boardSize - layer;
    const ring: Coord[] = [];
    const ringKeys = new Set<string>();
    const add = (row: number, col: number): void => {
      if (row < min || row > max || col < min - 1 || col > max - 1) return;
      const coord = { row, col };
      const key = coordKey(coord);
      if (ringKeys.has(key)) return;
      ringKeys.add(key);
      ring.push(coord);
    };
    // 顺时针收集当前外圈
    for (let col = min - 1; col <= max - 1; col += 1) add(min, col);
    for (let row = min + 1; row <= max; row += 1) add(row, max - 1);
    for (let col = max - 2; col >= min - 1; col -= 1) add(max, col);
    for (let row = max - 1; row >= min + 1; row -= 1) add(row, min - 1);

    const corners: Coord[] = [
      { row: min, col: min - 1 },
      { row: min, col: max - 1 },
      { row: max, col: min - 1 },
      { row: max, col: max - 1 },
    ];
    batches.push(corners);
    const removed = new Set<string>(corners.map(coordKey));
    // 与四个角正交相邻的 8 个格子
    const adjacent: Coord[] = [];
    for (const corner of corners) {
      for (const neighbor of orthogonalNeighbors(corner, boardSize)) {
        if (!ringKeys.has(coordKey(neighbor))) continue;
        if (removed.has(coordKey(neighbor))) continue;
        removed.add(coordKey(neighbor));
        adjacent.push(neighbor);
      }
    }
    if (adjacent.length > 0) batches.push(adjacent);
    // 当前外圈剩余格子按中心对称配对，每批取 4 对（8 格）：
    // 每一批都关于棋盘中心 180° 对称，且与预警/回放快照中的 nextShrinkCells 完全一致。
    const remaining = ring.filter((coord) => !removed.has(coordKey(coord)));
    const visited = new Set<string>();
    const oppositePairs: Coord[][] = [];
    for (const cell of remaining) {
      const key = coordKey(cell);
      if (visited.has(key)) continue;
      visited.add(key);
      const opposite: Coord = {
        row: boardSize + 1 - cell.row,
        col: boardSize - 1 - cell.col,
      };
      const oppositeKey = coordKey(opposite);
      if (oppositeKey === key) {
        oppositePairs.push([cell]);
        continue;
      }
      visited.add(oppositeKey);
      oppositePairs.push([cell, opposite]);
    }
    for (let i = 0; i < oppositePairs.length; i += 4) {
      const batch = oppositePairs.slice(i, i + 4).flat();
      if (batch.length > 0) batches.push(batch);
    }
  }
  return batches;
}

/** 已缩掉格子的 key 集合。 */
export function shrinkRemovedKeySet(removed: readonly Coord[]): Set<string> {
  return new Set(removed.map(coordKey));
}

/** 某一格是否已被缩掉。 */
export function isShrinkRemoved(removed: readonly Coord[], coord: Coord): boolean {
  return removed.some((cell) => cell.row === coord.row && cell.col === coord.col);
}

/** 将所有批次依次移除后剩余的安全区（用于校验最终恰好为中央 2×2）。 */
export function finalSafeCells(boardSize: number, batches: Coord[][]): Coord[] {
  const removed = new Set(batches.flat().map(coordKey));
  return allCoords(boardSize).filter((coord) => !removed.has(coordKey(coord)));
}
