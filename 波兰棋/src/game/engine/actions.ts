import { isInsideBoard, positionKey } from '../core/coordinates';
import { getAlivePiecesOfOwnerSorted } from '../core/state';
import type { ActionOption, GameAction, GameState, Position } from '../core/types';
import {
  generateActiveSkillOptions,
  generateMoveOptions,
  generatePieceOptions,
  type GenerationContext,
} from '../movement/generators';
import { computeThreatFlags } from './threat';

export { computeThreatFlags };

/**
 * 高层合法操作入口：先统一计算一次法国威胁标志，再传入纯生成器。
 * 界面只需调用这里，不需要知道各棋子的条件走法如何计算。
 */
export function getLegalActions(state: GameState, pieceId?: string): ActionOption[] {
  if (state.status.phase !== 'playing') return [];
  const ctx: GenerationContext = { threatFlags: computeThreatFlags(state) };

  if (pieceId !== undefined) {
    const piece = state.pieces[pieceId];
    if (!piece?.alive || piece.owner !== state.currentPlayer) return [];
    return generatePieceOptions(state, pieceId, ctx);
  }

  const actorPieces = getAlivePiecesOfOwnerSorted(state, state.currentPlayer);
  return actorPieces.flatMap((piece) => generatePieceOptions(state, piece.id, ctx));
}

/** 当前行动方是否至少有一个合法操作（用于无子可动判和）。 */
export function hasAnyLegalAction(state: GameState): boolean {
  if (state.status.phase !== 'playing') return false;
  const ctx: GenerationContext = { threatFlags: computeThreatFlags(state) };
  for (const piece of getAlivePiecesOfOwnerSorted(state, state.currentPlayer)) {
    if (
      generateMoveOptions(state, piece.id, ctx).length > 0 ||
      generateActiveSkillOptions(state, piece.id, ctx).length > 0
    ) {
      return true;
    }
  }
  return false;
}

function sameTarget(a: Position, b: Position): boolean {
  return a.x === b.x && a.y === b.y;
}

/** 判断两个 GameAction 是否描述同一操作。 */
export function isSameAction(a: GameAction, b: GameAction): boolean {
  if (a.type !== b.type) return false;
  if (a.pieceId !== b.pieceId) return false;
  if (!sameTarget(a.target, b.target)) return false;
  if (a.type === 'MOVE' && b.type === 'MOVE') return a.moveId === b.moveId;
  if (a.type === 'ACTIVE_SKILL' && b.type === 'ACTIVE_SKILL') {
    return a.skillId === b.skillId;
  }
  return false;
}

export interface ValidationResult {
  ok: boolean;
  option?: ActionOption;
  error?: string;
}

/** 校验一个玩家操作是否合法，并返回对应的选项（包含吃子预览等信息）。 */
export function validateAction(state: GameState, action: GameAction): ValidationResult {
  if (state.status.phase !== 'playing') {
    return { ok: false, error: '对局已经结束。' };
  }
  if (!action || (action.type !== 'MOVE' && action.type !== 'ACTIVE_SKILL')) {
    return { ok: false, error: '未知的操作类型。' };
  }
  if (!action.target || !isInsideBoard(action.target)) {
    return { ok: false, error: '目标位置越界。' };
  }

  const piece = state.pieces[action.pieceId];
  if (!piece) {
    return { ok: false, error: '操作的棋子不存在。' };
  }
  if (!piece.alive) {
    return { ok: false, error: '该棋子已不在棋盘上。' };
  }
  if (piece.owner !== state.currentPlayer) {
    return { ok: false, error: '现在不是该棋子所属玩家的回合。' };
  }

  const ctx: GenerationContext = { threatFlags: computeThreatFlags(state) };
  const options = generatePieceOptions(state, action.pieceId, ctx);
  const option = options.find((candidate) => isSameAction(candidate.action, action));
  if (!option) {
    return {
      ok: false,
      error: '该操作当前不合法：可能被阻挡、不能吃子、终点不允许，或技能条件未满足。',
    };
  }
  return { ok: true, option };
}

/** 按落点把合法选项分组，供界面高亮与“多种操作方式”选择器使用。 */
export function groupOptionsByTarget(options: ActionOption[]): Map<string, ActionOption[]> {
  const groups = new Map<string, ActionOption[]>();
  for (const option of options) {
    const key = positionKey(option.target);
    const list = groups.get(key);
    if (list) {
      list.push(option);
    } else {
      groups.set(key, [option]);
    }
  }
  return groups;
}
