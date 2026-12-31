import { isInsideBoard, offsetPosition } from '../core/coordinates';
import { getDefinition } from '../pieces/definitions';
import type { GameState, Position, RelativeOffset } from '../core/types';
import { boardCellIds } from './stateBridge';

/**
 * 推走法：
 * - 终点之前的格子是“前序格子”；
 * - 任意一个前序格子存在阻挡物，该走法即不可执行；
 * - 途中不会吃子，吃子只可能发生在终点。
 */

/**
 * 德国与德意志第三帝国忽略“同一玩家、同一阵营的奥地利”这一种阻挡物，其余棋子仍构成阻挡。
 * 敌方奥地利不享受此豁免，照常阻挡并可在落点被吃。
 */
export function isIgnoredPushBlocker(
  state: GameState,
  movingPieceId: string,
  occupantId: string,
): boolean {
  if (occupantId === movingPieceId) return true;
  const mover = state.pieces[movingPieceId];
  const occupant = state.pieces[occupantId];
  if (!mover?.alive || !occupant?.alive) return true;
  const moverDef = getDefinition(mover.definitionId);
  const occupantDef = getDefinition(occupant.definitionId);
  const ignoresAustria =
    moverDef.country === 'germany' || moverDef.country === 'third_reich';
  return (
    ignoresAustria &&
    occupantDef.country === 'austria' &&
    mover.owner === occupant.owner &&
    moverDef.faction === occupantDef.faction
  );
}

/** 某一个前序格是否阻挡 movingPieceId 的推走法。 */
export function isBlockerForPush(
  state: GameState,
  movingPieceId: string,
  position: Position,
): boolean {
  for (const occupantId of boardCellIds(state, position)) {
    if (occupantId === movingPieceId) continue;
    const occupant = state.pieces[occupantId];
    if (!occupant?.alive) continue;
    if (!isIgnoredPushBlocker(state, movingPieceId, occupantId)) {
      return true;
    }
  }
  return false;
}

/** 是否所有前序格子都没有阻挡物。 */
export function arePushPrerequisitesClear(
  state: GameState,
  movingPieceId: string,
  prerequisites: Position[],
): boolean {
  return prerequisites.every(
    (position) => !isBlockerForPush(state, movingPieceId, position),
  );
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    [x, y] = [y, x % y];
  }
  return x;
}

/**
 * 固定偏移（例如斜向 2 格、上下左右 2 格）的前序格子。
 * 只取严格位于起点与终点之间的格点；相邻 1 格没有前序格子。
 */
export function prerequisitesForStep(from: Position, absOffset: RelativeOffset): Position[] {
  const steps = gcd(absOffset.dx, absOffset.dy);
  if (steps <= 1) return [];
  const stepX = absOffset.dx / steps;
  const stepY = absOffset.dy / steps;
  const result: Position[] = [];
  for (let i = 1; i < steps; i += 1) {
    const position = { x: from.x + stepX * i, y: from.y + stepY * i };
    if (isInsideBoard(position)) {
      result.push(position);
    }
  }
  return result;
}

/**
 * 沿射线在终点之前的所有前序格子（distances 1 .. distance-1）。
 * 超出棋盘的格子不会被列出。
 */
export function rayPrerequisites(
  from: Position,
  absDir: RelativeOffset,
  distance: number,
): Position[] {
  const result: Position[] = [];
  for (let d = 1; d < distance; d += 1) {
    const position = offsetPosition(from, {
      dx: absDir.dx * d,
      dy: absDir.dy * d,
    });
    if (!isInsideBoard(position)) break;
    result.push(position);
  }
  return result;
}
