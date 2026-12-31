/**
 * state.ts — 棋盘、玩家与对局状态的基础定义和纯工具函数。
 *
 * 本文件同时支撑：
 * - 6×6 主棋盘上的秘密选位、普通操作、全部 15 个技能；
 * - 领域触发的 2×2 死斗子地图（坐标写作 1a、1b、2a、2b，对应左上、右上、左下、右下）。
 */

/** 默认主棋盘尺寸；实际尺寸保存在 GameState.boardSize / PlayerState.boardSize 中。 */
export const BOARD_SIZE = 6;
export const MIN_BOARD_SIZE = 4;
export const MAX_BOARD_SIZE = 10;
export const DUEL_SIZE = 2;
/** 每位玩家一局最多可以进行的「搜区」次数。 */
export const SEARCH_AREA_LIMIT = 5;
/** 普通玩家胜利点数达到该值即直接获胜（连续「呐喊」从第 2 次起每次获得 1 点）。 */
export const VICTORY_POINTS_TO_WIN = 3;
/** 拥有「眩晕」的玩家需要达到该胜利点数才能直接获胜。 */
export const STUN_VICTORY_POINTS_TO_WIN = 4;
/** 必须至少进行过这么多次普通攻击才能「呐喊」（补刀不额外计数）。v3.2 起只需 1 次。 */
export const SHOUT_NORMAL_ATTACKS_REQUIRED = 1;

/** 定制棋盘大小必须为 4~10 之间的偶数（4、6、8、10）。 */
export function isValidBoardSize(size: number): boolean {
  return (
    Number.isInteger(size) &&
    size >= MIN_BOARD_SIZE &&
    size <= MAX_BOARD_SIZE &&
    size % 2 === 0
  );
}

export const ROW_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
export const COL_LETTERS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'] as const;

export type Coord = { row: number; col: number };
export type LineType = 'row' | 'col';
export type Quadrant = '左上' | '右上' | '左下' | '右下';
export type Direction = 'up' | 'right' | 'down' | 'left';

export const DIRECTIONS: readonly Direction[] = ['up', 'right', 'down', 'left'];

export type SkillId =
  | 'flashlight'
  | 'heavyStrike'
  | 'goldenBlade'
  | 'bow'
  | 'curse'
  | 'footStrength'
  | 'sprint'
  | 'stun'
  | 'spikes'
  | 'crush'
  | 'finisher'
  | 'invincible'
  | 'domain'
  | 'returnSpear'
  | 'stealth'
  | 'craftStaff'
  | 'dismantleStaff';

export type Phase = 'picking' | 'normal' | 'duel' | 'gameOver';
export type DuelStage = 'picking' | 'active';
export type GameResult = 'winner' | 'draw' | null;
/** 获胜方式：淘汰所有对手，或通过连续「呐喊」获得 3 个胜利点数。 */
export type WinReason = 'lastAlive' | 'victoryPoints' | null;
export type PlayerController = 'human' | 'ai';
/** AI 玩家的决策难度（只影响 AI 的启发式策略，不影响任何规则，也不改变 AI 的信息集）。 */
export type AiDifficulty = 'easy' | 'normal' | 'hard';

/**
 * 公开日志附带的结构化公开事件。
 * 仅包含当时所有玩家都能从公开日志得知的信息；AI 观察只根据这些事件更新对对手位置的认知，
 * 不读取任何隐藏状态（对手真实位置、私密日志、未公开的技能次数等）。
 */
export type PublicEvent =
  | { type: 'reveal_positions'; positions: Array<{ playerId: string; coord: Coord }> }
  | { type: 'move'; actorId: string; kind: 'le' | 'sprint' }
  | { type: 'move_walkTwo'; actorId: string; origin: Coord }
  | { type: 'reveal_quadrant'; targetId: string; quadrant: Quadrant }
  | {
      type: 'reveal_line';
      targetId: string;
      lineType: LineType;
      index: number;
      /** 查行列的附加公开：询问行时公开询问者自己所在列；询问列时公开询问者自己所在行。 */
      actorReveal?: { playerId: string; lineType: LineType; index: number };
    }
  | {
      /**
       * 公开攻击声明：日志公开了攻击方式与目标/方向，观察者可据此约束攻击者自己的可能位置。
       * 例如普通攻击目标为 3a 时，攻击者只能位于 3a 自身或上下左右相邻格。
       */
      type: 'attack_declared';
      actorId: string;
      kind:
        | 'normalAttack'
        | 'finisherAttack'
        | 'goldenBlade'
        | 'bow'
        | 'curse'
        | 'heavyStrike'
        | 'spikes'
        | 'crush';
      target?: Coord;
      direction?: Direction;
      cells?: Coord[];
    }
  | {
      /**
       * 攻击未命中任何其他存活玩家：公开日志即证明这些格子内没有攻击者以外的存活玩家。
       * 观察者可据此把对应格子从对手的可能位置中排除（不会排除攻击者自己的位置）。
       */
      type: 'attack_empty';
      actorId: string;
      cells: Coord[];
    }
  | {
      type: 'shout';
      actorId: string;
      coord: Coord;
      /** 连续呐喊次数（从 1 开始）。 */
      shoutStreak: number;
      /** 本次呐喊后的胜利点数。 */
      victoryPoints: number;
    }
  | {
      /**
       * 玩家领取击杀奖励并秘密学习了新技能。
       * 公开事件只说明「学习了新技能」，绝不包含具体技能；对手需在信息不完全下决策。
       */
      type: 'skill_learned';
      playerId: string;
    }
  | { type: 'duel_start'; participants: string[] }
  | {
      /**
       * 经典模式缩圈（v3.2，公开信息）：本批缩掉的格子与因此被淘汰的玩家。
       * 所有仍存活的玩家都不可能位于这些格子上；被淘汰者位置即其所在被缩掉的格子。
       */
      type: 'shrink';
      batchIndex: number;
      removed: Coord[];
      victims: Array<{ playerId: string; coord: Coord }>;
    }
  | {
      /** 公开使用「无敌」：连续 turns 个自己的回合免疫伤害（含当前回合）。 */
      type: 'invincible';
      actorId: string;
      turns: number;
    }
  | {
      /** 某玩家刚结束一个自己的回合（含额外回合；眩晕跳过回合不算）：用于公开推导无敌剩余回合数。 */
      type: 'own_turn_end';
      actorId: string;
    }
  | { type: 'duel_end'; survivorId: string | null };

export type DuelState = {
  /** 被拉入死斗的玩家（按主行动顺序保存）。 */
  participants: string[];
  /** 死斗行动顺序：发动者固定先手，其他参与者随机。 */
  order: string[];
  /** 死斗进行中时，当前行动者在 order 中的下标。 */
  currentIndex: number;
  mapSize: 2;
  /** picking：按 order 秘密选择 2×2 初始站位；active：正常进行死斗回合。 */
  stage: DuelStage;
  /** picking 阶段下一位选位者在 order 中的下标。 */
  pickIndex: number;
  /** 发动「领域」的玩家。 */
  activatorId: string;
};

export type LogKind =
  | 'system'
  | 'action'
  | 'info'
  | 'combat'
  | 'skill'
  | 'death'
  | 'duel'
  | 'stun';

export type LogEntry = {
  id: number;
  /** 产生该日志时的回合序号；选位阶段为 0。 */
  turn: number;
  kind: LogKind;
  text: string;
  /** 仅公开日志携带：供机器/界面/AI 以结构化方式读取公开信息；一条日志可同时携带多个公开事件。 */
  events?: PublicEvent[];
};

/** 玩家已学会的一个技能及其剩余可用次数（null 表示无限制）。同一技能通过击杀奖励可叠加次数。 */
export type PlayerSkill = {
  skillId: SkillId;
  usesLeft: number | null;
};

export type PlayerState = {
  id: string;
  name: string;
  /** 是否由本地 AI 控制（公开配置，不影响规则）。 */
  isAi: boolean;
  /** AI 决策难度（公开配置，不影响规则；人类玩家固定为 normal）。 */
  aiDifficulty: AiDifficulty;
  /** 所属对局的主棋盘尺寸（N×N，默认 6；死斗地图固定 2×2）。 */
  boardSize: number;
  /** 主棋盘位置；选位完成前为 null。死斗期间仍保留主棋盘原位置。 */
  position: Coord | null;
  /** 0~1 之间，可为 1、0.5、0；≤0 即死亡。 */
  hp: number;
  alive: boolean;
  /**
   * 开局选择的技能（兼容字段 / 主技能）。v2.0 起技能不再替换：击杀奖励会新增技能或叠加
   * 同一技能的剩余次数，全部拥有的技能保存在 skills 中。
   */
  skillId: SkillId;
  /** 开局技能当前的剩余次数（与 skills 中主技能同步，供兼容读取）。 */
  skillUsesLeft: number | null;
  /** 全部已拥有技能及各自剩余次数；顺序为初始技能在前，之后按学习顺序追加。 */
  skills: PlayerSkill[];
  /**
   * 公开可被其他玩家知晓的技能集合。开局包含初始技能；通过击杀奖励秘密学习的新技能
   * 不会立刻加入，直到该玩家公开使用该具名技能（或它本来就是公开已知技能）。
   */
  publicSkills: SkillId[];
  /** 尚未被公开揭示的秘密学习次数（≥0；用于对手观察中的“存在未知技能/未知强化”提示）。 */
  secretLearnCount: number;
  /** 已结束的自己的回合数（含眩晕跳过回合与额外回合；用于经典模式缩圈的轮次与预警）。 */
  turnsTaken: number;
  /** 连续使用普通操作 1「了」的自己的回合数（0~2）。 */
  consecutiveLeCount: number;
  /** 连续使用普通操作「呐喊」的自己的行动次数（任何其他行动都会清零）。 */
  shoutStreak: number;
  /** 胜利点数（普通玩家达到 3、拥有眩晕的玩家达到 4 立即获胜）。 */
  victoryPoints: number;
  /** 已进行过的普通攻击次数（含死斗普通攻击；补刀不额外计数，用于「呐喊」前置条件）。 */
  normalAttacksPerformed: number;
  /** 是否已经拥有/学习过被动技能（击杀奖励中被动技能不能重复学习）。 */
  passiveLearned: boolean;
  /** 本局剩余的普通操作「搜区」次数（初始 5，每位玩家一局最多 5 次）。 */
  searchUsesLeft: number;
  /** 剩余免疫伤害的自己的回合数；0 表示未处于无敌。 */
  invincibleTurns: number;
  /** 上一个自己的回合是否触发了足力健走 2 格。 */
  footStrengthUsedLastTurn: boolean;
  /** 眩晕产生的额外行动回合数：自己的回合结束时若 >0 则消耗 1 并立即再行动。 */
  extraTurns: number;
  /** 眩晕剩余跳过回合数；被跳过的回合不执行行动、不改变连续「了」等计数。 */
  stunSkipTurns: number;
  /** 是否正在死斗中。 */
  inDuel: boolean;
  /** 死斗中的 2×2 位置（1a/1b/2a/2b）。 */
  duelPosition?: Coord;
  /** 进入死斗前的主棋盘位置；死斗结束后存活者回到这里。 */
  originalPosition?: Coord;
};

export type PendingFinisher = {
  playerId: string;
};

/** 击杀奖励待领取：击杀者必须先秘密学习一个技能（或放弃），然后再行动一次。 */
export type PendingKillReward = {
  playerId: string;
};

/** 公开棋盘临时标记所在的棋盘：主棋盘或 2×2 死斗棋盘。 */
export type BoardMarkScope = 'main' | 'duel';

/**
 * 公开棋盘上的临时提示标记（只在下一轮内显示，过期后由引擎清理/界面忽略）：
 * - attack：被攻击的格子（显示「×」）；
 * - death：因攻击/伤害死亡的玩家位置（公开显示该玩家棋子一轮）。
 */
export type BoardMark = {
  kind: 'attack' | 'curse' | 'death';
  scope: BoardMarkScope;
  coord: Coord;
  /** 仅 death 标记使用：被公开位置的死亡玩家。 */
  playerId?: string;
  /** 过期回合序号（不含）：当 turnNumber >= expiresAtTurn 时不再显示。 */
  expiresAtTurn: number;
};

// ---------------------------------------------------------------------------
// 对局回放（对局结束后公开的完整操作记录）
// ---------------------------------------------------------------------------

export type ReplayPlayerSnapshot = {
  id: string;
  name: string;
  /** 玩家类型（可选以兼容旧回放）；false 为人类，true 为 AI。 */
  isAi?: boolean;
  /** AI 难度（旧回放或人类玩家可缺省）。 */
  aiDifficulty?: AiDifficulty;
  /** 开局/主技能（兼容字段）。 */
  skillId: SkillId;
  /** 全部已拥有技能与剩余次数（对局结束后公开）。 */
  skills: PlayerSkill[];
  alive: boolean;
  hp: number;
  position: Coord | null;
  duelPosition?: Coord;
  inDuel: boolean;
  skillUsesLeft: number | null;
  consecutiveLeCount: number;
  shoutStreak: number;
  victoryPoints: number;
  normalAttacksPerformed: number;
  invincibleTurns: number;
};

export type ReplayDuelSnapshot = {
  participants: string[];
  order: string[];
  currentIndex: number;
  activatorId: string;
  stage: DuelStage;
};

export type ReplaySnapshot = {
  phase: Phase;
  turnNumber: number;
  /** 本局主棋盘尺寸（N×N）。 */
  boardSize: number;
  turnOrder: string[];
  currentPlayerIndex: number;
  players: ReplayPlayerSnapshot[];
  duel: ReplayDuelSnapshot | null;
  /** 该步骤执行后仍在显示期内的公开临时标记（攻击「×」、阵亡位置公开一轮）。 */
  boardMarks: BoardMark[];
  /** 经典模式缩圈（v3.2）：该步骤后主棋盘已缩掉的格子与下一批将缩掉的格子（旧分享回放可缺省）。 */
  removedCells?: Coord[];
  nextShrinkCells?: Coord[];
};

export type ReplayStepKind = 'pick' | 'duelPick' | 'action' | 'duelAction';

export type ReplayStep = {
  /** 从 0 开始的步骤序号。 */
  index: number;
  kind: ReplayStepKind;
  actorId: string;
  actorName: string;
  /** 简短动作标签（含真实目标/落点；对局结束后可公开）。 */
  label: string;
  /** 详细说明：公开结果 + 裁判侧完整记录（技能名、真实起止点、触发信息等）。 */
  detail: string;
  /** 该步骤对应的真实行动（对局结束后公开，用于回放动态效果；选位步骤没有）。 */
  action?: GameAction;
  /** 执行完该步骤后的完整状态快照。 */
  snapshot: ReplaySnapshot;
};

export type GameState = {
  /** 主棋盘尺寸（N×N，4~10，默认 6）。 */
  boardSize: number;
  /** 调试模式：对局中公开裁判面板；人类玩家可连续行动，直到手动「确认结束回合」。 */
  debugMode: boolean;
  /** 调试模式下一个完整回合内是否触发过足力健（手动结束回合时同步到 footStrengthUsedLastTurn）。 */
  debugFootStrengthTriggered: boolean;
  /**
   * 普通对局（非调试）中，人类玩家行动与动画结束后需要点击「确认结束回合」才执行回合收尾。
   * 引擎默认 false 以保持纯规则测试的自动回合推进；界面创建对局时始终开启。
   */
  confirmEndTurn: boolean;
  /** 非调试模式下，当前人类玩家的行动已结算，等待点击「确认结束回合」。 */
  pendingTurnEnd: boolean;
  /** 等待确认结束期间保存本次行动是否触发过足力健，确认收尾时同步到 footStrengthUsedLastTurn。 */
  pendingTurnEndFootStrength: boolean;
  /** 按入座配置顺序保存，颜色与身份索引依赖于此顺序。 */
  players: PlayerState[];
  /** 随机选位顺序，同时也是主棋盘行动顺序。 */
  turnOrder: string[];
  currentPlayerIndex: number;
  phase: Phase;
  turnNumber: number;
  /** 主棋盘下一个尚未选位的玩家在 turnOrder 中的下标。 */
  pickIndex: number;
  pendingFinisher: PendingFinisher | null;
  /** 击杀奖励待领取（学习技能后继续行动）；null 表示没有待领取奖励。 */
  pendingKillReward: PendingKillReward | null;
  duel: DuelState | null;
  winnerIds: string[];
  result: GameResult;
  /** 对局获胜原因：最后存活者或 3 个胜利点数；平局/进行中为 null。 */
  winReason: WinReason;
  publicLog: LogEntry[];
  privateLogs: Record<string, LogEntry[]>;
  nextLogId: number;
  /** 从开局到当前的全部选位/行动/死斗步骤回放记录（对局结束后公开查看）。 */
  replay: ReplayStep[];
  /** 公开棋盘临时标记：攻击格「×」与阵亡玩家位置公开（显示一轮）。 */
  boardMarks: BoardMark[];
  /** 经典模式缩圈（v3.2）：主棋盘缩圈批次（逐层外→内，最终保留中央 2×2）。 */
  shrinkBatches: Coord[][];
  /** 已应用的缩圈批次数。 */
  shrinkBatchesApplied: number;
  /** 主棋盘上已被缩掉的格子（不可进入、不可停留；缩圈时站在其中的玩家被淘汰）。 */
  removedCells: Coord[];
};

export type GameAction =
  | { type: 'le'; to: Coord; footStrengthTwo?: boolean }
  | { type: 'walkTwo'; to: Coord }
  | { type: 'shout' }
  /** 领取击杀奖励：秘密学习一个技能（替换当前技能并重置次数），随后继续行动一次。 */
  | { type: 'learnSkill'; skillId: SkillId }
  /** 领取击杀奖励：放弃学习新技能，保留当前技能并继续行动一次。 */
  | { type: 'skipLearnSkill' }
  | { type: 'searchArea'; targetId: string }
  | { type: 'inspectLine'; targetId: string; lineType: LineType }
  | { type: 'normalAttack'; target: Coord }
  | { type: 'flashlight'; lineType: LineType; index: number }
  | { type: 'heavyStrike' }
  | { type: 'goldenBlade'; target: Coord }
  | { type: 'bow'; target: Coord }
  | { type: 'curse'; target: Coord }
  | { type: 'sprint'; to: Coord }
  | { type: 'stun' }
  | { type: 'spikes' }
  | { type: 'crush'; direction: Direction }
  | { type: 'invincible' }
  | { type: 'domain' }
  | { type: 'finisherAttack'; target: Coord }
  | { type: 'declineFinisher' };

// ---------------------------------------------------------------------------
// 坐标与棋盘（size=6 主棋盘，size=2 死斗地图）
// ---------------------------------------------------------------------------

export function isInsideBoard(coord: Coord, size: number = BOARD_SIZE): boolean {
  return (
    !!coord &&
    Number.isInteger(coord.row) &&
    Number.isInteger(coord.col) &&
    coord.row >= 1 &&
    coord.row <= size &&
    coord.col >= 0 &&
    coord.col < size
  );
}

export function isInsideDuelBoard(coord: Coord): boolean {
  return isInsideBoard(coord, DUEL_SIZE);
}

export function coordKey(coord: Coord): string {
  return `${coord.row}${COL_LETTERS[coord.col]}`;
}

/** 格式化为「行列」，例如 3a；死斗地图中为 1a~2b。 */
export function formatCoord(coord: Coord): string {
  return `${coord.row}${COL_LETTERS[coord.col] ?? '?'}`;
}

export function parseCoord(text: string): Coord | null {
  const match = /^([1-9]|10)([a-j])$/i.exec(text.trim());
  if (!match) return null;
  const col = COL_LETTERS.indexOf(match[2].toLowerCase() as (typeof COL_LETTERS)[number]);
  if (col < 0) return null;
  return { row: Number(match[1]), col };
}

export function coordsEqual(a: Coord | null | undefined, b: Coord | null | undefined): boolean {
  return !!a && !!b && a.row === b.row && a.col === b.col;
}

export function manhattan(a: Coord, b: Coord): number {
  return Math.abs(a.row - b.row) + Math.abs(a.col - b.col);
}

export function chebyshev(a: Coord, b: Coord): number {
  return Math.max(Math.abs(a.row - b.row), Math.abs(a.col - b.col));
}

/** 公共边相邻（上下左右），仅返回棋盘内格子。 */
export function orthogonalNeighbors(coord: Coord, size: number = BOARD_SIZE): Coord[] {
  const candidates: Coord[] = [
    { row: coord.row - 1, col: coord.col },
    { row: coord.row, col: coord.col + 1 },
    { row: coord.row + 1, col: coord.col },
    { row: coord.row, col: coord.col - 1 },
  ];
  return candidates.filter((c) => isInsideBoard(c, size));
}

/** 斜角相邻（对角 1 格），仅返回棋盘内格子。 */
export function diagonalNeighbors(coord: Coord, size: number = BOARD_SIZE): Coord[] {
  const candidates: Coord[] = [
    { row: coord.row - 1, col: coord.col - 1 },
    { row: coord.row - 1, col: coord.col + 1 },
    { row: coord.row + 1, col: coord.col - 1 },
    { row: coord.row + 1, col: coord.col + 1 },
  ];
  return candidates.filter((c) => isInsideBoard(c, size));
}

export function allCoords(size: number = BOARD_SIZE): Coord[] {
  const coords: Coord[] = [];
  for (let row = 1; row <= size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      coords.push({ row, col });
    }
  }
  return coords;
}

/** 四分区：主棋盘按 3×3，死斗 2×2 按 1×1（1a 左上、1b 右上、2a 左下、2b 右下）。 */
export function quadrantOf(coord: Coord, size: number = BOARD_SIZE): Quadrant {
  const half = size / 2;
  const top = coord.row <= Math.ceil(half);
  const left = coord.col < half;
  if (top) return left ? '左上' : '右上';
  return left ? '左下' : '右下';
}

/** row 为 1..size。 */
export function coordsInRow(row: number, size: number = BOARD_SIZE): Coord[] {
  return COL_LETTERS.slice(0, size).map((_, col) => ({ row, col }));
}

/** col 为 0..size-1。 */
export function coordsInCol(col: number, size: number = BOARD_SIZE): Coord[] {
  return Array.from({ length: size }, (_, index) => ({ row: index + 1, col }));
}

export function directionDelta(direction: Direction): Coord {
  switch (direction) {
    case 'up':
      return { row: -1, col: 0 };
    case 'right':
      return { row: 0, col: 1 };
    case 'down':
      return { row: 1, col: 0 };
    case 'left':
      return { row: 0, col: -1 };
  }
}

/** 从 coord 沿指定方向走 steps 步后的坐标（不检查边界）。 */
export function stepCoord(coord: Coord, direction: Direction, steps = 1): Coord {
  const delta = directionDelta(direction);
  return { row: coord.row + delta.row * steps, col: coord.col + delta.col * steps };
}

// ---------------------------------------------------------------------------
// 主棋盘位置 / 死斗位置
// ---------------------------------------------------------------------------

/** 当前实际所在位置：死斗中为 duelPosition，否则为主棋盘 position。 */
export function activePosition(player: PlayerState): Coord | null {
  if (player.inDuel) return player.duelPosition ?? null;
  return player.position;
}

export function setActivePosition(player: PlayerState, coord: Coord): void {
  if (player.inDuel) {
    player.duelPosition = { ...coord };
  } else {
    player.position = { ...coord };
  }
}

export function boardSizeFor(player: PlayerState): number {
  return player.inDuel ? DUEL_SIZE : (player.boardSize ?? BOARD_SIZE);
}

/** 两名玩家是否处在同一张棋盘（主棋盘或同一场死斗）。 */
export function onSameBoard(a: PlayerState, b: PlayerState): boolean {
  return a.inDuel === b.inDuel;
}

// ---------------------------------------------------------------------------
// 玩家与状态查询
// ---------------------------------------------------------------------------

export function getPlayer(state: GameState, playerId: string): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

export function requirePlayer(state: GameState, playerId: string): PlayerState {
  const player = getPlayer(state, playerId);
  if (!player) throw new Error(`玩家不存在：${playerId}`);
  return player;
}

export function getAlivePlayers(state: GameState): PlayerState[] {
  return state.players.filter((player) => player.alive);
}

/** 按主行动顺序返回全部玩家（含死者）。 */
export function getTurnOrderedPlayers(state: GameState): PlayerState[] {
  return state.turnOrder
    .map((id) => getPlayer(state, id))
    .filter((player): player is PlayerState => !!player);
}

/** 按死斗行动顺序返回死斗参与者；不在死斗中时返回空数组。 */
export function getDuelOrderedPlayers(state: GameState): PlayerState[] {
  if (!state.duel) return [];
  return state.duel.order
    .map((id) => getPlayer(state, id))
    .filter((player): player is PlayerState => !!player);
}

/** 主棋盘行动指针当前指向的玩家（死斗期间仍指向发动领域的玩家）。 */
export function getMainActor(state: GameState): PlayerState {
  const id = state.turnOrder[state.currentPlayerIndex];
  if (!id) throw new Error('当前没有可行动的玩家。');
  return requirePlayer(state, id);
}

/**
 * 当前实际执行行动的玩家：
 * - 正常阶段：主行动顺序当前玩家；
 * - 死斗进行中：死斗行动顺序当前玩家。
 * 选位阶段（主棋盘或死斗）请使用 getCurrentPicker。
 */
export function getCurrentPlayer(state: GameState): PlayerState {
  if (state.phase === 'duel') {
    if (!state.duel || state.duel.stage !== 'active') {
      throw new Error('死斗尚在选位阶段，当前没有行动玩家。');
    }
    const id = state.duel.order[state.duel.currentIndex];
    if (!id) throw new Error('当前没有可行动的死斗玩家。');
    return requirePlayer(state, id);
  }
  return getMainActor(state);
}

/** 选位阶段（主棋盘 6×6 或死斗 2×2）当前应选位的玩家；否则返回 null。 */
export function getCurrentPicker(state: GameState): PlayerState | null {
  if (state.phase === 'picking') {
    const id = state.turnOrder[state.pickIndex];
    return id ? requirePlayer(state, id) : null;
  }
  if (state.phase === 'duel' && state.duel?.stage === 'picking') {
    const id = state.duel.order[state.duel.pickIndex];
    return id ? requirePlayer(state, id) : null;
  }
  return null;
}

export function isInvincible(player: PlayerState): boolean {
  return player.alive && player.invincibleTurns > 0;
}

export function getPlayerIndex(state: GameState, playerId: string): number {
  return state.players.findIndex((player) => player.id === playerId);
}

export function isDuelActive(state: GameState): boolean {
  return state.phase === 'duel' && state.duel?.stage === 'active';
}

export function isDuelPicking(state: GameState): boolean {
  return state.phase === 'duel' && state.duel?.stage === 'picking';
}

// ---------------------------------------------------------------------------
// 日志
// ---------------------------------------------------------------------------

function pushLog(
  state: GameState,
  kind: LogKind,
  text: string,
  events?: PublicEvent[],
): LogEntry {
  const entry: LogEntry = {
    id: state.nextLogId,
    turn: state.turnNumber,
    kind,
    text,
    ...(events && events.length > 0 ? { events } : {}),
  };
  state.nextLogId += 1;
  return entry;
}

/** 向公开日志追加一条所有玩家可见的记录；可附带一个或多个结构化公开事件。 */
export function addPublicLog(
  state: GameState,
  kind: LogKind,
  text: string,
  event?: PublicEvent | PublicEvent[],
): LogEntry {
  const events = event ? (Array.isArray(event) ? event : [event]) : undefined;
  const entry = pushLog(state, kind, text, events);
  state.publicLog.push(entry);
  return entry;
}

/** 向该玩家的私密记录追加一条仅机器裁判与该玩家可见的记录。 */
export function addPrivateLog(
  state: GameState,
  playerId: string,
  kind: LogKind,
  text: string,
): LogEntry {
  const entry = pushLog(state, kind, text);
  const logs = state.privateLogs[playerId] ?? (state.privateLogs[playerId] = []);
  logs.push(entry);
  return entry;
}
