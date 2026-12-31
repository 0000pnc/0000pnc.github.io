import { BOARD_HEIGHT, BOARD_WIDTH, FILES } from './constants';
import type { Position, RelativeOffset } from './types';

/** 内部坐标：x = 列（a=0..h=7），y = 行（0..9）。 */
export function isInsideBoard(pos: Position): boolean {
  return (
    Number.isInteger(pos.x) &&
    Number.isInteger(pos.y) &&
    pos.x >= 0 &&
    pos.x < BOARD_WIDTH &&
    pos.y >= 0 &&
    pos.y < BOARD_HEIGHT
  );
}

/** 0a 为 0，1a 为 8，9h 为 79。 */
export function cellIndex(pos: Position): number {
  return pos.y * BOARD_WIDTH + pos.x;
}

export function indexToPosition(index: number): Position {
  return { x: index % BOARD_WIDTH, y: Math.floor(index / BOARD_WIDTH) };
}

/** 规则书坐标：行号在前、列字母在后，例如 (0, 3) → "3a"。 */
export function formatPosition(pos: Position): string {
  return `${pos.y}${FILES[pos.x] ?? '?'}`;
}

export function parsePosition(text: string): Position {
  const match = /^(\d)([a-h])$/.exec(text.trim().toLowerCase());
  if (!match) {
    throw new Error(`无效坐标：${text}`);
  }
  return { x: FILES.indexOf(match[2] as (typeof FILES)[number]), y: Number(match[1]) };
}

export function positionKey(pos: Position): string {
  return `${pos.x},${pos.y}`;
}

export function positionsEqual(a: Position, b: Position): boolean {
  return a.x === b.x && a.y === b.y;
}

export function offsetPosition(pos: Position, offset: RelativeOffset): Position {
  return { x: pos.x + offset.dx, y: pos.y + offset.dy };
}

export function clonePosition(pos: Position): Position {
  return { x: pos.x, y: pos.y };
}

/** 从 from 指向 to 的单位方向；要求二者同行、同列或同对角线。 */
export function directionBetween(from: Position, to: Position): RelativeOffset | null {
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  if (dx === 0 && dy === 0) return null;
  return { dx, dy };
}

/**
 * 找出 from 到 to 之间严格位于两点连线上的所有格子（不含两端）。
 * 适用于同行、同列、同对角线。
 */
export function intermediatePositions(from: Position, to: Position): Position[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx !== 0 && dy !== 0 && Math.abs(dx) !== Math.abs(dy)) {
    throw new Error('intermediatePositions 仅支持同行、同列或对角线');
  }
  const steps = Math.max(Math.abs(dx), Math.abs(dy));
  if (steps <= 1) return [];
  const stepX = Math.sign(dx);
  const stepY = Math.sign(dy);
  const result: Position[] = [];
  for (let i = 1; i < steps; i += 1) {
    result.push({ x: from.x + stepX * i, y: from.y + stepY * i });
  }
  return result;
}

/** 把阵营视角的偏移旋转为棋盘绝对偏移。结果中不会出现 -0。 */
export function rotateOffset(
  offset: RelativeOffset,
  rotation: { x: 1 | -1; y: 1 | -1 },
): RelativeOffset {
  const dx = offset.dx * rotation.x;
  const dy = offset.dy * rotation.y;
  return { dx: dx === 0 ? 0 : dx, dy: dy === 0 ? 0 : dy };
}

/** 棋盘坐标转回阵营视角偏移（180° 或恒等旋转均为自逆）。 */
export function unrotateOffset(
  offset: RelativeOffset,
  rotation: { x: 1 | -1; y: 1 | -1 },
): RelativeOffset {
  return rotateOffset(offset, rotation);
}
