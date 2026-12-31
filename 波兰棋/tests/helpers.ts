import { cellIndex, parsePosition, positionsEqual } from '../src/game/core/coordinates';
import {
  createEmptyBoard,
  findAlivePieceByCountry as findAliveByCountryInState,
} from '../src/game/core/state';
import type {
  ActionOption,
  CountryId,
  FactionId,
  GameAction,
  GameEvent,
  GameState,
  PieceInstance,
  PlayerId,
  Position,
} from '../src/game/core/types';
import { applyOption, getLegalActions } from '../src/game/engine/engine';
import { getDefinitionOrThrow } from '../src/game/pieces/definitions';
import { createSetup } from '../src/game/setup/initialBoard';

export interface BlankStateOptions {
  blueFaction?: FactionId;
  yellowFaction?: FactionId;
  allowSameFaction?: boolean;
  currentPlayer?: PlayerId;
}

/** 创建空棋盘状态，用于精确构造规则场景；不放置任何棋子。 */
export function blankState(options: BlankStateOptions = {}): GameState {
  const currentPlayer = options.currentPlayer ?? 'blue';
  const blueFaction = options.blueFaction ?? 'blue';
  const yellowFaction = options.yellowFaction ?? 'yellow';
  const allowSameFaction =
    options.allowSameFaction ?? (blueFaction === yellowFaction);
  const setup = createSetup({
    blueFaction,
    yellowFaction,
    allowSameFaction,
    startingPlayer: currentPlayer,
  });
  return {
    board: createEmptyBoard(),
    pieces: {},
    currentPlayer,
    turn: 1,
    history: [],
    events: [],
    status: { phase: 'playing' },
    setup,
    nextPieceId: 1,
  };
}

export interface AddPieceOptions {
  id?: string;
  alive?: boolean;
  overlappedWith?: string[];
}

/** 按座位所属阵营的棋子定义放置一枚棋子，默认直接加入棋盘。 */
export function addPiece(
  state: GameState,
  owner: PlayerId,
  country: CountryId,
  position: Position,
  options: AddPieceOptions = {},
): PieceInstance {
  const faction = state.setup.players[owner].faction;
  const definition = getDefinitionOrThrow(faction, country);
  const id = options.id ?? `${owner}-${country}-t${state.nextPieceId}`;
  if (state.pieces[id]) {
    throw new Error(`测试辅助：棋子 ID 重复 ${id}`);
  }
  state.nextPieceId += 1;
  const piece: PieceInstance = {
    id,
    definitionId: definition.id,
    owner,
    position: { ...position },
    alive: options.alive ?? true,
    overlappedWith: [...(options.overlappedWith ?? [])],
  };
  if (piece.alive) {
    state.board[cellIndex(piece.position)].push(id);
  }
  state.pieces[id] = piece;
  return piece;
}

/** 从棋盘上移除并标记死亡（用于构造“已死亡的历史棋子”）。 */
export function killPieceOffBoard(
  state: GameState,
  pieceId: string,
  reason: PieceInstance['deathReason'] = 'capture',
): void {
  const piece = state.pieces[pieceId];
  if (!piece?.alive) return;
  const cell = state.board[cellIndex(piece.position)];
  const index = cell.indexOf(pieceId);
  if (index >= 0) cell.splice(index, 1);
  piece.alive = false;
  piece.deathReason = reason;
}

export function findPiece(
  state: GameState,
  owner: PlayerId,
  country: CountryId,
): PieceInstance {
  const piece = findAliveByCountryInState(state, owner, country);
  if (!piece) throw new Error(`测试辅助：找不到 ${owner} 的 ${country}`);
  return piece;
}

/** 取出某棋子到某个坐标的所有合法选项（可能包含多种操作方式）。 */
export function optionsAt(
  state: GameState,
  pieceId: string,
  notation: string,
): ActionOption[] {
  const target = parsePosition(notation);
  return getLegalActions(state, pieceId).filter((option) =>
    positionsEqual(option.target, target),
  );
}

/** 取出唯一符合条件的选项；找不到或条件不唯一时抛错。 */
export function requireOption(
  state: GameState,
  pieceId: string,
  notation: string,
  selector: (option: ActionOption) => boolean = () => true,
): ActionOption {
  const matches = optionsAt(state, pieceId, notation).filter(selector);
  if (matches.length !== 1) {
    throw new Error(
      `测试辅助：${pieceId} 到 ${notation} 期望 1 个选项，实际 ${matches.length} 个：${matches
        .map((item) => item.key)
        .join(' / ')}`,
    );
  }
  return matches[0];
}

export function applyOptionOrThrow(state: GameState, option: ActionOption): GameState {
  const result = applyOption(state, option);
  if (!result.ok) {
    throw new Error(`测试辅助：合法选项执行失败：${result.error}`);
  }
  return result.state;
}

export function doMove(
  state: GameState,
  pieceId: string,
  notation: string,
  selector?: (option: ActionOption) => boolean,
): GameState {
  return applyOptionOrThrow(state, requireOption(state, pieceId, notation, selector));
}

export function doAction(state: GameState, action: GameAction): GameState {
  const option = getLegalActions(state).find(
    (candidate) =>
      candidate.action.type === action.type &&
      candidate.action.pieceId === action.pieceId &&
      candidate.action.target.x === action.target.x &&
      candidate.action.target.y === action.target.y &&
      (action.type === 'MOVE'
        ? candidate.action.type === 'MOVE' && candidate.action.moveId === action.moveId
        : candidate.action.type === 'ACTIVE_SKILL' &&
          candidate.action.skillId === action.skillId),
  );
  if (!option) throw new Error('测试辅助：找不到对应操作');
  return applyOptionOrThrow(state, option);
}

/** 直接指定下一位行动方（测试中可让同一方连续操作，以缩短构造场景的步骤）。 */
export function giveTurn(state: GameState, player: PlayerId): GameState {
  state.currentPlayer = player;
  return state;
}

export function eventTypes(events: GameEvent[]): string[] {
  return events.map((event) => event.type);
}

export function optionTitlesAt(
  state: GameState,
  pieceId: string,
  notation: string,
): string[] {
  return optionsAt(state, pieceId, notation).map((option) => option.title);
}

export function notationList(options: ActionOption[]): string[] {
  return [...new Set(options.map((option) => option.targetNotation))].sort();
}
