import type { ActionOption, GameAction, GameSetup, GameState, PlayerId } from '../core/types';

/**
 * 联网扩展预留接口（阶段八）。
 * 当前本地对弈直接调用 engine.applyAction，不经过任何网络实现。
 * 未来服务器只需实现同一组语义：提交标准 GameAction，并由规则引擎在服务端验证与结算。
 */

export interface RoomSeat {
  player: PlayerId;
  displayName: string;
  faction: GameSetup['players'][PlayerId]['faction'];
  connected: boolean;
}

export interface RoomSnapshot {
  roomId: string;
  revision: number;
  seats: Partial<Record<PlayerId, RoomSeat>>;
  setup: GameSetup;
  state: GameState;
}

/** 客户端 → 服务端 */
export interface ClientToServerMessages {
  createRoom: { setup: GameSetup };
  joinRoom: { roomId: string; displayName: string };
  submitAction: { roomId: string; expectedRevision: number; action: GameAction };
  resign: { roomId: string; expectedRevision: number };
  requestSync: { roomId: string };
}

/** 服务端 → 客户端 */
export interface ServerToClientMessages {
  roomSnapshot: RoomSnapshot;
  statePatched: { roomId: string; revision: number; state: GameState; acceptedActionKey?: string };
  actionRejected: { roomId: string; reason: string };
  opponentDisconnected: { roomId: string; player: PlayerId };
  opponentReconnected: { roomId: string; player: PlayerId };
}

export interface GameTransport {
  createRoom(setup: GameSetup): Promise<RoomSnapshot>;
  joinRoom(roomId: string, displayName: string): Promise<RoomSnapshot>;
  submitAction(roomId: string, expectedRevision: number, action: GameAction): Promise<void>;
  submitOption(roomId: string, expectedRevision: number, option: ActionOption): Promise<void>;
  resign(roomId: string, expectedRevision: number): Promise<void>;
  subscribe(roomId: string, listener: (snapshot: RoomSnapshot) => void): () => void;
}
