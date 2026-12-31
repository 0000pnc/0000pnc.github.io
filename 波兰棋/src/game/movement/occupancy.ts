import { boardCellIds } from './stateBridge';
import type { GameState } from '../core/types';
import { getDefinition, canOverlapDefinitions } from '../pieces/definitions';
import type { PieceInstance, Position } from '../core/types';

/**
 * 占位 / 重叠 / 吃子判定（第 13.1 节常理化裁定）：
 *
 * 1. 目标格内的每一枚存活棋子都必须被新进入的棋子“容纳”：
 *    - 同一玩家且定义允许重叠（英国↔爱尔兰、德国↔奥地利）：可以共格；
 *    - 其他友方棋子：阻挡，不能进入；
 *    - 敌方棋子：若本走法允许吃子则全部吃掉；若禁止吃子则不能进入。
 * 2. 不允许“只与部分棋子重叠”。只要有一枚占位棋子无法处理，整个目标格不可进入。
 * 3. 重叠关系仅在同一玩家、同一阵营内生效，且重叠双方永远不能互相吃掉。
 */
export interface TargetEvaluation {
  ok: boolean;
  reason?: string;
  /** 落点后将被吃掉的敌方棋子 */
  captures: string[];
  /** 落点后允许共格的友方棋子 */
  overlapsWith: string[];
}

export function canPiecesOverlap(_state: GameState, a: PieceInstance, b: PieceInstance): boolean {
  if (a.id === b.id) return false;
  if (a.owner !== b.owner) return false;
  if (!a.alive || !b.alive) return false;
  const defA = getDefinition(a.definitionId);
  const defB = getDefinition(b.definitionId);
  if (defA.faction !== defB.faction) return false;
  return canOverlapDefinitions(defA, defB);
}

/**
 * 判断棋子 movingPieceId 落入 target 时的占位结果。
 * 不修改状态；调用方根据 captures 执行吃子。
 */
export function evaluateTarget(
  state: GameState,
  movingPieceId: string,
  target: Position,
  options: { allowCapture: boolean },
): TargetEvaluation {
  const moving = state.pieces[movingPieceId];
  if (!moving?.alive) {
    return { ok: false, reason: '移动棋子不存在或已死亡', captures: [], overlapsWith: [] };
  }

  const captures: string[] = [];
  const overlapsWith: string[] = [];

  for (const occupantId of boardCellIds(state, target)) {
    if (occupantId === movingPieceId) continue;
    const occupant = state.pieces[occupantId];
    if (!occupant?.alive) continue;

    if (occupant.owner === moving.owner) {
      if (canPiecesOverlap(state, moving, occupant)) {
        overlapsWith.push(occupantId);
      } else {
        return {
          ok: false,
          reason: '目标格有不能重叠的友方棋子',
          captures: [],
          overlapsWith: [],
        };
      }
    } else {
      // 敌对棋子永远不属于“可与新棋子重叠”的友方关系，即使双方来自同一阵营定义
      // （同阵营镜像测试中的敌方奥地利 / 爱尔兰也照常可被吃掉）。
      if (!options.allowCapture) {
        return {
          ok: false,
          reason: '该操作不能吃子',
          captures: [],
          overlapsWith: [],
        };
      }
      captures.push(occupantId);
    }
  }

  return { ok: true, captures, overlapsWith };
}

/** 目标格中将被吃掉的棋子（供界面预览）。 */
export function previewCaptures(
  state: GameState,
  movingPieceId: string,
  target: Position,
  allowCapture: boolean,
): string[] {
  const result = evaluateTarget(state, movingPieceId, target, { allowCapture });
  return result.ok ? result.captures : [];
}
