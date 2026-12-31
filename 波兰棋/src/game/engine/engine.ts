import type { ActionOption, ActionResult, GameAction, GameState, PlayerId } from '../core/types';
import { validateAction } from './actions';
import { resolveResignation, resolveValidatedAction } from './resolution';

function executeValidated(state: GameState, option: ActionOption): ActionResult {
  try {
    const next = resolveValidatedAction(state, option);
    return { ok: true, state: next, option };
  } catch (error) {
    // 仅把引擎的安全阀 / 内部一致性错误转为可见错误；不把技术保护伪装成游戏规则。
    if (error instanceof Error && error.message.startsWith('引擎异常')) {
      return { ok: false, error: error.message, state };
    }
    throw error;
  }
}

/**
 * 引擎公共入口。
 * 界面只提交 GameAction，由引擎校验合法性、执行操作、结算自动机制 / 被动并判定胜负。
 */
export function applyAction(state: GameState, action: GameAction): ActionResult {
  const validation = validateAction(state, action);
  if (!validation.ok || !validation.option) {
    return {
      ok: false,
      error: validation.error ?? '该操作当前不合法。',
      state,
    };
  }
  return executeValidated(state, validation.option);
}

/**
 * 直接执行一个由 getLegalActions 产出的选项。
 * 执行前会按当前状态重新校验，防止过期或伪造的选项绕过引擎规则。
 */
export function applyOption(state: GameState, option: ActionOption): ActionResult {
  const validation = validateAction(state, option.action);
  if (!validation.ok || !validation.option) {
    return {
      ok: false,
      error: validation.error ?? '该操作当前不合法。',
      state,
    };
  }
  return executeValidated(state, validation.option);
}

/** 当前行动方认输。 */
export function resignGame(state: GameState, player: PlayerId = state.currentPlayer): GameState {
  return resolveResignation(state, player);
}

export {
  getLegalActions,
  groupOptionsByTarget,
  hasAnyLegalAction,
  isSameAction,
  validateAction,
} from './actions';
export { computeThreatFlags, getCaptureThreats, isFranceThreatened } from './threat';
export { resolveValidatedAction, resolveResignation } from './resolution';
export { evaluateVictory } from './victory';
export { eventPieceIds, eventToText, playerLabel, summarizeAction } from './events';
