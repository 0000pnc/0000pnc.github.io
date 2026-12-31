import { MAX_SETTLEMENT_STEPS } from '../core/constants';
import { clonePosition } from '../core/coordinates';
import {
  addIdToBoard,
  cloneState,
  findAlivePieceByCountry,
  finishGame,
  otherPlayer,
  removeIdFromBoard,
} from '../core/state';
import type {
  ActionOption,
  AppliedAction,
  GameAction,
  GameEvent,
  GameState,
  PlayerId,
  RecordedAction,
} from '../core/types';
import { resolveFusions } from '../mechanics/fusion';
import {
  recordOverlapHistory,
  settleThirdReichPassives,
  type MovedResultUnit,
} from '../mechanics/passiveSkills';
import {
  resolveGermanTransformations,
  type MovedOrigin,
} from '../mechanics/transformation';
import { evaluateTarget } from '../movement/occupancy';
import { getDefinition } from '../pieces/definitions';
import { hasAnyLegalAction } from './actions';
import { summarizeAction } from './events';
import { evaluateVictory } from './victory';

interface BaseExecutionResult {
  movedOrigins: MovedOrigin[];
}

function executeMove(
  state: GameState,
  action: Extract<GameAction, { type: 'MOVE' }>,
  events: GameEvent[],
): BaseExecutionResult {
  const piece = state.pieces[action.pieceId];
  if (!piece?.alive) {
    throw new Error('引擎异常：尝试移动一枚不在棋盘上的棋子。');
  }
  const definition = getDefinition(piece.definitionId);
  const rule = definition.moves.find((item) => item.id === action.moveId);
  if (!rule) {
    throw new Error(`引擎异常：棋子 ${definition.name} 没有走法 ${action.moveId}。`);
  }

  const origin = clonePosition(piece.position);
  const target = clonePosition(action.target);
  const evaluation = evaluateTarget(state, piece.id, target, {
    allowCapture: rule.allowCapture ?? true,
  });
  if (!evaluation.ok) {
    throw new Error(`引擎异常：非法落点（${evaluation.reason ?? '未知原因'}）。`);
  }

  // 先离开起点，再处理终点占位。
  removeIdFromBoard(state, piece.id, origin);
  piece.position = target;

  // 吃子：同一格内所有敌方占位棋子都被吃掉。
  const captured = evaluation.captures.map((id) => {
    const victim = state.pieces[id];
    const at = clonePosition(victim.position);
    removeIdFromBoard(state, id, victim.position);
    victim.alive = false;
    victim.deathReason = 'capture';
    return { victim, at };
  });

  addIdToBoard(state, piece.id, target);

  events.push({
    type: 'PieceMoved',
    pieceId: piece.id,
    actorPieceId: piece.id,
    actor: piece.owner,
    from: origin,
    to: clonePosition(target),
    via: 'move',
    moveId: rule.id,
  });

  for (const { victim, at } of captured) {
    events.push({
      type: 'PieceCaptured',
      pieceId: victim.id,
      victimOwner: victim.owner,
      byPieceId: piece.id,
      byOwner: piece.owner,
      at: clonePosition(at),
      cause: 'move',
    });
    events.push({
      type: 'PieceDied',
      pieceId: victim.id,
      owner: victim.owner,
      at: clonePosition(at),
      cause: 'capture',
    });
  }

  return {
    movedOrigins: [{ pieceId: piece.id, from: origin, to: clonePosition(target), via: 'move' }],
  };
}

function executeActiveSkill(
  state: GameState,
  action: Extract<GameAction, { type: 'ACTIVE_SKILL' }>,
  events: GameEvent[],
): BaseExecutionResult {
  const actor = state.pieces[action.pieceId];
  if (!actor?.alive) {
    throw new Error('引擎异常：技能拥有者不在棋盘上。');
  }
  const actorDef = getDefinition(actor.definitionId);
  const skill = actorDef.activeSkills.find((item) => item.id === action.skillId);
  if (!skill) {
    throw new Error(`引擎异常：${actorDef.name} 没有主动技能 ${action.skillId}。`);
  }

  const subject = findAlivePieceByCountry(state, actor.owner, skill.targetCountry);
  if (!subject) {
    throw new Error(`引擎异常：主动技能所需的 ${skill.targetCountry} 不在棋盘上。`);
  }

  const origin = clonePosition(subject.position);
  const target = clonePosition(action.target);
  const evaluation = evaluateTarget(state, subject.id, target, {
    allowCapture: skill.capture,
  });
  if (!evaluation.ok) {
    throw new Error(`引擎异常：技能落点非法（${evaluation.reason ?? '未知原因'}）。`);
  }

  removeIdFromBoard(state, subject.id, origin);
  subject.position = target;

  const captured = evaluation.captures.map((id) => {
    const victim = state.pieces[id];
    const at = clonePosition(victim.position);
    removeIdFromBoard(state, id, victim.position);
    victim.alive = false;
    victim.deathReason = 'capture';
    return { victim, at };
  });

  addIdToBoard(state, subject.id, target);

  events.push({
    type: 'PieceMoved',
    pieceId: subject.id,
    actorPieceId: actor.id,
    actor: actor.owner,
    from: origin,
    to: clonePosition(target),
    via: 'active_skill',
    skillId: skill.id,
  });

  for (const { victim, at } of captured) {
    events.push({
      type: 'PieceCaptured',
      pieceId: victim.id,
      victimOwner: victim.owner,
      byPieceId: subject.id,
      byOwner: actor.owner,
      at: clonePosition(at),
      cause: 'active_skill',
    });
    events.push({
      type: 'PieceDied',
      pieceId: victim.id,
      owner: victim.owner,
      at: clonePosition(at),
      cause: 'capture',
    });
  }

  return {
    movedOrigins: [
      { pieceId: subject.id, from: origin, to: clonePosition(target), via: 'active_skill' },
    ],
  };
}

/**
 * 把基础操作中移动的棋子映射为结算后的最终棋子：
 * 英国 → 大英帝国（合成）、德国 → 德意志第三帝国（变身）时，由新棋子继承最终落点。
 */
function finalizeMovedUnits(
  state: GameState,
  movedOrigins: MovedOrigin[],
  successor: Map<string, string>,
): MovedResultUnit[] {
  const units: MovedResultUnit[] = [];
  const seen = new Set<string>();

  for (const moved of movedOrigins) {
    let currentId = moved.pieceId;
    let hops = 0;
    while (successor.has(currentId)) {
      currentId = successor.get(currentId) as string;
      hops += 1;
      if (hops > MAX_SETTLEMENT_STEPS) {
        throw new Error('引擎异常：棋子继承链超过安全上限。');
      }
    }
    const piece = state.pieces[currentId];
    if (!piece?.alive) continue;
    if (seen.has(piece.id)) continue;
    seen.add(piece.id);
    units.push({ pieceId: piece.id, position: clonePosition(piece.position) });
  }

  return units;
}

function appendGameEnded(
  state: GameState,
  events: GameEvent[],
  winner: PlayerId | 'draw',
  reason: 'kings_lost' | 'no_legal_actions' | 'resignation',
): void {
  state.status = finishGame(state, winner, reason);
  events.push({ type: 'GameEnded', winner, reason });
}

/**
 * 执行一个已经通过 validateAction 校验的操作，返回新的状态（不修改原状态）。
 *
 * 结算顺序：
 *   1. 执行基础操作（移动 / 技能），产生 PieceMoved / PieceCaptured / PieceDied 事件；
 *   2. 记录重叠历史，自动结算合成与德国变身（可能需要多轮直至棋盘不再变化）；
 *   3. 事件驱动的被动检查：对方第三帝国检查本次操作中实际改变位置的最终棋子；
 *      直接死亡只产生 PieceDied(cause='passive_direct')；
 *   4. 所有连锁结束后统一判定王棋与胜负；
 *   5. 未结束则切换回合；若下一方没有任何合法操作，判和。
 */
export function resolveValidatedAction(state: GameState, option: ActionOption): GameState {
  if (state.status.phase !== 'playing') {
    throw new Error('引擎异常：对局已结束，不能继续执行操作。');
  }
  const action = option.action;
  const actor = state.currentPlayer;
  const next = cloneState(state);
  next.events = [];

  const events: GameEvent[] = [];
  const base =
    action.type === 'MOVE'
      ? executeMove(next, action, events)
      : executeActiveSkill(next, action, events);

  // ---- 自动机制 + 被动事件队列 ----
  const successor = new Map<string, string>();
  let autoIterations = 0;

  for (;;) {
    autoIterations += 1;
    if (autoIterations > MAX_SETTLEMENT_STEPS) {
      throw new Error('引擎异常：自动结算步数超过安全上限，可能存在未定义规则下的无限连锁。');
    }

    // 变身历史与同格重叠有关，必须在合成 / 变身之前记录本次落点产生的重叠。
    recordOverlapHistory(next);

    const fusionSuccessor = resolveFusions(next, events);
    const transformationSuccessor = resolveGermanTransformations(
      next,
      action,
      base.movedOrigins,
      events,
    );

    for (const [fromId, toId] of fusionSuccessor) successor.set(fromId, toId);
    for (const [fromId, toId] of transformationSuccessor) successor.set(fromId, toId);

    recordOverlapHistory(next);

    if (fusionSuccessor.size === 0 && transformationSuccessor.size === 0) {
      break;
    }
  }

  // 被动技能只看到“本次操作改变位置的最终棋子”，并基于最终棋盘判定。
  const movedUnits = finalizeMovedUnits(next, base.movedOrigins, successor);
  settleThirdReichPassives(next, actor, movedUnits, events);

  // ---- 所有连锁结束后统一判定胜负 ----
  const victory = evaluateVictory(next);
  if (victory) {
    appendGameEnded(next, events, victory.winner, victory.reason);
  } else {
    next.currentPlayer = otherPlayer(actor);
    next.turn = state.turn + 1;

    // 第 13.5 节常理化裁定：轮到的一方若没有任何合法操作，对局判和。
    if (!hasAnyLegalAction(next)) {
      appendGameEnded(next, events, 'draw', 'no_legal_actions');
    }
  }

  const record: AppliedAction = {
    turn: state.turn,
    player: actor,
    action,
    events,
    summary: summarizeAction(next, action, option, actor),
  };
  next.history.push(record);
  next.events = events;

  return next;
}

/** 认输：对手获胜。保留为独立于 GameAction 的对局级操作。 */
export function resolveResignation(state: GameState, player: PlayerId): GameState {
  if (state.status.phase !== 'playing') return state;
  const next = cloneState(state);
  const winner = otherPlayer(player);
  const events: GameEvent[] = [];
  appendGameEnded(next, events, winner, 'resignation');
  const record: AppliedAction = {
    turn: state.turn,
    player,
    action: { type: 'RESIGN' } satisfies RecordedAction,
    events,
    summary: summarizeAction(next, { type: 'RESIGN' }, undefined, player),
  };
  next.history.push(record);
  next.events = events;
  return next;
}
