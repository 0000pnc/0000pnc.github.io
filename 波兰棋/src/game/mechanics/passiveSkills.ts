import { MAX_SETTLEMENT_STEPS } from '../core/constants';
import { cellIndex, clonePosition, positionsEqual } from '../core/coordinates';
import { getAlivePieces, removeIdFromBoard } from '../core/state';
import type { GameEvent, GameState, PieceInstance, PlayerId, Position } from '../core/types';
import { canPiecesOverlap } from '../movement/occupancy';
import { PASSIVE_THIRD_REICH_LINE_KILL } from '../pieces/blue';
import { getDefinition } from '../pieces/definitions';

/**
 * 记录重叠历史。
 * 每次基础操作执行完毕、以及合成 / 变身结算后调用；只有当前同格的存活棋子才记录。
 * 德国与友方奥地利同格时，会在双方实例的 overlappedWith 中互相写入对方 ID。
 */
export function recordOverlapHistory(state: GameState): number {
  let additions = 0;
  for (const cell of state.board) {
    const occupants = cell
      .map((id) => state.pieces[id])
      .filter((piece): piece is PieceInstance => Boolean(piece?.alive));
    if (occupants.length < 2) continue;
    for (let i = 0; i < occupants.length; i += 1) {
      for (let j = i + 1; j < occupants.length; j += 1) {
        const a = occupants[i];
        const b = occupants[j];
        if (!canPiecesOverlap(state, a, b)) continue;
        if (!a.overlappedWith.includes(b.id)) {
          a.overlappedWith.push(b.id);
          additions += 1;
        }
        if (!b.overlappedWith.includes(a.id)) {
          b.overlappedWith.push(a.id);
          additions += 1;
        }
      }
    }
  }
  return additions;
}

/**
 * 德意志第三帝国“同线直接消灭”的纯判定。
 *
 * - 仅当 target 是 tr 的对方棋子、存活、与 tr 同行或同列且不在同一格；
 * - 两者之间严格位于连线上的格子中，只要存在任意一枚“tr 的对方棋子”就阻挡；
 * - tr 自己一方的棋子（包括其他第三帝国）不阻挡；
 * - 目标格上的同格棋子位于端点，不构成“之间”的阻挡。
 */
export function isThirdReichLineKill(
  state: GameState,
  thirdReichId: string,
  targetId: string,
): boolean {
  const thirdReich = state.pieces[thirdReichId];
  const target = state.pieces[targetId];
  if (!thirdReich?.alive || !target?.alive) return false;
  if (thirdReich.owner === target.owner) return false;
  if (getDefinition(thirdReich.definitionId).country !== 'third_reich') return false;
  if (positionsEqual(thirdReich.position, target.position)) return false;

  const sameRow = thirdReich.position.y === target.position.y;
  const sameColumn = thirdReich.position.x === target.position.x;
  if (!sameRow && !sameColumn) return false;

  const stepX = Math.sign(target.position.x - thirdReich.position.x);
  const stepY = Math.sign(target.position.y - thirdReich.position.y);
  let x = thirdReich.position.x + stepX;
  let y = thirdReich.position.y + stepY;

  while (x !== target.position.x || y !== target.position.y) {
    const between = state.board[cellIndex({ x, y })];
    for (const occupantId of between) {
      const occupant = state.pieces[occupantId];
      if (!occupant?.alive) continue;
      // 相对第三帝国而言的“对方棋子”：与本次行动方同一方，构成阻挡。
      if (occupant.owner !== thirdReich.owner) {
        return false;
      }
    }
    x += stepX;
    y += stepY;
  }

  return true;
}

/** 本次操作中实际改变位置、且在合成 / 变身后仍然存活的“最终棋子”。 */
export interface MovedResultUnit {
  pieceId: string;
  position: Position;
}

/**
 * 结算所有“敌方第三帝国”对本次操作中移动过的棋子的同线直接消灭。
 *
 * 事件驱动（边沿触发）：只处理本次操作中确实改变位置的棋子；一旦处理完毕，
 * 即使目标仍与第三帝国同线，也不会因为“条件仍满足”而无限重复触发。
 * 直接死亡只产生 PieceDied(cause='passive_direct')，绝不产生 PieceCaptured。
 */
export function settleThirdReichPassives(
  state: GameState,
  actor: PlayerId,
  movedUnits: MovedResultUnit[],
  events: GameEvent[],
): number {
  const thirdReichs = getAlivePieces(state)
    .filter((piece) => {
      if (piece.owner === actor) return false;
      return getDefinition(piece.definitionId).country === 'third_reich';
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  let steps = 0;
  let kills = 0;

  for (const thirdReich of thirdReichs) {
    for (const unit of movedUnits) {
      steps += 1;
      if (steps > MAX_SETTLEMENT_STEPS) {
        // 这是引擎安全阀，不是游戏规则。当前机制不会触及此上限。
        throw new Error('引擎异常：被动结算步数超过安全上限，可能存在未定义规则下的无限连锁。');
      }

      const target = state.pieces[unit.pieceId];
      const source = state.pieces[thirdReich.id];
      if (!target?.alive || !source?.alive) continue;
      if (target.owner !== actor) continue;
      if (!isThirdReichLineKill(state, source.id, target.id)) continue;

      events.push({
        type: 'PassiveTriggered',
        pieceId: source.id,
        owner: source.owner,
        passiveId: PASSIVE_THIRD_REICH_LINE_KILL,
        targetPieceId: target.id,
      });

      const at = clonePosition(target.position);
      removeIdFromBoard(state, target.id, target.position);
      target.alive = false;
      target.deathReason = 'passive_direct';
      kills += 1;

      // 关键区别：只产生“直接死亡”，不产生 PieceCaptured / cause='capture'。
      events.push({
        type: 'PieceDied',
        pieceId: target.id,
        owner: target.owner,
        at,
        cause: 'passive_direct',
        sourcePieceId: source.id,
        passiveId: PASSIVE_THIRD_REICH_LINE_KILL,
      });
    }
  }

  return kills;
}

/**
 * 当前局面下，某一枚棋子是否会被某个敌方第三帝国同线直接消灭（不要求它刚移动）。
 * 仅用于界面提示 / 测试；真正的被动只在棋子移动后的结算中触发。
 */
export function findThirdReichThreats(state: GameState, targetId: string): string[] {
  const target = state.pieces[targetId];
  if (!target?.alive) return [];
  return getAlivePieces(state)
    .filter(
      (piece) =>
        piece.owner !== target.owner &&
        getDefinition(piece.definitionId).country === 'third_reich' &&
        isThirdReichLineKill(state, piece.id, targetId),
    )
    .map((piece) => piece.id)
    .sort((a, b) => a.localeCompare(b));
}
