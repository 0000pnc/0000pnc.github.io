import { cellIndex, clonePosition, indexToPosition } from '../core/coordinates';
import { PLAYER_IDS, type GameEvent, type GameState, type PieceDefinition } from '../core/types';
import { spawnPiece } from '../core/state';
import { getDefinition, getFusionResultDefinition } from '../pieces/definitions';

interface FusionPair {
  cell: number;
  ukId: string;
  irelandId: string;
  resultDefinition: PieceDefinition;
}

/**
 * 找出棋盘上第一对满足条件的“英国 + 爱尔兰”。
 * 条件：同一玩家、同一格、均存活，且该阵营已定义大英帝国。
 */
function findFirstFusionPair(state: GameState): FusionPair | undefined {
  for (let cell = 0; cell < state.board.length; cell += 1) {
    const occupants = state.board[cell]
      .map((id) => state.pieces[id])
      .filter((piece) => Boolean(piece?.alive));
    if (occupants.length < 2) continue;

    for (const owner of PLAYER_IDS) {
      const own = occupants.filter((piece) => piece.owner === owner);
      if (own.length < 2) continue;
      const uk = own.find((piece) => getDefinition(piece.definitionId).country === 'uk');
      const ireland = own.find(
        (piece) => getDefinition(piece.definitionId).country === 'ireland',
      );
      if (!uk || !ireland) continue;
      const ukDef = getDefinition(uk.definitionId);
      const irelandDef = getDefinition(ireland.definitionId);
      const resultDefinition = getFusionResultDefinition(ukDef.faction, ukDef, irelandDef);
      if (resultDefinition) {
        return {
          cell,
          ukId: uk.id,
          irelandId: ireland.id,
          resultDefinition,
        };
      }
    }
  }
  return undefined;
}

/**
 * 自动结算所有合成：英国与爱尔兰处于同一格时立即消失，并在该格产生大英帝国。
 *
 * 返回“被消耗棋子 → 新棋子”的映射，供后续被动技能检查（例如被传送的英国合成为
 * 大英帝国后，大英帝国应继承其最终落点接受“同线直接消灭”的检查）。
 */
export function resolveFusions(state: GameState, events: GameEvent[]): Map<string, string> {
  const successor = new Map<string, string>();
  let fusionCount = 0;

  for (;;) {
    const pair = findFirstFusionPair(state);
    if (!pair) break;
    fusionCount += 1;
    if (fusionCount > 64) {
      throw new Error('引擎异常：合成结算次数超过安全上限。');
    }

    const position = clonePosition(indexToPosition(pair.cell));
    const uk = state.pieces[pair.ukId];
    const ireland = state.pieces[pair.irelandId];
    const owner = uk.owner;

    // 从棋盘占位移除，但保留历史实例并标记为“因合成消失”。
    removeFromBoardCell(state, pair.ukId, pair.cell);
    removeFromBoardCell(state, pair.irelandId, pair.cell);
    uk.alive = false;
    uk.deathReason = 'fused';
    ireland.alive = false;
    ireland.deathReason = 'fused';

    const created = spawnPiece(state, owner, pair.resultDefinition.id, {
      position,
      addToBoard: true,
    });

    successor.set(pair.ukId, created.id);
    successor.set(pair.irelandId, created.id);
    // 如果此前已有棋子被映射到英国 / 爱尔兰（极端连锁情形），一并指向新棋子。
    for (const [sourceId, targetId] of successor) {
      if (targetId === pair.ukId || targetId === pair.irelandId) {
        successor.set(sourceId, created.id);
      }
    }

    events.push({
      type: 'FusionOccurred',
      owner,
      at: clonePosition(position),
      consumedPieceIds: [pair.ukId, pair.irelandId],
      resultPieceId: created.id,
      resultDefinitionId: created.definitionId,
    });
  }

  return successor;
}

function removeFromBoardCell(state: GameState, pieceId: string, cell: number): void {
  const list = state.board[cell];
  const index = list.indexOf(pieceId);
  if (index >= 0) {
    list.splice(index, 1);
  }
}

/** 供界面/测试使用：两枚棋子是否满足同格合成条件（不要求当前真的同格）。 */
export function isFusionPair(
  state: GameState,
  aId: string,
  bId: string,
): boolean {
  const a = state.pieces[aId];
  const b = state.pieces[bId];
  if (!a || !b || a.owner !== b.owner) return false;
  const defA = getDefinition(a.definitionId);
  const defB = getDefinition(b.definitionId);
  return Boolean(getFusionResultDefinition(defA.faction, defA, defB));
}

/** 供界面：当前位于同一格的英国 / 爱尔兰（理论上会在结算时立即消失）。 */
export function findFusionCell(state: GameState): number | undefined {
  return findFirstFusionPair(state)?.cell;
}

/** 把坐标写入调试/测试用占位表（不参与引擎逻辑）。 */
export function fusionCellIndex(position: { x: number; y: number }): number {
  return cellIndex(position);
}
