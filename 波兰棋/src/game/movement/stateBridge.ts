/**
 * 供 movement 子模块读取棋盘占位的最小桥接层，避免与 state.ts 形成循环依赖。
 * 所有函数都只做只读访问。
 */
import { cellIndex, isInsideBoard } from '../core/coordinates';
import type { GameState, Position } from '../core/types';

export function boardCellIds(state: GameState, position: Position): string[] {
  if (!isInsideBoard(position)) return [];
  return state.board[cellIndex(position)] ?? [];
}
