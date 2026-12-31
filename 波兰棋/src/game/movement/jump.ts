import { isInsideBoard, offsetPosition } from '../core/coordinates';
import type { Position, RelativeOffset } from '../core/types';

/**
 * 跳走法（以及技能型走法的目标几何）：
 * 只指定目标格子，不受移动路径上的阻挡物限制。
 * 目标格本身的占位 / 吃子规则仍由 occupancy.ts 判定。
 */

/** 所有落在棋盘内的固定偏移目标。 */
export function fixedOffsetTargets(from: Position, offsets: RelativeOffset[]): Position[] {
  const targets: Position[] = [];
  for (const offset of offsets) {
    const target = offsetPosition(from, offset);
    if (isInsideBoard(target)) {
      targets.push(target);
    }
  }
  return targets;
}

/** 沿方向从距离 min 到 max 的所有棋盘内目标（用于跳的射线与技能范围）。 */
export function rayTargets(
  from: Position,
  direction: RelativeOffset,
  min: number,
  max: number,
): Position[] {
  const targets: Position[] = [];
  for (let distance = 1; distance <= max; distance += 1) {
    const target = offsetPosition(from, {
      dx: direction.dx * distance,
      dy: direction.dy * distance,
    });
    if (!isInsideBoard(target)) break;
    if (distance >= min) {
      targets.push(target);
    }
  }
  return targets;
}

/** 周围一圈：8 个相邻格中落在棋盘内的部分。 */
export function ringTargets(from: Position, ring: RelativeOffset[]): Position[] {
  return fixedOffsetTargets(from, ring);
}
