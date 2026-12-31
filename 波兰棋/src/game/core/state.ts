import { BOARD_HEIGHT, CELL_COUNT } from './constants';
import { cellIndex, clonePosition, isInsideBoard } from './coordinates';
import type {
  Board,
  CountryId,
  EndReason,
  FactionDefinition,
  FactionId,
  GameSetup,
  GameState,
  GameStatus,
  InitialPlacement,
  PieceInstance,
  PlayerId,
  Position,
} from './types';
import { getDefinition, getDefinitionOrThrow, isKingPiece } from '../pieces/definitions';
import { getFaction } from '../pieces/factions';

export function createEmptyBoard(): Board {
  return Array.from({ length: CELL_COUNT }, () => [] as string[]);
}

export function otherPlayer(player: PlayerId): PlayerId {
  return player === 'blue' ? 'yellow' : 'blue';
}

export function getPlayerFaction(setup: GameSetup, player: PlayerId): FactionId {
  return setup.players[player].faction;
}

export function getPlayerFactionFromState(state: GameState, player: PlayerId): FactionId {
  return state.setup.players[player].faction;
}

export function getPlayerName(state: GameState, player: PlayerId): string {
  return state.setup.players[player].name;
}

/**
 * 座位朝向：蓝方席位始终位于下侧、向前为 +y；黄方席位始终位于上侧、作 180° 旋转。
 * 测试模式下同一阵营可以占据任一席位，棋子规则仍按座位朝向旋转。
 */
export function getSeatRotation(player: PlayerId): { x: 1 | -1; y: 1 | -1 } {
  return player === 'blue' ? { x: 1, y: 1 } : { x: -1, y: -1 };
}

/**
 * 把阵营的初始布局放到指定席位上：
 * 阵营自带布局按其“本位”（红色系等下方阵营在下侧，黄色测试阵营在上侧）定义；
 * 如果该阵营被放到另一侧席位（例如测试模式中黄方席位选择蓝色阵营），则上下镜像到对应半场。
 */
export function getSeatInitialPlacements(
  faction: FactionDefinition,
  player: PlayerId,
): InitialPlacement[] {
  const homeIsBottom = faction.rotation.y === 1;
  const seatIsBottom = player === 'blue';
  if (homeIsBottom === seatIsBottom) return faction.initialPlacements;
  return faction.initialPlacements.map((placement) => ({
    country: placement.country,
    position: { x: placement.position.x, y: BOARD_HEIGHT - 1 - placement.position.y },
  }));
}

/**
 * 根据阵营选择与测试模式创建初始对局。
 * 先手在未显式指定时由 rng 随机决定（默认 Math.random）。
 */
export function createInitialState(setup: GameSetup, rng: () => number = Math.random): GameState {
  const blueSetup = setup.players.blue;
  const yellowSetup = setup.players.yellow;
  const blueFaction = getFaction(blueSetup.faction);
  const yellowFaction = getFaction(yellowSetup.faction);

  if (!blueFaction.playable) {
    throw new Error(`${blueFaction.name}尚未开放：${blueFaction.note}`);
  }
  if (!yellowFaction.playable) {
    throw new Error(`${yellowFaction.name}尚未开放：${yellowFaction.note}`);
  }
  if (blueFaction.id === yellowFaction.id && !setup.allowSameFaction) {
    throw new Error('双方不能选择相同阵营；如需同阵营对弈，请开启测试模式。');
  }

  const startingPlayer: PlayerId =
    setup.startingPlayer ?? (rng() < 0.5 ? 'blue' : 'yellow');

  const state: GameState = {
    board: createEmptyBoard(),
    pieces: {},
    currentPlayer: startingPlayer,
    turn: 1,
    history: [],
    events: [],
    status: { phase: 'playing' },
    setup: {
      players: {
        blue: { ...blueSetup },
        yellow: { ...yellowSetup },
      },
      allowSameFaction: setup.allowSameFaction,
      startingPlayer,
    },
    nextPieceId: 1,
  };

  const initialCounts: Record<string, Record<string, number>> = { blue: {}, yellow: {} };
  const players: PlayerId[] = ['blue', 'yellow'];

  for (const player of players) {
    const faction = getFaction(state.setup.players[player].faction);
    for (const placement of getSeatInitialPlacements(faction, player)) {
      if (!isInsideBoard(placement.position)) {
        throw new Error(`初始布局越界：${faction.name} ${placement.country}`);
      }
      const definition = getDefinitionOrThrow(faction.id, placement.country);
      const count = (initialCounts[player][placement.country] ?? 0) + 1;
      initialCounts[player][placement.country] = count;
      const id = `${player}-${placement.country}-${count}`;
      const instance: PieceInstance = {
        id,
        definitionId: definition.id,
        owner: player,
        position: clonePosition(placement.position),
        alive: true,
        overlappedWith: [],
      };
      state.pieces[id] = instance;
      state.board[cellIndex(placement.position)].push(id);
    }
  }

  return state;
}

/** 深拷贝状态。对局记录与事件对象按不可变数据处理，只复制数组外壳。 */
export function cloneState(state: GameState): GameState {
  const pieces: Record<string, PieceInstance> = {};
  for (const [id, piece] of Object.entries(state.pieces)) {
    pieces[id] = {
      ...piece,
      position: clonePosition(piece.position),
      overlappedWith: [...piece.overlappedWith],
    };
  }
  return {
    board: state.board.map((cell) => [...cell]),
    pieces,
    currentPlayer: state.currentPlayer,
    turn: state.turn,
    history: [...state.history],
    events: [...state.events],
    status: state.status,
    setup: {
      ...state.setup,
      players: {
        blue: { ...state.setup.players.blue },
        yellow: { ...state.setup.players.yellow },
      },
    },
    nextPieceId: state.nextPieceId,
  };
}

export function getCellIds(state: GameState, position: Position): string[] {
  if (!isInsideBoard(position)) return [];
  return state.board[cellIndex(position)] ?? [];
}

export function getAlivePiecesAt(state: GameState, position: Position): PieceInstance[] {
  return getCellIds(state, position)
    .map((id) => state.pieces[id])
    .filter((piece): piece is PieceInstance => Boolean(piece?.alive));
}

export function getAlivePiece(state: GameState, pieceId: string): PieceInstance | undefined {
  const piece = state.pieces[pieceId];
  return piece?.alive ? piece : undefined;
}

export function getAlivePieces(state: GameState): PieceInstance[] {
  return Object.values(state.pieces).filter((piece) => piece.alive);
}

export function getAlivePiecesOfOwner(state: GameState, owner: PlayerId): PieceInstance[] {
  return getAlivePieces(state).filter((piece) => piece.owner === owner);
}

/** 按棋子实例 ID 排序，保证事件与结算顺序可复现。 */
export function getAlivePiecesOfOwnerSorted(state: GameState, owner: PlayerId): PieceInstance[] {
  return getAlivePiecesOfOwner(state, owner).sort((a, b) => a.id.localeCompare(b.id));
}

export function findAlivePieceByCountry(
  state: GameState,
  owner: PlayerId,
  country: CountryId,
): PieceInstance | undefined {
  return getAlivePiecesOfOwnerSorted(state, owner).find(
    (piece) => getDefinition(piece.definitionId).country === country,
  );
}

export function getKingPieces(state: GameState, owner: PlayerId): PieceInstance[] {
  return getAlivePiecesOfOwner(state, owner).filter((piece) => isKingPiece(piece));
}

export function hasLivingKing(state: GameState, owner: PlayerId): boolean {
  return getKingPieces(state, owner).length > 0;
}

/** 向棋盘加入棋子实例（只操作占位，不修改 pieces 表）。 */
export function addIdToBoard(state: GameState, pieceId: string, position: Position): void {
  const cell = state.board[cellIndex(position)];
  if (!cell.includes(pieceId)) {
    cell.push(pieceId);
  }
}

/** 从棋盘移除棋子实例占位（不修改存活状态）。 */
export function removeIdFromBoard(state: GameState, pieceId: string, position: Position): void {
  if (!isInsideBoard(position)) return;
  const cell = state.board[cellIndex(position)];
  const index = cell.indexOf(pieceId);
  if (index >= 0) {
    cell.splice(index, 1);
  }
}

export interface SpawnPieceOptions {
  position: Position;
  /** 直接指定 ID 时使用；否则按 nextPieceId 自增生成。 */
  id?: string;
  addToBoard?: boolean;
}

/** 创建新棋子实例（合成棋 / 变身棋）。 */
export function spawnPiece(
  state: GameState,
  owner: PlayerId,
  definitionId: string,
  options: SpawnPieceOptions,
): PieceInstance {
  const definition = getDefinition(definitionId);
  const id = options.id ?? `${owner}-${definition.country}-n${state.nextPieceId}`;
  if (state.pieces[id]) {
    throw new Error(`棋子实例 ID 重复：${id}`);
  }
  state.nextPieceId += 1;
  const piece: PieceInstance = {
    id,
    definitionId,
    owner,
    position: clonePosition(options.position),
    alive: true,
    overlappedWith: [],
  };
  state.pieces[id] = piece;
  if (options.addToBoard !== false) {
    addIdToBoard(state, id, piece.position);
  }
  return piece;
}

export function finishGame(
  _state: GameState,
  winner: PlayerId | 'draw',
  reason: EndReason,
): GameStatus {
  return { phase: 'finished', winner, reason };
}

export function isGameFinished(state: GameState): boolean {
  return state.status.phase === 'finished';
}
