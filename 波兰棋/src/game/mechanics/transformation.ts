import { cellIndex, clonePosition } from '../core/coordinates';
import {
  getAlivePiecesOfOwnerSorted,
  removeIdFromBoard,
  spawnPiece,
} from '../core/state';
import type { GameAction, GameEvent, GameState, PlayerId, Position } from '../core/types';
import { getDefinition, getTransformationResultDefinition } from '../pieces/definitions';

/**
 * 德国 → 德意志第三帝国（第 13.2 节常理化裁定）：
 *
 * 1. 历史条件：该德国曾经分别与场上所有“仍存活的友方奥地利”同格重叠，
 *    且场上至少还有一枚存活的友方奥地利。已经死亡的奥地利不再纳入条件。
 * 2. 离开与变身：满足历史条件后，德国用自己的普通走法从“与至少一枚友方奥地利同格”
 *    的位置出发，落点不含任何友方奥地利时，移动完成后立即变身为德意志第三帝国。
 * 3. 德国移动到另一枚奥地利所在格不算离开，不变身，但会记录新的重叠历史。
 * 4. 德国未与奥地利同格时不能凭空变身；它必须先通过移动（自己或奥地利移动）与其重叠。
 * 5. 只剩一枚存活奥地利时仍可变身：只要德国已与它重叠，并从它所在格离开到不含奥地利之格。
 * 6. 变身产生新的棋子实例；旧德国实例保留在 pieces 表中并标记 alive=false / transformed。
 *    原德国与奥地利的重叠关系不继承给新棋子；新棋子是独立的德意志第三帝国实例。
 */

/** 某玩家当前所有仍存活的奥地利实例 ID（排序后保证确定性）。 */
export function getAliveAustriaIds(state: GameState, owner: PlayerId): string[] {
  return getAlivePiecesOfOwnerSorted(state, owner)
    .filter((piece) => getDefinition(piece.definitionId).country === 'austria')
    .map((piece) => piece.id);
}

/** 该位置是否有一枚存活的、属于 owner 的奥地利（可排除某枚棋子）。 */
export function hasAliveAustriaAt(
  state: GameState,
  position: Position,
  owner: PlayerId,
  excludePieceId?: string,
): boolean {
  return state.board[cellIndex(position)].some((id) => {
    if (id === excludePieceId) return false;
    const piece = state.pieces[id];
    if (!piece?.alive || piece.owner !== owner) return false;
    return getDefinition(piece.definitionId).country === 'austria';
  });
}

/** 历史条件：仍存活的奥地利非空，且德国与其中每一枚都曾同格重叠。 */
export function hasMetAllLivingAustrias(state: GameState, germanyId: string): boolean {
  const germany = state.pieces[germanyId];
  if (!germany?.alive) return false;
  if (getDefinition(germany.definitionId).country !== 'germany') return false;

  const livingAustriaIds = getAliveAustriaIds(state, germany.owner);
  if (livingAustriaIds.length === 0) return false;
  return livingAustriaIds.every((id) => germany.overlappedWith.includes(id));
}

/** 德国当前是否与至少一枚友方奥地利同格。 */
export function isGermanyOverlappingAustria(state: GameState, germanyId: string): boolean {
  const germany = state.pieces[germanyId];
  if (!germany?.alive) return false;
  return hasAliveAustriaAt(state, germany.position, germany.owner, germanyId);
}

export interface MovedOrigin {
  pieceId: string;
  from: Position;
  to: Position;
  via: 'move' | 'active_skill';
}

/**
 * 结算本回合所有符合条件的德国变身，返回“旧德国 → 新第三帝国”的映射。
 * 每次操作至多只有发动 MOVE 的那枚德国可能变身。
 */
export function resolveGermanTransformations(
  state: GameState,
  action: GameAction,
  movedOrigins: MovedOrigin[],
  events: GameEvent[],
): Map<string, string> {
  const successor = new Map<string, string>();
  if (action.type !== 'MOVE') return successor;

  const candidate = movedOrigins.find(
    (moved) => moved.pieceId === action.pieceId && moved.via === 'move',
  );
  if (!candidate) return successor;

  const germany = state.pieces[candidate.pieceId];
  if (!germany?.alive) return successor;
  const germanyDef = getDefinition(germany.definitionId);
  if (germanyDef.country !== 'germany') return successor;

  // 起点必须仍留有至少一枚友方奥地利（即德国确实是从与奥地利同格的位置离开）。
  if (!hasAliveAustriaAt(state, candidate.from, germany.owner, germany.id)) {
    return successor;
  }
  // 落点不得含有任何友方奥地利，否则只是“从一枚奥地利移动到另一枚奥地利”，不算离开。
  if (hasAliveAustriaAt(state, germany.position, germany.owner, germany.id)) {
    return successor;
  }
  // 历史条件必须在移动后的棋盘上成立（仍存活奥地利非空，且全部曾与之重叠）。
  if (!hasMetAllLivingAustrias(state, germany.id)) {
    return successor;
  }

  const resultDef = getTransformationResultDefinition(germanyDef.faction, 'germany');
  if (!resultDef) return successor;

  const finalPosition = clonePosition(germany.position);
  removeIdFromBoard(state, germany.id, finalPosition);
  germany.alive = false;
  germany.deathReason = 'transformed';

  const transformed = spawnPiece(state, germany.owner, resultDef.id, {
    position: finalPosition,
    addToBoard: true,
  });

  successor.set(germany.id, transformed.id);
  events.push({
    type: 'TransformationOccurred',
    owner: germany.owner,
    at: clonePosition(finalPosition),
    fromPieceId: germany.id,
    toPieceId: transformed.id,
    fromDefinitionId: germany.definitionId,
    toDefinitionId: transformed.definitionId,
  });

  return successor;
}
