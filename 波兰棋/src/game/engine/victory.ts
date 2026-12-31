import { hasLivingKing } from '../core/state';
import type { EndReason, GameState, PlayerId } from '../core/types';

export interface VictoryResult {
  winner: PlayerId | 'draw';
  reason: EndReason;
}

/**
 * 胜负判定（第 13.4 节常理化裁定）：
 *
 * - 王棋无论因吃子还是被动直接死亡而死亡，其所属玩家都判负；不要求一定发生吃子。
 * - 胜负只在本次操作及其全部连锁结算完成后统一判定，不在连锁中途提前结束。
 * - 一次连锁结算结束时若双方王棋都已死亡（或同时不存在存活王棋），判为平局。
 * - 只有一方王棋死亡时，另一方获胜。
 * - 送将合法：不检查王棋是否处于被威胁状态。
 */
export function evaluateVictory(state: GameState): VictoryResult | null {
  const blueAlive = hasLivingKing(state, 'blue');
  const yellowAlive = hasLivingKing(state, 'yellow');

  if (blueAlive && yellowAlive) return null;
  if (!blueAlive && !yellowAlive) return { winner: 'draw', reason: 'kings_lost' };
  return { winner: blueAlive ? 'blue' : 'yellow', reason: 'kings_lost' };
}
