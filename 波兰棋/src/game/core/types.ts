/**
 * 波兰棋 · 核心类型
 *
 * 这一层只定义数据形状，不依赖 React、DOM 或任何界面代码。
 * 规则引擎、测试和界面共用同一套类型。
 */

export type PlayerId = 'blue' | 'yellow';

export const PLAYER_IDS: readonly PlayerId[] = ['blue', 'yellow'];

/** 九种阵营。颜色是阵营标识，与座位（PlayerId）分开，便于以后替换阵营。 */
export type FactionId =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'cyan'
  | 'blue'
  | 'purple'
  | 'black'
  | 'white';

export type CountryId =
  | 'usa'
  | 'uk'
  | 'france'
  | 'portugal'
  | 'spain'
  | 'italy'
  | 'ireland'
  | 'germany'
  | 'austria'
  | 'hungary'
  | 'british_empire'
  | 'third_reich';

export interface Position {
  x: number;
  y: number;
}

/** board 长度为 80；每个格子保存位于该格的棋子实例 ID。允许特殊重叠时数组可含多个 ID。 */
export type Board = string[][];

export interface RelativeOffset {
  dx: number;
  dy: number;
}

/** 相对当前阵营视角的射线方向。min/max 为沿该方向移动的格数范围。 */
export interface RayVector {
  dir: RelativeOffset;
  min: number;
  max: number;
}

export type MoveMethod = 'push' | 'jump';

/**
 * 走法的启用条件。
 * - france_not_threatened / france_threatened：法国是否正受到“可被吃子消灭”的威胁
 * - italy_row_friendly / italy_col_friendly：意大利同行 / 同列是否存在其他友方棋子
 */
export type MoveCondition =
  | 'france_not_threatened'
  | 'france_threatened'
  | 'italy_row_friendly'
  | 'italy_col_friendly';

export interface MoveRule {
  id: string;
  /** 界面与对局记录中显示的中文名称 */
  label: string;
  method: MoveMethod;
  /** 允许在终点吃子，默认 true */
  allowCapture?: boolean;
  /** 仅允许吃子：落点必须实际吃掉至少一枚敌方棋子，不能移动到空格，默认 false */
  captureOnly?: boolean;
  /** 精确偏移目标（相对阵营视角）；推走法会检查起点到终点之间的所有格 */
  steps?: RelativeOffset[];
  /** 射线方向；推走法会逐格检查前序格 */
  rays?: RayVector[];
  condition?: MoveCondition;
}

export type ActiveSkillKind = 'teleport_ally';

export interface ActiveSkillDefinition {
  id: string;
  name: string;
  description: string;
  kind: ActiveSkillKind;
  /** 被传送的友方棋子国家 */
  targetCountry: CountryId;
  /** 围绕技能拥有者周围一圈（8 个相邻格，不含自身所在格） */
  targetMode: 'ring_around_actor';
  /** 是否允许在终点吃子（技能吃） */
  capture: boolean;
}

export interface PassiveDefinition {
  id: string;
  name: string;
  description: string;
}

export type PieceRole = 'king' | 'standard' | 'fused' | 'transformed';

/** 棋子定义：一种棋子的固定规则。 */
export interface PieceDefinition {
  id: string;
  faction: FactionId;
  country: CountryId;
  name: string;
  /** 棋子上显示的短字 */
  shortName: string;
  /** 棋子上显示的拉丁缩写 */
  latin: string;
  role: PieceRole;
  isKing: boolean;
  moves: MoveRule[];
  activeSkills: ActiveSkillDefinition[];
  passives: PassiveDefinition[];
  /** 一句话简介，用于卡片和操作台标题区 */
  summary: string;
  /** 面向玩家的详细中文说明：逐条解释走法、吃子、技能、限制与注意点 */
  details: string[];
  testOnly?: boolean;
}

export type RuleStatus = 'complete' | 'test' | 'pending';

export interface InitialPlacement {
  country: CountryId;
  position: Position;
}

export interface FactionDefinition {
  id: FactionId;
  name: string;
  englishName: string;
  color: string;
  /** 阵营视角到棋盘坐标的旋转：前 = (0, +1) 旋转后为 (0, rotation.y)。 */
  rotation: { x: 1 | -1; y: 1 | -1 };
  playable: boolean;
  ruleStatus: RuleStatus;
  note: string;
  initialPlacements: InitialPlacement[];
}

/** 玩家主动操作：普通移动或主动技能。 */
export type GameAction =
  | {
      type: 'MOVE';
      pieceId: string;
      moveId: string;
      target: Position;
    }
  | {
      type: 'ACTIVE_SKILL';
      pieceId: string;
      skillId: string;
      target: Position;
    };

/** 认输不是棋盘操作，但会进入对局记录并结束对局。 */
export interface ResignAction {
  type: 'RESIGN';
}

export type RecordedAction = GameAction | ResignAction;

export type DeathReason = 'capture' | 'fused' | 'transformed' | 'passive_direct';

/** 棋子实例：棋盘上某一枚具体棋子。死亡、合成、变身后仍保留记录。 */
export interface PieceInstance {
  id: string;
  definitionId: string;
  owner: PlayerId;
  position: Position;
  alive: boolean;
  deathReason?: DeathReason;
  /** 曾经同格重叠过的棋子实例 ID（对称记录）；用于德国→德意志第三帝国的历史条件。 */
  overlappedWith: string[];
}

export type ActivePhase = 'france_threatened' | 'third_reich_line_kill';

export interface PieceMovedEvent {
  type: 'PieceMoved';
  /** 实际改变位置的棋子 */
  pieceId: string;
  /** 发动本次操作的棋子（主动技能时是技能拥有者） */
  actorPieceId: string;
  actor: PlayerId;
  from: Position;
  to: Position;
  via: 'move' | 'active_skill';
  moveId?: string;
  skillId?: string;
}

export interface PieceCapturedEvent {
  type: 'PieceCaptured';
  pieceId: string;
  victimOwner: PlayerId;
  byPieceId: string;
  byOwner: PlayerId;
  at: Position;
  cause: 'move' | 'active_skill';
}

export interface PieceDiedEvent {
  type: 'PieceDied';
  pieceId: string;
  owner: PlayerId;
  at: Position;
  cause: 'capture' | 'passive_direct';
  sourcePieceId?: string;
  passiveId?: string;
}

export interface FusionOccurredEvent {
  type: 'FusionOccurred';
  owner: PlayerId;
  at: Position;
  consumedPieceIds: [string, string];
  resultPieceId: string;
  resultDefinitionId: string;
}

export interface TransformationOccurredEvent {
  type: 'TransformationOccurred';
  owner: PlayerId;
  at: Position;
  fromPieceId: string;
  toPieceId: string;
  fromDefinitionId: string;
  toDefinitionId: string;
}

export interface PassiveTriggeredEvent {
  type: 'PassiveTriggered';
  pieceId: string;
  owner: PlayerId;
  passiveId: string;
  targetPieceId?: string;
}

export type EndReason = 'kings_lost' | 'no_legal_actions' | 'resignation';

export interface GameEndedEvent {
  type: 'GameEnded';
  winner: PlayerId | 'draw';
  reason: EndReason;
}

export type GameEvent =
  | PieceMovedEvent
  | PieceCapturedEvent
  | PieceDiedEvent
  | FusionOccurredEvent
  | TransformationOccurredEvent
  | PassiveTriggeredEvent
  | GameEndedEvent;

export type GameEventType = GameEvent['type'];

export interface AppliedAction {
  /** 本次操作发生时的回合数（从 1 开始） */
  turn: number;
  player: PlayerId;
  action: RecordedAction;
  events: GameEvent[];
  summary: string;
}

export interface PlayerSetup {
  name: string;
  faction: FactionId;
}

export interface GameSetup {
  players: Record<PlayerId, PlayerSetup>;
  /** 测试模式：允许双方选择相同阵营 */
  allowSameFaction: boolean;
  /** 指定先手；省略时开局随机决定 */
  startingPlayer?: PlayerId;
}

export type GameStatus =
  | { phase: 'playing' }
  | { phase: 'finished'; winner: PlayerId | 'draw'; reason: EndReason };

/** 统一棋盘状态。 */
export interface GameState {
  board: Board;
  pieces: Record<string, PieceInstance>;
  currentPlayer: PlayerId;
  /** 当前操作计数，第一步为 1 */
  turn: number;
  history: AppliedAction[];
  /** 最近一次操作产生的全部事件（含连锁结算） */
  events: GameEvent[];
  status: GameStatus;
  setup: GameSetup;
  nextPieceId: number;
}

/** 一个合法操作选项：既交给引擎执行，也直接用于界面提示。 */
export interface ActionOption {
  key: string;
  action: GameAction;
  kind: 'move' | 'active_skill';
  group: '普通走法' | '主动技能';
  title: string;
  description: string;
  /** 发动操作的棋子（技能拥有者） */
  actorPieceId: string;
  /** 实际移动的棋子（主动技能时是英国 / 大英帝国） */
  movedPieceId: string;
  target: Position;
  targetNotation: string;
  captures: string[];
  tags: string[];
}

export type ActionResult =
  | { ok: true; state: GameState; option: ActionOption }
  | { ok: false; error: string; state: GameState };
