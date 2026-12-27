/**
 * schrodinger.ts — 薛定谔模式引擎（v3.0）。
 *
 * 核心规则：
 * - 完全没有真实坐标：每名玩家维护一份“当前可能位置集合”，初始为整个棋盘；
 * - 任何涉及信息的行动都由信息所有者自己报告（例如攻击 3a 时依次询问所有存活玩家是否在 3a）；
 * - 报告与本人当前可能集合不自洽时：扣 0.5 血并重新报告同一问题；扣血可致死；
 * - 缩圈：玩家自己报是否在缩圈后的安全区内；不在则直接死亡；
 * - 没有领域/死斗与击杀奖励；每人初始 3 个不同技能，可多被动，眩晕仅双人可用。
 */

import {
  COL_LETTERS,
  Coord,
  Direction,
  LineType,
  LogKind,
  PlayerController,
  Quadrant,
  SkillId,
  allCoords,
  coordKey,
  coordsEqual,
  formatCoord,
  isInsideBoard,
  isValidBoardSize,
  manhattan,
  orthogonalNeighbors,
  parseCoord,
} from './state';
import { SKILLS, SKILL_ORDER, initialSkillUses, isSkillId } from './skillRules';
import { getWalkTwoDestinations, SPRINT_MAX_STEPS } from './moveRules';

export const SCHRODINGER_MIN_PLAYERS = 2;
export const SCHRODINGER_MAX_PLAYERS = 8;
export const SCHRODINGER_MAX_SKILLS = 3;
export const SCHRODINGER_INITIAL_ROUNDS = 8;
export const SCHRODINGER_ROUND_STEP = 2;

export type Rng = () => number;

export type SchrodingerActionType =
  | 'le'
  | 'walkTwo'
  | 'shout'
  | 'searchArea'
  | 'inspectLine'
  | 'normalAttack'
  | 'flashlight'
  | 'heavyStrike'
  | 'goldenBlade'
  | 'bow'
  | 'curse'
  | 'sprint'
  | 'stun'
  | 'spikes'
  | 'crush'
  | 'invincible'
  | 'finisherAttack'
  | 'declineFinisher';

export const SCHRODINGER_ACTION_TYPES: SchrodingerActionType[] = [
  'le',
  'walkTwo',
  'shout',
  'searchArea',
  'inspectLine',
  'normalAttack',
  'flashlight',
  'heavyStrike',
  'goldenBlade',
  'bow',
  'curse',
  'sprint',
  'stun',
  'spikes',
  'crush',
  'invincible',
  'finisherAttack',
  'declineFinisher',
];

/** 薛定谔模式可用技能池：不包含「领域」与「足力健」。 */
export const SCHRODINGER_SKILL_POOL: SkillId[] = SKILL_ORDER.filter(
  (id) => id !== 'domain' && id !== 'footStrength',
);

export type SchrodingerSkill = { skillId: SkillId; usesLeft: number | null };

export type SchrodingerPlayer = {
  id: string;
  name: string;
  isAi: boolean;
  hp: number;
  alive: boolean;
  skills: SchrodingerSkill[];
  /** 当前可能位置集合（始终非空，除非已死亡）。 */
  possible: Coord[];
  /** 已结束的自己的回合数（含眩晕跳过回合与眩晕额外回合），用于按首位存活玩家的回合数计算缩圈。 */
  turnsTaken: number;
  consecutiveLeCount: number;
  invincibleTurns: number;
  extraTurns: number;
  stunSkipTurns: number;
  normalAttacksPerformed: number;
  shoutStreak: number;
  victoryPoints: number;
  searchUsesLeft: number;
};

export type SchrodingerMark = {
  kind: 'attack' | 'curse' | 'reveal' | 'death';
  coord: Coord;
  label?: string;
  /** reveal 标记对应的玩家（用于回放按玩家编号/颜色显示，并在隐藏移动后清除旧的公开坐标）。 */
  playerId?: string;
  /** 攻击「×」与诅咒标记的失效回合（不含）：到 turnNumber >= expiresAtTurn 后不再显示，只保留一回合。 */
  expiresAtTurn?: number;
};

export type SchrodingerReplayPlayer = {
  id: string;
  name: string;
  isAi: boolean;
  hp: number;
  alive: boolean;
  skills: SchrodingerSkill[];
  possible: Coord[];
  victoryPoints: number;
  normalAttacksPerformed: number;
  shoutStreak: number;
  invincibleTurns: number;
  consecutiveLeCount: number;
  searchUsesLeft: number;
};

export type SchrodingerInfoHighlight =
  | {
      kind: 'quadrant';
      quadrant: Quadrant;
      actorId: string;
      actorName: string;
      targetId: string;
      targetName: string;
    }
  | {
      kind: 'lines';
      targetId: string;
      targetName: string;
      targetLineType: LineType;
      /** 0 起的行/列序号。 */
      targetIndex: number;
      actorId: string;
      actorName: string;
      actorLineType: LineType;
      /** 0 起的行/列序号。 */
      actorIndex: number;
    };

export type SchrodingerReplaySnapshot = {
  boardSize: number;
  turnNumber: number;
  completedTurns: number;
  currentPlayerIndex: number;
  players: SchrodingerReplayPlayer[];
  removedCells: Coord[];
  shrinkBatchesApplied: number;
  nextShrinkCells: Coord[];
  publicMarks: SchrodingerMark[];
  /** 该步骤为「手电」时，记录被照射的行/列（供回放与 AI 观战显示光束与受照玩家）。 */
  flashlightLine?: {
    lineType: LineType;
    index: number;
    actorId: string;
    actorName: string;
  } | null;
  /** 该步骤为「搜区 / 查行列」时，记录公开报告中确认的分区或双方行列（供回放与观战标注）。 */
  infoHighlight?: SchrodingerInfoHighlight | null;
};

export type SchrodingerReplayStep = {
  index: number;
  kind: 'action' | 'shrink';
  actorId?: string;
  actorName?: string;
  label: string;
  detail: string;
  snapshot: SchrodingerReplaySnapshot;
};

export type SchrodingerResult = { ok: true; state: SchrodingerState } | { ok: false; error: string };

export type SchrodingerPromptKind =
  | 'targetPlayer'
  | 'lineType'
  | 'lineChoice'
  | 'originCoord'
  | 'coord'
  | 'targetCoord'
  | 'crushCells'
  | 'cellPresence'
  | 'linePresence'
  | 'lineAnswer'
  | 'quadrant'
  | 'shrinkSafe';

export type SchrodingerPrompt = {
  id: string;
  playerId: string;
  kind: SchrodingerPromptKind;
  question: string;
  targets?: Coord[];
  lineType?: LineType;
  targetPlayerId?: string;
};

export type SchrodingerAnswer =
  | { kind: 'targetPlayer'; targetId: string }
  | { kind: 'lineType'; lineType: LineType }
  | { kind: 'lineChoice'; lineType: LineType; index: number }
  | { kind: 'coord'; coord: Coord }
  | { kind: 'targetCoord'; coord: Coord }
  | { kind: 'crushCells'; cells: Coord[] }
  | { kind: 'presence'; inCells: boolean; coord?: Coord }
  | { kind: 'linePresence'; inLine: boolean; coord?: Coord }
  | { kind: 'lineAnswer'; index: number }
  | { kind: 'quadrant'; quadrant: Quadrant }
  | { kind: 'shrinkSafe'; safe: boolean };

export type SchrodingerPending = {
  id: number;
  kind: 'action' | 'shrink';
  actionType?: SchrodingerActionType;
  actorId: string;
  stage: 'params' | 'responses';
  prompts: SchrodingerPrompt[];
  responsePrompts: SchrodingerPrompt[];
  answers: Record<string, SchrodingerAnswer>;
  allAnswers: Record<string, SchrodingerAnswer>;
  params: {
    targetId?: string;
    lineType?: LineType;
    index?: number;
    origin?: Coord;
    coord?: Coord;
    target?: Coord;
    cells?: Coord[];
    twoSteps?: boolean;
    shrinkBatchIndex?: number;
  };
  logStartId: number;
  promptSeq: number;
};

export type SchrodingerState = {
  mode: 'schrodinger';
  boardSize: number;
  debugMode: boolean;
  players: SchrodingerPlayer[];
  turnOrder: string[];
  currentPlayerIndex: number;
  phase: 'normal' | 'gameOver';
  turnNumber: number;
  completedTurns: number;
  initialPlayerCount: number;
  pendingTurnEnd: boolean;
  pendingFinisher: { playerId: string } | null;
  pending: SchrodingerPending | null;
  winnerIds: string[];
  result: 'winner' | 'draw' | null;
  winReason: 'lastAlive' | 'victoryPoints' | null;
  publicLog: Array<{ id: number; turn: number; kind: LogKind; text: string }>;
  nextLogId: number;
  removedCells: Coord[];
  shrinkBatches: Coord[][];
  shrinkBatchesApplied: number;
  publicMarks: SchrodingerMark[];
  /** 最近一次已结算「手电」的照射行/列；仅在对应回放快照中展示，下一次行动/缩圈后清空。 */
  replayFlashlight: {
    lineType: LineType;
    index: number;
    actorId: string;
    actorName: string;
  } | null;
  /** 最近一次已结算「搜区 / 查行列」的公开结果标注；仅在对应回放快照中展示。 */
  replayInfoHighlight: SchrodingerInfoHighlight | null;
  /** 局内展示的最近一次搜区 / 查行列公开结果：全部人报完后显示一回合（到 expiresAtTurn 失效）。 */
  lastInfoHighlight: {
    highlight: SchrodingerInfoHighlight;
    expiresAtTurn: number;
  } | null;
  /** 局内展示的最近一次手电结果（光束与被照到的玩家）：全部人报完后显示一回合。 */
  lastFlashlightDisplay: {
    lineType: LineType;
    index: number;
    actorId: string;
    actorName: string;
    revealed: Array<{ coord: Coord; label?: string; playerId?: string }>;
    expiresAtTurn: number;
  } | null;
  replay: SchrodingerReplayStep[];
  nextPendingId: number;
};

export type SchrodingerPlayerConfig = {
  name: string;
  skillIds: SkillId[];
  controller?: PlayerController;
};

export type SchrodingerConfig = {
  players: SchrodingerPlayerConfig[];
  boardSize?: number;
  debugMode?: boolean;
};

// ---------------------------------------------------------------------------
// 配置校验 / 开局
// ---------------------------------------------------------------------------

export function validateSchrodingerConfig(config: SchrodingerConfig): string | null {
  if (!Array.isArray(config.players)) return '玩家配置无效。';
  const count = config.players.length;
  if (count < SCHRODINGER_MIN_PLAYERS || count > SCHRODINGER_MAX_PLAYERS) {
    return `薛定谔模式支持 ${SCHRODINGER_MIN_PLAYERS}~${SCHRODINGER_MAX_PLAYERS} 名玩家。`;
  }
  if (config.boardSize !== undefined && !isValidBoardSize(config.boardSize)) {
    return '棋盘大小必须为 4~10 之间的偶数（4/6/8/10）。';
  }
  const names = new Set<string>();
  for (let i = 0; i < config.players.length; i += 1) {
    const p = config.players[i];
    const name = p.name.trim();
    if (!name) return `玩家${i + 1} 的名字不能为空。`;
    if (name.length > 12) return `玩家${i + 1} 的名字不能超过 12 个字符。`;
    if (names.has(name)) return `玩家名字不能重复：${name}`;
    names.add(name);
    if (!Array.isArray(p.skillIds) || p.skillIds.length !== SCHRODINGER_MAX_SKILLS) {
      return `薛定谔模式中每位玩家必须选择 ${SCHRODINGER_MAX_SKILLS} 个不同技能。`;
    }
    const seen = new Set<SkillId>();
    for (const skillId of p.skillIds) {
      if (!isSkillId(skillId) || !SKILLS[skillId]) return `存在无效技能：${String(skillId)}`;
      if (skillId === 'domain') return '薛定谔模式不包含「领域」技能。';
      if (skillId === 'footStrength') return '薛定谔模式不包含「足力健」技能。';
      if (seen.has(skillId)) return `${name} 不能重复选择同一个技能。`;
      seen.add(skillId);
      if (skillId === 'stun' && count !== 2) return '「眩晕」仅在双人模式下可选。';
    }
  }
  return null;
}

function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function cloneCoord(coord: Coord): Coord {
  return { row: coord.row, col: coord.col };
}

function uniqueSortedCoords(coords: Coord[]): Coord[] {
  const map = new Map<string, Coord>();
  for (const coord of coords) map.set(coordKey(coord), cloneCoord(coord));
  return [...map.values()].sort((a, b) => a.row - b.row || a.col - b.col);
}

function coordSetKey(coords: Coord[]): string {
  return uniqueSortedCoords(coords)
    .map((c) => coordKey(c))
    .join(',');
}

/** 生成缩圈批次：逐层（外→内）先 4 个角，再与角正交相邻的 8 格，再每次 8 格；最终留下中央 2×2。 */
export function generateShrinkBatches(boardSize: number): Coord[][] {
  const batches: Coord[][] = [];
  // 4×4 也会继续缩圈：先缩 4 个角，再缩剩下 8 格，最终保留中央 2×2。
  const layers = Math.max(0, boardSize / 2 - 1);
  for (let layer = 0; layer < layers; layer += 1) {
    const min = 1 + layer;
    const max = boardSize - layer;
    const ring: Coord[] = [];
    const ringKeys = new Set<string>();
    const add = (row: number, col: number): void => {
      if (row < min || row > max || col < min - 1 || col > max - 1) return;
      const coord = { row, col };
      const key = coordKey(coord);
      if (ringKeys.has(key)) return;
      ringKeys.add(key);
      ring.push(coord);
    };
    // 顺时针收集当前外圈
    for (let col = min - 1; col <= max - 1; col += 1) add(min, col);
    for (let row = min + 1; row <= max; row += 1) add(row, max - 1);
    for (let col = max - 2; col >= min - 1; col -= 1) add(max, col);
    for (let row = max - 1; row >= min + 1; row -= 1) add(row, min - 1);

    const corners: Coord[] = [
      { row: min, col: min - 1 },
      { row: min, col: max - 1 },
      { row: max, col: min - 1 },
      { row: max, col: max - 1 },
    ];
    batches.push(corners);
    const removed = new Set<string>(corners.map(coordKey));
    // 与四个角正交相邻的 8 个格子
    const adjacent: Coord[] = [];
    for (const corner of corners) {
      for (const neighbor of orthogonalNeighbors(corner, boardSize)) {
        if (!ringKeys.has(coordKey(neighbor))) continue;
        if (removed.has(coordKey(neighbor))) continue;
        removed.add(coordKey(neighbor));
        adjacent.push(neighbor);
      }
    }
    if (adjacent.length > 0) batches.push(adjacent);
    // 当前外圈剩余格子按中心对称配对，每批取 4 对（8 格）：
    // 每一批都关于棋盘中心 180° 对称，且与预警/回放快照中的 nextShrinkCells 完全一致。
    const remaining = ring.filter((coord) => !removed.has(coordKey(coord)));
    const visited = new Set<string>();
    const oppositePairs: Coord[][] = [];
    for (const cell of remaining) {
      const key = coordKey(cell);
      if (visited.has(key)) continue;
      visited.add(key);
      const opposite: Coord = {
        row: boardSize + 1 - cell.row,
        col: boardSize - 1 - cell.col,
      };
      const oppositeKey = coordKey(opposite);
      if (oppositeKey === key) {
        oppositePairs.push([cell]);
        continue;
      }
      visited.add(oppositeKey);
      oppositePairs.push([cell, opposite]);
    }
    for (let i = 0; i < oppositePairs.length; i += 4) {
      const batch = oppositePairs.slice(i, i + 4).flat();
      if (batch.length > 0) batches.push(batch);
    }
  }
  return batches;
}

export function createSchrodingerGame(config: SchrodingerConfig, rng: Rng = Math.random): SchrodingerState {
  const error = validateSchrodingerConfig(config);
  if (error) throw new Error(error);
  const boardSize = config.boardSize ?? 6;
  const baseCells = allCoords(boardSize);
  const players: SchrodingerPlayer[] = config.players.map((player, index) => ({
    id: `p${index + 1}`,
    name: player.name.trim(),
    isAi: player.controller === 'ai',
    hp: 1,
    alive: true,
    skills: player.skillIds.map((skillId) => ({
      skillId,
      usesLeft: initialSkillUses(skillId),
    })),
    possible: baseCells.map(cloneCoord),
    turnsTaken: 0,
    consecutiveLeCount: 0,
    invincibleTurns: 0,
    extraTurns: 0,
    stunSkipTurns: 0,
    normalAttacksPerformed: 0,
    shoutStreak: 0,
    victoryPoints: 0,
    searchUsesLeft: 5,
  }));
  const turnOrder = shuffle(
    players.map((player) => player.id),
    rng,
  );
  const state: SchrodingerState = {
    mode: 'schrodinger',
    boardSize,
    debugMode: config.debugMode === true,
    players,
    turnOrder,
    currentPlayerIndex: 0,
    phase: 'normal',
    turnNumber: 1,
    completedTurns: 0,
    initialPlayerCount: players.length,
    pendingTurnEnd: false,
    pendingFinisher: null,
    pending: null,
    winnerIds: [],
    result: null,
    winReason: null,
    publicLog: [],
    nextLogId: 1,
    removedCells: [],
    shrinkBatches: generateShrinkBatches(boardSize),
    shrinkBatchesApplied: 0,
    publicMarks: [],
    replayFlashlight: null,
    replayInfoHighlight: null,
    lastInfoHighlight: null,
    lastFlashlightDisplay: null,
    replay: [],
    nextPendingId: 1,
  };
  pushLog(state, 'system', `薛定谔模式开始：${players.length} 名玩家，${boardSize}×${boardSize} 棋盘。开局没有初始坐标，所有人的位置都是公开报告约束下的可能位置集合。`);
  pushLog(state, 'system', `行动顺序：${turnOrder.map((id) => playerById(state, id).name).join(' → ')}。`);
  if (state.shrinkBatches.length > 0) {
    pushLog(
      state,
      'system',
      `本局共有 ${state.shrinkBatches.length} 次缩圈，最终安全区为中央 2×2；首位存活玩家的第 ${SCHRODINGER_INITIAL_ROUNDS + 1} 个自己的回合开始前第一次缩圈（之后每 ${SCHRODINGER_ROUND_STEP} 轮一批，跳过与额外回合均计入）。`,
    );
  }
  return state;
}

// ---------------------------------------------------------------------------
// 基础查询与日志
// ---------------------------------------------------------------------------

export function getSchrodingerPlayer(state: SchrodingerState, playerId: string): SchrodingerPlayer {
  const player = state.players.find((item) => item.id === playerId);
  if (!player) throw new Error(`玩家不存在：${playerId}`);
  return player;
}

function playerById(state: SchrodingerState, id: string): SchrodingerPlayer {
  return getSchrodingerPlayer(state, id);
}

export function getSchrodingerCurrentPlayer(state: SchrodingerState): SchrodingerPlayer {
  const id = state.turnOrder[state.currentPlayerIndex];
  return getSchrodingerPlayer(state, id);
}

/** 仅剩 AI 玩家：所有存活玩家均为 AI（含全 AI 对局，以及人类玩家全部淘汰后）。 */
export function isSchrodingerAiOnly(state: SchrodingerState): boolean {
  const alive = state.players.filter((player) => player.alive);
  return alive.length > 0 && alive.every((player) => player.isAi);
}

export function getSchrodingerAlivePlayers(state: SchrodingerState): SchrodingerPlayer[] {
  return state.players.filter((player) => player.alive);
}

export function getSchrodingerOrderedPlayers(state: SchrodingerState): SchrodingerPlayer[] {
  return state.turnOrder.map((id) => playerById(state, id));
}

export function getPlayerSkillEntry(
  player: SchrodingerPlayer,
  skillId: SkillId,
): SchrodingerSkill | undefined {
  return player.skills.find((entry) => entry.skillId === skillId);
}

export function schrodingerPlayerHasSkill(player: SchrodingerPlayer, skillId: SkillId): boolean {
  return player.skills.some((entry) => entry.skillId === skillId);
}

export function schrodingerRequiredVictoryPoints(player: SchrodingerPlayer): number {
  return schrodingerPlayerHasSkill(player, 'stun') ? 4 : 3;
}

function pushLog(state: SchrodingerState, kind: LogKind, text: string): void {
  state.publicLog.push({ id: state.nextLogId, turn: state.turnNumber, kind, text });
  state.nextLogId += 1;
}

export function shrunkKeySet(state: SchrodingerState): Set<string> {
  return new Set(state.removedCells.map(coordKey));
}

/** 当前仍可活动/可报的格子（未缩掉的格子）。 */
export function playableCells(state: SchrodingerState): Coord[] {
  const removed = shrunkKeySet(state);
  return allCoords(state.boardSize).filter((coord) => !removed.has(coordKey(coord)));
}

/** 第 batchIndex 批缩圈完成后的安全区（已移除 0..batchIndex 批）。 */
function safeCellsForBatch(state: SchrodingerState, batchIndex: number): Coord[] {
  const removed = new Set<string>();
  for (let i = 0; i <= batchIndex; i += 1) {
    for (const cell of state.shrinkBatches[i] ?? []) removed.add(coordKey(cell));
  }
  return allCoords(state.boardSize).filter((coord) => !removed.has(coordKey(coord)));
}

/** 按初始行动顺序，第一位仍存活的玩家（每一轮从他/她的回合开始）。 */
export function getShrinkLeader(state: SchrodingerState): SchrodingerPlayer | null {
  for (const id of state.turnOrder) {
    const player = playerById(state, id);
    if (player.alive) return player;
  }
  return null;
}

/**
 * 当前所处的「轮」号：以首位仍存活玩家的回合数为准。
 * 轮到该玩家时为其下一次（即将开始的）回合数；轮到其他存活玩家时为其刚完成的回合数。
 */
export function currentRoundNumber(state: SchrodingerState): number {
  const leader = getShrinkLeader(state);
  if (!leader) return 1;
  const currentId = state.turnOrder[state.currentPlayerIndex];
  return leader.turnsTaken + (currentId === leader.id ? 1 : 0);
}

export function nextShrinkRoundNumber(state: SchrodingerState): number | null {
  if (state.shrinkBatchesApplied >= state.shrinkBatches.length) return null;
  return SCHRODINGER_INITIAL_ROUNDS + 1 + SCHRODINGER_ROUND_STEP * state.shrinkBatchesApplied;
}

/** 下一批缩圈实际发生在首位存活玩家的第几个自己的回合开始前。 */
export function nextShrinkLeaderTurnNumber(state: SchrodingerState): number | null {
  const round = nextShrinkRoundNumber(state);
  const leader = getShrinkLeader(state);
  if (round === null || !leader) return null;
  return Math.max(round, leader.turnsTaken + 1);
}

/** 兼容导出：返回下一批缩圈对应的轮次阈值。 */
export function nextShrinkThreshold(state: SchrodingerState): number | null {
  return nextShrinkRoundNumber(state);
}

/**
 * 是否已到缩圈时点：仅在首位仍存活玩家的回合即将开始、且其回合数达到 9 / 11 / 13… 时触发。
 * 其他玩家被淘汰不会延后缩圈；眩晕跳过回合与额外回合都会计入该玩家的回合数。
 */
export function isShrinkDue(state: SchrodingerState): boolean {
  if (state.phase === 'gameOver' || state.pending?.kind === 'shrink') return false;
  const round = nextShrinkRoundNumber(state);
  const leader = getShrinkLeader(state);
  if (round === null || !leader) return false;
  const currentId = state.turnOrder[state.currentPlayerIndex];
  if (currentId !== leader.id) return false;
  return leader.turnsTaken + 1 >= round;
}

/** 距下一次缩圈是否已进入“提前两轮提醒”窗口（以首位存活玩家的回合数为准）。 */
export function shouldWarnShrink(state: SchrodingerState): boolean {
  const round = nextShrinkRoundNumber(state);
  if (round === null) return false;
  return currentRoundNumber(state) >= round - SCHRODINGER_ROUND_STEP;
}

export function nextShrinkCells(state: SchrodingerState): Coord[] {
  return (state.shrinkBatches[state.shrinkBatchesApplied] ?? []).map(cloneCoord);
}

// ---------------------------------------------------------------------------
// 可能集合更新辅助
// ---------------------------------------------------------------------------

function keepPlayable(state: SchrodingerState, coords: Coord[]): Coord[] {
  const playable = new Set(playableCells(state).map(coordKey));
  return uniqueSortedCoords(coords.filter((coord) => playable.has(coordKey(coord))));
}

function oneStepExpansion(state: SchrodingerState, possible: Coord[]): Coord[] {
  const cells: Coord[] = [];
  for (const coord of possible) {
    for (const next of orthogonalNeighbors(coord, state.boardSize)) cells.push(next);
  }
  return keepPlayable(state, cells);
}

function walkTwoFrom(state: SchrodingerState, origin: Coord): Coord[] {
  return keepPlayable(state, getWalkTwoDestinations(origin, state.boardSize));
}

function sprintExpansion(state: SchrodingerState, possible: Coord[]): Coord[] {
  const cells: Coord[] = [];
  for (const target of playableCells(state)) {
    if (possible.some((origin) => manhattan(origin, target) <= SPRINT_MAX_STEPS)) {
      cells.push(target);
    }
  }
  return uniqueSortedCoords(cells);
}

function normalAttackOrigins(possible: Coord[], target: Coord): Coord[] {
  return possible.filter(
    (origin) =>
      coordsEqual(origin, target) ||
      (Math.abs(origin.row - target.row) + Math.abs(origin.col - target.col) === 1),
  );
}

function diagonalOrigins(possible: Coord[], target: Coord): Coord[] {
  return possible.filter(
    (origin) => Math.abs(origin.row - target.row) === 1 && Math.abs(origin.col - target.col) === 1,
  );
}

function crushPatternFor(state: SchrodingerState, origin: Coord, direction: Direction): Coord[] {
  const delta: Record<Direction, Coord> = {
    up: { row: -1, col: 0 },
    right: { row: 0, col: 1 },
    down: { row: 1, col: 0 },
    left: { row: 0, col: -1 },
  };
  const d = delta[direction];
  const playable = new Set(playableCells(state).map(coordKey));
  const cells: Coord[] = [];
  for (let dist = 1; dist <= 3; dist += 1) {
    const coord = { row: origin.row + d.row * dist, col: origin.col + d.col * dist };
    if (!isInsideBoard(coord, state.boardSize)) break;
    if (playable.has(coordKey(coord))) cells.push(coord);
  }
  return cells;
}

const CRUSH_DIRECTIONS: Direction[] = ['up', 'right', 'down', 'left'];

function crushOriginsFor(state: SchrodingerState, possible: Coord[], reported: Coord[]): Coord[] {
  const targetKey = coordSetKey(reported);
  if (!targetKey) return [];
  const origins: Coord[] = [];
  for (const origin of possible) {
    for (const direction of CRUSH_DIRECTIONS) {
      const pattern = crushPatternFor(state, origin, direction);
      if (coordSetKey(pattern) === targetKey) {
        origins.push(origin);
        break;
      }
    }
  }
  return origins;
}

function heavyTargetsFrom(state: SchrodingerState, from: Coord): Coord[] {
  const playable = new Set(playableCells(state).map(coordKey));
  const cells: Coord[] = [];
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      if (dr === 0 && dc === 0) continue;
      const coord = { row: from.row + dr, col: from.col + dc };
      if (isInsideBoard(coord, state.boardSize) && playable.has(coordKey(coord))) cells.push(coord);
    }
  }
  return cells;
}

function spikeTargetsFrom(state: SchrodingerState, from: Coord): Coord[] {
  const playable = new Set(playableCells(state).map(coordKey));
  const offsets = [
    [-2, 0],
    [-1, 0],
    [1, 0],
    [2, 0],
    [0, -2],
    [0, -1],
    [0, 1],
    [0, 2],
  ];
  const cells: Coord[] = [];
  for (const [dr, dc] of offsets) {
    const coord = { row: from.row + dr, col: from.col + dc };
    if (isInsideBoard(coord, state.boardSize) && playable.has(coordKey(coord))) cells.push(coord);
  }
  return cells;
}

// ---------------------------------------------------------------------------
// 提示与回答
// ---------------------------------------------------------------------------

function nextPromptId(pending: SchrodingerPending): string {
  pending.promptSeq += 1;
  return `q${pending.id}-${pending.promptSeq}`;
}

function makePrompt(
  pending: SchrodingerPending,
  playerId: string,
  kind: SchrodingerPromptKind,
  question: string,
  extra: Partial<SchrodingerPrompt> = {},
): SchrodingerPrompt {
  return { id: nextPromptId(pending), playerId, kind, question, ...extra };
}

export function getSchrodingerPrompt(state: SchrodingerState): SchrodingerPrompt | null {
  if (!state.pending) return null;
  return state.pending.prompts[0] ?? null;
}

export function getSchrodingerCurrentPlayerSafe(state: SchrodingerState): SchrodingerPlayer | null {
  try {
    return getSchrodingerCurrentPlayer(state);
  } catch {
    return null;
  }
}

function fail(error: string): SchrodingerResult {
  return { ok: false, error };
}

function ok(state: SchrodingerState): SchrodingerResult {
  return { ok: true, state };
}

// ---------------------------------------------------------------------------
// 报告记录 / 不自洽惩罚 / 死亡
// ---------------------------------------------------------------------------

function logReport(state: SchrodingerState, player: SchrodingerPlayer, text: string): void {
  pushLog(state, 'info', `${player.name} 报告：${text}`);
}

function applyInconsistentPenalty(
  state: SchrodingerState,
  player: SchrodingerPlayer,
  reason: string,
): void {
  pushLog(state, 'combat', `${player.name} 的报告不自洽（${reason}），扣除 0.5 点血量。`);
  player.hp -= 0.5;
  if (player.hp <= 0) {
    player.hp = 0;
    killPlayer(state, player, '因报告不自洽扣血淘汰');
  }
}

function killPlayer(state: SchrodingerState, player: SchrodingerPlayer, reason: string): void {
  if (!player.alive) return;
  player.alive = false;
  player.hp = 0;
  player.possible = [];
  player.invincibleTurns = 0;
  pushLog(state, 'death', `${player.name} 被淘汰：${reason}。`);
}

function halfHit(state: SchrodingerState, target: SchrodingerPlayer, cause: string): boolean {
  if (!target.alive) return false;
  if (target.invincibleTurns > 0) {
    pushLog(state, 'combat', `${target.name} 处于无敌状态，挡下了${cause}。`);
    return false;
  }
  target.hp -= 0.5;
  if (target.hp <= 0) {
    target.hp = 0;
    killPlayer(state, target, cause);
    return true;
  }
  pushLog(state, 'combat', `${target.name} 受到 0.5 点伤害（剩余 ${target.hp}）。`);
  return false;
}

// ---------------------------------------------------------------------------
// 提问答案校验（纯函数，返回新集合或错误）
// ---------------------------------------------------------------------------

type ApplyResult = { ok: true; next: Coord[]; summary: string } | { ok: false; error: string };

function applyAnswerToPossible(
  state: SchrodingerState,
  player: SchrodingerPlayer,
  prompt: SchrodingerPrompt,
  answer: SchrodingerAnswer,
): ApplyResult {
  const possible = player.possible;
  switch (prompt.kind) {
    case 'cellPresence': {
      if (answer.kind !== 'presence') return { ok: false, error: '回答类型不匹配。' };
      const targets = prompt.targets ?? [];
      const targetKeys = new Set(targets.map(coordKey));
      if (answer.inCells) {
        const coord = answer.coord ?? (targets.length === 1 ? targets[0] : undefined);
        if (!coord || !targetKeys.has(coordKey(coord))) {
          return { ok: false, error: '所选坐标不在被询问的格子中。' };
        }
        if (!possible.some((cell) => coordsEqual(cell, coord))) {
          return { ok: false, error: `当前位置不可能在 ${formatCoord(coord)}。` };
        }
        return { ok: true, next: [cloneCoord(coord)], summary: `在 ${formatCoord(coord)}` };
      }
      const next = possible.filter((cell) => !targetKeys.has(coordKey(cell)));
      if (next.length === 0) {
        return { ok: false, error: '已经无其他可能位置，不能报告不在这些格子里。' };
      }
      return {
        ok: true,
        next,
        summary: `不在 ${targets.map(formatCoord).join('、')}`,
      };
    }
    case 'linePresence': {
      if (answer.kind !== 'linePresence') return { ok: false, error: '回答类型不匹配。' };
      const lineType = prompt.lineType ?? 'row';
      const index = prompt.targets?.[0]?.row; // 不使用
      void index;
      const lineIndex = prompt.targetPlayerId ? Number(prompt.targetPlayerId) : NaN;
      void lineIndex;
      const wanted = prompt.question.match(/第\s*(\d+)\s*行|([a-j])\s*列/i);
      // 改为从 prompt.targets 中的首格推导行列索引
      const sample = prompt.targets?.[0];
      let lineMatches: (cell: Coord) => boolean;
      if (sample) {
        lineMatches =
          lineType === 'row'
            ? (cell) => cell.row === sample.row
            : (cell) => cell.col === sample.col;
      } else {
        lineMatches = () => false;
      }
      if (answer.inLine) {
        const coord = answer.coord;
        if (!coord || !lineMatches(coord)) return { ok: false, error: '所选坐标不在该行/列上。' };
        if (!possible.some((cell) => coordsEqual(cell, coord))) {
          return { ok: false, error: `当前位置不可能在 ${formatCoord(coord)}。` };
        }
        return { ok: true, next: [cloneCoord(coord)], summary: `在 ${formatCoord(coord)}` };
      }
      const next = possible.filter((cell) => !lineMatches(cell));
      if (next.length === 0) return { ok: false, error: '已经无其他可能位置，不能报告不在该行/列。' };
      void wanted;
      return { ok: true, next, summary: '不在该行/列' };
    }
    case 'lineAnswer': {
      if (answer.kind !== 'lineAnswer') return { ok: false, error: '回答类型不匹配。' };
      const lineType = prompt.lineType ?? 'row';
      const index = answer.index;
      if (!Number.isInteger(index)) return { ok: false, error: '行/列编号无效。' };
      if (lineType === 'row') {
        if (index < 1 || index > state.boardSize) return { ok: false, error: '行号超出棋盘范围。' };
      } else if (index < 0 || index >= state.boardSize) {
        return { ok: false, error: '列号超出棋盘范围。' };
      }
      const next = possible.filter((cell) =>
        lineType === 'row' ? cell.row === index : cell.col === index,
      );
      if (next.length === 0) {
        return {
          ok: false,
          error: `当前可能位置不包含${lineType === 'row' ? `第 ${index} 行` : ` ${COL_LETTERS[index]} 列`}。`,
        };
      }
      return {
        ok: true,
        next,
        summary: lineType === 'row' ? `在第 ${index} 行` : `在 ${COL_LETTERS[index]} 列`,
      };
    }
    case 'quadrant': {
      if (answer.kind !== 'quadrant') return { ok: false, error: '回答类型不匹配。' };
      const half = state.boardSize / 2;
      const next = possible.filter((cell) => {
        const top = cell.row <= Math.ceil(half);
        const left = cell.col < half;
        const q: Quadrant = top ? (left ? '左上' : '右上') : left ? '左下' : '右下';
        return q === answer.quadrant;
      });
      if (next.length === 0) {
        return { ok: false, error: `当前可能位置不在 ${answer.quadrant} 分区。` };
      }
      return { ok: true, next, summary: `位于 ${answer.quadrant} 分区` };
    }
    case 'shrinkSafe': {
      if (answer.kind !== 'shrinkSafe') return { ok: false, error: '回答类型不匹配。' };
      return { ok: true, next: possible, summary: answer.safe ? '在安全区' : '不在安全区' };
    }
    default:
      return { ok: false, error: '该问题不需要位置回答。' };
  }
}

// ---------------------------------------------------------------------------
// 行动启动
// ---------------------------------------------------------------------------

function actorHasUsableSkill(actor: SchrodingerPlayer, skillId: SkillId): boolean {
  const entry = getPlayerSkillEntry(actor, skillId);
  if (!entry) return false;
  return entry.usesLeft === null || entry.usesLeft > 0;
}

function decrementSkill(actor: SchrodingerPlayer, skillId: SkillId): void {
  const entry = getPlayerSkillEntry(actor, skillId);
  if (!entry) return;
  if (entry.usesLeft !== null) entry.usesLeft = Math.max(0, entry.usesLeft - 1);
}

export function canStartSchrodingerAction(
  state: SchrodingerState,
  actionType: SchrodingerActionType,
): string | null {
  if (state.phase === 'gameOver') return '对局已经结束。';
  if (state.pending) return '请先完成当前报告。';
  if (state.pendingTurnEnd) return '请先点击「确认结束回合」。';
  const actor = getSchrodingerCurrentPlayer(state);
  if (!actor.alive) return '当前玩家已死亡。';
  if (state.pendingFinisher) {
    if (state.pendingFinisher.playerId !== actor.id) return '补刀状态异常。';
    if (actionType !== 'finisherAttack' && actionType !== 'declineFinisher') {
      return '请先选择是否发动「补刀」。';
    }
  } else if (actionType === 'finisherAttack' || actionType === 'declineFinisher') {
    return '当前没有待结算的「补刀」。';
  }

  const skillOf: Partial<Record<SchrodingerActionType, SkillId>> = {
    flashlight: 'flashlight',
    heavyStrike: 'heavyStrike',
    goldenBlade: 'goldenBlade',
    bow: 'bow',
    curse: 'curse',
    sprint: 'sprint',
    stun: 'stun',
    spikes: 'spikes',
    crush: 'crush',
    invincible: 'invincible',
    finisherAttack: 'finisher',
  };
  const skillId = skillOf[actionType];
  if (skillId) {
    if (!actorHasUsableSkill(actor, skillId)) return `你没有可用的「${SKILLS[skillId].name}」。`;
    if (skillId === 'stun' && state.players.length !== 2) return '「眩晕」仅在双人模式可用。';
  }
  if (actionType === 'le' && actor.consecutiveLeCount >= 2) {
    return '连续「了」已达 2 次，请选择其他行动。';
  }
  if (actionType === 'searchArea' && actor.searchUsesLeft <= 0) {
    return '本局搜区次数已用完。';
  }
  if (actionType === 'declineFinisher') return null;
  return null;
}

export function startSchrodingerAction(
  state: SchrodingerState,
  actionType: SchrodingerActionType,
): SchrodingerResult {
  const error = canStartSchrodingerAction(state, actionType);
  if (error) return fail(error);
  const actor = getSchrodingerCurrentPlayer(state);
  const pending: SchrodingerPending = {
    id: state.nextPendingId,
    kind: 'action',
    actionType,
    actorId: actor.id,
    stage: 'params',
    prompts: [],
    responsePrompts: [],
    answers: {},
    allAnswers: {},
    params: {},
    logStartId: state.nextLogId,
    promptSeq: 0,
  };
  state.nextPendingId += 1;
  state.pending = pending;

  const addParam = (
    kind: SchrodingerPromptKind,
    question: string,
    extra: Partial<SchrodingerPrompt> = {},
  ): void => {
    pending.prompts.push(makePrompt(pending, actor.id, kind, question, extra));
  };

  switch (actionType) {
    case 'le':
      break;
    case 'walkTwo':
      addParam('originCoord', '请报告「走 2 步」的出发位置（必须是你当前的可能位置之一）。');
      break;
    case 'shout':
      addParam('coord', '请报告「呐喊」公开的真实坐标（必须是你当前的可能位置之一）。');
      break;
    case 'searchArea':
      addParam('targetPlayer', '请选择「搜区」的目标玩家。');
      break;
    case 'inspectLine':
      addParam('targetPlayer', '请选择「查行列」的目标玩家。');
      break;
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow':
    case 'curse':
      addParam(
        'targetCoord',
        actionType === 'goldenBlade'
          ? '请选择「金刀」的攻击目标格（必须可由你某个可能位置斜对角攻击到）。'
          : actionType === 'bow'
            ? '请选择「弓箭」的攻击目标格。'
            : actionType === 'curse'
              ? '请选择「诅咒」的目标格。'
              : '请选择攻击目标格（必须可由你某个可能位置正交相邻或同格攻击到）。',
      );
      break;
    case 'flashlight':
      addParam('lineChoice', '请选择「手电」要照射的行或列。');
      break;
    case 'heavyStrike':
      addParam('coord', '请报告你使用「重击」时公开的当前位置坐标（必须是你当前的可能位置之一）。');
      break;
    case 'spikes':
      addParam('coord', '请报告你使用「尖刺」时公开的当前位置坐标（必须是你当前的可能位置之一）。');
      break;
    case 'crush':
      addParam('crushCells', '请报告「大压」攻击到的格子（1~3 个同方向连续格）。');
      break;
    case 'sprint':
    case 'stun':
    case 'invincible':
    case 'declineFinisher':
      break;
  }

  if (pending.prompts.length === 0) {
    return afterSchrodingerParams(state, pending);
  }
  return ok(state);
}

// ---------------------------------------------------------------------------
// 回答当前提示
// ---------------------------------------------------------------------------

export function submitSchrodingerAnswer(
  state: SchrodingerState,
  answer: SchrodingerAnswer,
): SchrodingerResult {
  const pending = state.pending;
  if (!pending) return fail('当前没有待回答的报告问题。');
  const prompt = pending.prompts[0];
  if (!prompt) return fail('当前没有待回答的报告问题。');
  const player = getSchrodingerPlayer(state, prompt.playerId);

  if (pending.stage === 'params') {
    return handleParamAnswer(state, pending, prompt, player, answer);
  }
  if (pending.kind === 'shrink') {
    if (answer.kind !== 'shrinkSafe') return fail('请回答是否在安全区内。');
  }
  // 记录回答到本轮答案池（只收集，全部报完后统一校验）
  pending.answers[prompt.id] = answer;
  pending.prompts = pending.prompts.slice(1);
  logAnswer(state, player, prompt, answer);
  if (pending.prompts.length > 0) return ok(state);
  return validateResponseRound(state, pending);
}

function logAnswer(
  state: SchrodingerState,
  player: SchrodingerPlayer,
  prompt: SchrodingerPrompt,
  answer: SchrodingerAnswer,
): void {
  let text = '';
  switch (answer.kind) {
    case 'presence':
      if (answer.inCells) {
        text = `在 ${answer.coord ? formatCoord(answer.coord) : (prompt.targets ?? []).map(formatCoord).join('、')}`;
      } else {
        text = `不在 ${(prompt.targets ?? []).map(formatCoord).join('、')}`;
      }
      break;
    case 'linePresence':
      text = answer.inLine
        ? `在照射线上${answer.coord ? `：${formatCoord(answer.coord)}` : ''}`
        : '不在照射线上';
      break;
    case 'lineAnswer':
      text =
        (prompt.lineType ?? 'row') === 'row'
          ? `在第 ${answer.index} 行`
          : `在 ${COL_LETTERS[answer.index] ?? '?'} 列`;
      break;
    case 'quadrant':
      text = `位于 ${answer.quadrant} 分区`;
      break;
    case 'shrinkSafe':
      text = '';
      break;
    default:
      text = '';
  }
  if (text) logReport(state, player, text);
}

function handleParamAnswer(
  state: SchrodingerState,
  pending: SchrodingerPending,
  prompt: SchrodingerPrompt,
  actor: SchrodingerPlayer,
  answer: SchrodingerAnswer,
): SchrodingerResult {
  const removePrompt = (): void => {
    pending.prompts = pending.prompts.slice(1);
  };
  const reportInconsistent = (reason: string): SchrodingerResult => {
    applyInconsistentPenalty(state, actor, reason);
    if (!actor.alive) {
      pushLog(state, 'system', `${actor.name} 在报告阶段被淘汰，本次行动取消。`);
      const label = `行动报告失败（${describeActionName(pending.actionType!)}）`;
      const detail = collectLogsFrom(state, pending.logStartId).join(' ');
      cancelPendingAction(state, label, detail);
      return ok(state);
    }
    return ok(state);
  };

  switch (prompt.kind) {
    case 'targetPlayer': {
      if (answer.kind !== 'targetPlayer') return fail('回答类型不匹配。');
      const target = getSchrodingerPlayer(state, answer.targetId);
      if (!target || !target.alive || target.id === actor.id) {
        return fail('必须选择一名其他存活玩家。');
      }
      if (schrodingerPlayerHasSkill(target, 'stealth')) {
        return fail('隐秘玩家不能被搜区或查行列指定。');
      }
      pending.params.targetId = target.id;
      pushLog(state, 'info', `${actor.name} 选择目标：${target.name}。`);
      removePrompt();
      if (pending.actionType === 'inspectLine' && prompt.kind === 'targetPlayer') {
        pending.prompts.unshift(
          makePrompt(pending, actor.id, 'lineType', '请选择询问目标所在行还是所在列。'),
        );
      }
      break;
    }
    case 'lineType': {
      if (answer.kind !== 'lineType') return fail('回答类型不匹配。');
      pending.params.lineType = answer.lineType;
      pushLog(state, 'info', `${actor.name} 选择询问${answer.lineType === 'row' ? '所在行' : '所在列'}。`);
      removePrompt();
      break;
    }
    case 'lineChoice': {
      if (answer.kind !== 'lineChoice') return fail('回答类型不匹配。');
      const max = state.boardSize;
      if (answer.index < 0 || answer.index >= max) return fail('行/列编号超出棋盘范围。');
      pending.params.lineType = answer.lineType;
      pending.params.index = answer.index;
      pushLog(
        state,
        'skill',
        `${actor.name} 使用「手电」，选择照射${answer.lineType === 'row' ? `第 ${answer.index + 1} 行` : ` ${COL_LETTERS[answer.index]} 列`}。`,
      );
      removePrompt();
      break;
    }
    case 'originCoord': {
      if (answer.kind !== 'coord') return fail('回答类型不匹配。');
      const coord = answer.coord;
      if (!actor.possible.some((cell) => coordsEqual(cell, coord))) {
        return reportInconsistent(`报告出发点 ${formatCoord(coord)} 不在你当前的可能位置集合中`);
      }
      const next = walkTwoFrom(state, coord);
      if (next.length === 0) {
        return reportInconsistent(`从 ${formatCoord(coord)} 出发没有合法的「走 2 步」落点`);
      }
      actor.possible = next;
      pending.params.origin = cloneCoord(coord);
      logReport(state, actor, `「走 2 步」出发位置为 ${formatCoord(coord)}`);
      removePrompt();
      break;
    }
    case 'coord': {
      if (answer.kind !== 'coord') return fail('回答类型不匹配。');
      const coord = answer.coord;
      const playable = new Set(playableCells(state).map(coordKey));
      if (!playable.has(coordKey(coord))) {
        return reportInconsistent(`坐标 ${formatCoord(coord)} 不在当前安全棋盘内`);
      }
      if (!actor.possible.some((cell) => coordsEqual(cell, coord))) {
        return reportInconsistent(`报告坐标 ${formatCoord(coord)} 不在你当前的可能位置集合中`);
      }
      actor.possible = [cloneCoord(coord)];
      pending.params.coord = cloneCoord(coord);
      const actionType = pending.actionType!;
      if (actionType === 'shout') {
        pushLog(state, 'info', `${actor.name} 通过「呐喊」公开自己的坐标：${formatCoord(coord)}。`);
      } else {
        pushLog(
          state,
          'skill',
          `${actor.name} 使用「${actionType === 'heavyStrike' ? '重击' : '尖刺'}」，公开自己的位置：${formatCoord(coord)}。`,
        );
      }
      removePrompt();
      break;
    }
    case 'targetCoord': {
      if (answer.kind !== 'targetCoord') return fail('回答类型不匹配。');
      const coord = answer.coord;
      const playable = new Set(playableCells(state).map(coordKey));
      if (!playable.has(coordKey(coord))) {
        return reportInconsistent(`目标格 ${formatCoord(coord)} 不在当前安全棋盘内`);
      }
      const actionType = pending.actionType!;
      let next = actor.possible;
      if (actionType === 'normalAttack' || actionType === 'finisherAttack') {
        next = normalAttackOrigins(actor.possible, coord);
      } else if (actionType === 'goldenBlade') {
        next = diagonalOrigins(actor.possible, coord);
      }
      if (
        (actionType === 'normalAttack' ||
          actionType === 'finisherAttack' ||
          actionType === 'goldenBlade') &&
        next.length === 0
      ) {
        return reportInconsistent(
          `你的可能位置无法攻击到 ${formatCoord(coord)}（不符合该攻击的距离/方向规则）`,
        );
      }
      actor.possible = next;
      pending.params.target = cloneCoord(coord);
      logReport(
        state,
        actor,
        actionType === 'curse'
          ? `诅咒目标格：${formatCoord(coord)}`
          : actionType === 'goldenBlade' || actionType === 'bow'
            ? `${actionType === 'goldenBlade' ? '金刀' : '弓箭'}目标格：${formatCoord(coord)}`
            : `攻击目标格：${formatCoord(coord)}`,
      );
      removePrompt();
      break;
    }
    case 'crushCells': {
      if (answer.kind !== 'crushCells') return fail('回答类型不匹配。');
      const cells = uniqueSortedCoords(answer.cells);
      if (cells.length === 0 || cells.length > 3) {
        return reportInconsistent('「大压」报告的攻击格必须为 1~3 个');
      }
      const playable = new Set(playableCells(state).map(coordKey));
      if (cells.some((cell) => !playable.has(coordKey(cell)))) {
        return reportInconsistent('报告的攻击格不在当前安全棋盘内');
      }
      const origins = crushOriginsFor(state, actor.possible, cells);
      if (origins.length === 0) {
        return reportInconsistent(
          `你的可能位置无法用「大压」正好攻击 ${cells.map(formatCoord).join('、')}`,
        );
      }
      actor.possible = uniqueSortedCoords(origins);
      pending.params.cells = cells.map(cloneCoord);
      logReport(state, actor, `「大压」攻击格子：${cells.map(formatCoord).join('、')}`);
      removePrompt();
      break;
    }
    default:
      return fail('该问题不需要由行动者先行报告。');
  }

  if (pending.prompts.length === 0) return afterSchrodingerParams(state, pending);
  return ok(state);
}

function collectLogsFrom(state: SchrodingerState, fromId: number): string[] {
  return state.publicLog.filter((entry) => entry.id >= fromId).map((entry) => entry.text);
}

function cancelPendingAction(state: SchrodingerState, label: string, detail: string): void {
  const pending = state.pending;
  state.pending = null;
  state.pendingFinisher = null;
  state.pendingTurnEnd = false;
  pushReplayStep(state, 'action', pending?.actorId, pending ? getSchrodingerPlayer(state, pending.actorId).name : '', label, detail || label);
  finishSchrodingerTurnAfterAction(state, null);
  evaluateSchrodingerGameOver(state);
}

// ---------------------------------------------------------------------------
// 参数收集完成 → 生成响应问题 / 直接结算
// ---------------------------------------------------------------------------

function afterSchrodingerParams(state: SchrodingerState, pending: SchrodingerPending): SchrodingerResult {
  const actor = getSchrodingerPlayer(state, pending.actorId);
  const actionType = pending.actionType!;
  const alivePlayers = getSchrodingerOrderedPlayers(state).filter((player) => player.alive);

  const startResponses = (prompts: SchrodingerPrompt[]): void => {
    pending.stage = 'responses';
    pending.prompts = prompts;
    pending.responsePrompts = prompts;
    pending.answers = {};
  };

  switch (actionType) {
    case 'le': {
      actor.possible = oneStepExpansion(state, actor.possible);
      if (actor.possible.length === 0) {
        actor.possible = sprintExpansion(state, actor.possible);
      }
      actor.consecutiveLeCount += 1;
      break;
    }
    case 'sprint': {
      actor.possible = sprintExpansion(state, actor.possible);
      actor.consecutiveLeCount = 0;
      break;
    }
    case 'walkTwo': {
      actor.consecutiveLeCount = 0;
      if (schrodingerPlayerHasSkill(actor, 'returnSpear') && pending.params.origin) {
        const origin = pending.params.origin;
        startResponses(
          alivePlayers.map((player) =>
            makePrompt(
              pending,
              player.id,
              'cellPresence',
              `「回马枪」攻击出发点 ${formatCoord(origin)}：你是否在 ${formatCoord(origin)}？`,
              { targets: [cloneCoord(origin)] },
            ),
          ),
        );
        return ok(state);
      }
      break;
    }
    case 'shout':
      break;
    case 'searchArea': {
      const target = getSchrodingerPlayer(state, pending.params.targetId!);
      startResponses([
        makePrompt(
          pending,
          target.id,
          'quadrant',
          `${actor.name} 对你使用了「搜区」：请报告你当前所在的四分区（左上/右上/左下/右下）。`,
        ),
      ]);
      return ok(state);
    }
    case 'inspectLine': {
      const target = getSchrodingerPlayer(state, pending.params.targetId!);
      const lineType = pending.params.lineType ?? 'row';
      const opposite: LineType = lineType === 'row' ? 'col' : 'row';
      startResponses([
        makePrompt(
          pending,
          target.id,
          'lineAnswer',
          `${actor.name} 对你使用了「查行列」：请报告你所在${lineType === 'row' ? '行（第几行）' : '列（哪一列）'}。`,
          { lineType },
        ),
        makePrompt(
          pending,
          actor.id,
          'lineAnswer',
          `查行列规则：你同时需要公开自己所在${opposite === 'col' ? '列（哪一列）' : '行（第几行）'}。`,
          { lineType: opposite },
        ),
      ]);
      return ok(state);
    }
    case 'flashlight': {
      const lineType = pending.params.lineType ?? 'row';
      const index = pending.params.index ?? 0;
      const sample: Coord = lineType === 'row' ? { row: index + 1, col: 0 } : { row: 1, col: index };
      const lineText = lineType === 'row' ? `第 ${index + 1} 行` : ` ${COL_LETTERS[index]} 列`;
      startResponses(
        alivePlayers.map((player) =>
          makePrompt(
            pending,
            player.id,
            'linePresence',
            `「手电」照射${lineText}：你是否在该${lineType === 'row' ? '行' : '列'}上？若在，请选择你公开的坐标。`,
            { lineType, targets: [sample] },
          ),
        ),
      );
      return ok(state);
    }
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow':
    case 'curse': {
      const target = pending.params.target!;
      startResponses(
        alivePlayers.map((player) =>
          makePrompt(
            pending,
            player.id,
            'cellPresence',
            `${actor.name} 攻击 ${formatCoord(target)}：你是否在 ${formatCoord(target)}？`,
            { targets: [cloneCoord(target)] },
          ),
        ),
      );
      return ok(state);
    }
    case 'heavyStrike':
    case 'spikes': {
      const origin = pending.params.coord!;
      const targets =
        actionType === 'heavyStrike'
          ? heavyTargetsFrom(state, origin)
          : spikeTargetsFrom(state, origin);
      if (targets.length === 0) {
        return finalizeAction(state, pending, {});
      }
      startResponses(
        alivePlayers.map((player) =>
          makePrompt(
            pending,
            player.id,
            'cellPresence',
            `${actor.name} 使用「${actionType === 'heavyStrike' ? '重击' : '尖刺'}」攻击 ${targets.map(formatCoord).join('、')}：你是否在其中一个被攻击的格子里？若在，请选择你公开的坐标。`,
            { targets: targets.map(cloneCoord) },
          ),
        ),
      );
      return ok(state);
    }
    case 'crush': {
      const targets = pending.params.cells!;
      startResponses(
        alivePlayers.map((player) =>
          makePrompt(
            pending,
            player.id,
            'cellPresence',
            `${actor.name} 使用「大压」攻击 ${targets.map(formatCoord).join('、')}：你是否在其中一个被攻击的格子里？若在，请选择你公开的坐标。`,
            { targets: targets.map(cloneCoord) },
          ),
        ),
      );
      return ok(state);
    }
    case 'invincible':
    case 'stun':
    case 'declineFinisher':
      break;
  }

  return finalizeAction(state, pending, {});
}

// ---------------------------------------------------------------------------
// 统一校验本轮回答
// ---------------------------------------------------------------------------

function validateResponseRound(state: SchrodingerState, pending: SchrodingerPending): SchrodingerResult {
  if (pending.kind === 'shrink') return validateShrinkRound(state, pending);
  const actor = getSchrodingerPlayer(state, pending.actorId);

  type Eval = { prompt: SchrodingerPrompt; player: SchrodingerPlayer; next: Coord[]; summary: string };
  const valid: Eval[] = [];
  const invalid: Array<{ prompt: SchrodingerPrompt; player: SchrodingerPlayer; error: string }> = [];

  for (const prompt of pending.responsePrompts) {
    const answer = pending.answers[prompt.id];
    const player = getSchrodingerPlayer(state, prompt.playerId);
    if (!answer) continue;
    if (!player.alive) continue;
    const result = applyAnswerToPossible(state, player, prompt, answer);
    if (result.ok) {
      valid.push({ prompt, player, next: result.next, summary: result.summary });
    } else {
      invalid.push({ prompt, player, error: result.error });
    }
  }

  for (const item of valid) {
    item.player.possible = uniqueSortedCoords(item.next);
    pending.allAnswers[item.player.id] = pending.answers[item.prompt.id];
  }

  for (const item of invalid) {
    logReportError(state, item.player, item.error);
    applyInconsistentPenalty(state, item.player, item.error);
  }

  if (!actor.alive) {
    pushLog(state, 'system', `${actor.name} 在报告阶段被淘汰，本次行动取消。`);
    const label = `行动报告失败（${describeActionName(pending.actionType!)}）`;
    const detail = collectLogsFrom(state, pending.logStartId).join(' ');
    cancelPendingAction(state, label, detail);
    return ok(state);
  }

  const reReport = invalid
    .filter((item) => item.player.alive)
    .map((item) => pending.responsePrompts.find((p) => p.id === item.prompt.id)!)
    .filter(Boolean);

  if (reReport.length > 0) {
    pending.stage = 'responses';
    pending.prompts = reReport;
    pending.responsePrompts = reReport;
    pending.answers = {};
    return ok(state);
  }

  return finalizeAction(state, pending, pending.allAnswers);
}

function logReportError(state: SchrodingerState, player: SchrodingerPlayer, error: string): void {
  pushLog(state, 'combat', `${player.name} 的报告不自洽：${error}。`);
}

function validateShrinkRound(state: SchrodingerState, pending: SchrodingerPending): SchrodingerResult {
  const batchIndex = pending.params.shrinkBatchIndex ?? state.shrinkBatchesApplied;
  const safeCells = safeCellsForBatch(state, batchIndex);
  const safeKeys = new Set(safeCells.map(coordKey));
  const players = getSchrodingerOrderedPlayers(state).filter((player) => player.alive);

  for (const prompt of pending.responsePrompts) {
    const answer = pending.answers[prompt.id];
    const player = getSchrodingerPlayer(state, prompt.playerId);
    if (!answer || answer.kind !== 'shrinkSafe' || !player.alive) continue;
    if (!answer.safe) {
      logReport(state, player, '不在缩圈后的安全区内');
      killPlayer(state, player, '缩圈时确认不在安全区');
      continue;
    }
    logReport(state, player, '在缩圈后的安全区内');
    const next = player.possible.filter((cell) => safeKeys.has(coordKey(cell)));
    if (next.length === 0) {
      pushLog(
        state,
        'combat',
        `${player.name} 报告在安全区内，但其可能位置全部位于缩掉的格子里（报告不自洽），直接淘汰。`,
      );
      killPlayer(state, player, '缩圈时可能位置全部被缩掉');
    } else {
      player.possible = uniqueSortedCoords(next);
    }
  }
  void players;

  // 应用本批缩圈
  const batch = state.shrinkBatches[batchIndex] ?? [];
  const removedSet = new Set(state.removedCells.map(coordKey));
  for (const cell of batch) {
    if (!removedSet.has(coordKey(cell))) {
      removedSet.add(coordKey(cell));
      state.removedCells.push(cloneCoord(cell));
    }
  }
  state.removedCells = uniqueSortedCoords(state.removedCells);
  state.shrinkBatchesApplied = batchIndex + 1;
  pending.params.shrinkBatchIndex = undefined;

  const label = `缩圈：缩掉 ${batch.map(formatCoord).join('、')}`;
  const detail = collectLogsFrom(state, pending.logStartId).join(' ');
  state.replayFlashlight = null;
  pushReplayStep(
    state,
    'shrink',
    undefined,
    undefined,
    label,
    detail || label,
  );

  state.pending = null;
  evaluateSchrodingerGameOver(state);
  if (state.phase === 'gameOver') {
    state.pendingTurnEnd = false;
    return ok(state);
  }
  // 如果缩圈结算时已经跨过下一批缩圈时点（例如跳过回合使首位玩家回合数连跨两轮），继续下一次缩圈
  maybeStartShrink(state);
  return ok(state);
}

// ---------------------------------------------------------------------------
// 行动结算
// ---------------------------------------------------------------------------

function describeActionName(actionType: SchrodingerActionType): string {
  switch (actionType) {
    case 'le':
      return '了';
    case 'walkTwo':
      return '走 2 步';
    case 'shout':
      return '呐喊';
    case 'searchArea':
      return '搜区';
    case 'inspectLine':
      return '查行列';
    case 'normalAttack':
      return '普通攻击';
    case 'flashlight':
      return '手电';
    case 'heavyStrike':
      return '重击';
    case 'goldenBlade':
      return '金刀';
    case 'bow':
      return '弓箭';
    case 'curse':
      return '诅咒';
    case 'sprint':
      return '疾跑';
    case 'stun':
      return '眩晕';
    case 'spikes':
      return '尖刺';
    case 'crush':
      return '大压';
    case 'invincible':
      return '无敌';
    case 'finisherAttack':
      return '补刀';
    case 'declineFinisher':
      return '放弃补刀';
    default:
      return '行动';
  }
}

function playersReportingInCell(
  state: SchrodingerState,
  resolved: Record<string, SchrodingerAnswer>,
  target: Coord,
): SchrodingerPlayer[] {
  const result: SchrodingerPlayer[] = [];
  for (const player of getSchrodingerOrderedPlayers(state)) {
    if (!player.alive) continue;
    const answer = resolved[player.id];
    if (!answer || answer.kind !== 'presence' || !answer.inCells) continue;
    const coord = answer.coord ??
      (target ? target : undefined);
    if (coord && coordsEqual(coord, target)) result.push(player);
  }
  return result;
}

function playersReportingInCells(
  state: SchrodingerState,
  resolved: Record<string, SchrodingerAnswer>,
  targets: Coord[],
): Array<{ player: SchrodingerPlayer; coord: Coord }> {
  const result: Array<{ player: SchrodingerPlayer; coord: Coord }> = [];
  const targetKeys = new Set(targets.map(coordKey));
  for (const player of getSchrodingerOrderedPlayers(state)) {
    if (!player.alive) continue;
    const answer = resolved[player.id];
    if (!answer || answer.kind !== 'presence' || !answer.inCells) continue;
    let coord = answer.coord;
    if (!coord && targets.length === 1) coord = targets[0];
    if (coord && targetKeys.has(coordKey(coord))) result.push({ player, coord });
  }
  return result;
}

export type SchrodingerDeathMarkInput = { coord: Coord; label: string; playerId: string };

function addAttackMarks(
  state: SchrodingerState,
  attacked: Coord[],
  reveals: Array<{ coord: Coord; label?: string; playerId?: string }> = [],
  hiddenMoverId?: string,
  cursed: Coord[] = [],
  killed: SchrodingerDeathMarkInput[] = [],
): void {
  const newRevealPlayerIds = new Set(
    reveals.map((item) => item.playerId).filter((id): id is string => !!id),
  );
  // 公开坐标（已公开坐标）在同一玩家再次被公开时更新，其他人保持有效；
  // 当玩家进行不公开落点的移动（了 / 疾跑 / 走 2 步）后，其旧公开坐标失效。
  const keptReveals = state.publicMarks.filter((mark) => {
    if (mark.kind !== 'reveal') return false;
    if (mark.playerId && newRevealPlayerIds.has(mark.playerId)) return false;
    if (mark.playerId && hiddenMoverId && mark.playerId === hiddenMoverId) return false;
    return true;
  });
  const activeAttackOrCurse = (mark: SchrodingerMark): boolean =>
    mark.expiresAtTurn === undefined || state.turnNumber < mark.expiresAtTurn;
  const newDeathPlayerIds = new Set(killed.map((item) => item.playerId));
  // 阵亡公开标记同样只保留一回合（到 expiresAtTurn 失效）。
  const keptDeaths = state.publicMarks.filter(
    (mark) =>
      mark.kind === 'death' &&
      activeAttackOrCurse(mark) &&
      !(mark.playerId && newDeathPlayerIds.has(mark.playerId)),
  );
  const hasNewBoardMarks = attacked.length > 0 || reveals.length > 0 || cursed.length > 0;
  const keptAttacks = hasNewBoardMarks
    ? []
    : state.publicMarks.filter((mark) => mark.kind === 'attack' && activeAttackOrCurse(mark));
  const keptCurses = hasNewBoardMarks
    ? []
    : state.publicMarks.filter((mark) => mark.kind === 'curse' && activeAttackOrCurse(mark));
  const expiresAtTurn = state.turnNumber + 2;
  state.publicMarks = [
    ...keptAttacks,
    ...uniqueSortedCoords(attacked).map((coord) => ({
      kind: 'attack' as const,
      coord: cloneCoord(coord),
      expiresAtTurn,
    })),
    ...keptCurses,
    ...uniqueSortedCoords(cursed).map((coord) => ({
      kind: 'curse' as const,
      coord: cloneCoord(coord),
      expiresAtTurn,
    })),
    ...keptReveals,
    ...reveals.map((item) => ({
      kind: 'reveal' as const,
      coord: cloneCoord(item.coord),
      ...(item.label ? { label: item.label } : {}),
      ...(item.playerId ? { playerId: item.playerId } : {}),
    })),
    ...keptDeaths,
    ...killed.map((item) => ({
      kind: 'death' as const,
      coord: cloneCoord(item.coord),
      label: item.label,
      playerId: item.playerId,
      expiresAtTurn,
    })),
  ];
}

function describeHitSummary(killed: SchrodingerPlayer[], blocked: SchrodingerPlayer[]): string {
  const parts: string[] = [];
  if (killed.length > 0) parts.push(`击杀 ${killed.map((p) => p.name).join('、')}`);
  if (blocked.length > 0) parts.push(`被无敌挡下：${blocked.map((p) => p.name).join('、')}`);
  return parts.length > 0 ? parts.join('；') : '未命中任何其他玩家';
}

function finalizeAction(
  state: SchrodingerState,
  pending: SchrodingerPending,
  resolved: Record<string, SchrodingerAnswer>,
): SchrodingerResult {
  const actor = getSchrodingerPlayer(state, pending.actorId);
  const actionType = pending.actionType!;
  state.replayFlashlight = null;
  state.replayInfoHighlight = null;
  const labelParts: string[] = [];
  const killed: SchrodingerPlayer[] = [];
  const blocked: SchrodingerPlayer[] = [];
  let outcomeText = '';
  let attacked: Coord[] = [];
  let cursed: Coord[] = [];
  let reveals: Array<{ coord: Coord; label?: string; playerId?: string }> = [];
  let hiddenMoverId: string | undefined;

  const killMarks: SchrodingerDeathMarkInput[] = [];
  const hitOne = (
    target: SchrodingerPlayer,
    cause: string,
    lethal: boolean,
    coord?: Coord,
  ): void => {
    if (!target.alive) return;
    if (target.invincibleTurns > 0) {
      pushLog(state, 'combat', `${target.name} 处于无敌状态，挡下了${cause}。`);
      blocked.push(target);
      return;
    }
    if (lethal) {
      killPlayer(state, target, cause);
      killed.push(target);
      if (coord) {
        killMarks.push({ coord: cloneCoord(coord), label: target.name, playerId: target.id });
      }
    } else {
      const died = halfHit(state, target, cause);
      if (died) {
        killed.push(target);
        if (coord) {
          killMarks.push({ coord: cloneCoord(coord), label: target.name, playerId: target.id });
        }
      }
    }
  };

  switch (actionType) {
    case 'le': {
      hiddenMoverId = actor.id;
      labelParts.push('了');
      pushLog(state, 'action', `${actor.name} 执行了普通操作「了」。位置未公开。`);
      break;
    }
    case 'walkTwo': {
      const origin = pending.params.origin!;
      hiddenMoverId = actor.id;
      labelParts.push(`走 2 步 出发 ${formatCoord(origin)}`);
      pushLog(
        state,
        'action',
        `${actor.name} 执行了普通操作「走 2 步」，出发位置为 ${formatCoord(origin)}；落点未公开。`,
      );
      const reportEntries = getSchrodingerOrderedPlayers(state)
        .map((p) => ({ p, answer: resolved[p.id] }))
        .filter((item) => item.answer && item.answer.kind === 'presence');
      const revealsList = reportEntries
        .filter((item) => item.answer!.kind === 'presence' && (item.answer as { inCells: boolean }).inCells)
        .map((item) => {
          const ans = item.answer as { inCells: boolean; coord?: Coord };
          return { coord: ans.coord ?? origin, label: item.p.name, playerId: item.p.id };
        });
      reveals = revealsList;
      if (schrodingerPlayerHasSkill(actor, 'returnSpear')) {
        const occupants = playersReportingInCell(state, resolved, origin).filter((p) => p.id !== actor.id);
        attacked = [origin];
        for (const target of occupants) hitOne(target, '「回马枪」攻击出发点', true, origin);
        outcomeText = describeHitSummary(killed, blocked);
        pushLog(
          state,
          'combat',
          `${actor.name} 攻击出发点 ${formatCoord(origin)}：${outcomeText}。`,
        );
        labelParts.push(`回马枪→${formatCoord(origin)}`);
      } else if (actor.alive) {
        // 无回马枪时，走 2 步不询问其他玩家
      }
      break;
    }
    case 'sprint': {
      hiddenMoverId = actor.id;
      labelParts.push('疾跑');
      pushLog(state, 'skill', `${actor.name} 使用「疾跑」。出发位置与落点均未公开。`);
      break;
    }
    case 'shout': {
      const coord = pending.params.coord!;
      labelParts.push(`呐喊 ${formatCoord(coord)}`);
      actor.shoutStreak += 1;
      const gains = actor.shoutStreak >= 2;
      if (gains) {
        actor.victoryPoints = Math.min(
          schrodingerRequiredVictoryPoints(actor),
          actor.victoryPoints + 1,
        );
      }
      pushLog(
        state,
        'action',
        `${actor.name} 执行普通操作「呐喊」，公开位置 ${formatCoord(coord)}；连续第 ${actor.shoutStreak} 次，${
          gains ? `获得 1 个胜利点数（当前 ${actor.victoryPoints}/${schrodingerRequiredVictoryPoints(actor)}）` : '暂不得分'
        }。`,
      );
      reveals = [{ coord, label: actor.name, playerId: actor.id }];
      actor.possible = [cloneCoord(coord)];
      break;
    }
    case 'searchArea': {
      const target = getSchrodingerPlayer(state, pending.params.targetId!);
      const answer = resolved[target.id];
      const quadrant = answer && answer.kind === 'quadrant' ? answer.quadrant : '左上';
      actor.searchUsesLeft -= 1;
      state.replayInfoHighlight = {
        kind: 'quadrant',
        quadrant,
        actorId: actor.id,
        actorName: actor.name,
        targetId: target.id,
        targetName: target.name,
      };
      state.lastInfoHighlight = {
        highlight: { ...state.replayInfoHighlight },
        expiresAtTurn: state.turnNumber + 2,
      };
      labelParts.push(`搜区 ${target.name}→${quadrant}`);
      pushLog(
        state,
        'info',
        `${actor.name} 对 ${target.name} 执行「搜区」：${target.name} 位于 ${quadrant} 分区。`,
      );
      break;
    }
    case 'inspectLine': {
      const target = getSchrodingerPlayer(state, pending.params.targetId!);
      const lineType = pending.params.lineType ?? 'row';
      const opposite: LineType = lineType === 'row' ? 'col' : 'row';
      const targetAnswer = resolved[target.id];
      const actorAnswer = resolved[actor.id];
      const targetLineText = formatLineAnswer(lineType, targetAnswer);
      const actorLineText = formatLineAnswer(opposite, actorAnswer);
      if (targetAnswer?.kind === 'lineAnswer' && actorAnswer?.kind === 'lineAnswer') {
        state.replayInfoHighlight = {
          kind: 'lines',
          targetId: target.id,
          targetName: target.name,
          targetLineType: lineType,
          targetIndex: lineType === 'row' ? targetAnswer.index - 1 : targetAnswer.index,
          actorId: actor.id,
          actorName: actor.name,
          actorLineType: opposite,
          actorIndex: opposite === 'row' ? actorAnswer.index - 1 : actorAnswer.index,
        };
        state.lastInfoHighlight = {
          highlight: { ...state.replayInfoHighlight },
          expiresAtTurn: state.turnNumber + 2,
        };
      }
      labelParts.push(`查行列 ${target.name} ${targetLineText}`);
      pushLog(
        state,
        'info',
        `${actor.name} 对 ${target.name} 执行「查行列」，询问${lineType === 'row' ? '所在行' : '所在列'}：${target.name} ${targetLineText}；${actor.name} 同时公开自己${opposite === 'col' ? '所在列' : '所在行'}：${actorLineText}。`,
      );
      break;
    }
    case 'flashlight': {
      const lineType = pending.params.lineType ?? 'row';
      const index = pending.params.index ?? 0;
      const lineText = lineType === 'row' ? `第 ${index + 1} 行` : ` ${COL_LETTERS[index]} 列`;
      state.replayFlashlight = {
        lineType,
        index,
        actorId: actor.id,
        actorName: actor.name,
      };
      labelParts.push(`手电 ${lineText}`);
      const revealed: string[] = [];
      for (const player of getSchrodingerOrderedPlayers(state)) {
        if (!player.alive) continue;
        const answer = resolved[player.id];
        if (answer && answer.kind === 'linePresence' && answer.inLine && answer.coord) {
          revealed.push(`${player.name}@${formatCoord(answer.coord)}`);
          reveals.push({ coord: answer.coord, label: player.name, playerId: player.id });
        }
      }
      state.lastFlashlightDisplay = {
        lineType,
        index,
        actorId: actor.id,
        actorName: actor.name,
        revealed: reveals.map((item) => ({
          coord: cloneCoord(item.coord),
          ...(item.label ? { label: item.label } : {}),
          ...(item.playerId ? { playerId: item.playerId } : {}),
        })),
        expiresAtTurn: state.turnNumber + 2,
      };
      pushLog(
        state,
        'skill',
        `${actor.name} 使用「手电」照射${lineText}：公开该${lineType === 'row' ? '行' : '列'}存活玩家位置：${
          revealed.length > 0 ? revealed.join('、') : '无'
        }。`,
      );
      break;
    }
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow':
    case 'curse': {
      const target = pending.params.target!;
      if (actionType === 'curse') {
        cursed = [target];
      } else {
        attacked = [target];
      }
      const occupants = playersReportingInCell(state, resolved, target);
      reveals = occupants.map((p) => ({ coord: target, label: p.name, playerId: p.id }));
      if (actionType === 'curse') {
        const others = occupants.filter((p) => p.id !== actor.id);
        labelParts.push(`诅咒 ${formatCoord(target)}`);
        const targets: SchrodingerPlayer[] = [];
        if (others.length > 0) {
          targets.push(...others);
        } else if (occupants.some((p) => p.id === actor.id)) {
          targets.push(actor);
        }
        for (const targetPlayer of targets) {
          hitOne(targetPlayer, '「诅咒」扣血', false, target);
        }
        outcomeText =
          targets.length > 0
            ? `结算 ${targets.map((p) => p.name).join('、')}`
            : '无人受影响';
        pushLog(
          state,
          'skill',
          `${actor.name} 使用「诅咒」→ ${formatCoord(target)}：${outcomeText}。`,
        );
      } else {
        if (actionType === 'normalAttack') actor.normalAttacksPerformed += 1;
        const others = occupants.filter((p) => p.id !== actor.id);
        const actorInside = occupants.some((p) => p.id === actor.id);
        const hitTargets: SchrodingerPlayer[] = [...others];
        if (others.length === 0 && actorInside) hitTargets.push(actor);
        for (const targetPlayer of hitTargets) {
          hitOne(targetPlayer, '攻击命中', true, target);
        }
        outcomeText = describeHitSummary(killed, blocked);
        if (actionType === 'goldenBlade') {
          labelParts.push(`使用金刀攻击 ${formatCoord(target)}`);
          pushLog(
            state,
            'action',
            `${actor.name} 使用「金刀」攻击 ${formatCoord(target)}：${outcomeText}。`,
          );
        } else if (actionType === 'normalAttack') {
          labelParts.push(`普通攻击 ${formatCoord(target)}`);
          pushLog(state, 'action', `${actor.name} 攻击 ${formatCoord(target)}：${outcomeText}。`);
        } else if (actionType === 'finisherAttack') {
          labelParts.push(`补刀 ${formatCoord(target)}`);
          pushLog(state, 'action', `${actor.name} 再次攻击 ${formatCoord(target)}：${outcomeText}。`);
        } else {
          labelParts.push(`弓箭 ${formatCoord(target)}`);
          pushLog(state, 'skill', `${actor.name} 使用「弓箭」攻击 ${formatCoord(target)}：${outcomeText}。`);
        }
        if (
          actionType === 'normalAttack' &&
          actor.alive &&
          others.length === 0 &&
          actorHasUsableSkill(actor, 'finisher')
        ) {
          state.pendingFinisher = { playerId: actor.id };
          pushLog(
            state,
            'action',
            `${actor.name} 的普通攻击未命中其他玩家，触发「补刀」：可以追加一次普通攻击，或放弃补刀。`,
          );
        }
      }
      break;
    }
    case 'heavyStrike':
    case 'spikes':
    case 'crush': {
      const targets =
        actionType === 'heavyStrike'
          ? heavyTargetsFrom(state, pending.params.coord!)
          : actionType === 'spikes'
            ? spikeTargetsFrom(state, pending.params.coord!)
            : (pending.params.cells ?? []);
      attacked = targets;
      const occupants = playersReportingInCells(state, resolved, targets);
      reveals = occupants.map((item) => ({
        coord: item.coord,
        label: item.player.name,
        playerId: item.player.id,
      }));
      if (actionType === 'heavyStrike' || actionType === 'spikes') {
        // 重击 / 尖刺会公开行动者自己的位置
        const selfCoord = pending.params.coord!;
        reveals.push({ coord: selfCoord, label: actor.name, playerId: actor.id });
      }
      for (const item of occupants) hitOne(item.player, '范围攻击命中', true, item.coord);
      outcomeText = describeHitSummary(killed, blocked);
      const name = actionType === 'heavyStrike' ? '重击' : actionType === 'spikes' ? '尖刺' : '大压';
      labelParts.push(
        actionType === 'crush'
          ? `大压 ${targets.map(formatCoord).join('、')}`
          : `${name} ${formatCoord(pending.params.coord!)}`,
      );
      pushLog(
        state,
        'skill',
        `${actor.name} 使用「${name}」攻击 ${targets.map(formatCoord).join('、')}：${outcomeText}。`,
      );
      break;
    }
    case 'invincible': {
      actor.invincibleTurns = 5;
      labelParts.push('无敌');
      pushLog(state, 'skill', `${actor.name} 使用「无敌」：连续覆盖 5 个自己的回合。`);
      break;
    }
    case 'stun': {
      const opponent = getSchrodingerOrderedPlayers(state).find(
        (p) => p.id !== actor.id && p.alive,
      );
      if (opponent) {
        actor.extraTurns = 2;
        opponent.stunSkipTurns = 2;
        labelParts.push('眩晕');
        pushLog(
          state,
          'stun',
          `${actor.name} 使用「眩晕」：刷新自身 2 个额外行动回合与 ${opponent.name} 的 2 个跳过回合。`,
        );
      }
      break;
    }
    case 'declineFinisher': {
      state.pendingFinisher = null;
      labelParts.push('放弃补刀');
      pushLog(state, 'action', `${actor.name} 放弃发动「补刀」。`);
      break;
    }
  }

  // 消耗技能次数
  const usedSkill: Partial<Record<SchrodingerActionType, SkillId>> = {
    flashlight: 'flashlight',
    heavyStrike: 'heavyStrike',
    goldenBlade: 'goldenBlade',
    bow: 'bow',
    curse: 'curse',
    sprint: 'sprint',
    stun: 'stun',
    spikes: 'spikes',
    crush: 'crush',
    invincible: 'invincible',
    finisherAttack: 'finisher',
  };
  const skillId = usedSkill[actionType];
  if (skillId && actionType !== 'declineFinisher') decrementSkill(actor, skillId);

  if (actionType === 'finisherAttack') state.pendingFinisher = null;
  if (actionType === 'normalAttack' && actor.alive && !state.pendingFinisher) {
    // 未触发补刀则清除旧状态（通常为 null）
  }
  if (actionType !== 'shout' && actor.alive) actor.shoutStreak = 0;
  if (actionType !== 'le' && actor.alive) actor.consecutiveLeCount = 0;

  if (
    attacked.length > 0 ||
    cursed.length > 0 ||
    reveals.length > 0 ||
    hiddenMoverId ||
    killMarks.length > 0
  ) {
    addAttackMarks(state, attacked, reveals, hiddenMoverId, cursed, killMarks);
  }

  const label = labelParts.join(' · ') || describeActionName(actionType);
  const detail = collectLogsFrom(state, pending.logStartId).join(' ');
  pushReplayStep(
    state,
    'action',
    actor.id,
    actor.name,
    label,
    detail || label,
  );

  state.pending = null;

  if (evaluateSchrodingerGameOver(state)) {
    state.pendingFinisher = null;
    state.pendingTurnEnd = false;
    return ok(state);
  }

  if (state.pendingFinisher) {
    // 等待补刀选择，不进入确认结束回合
    state.pendingTurnEnd = false;
    return ok(state);
  }

  if (actor.alive && !actor.isAi) {
    if (state.debugMode) {
      state.pendingTurnEnd = false;
    } else {
      state.pendingTurnEnd = true;
    }
    return ok(state);
  }

  // AI 或行动者已死亡：直接自动结束回合
  state.pendingTurnEnd = false;
  finishSchrodingerTurnAfterAction(state, actor);
  return ok(state);
}

function formatLineAnswer(
  lineType: LineType,
  answer: SchrodingerAnswer | undefined,
): string {
  if (!answer || answer.kind !== 'lineAnswer') return '未报告';
  return lineType === 'row'
    ? `位于第 ${answer.index} 行`
    : `位于 ${COL_LETTERS[answer.index] ?? '?'} 列`;
}

// ---------------------------------------------------------------------------
// 回合收尾 / 缩圈 / 胜负
// ---------------------------------------------------------------------------

export function evaluateSchrodingerGameOver(state: SchrodingerState): boolean {
  if (state.phase === 'gameOver') return true;
  const alive = state.players.filter((p) => p.alive);
  const pointWinner = alive.find(
    (player) => player.victoryPoints >= schrodingerRequiredVictoryPoints(player),
  );
  if (pointWinner) {
    state.phase = 'gameOver';
    state.pending = null;
    state.pendingFinisher = null;
    state.pendingTurnEnd = false;
    state.result = 'winner';
    state.winReason = 'victoryPoints';
    state.winnerIds = [pointWinner.id];
    pushLog(
      state,
      'system',
      `对局结束：${pointWinner.name} 通过连续「呐喊」获得 ${schrodingerRequiredVictoryPoints(pointWinner)} 个胜利点数，直接获胜！`,
    );
    return true;
  }
  if (alive.length > 1) return false;
  state.phase = 'gameOver';
  state.pending = null;
  state.pendingFinisher = null;
  state.pendingTurnEnd = false;
  if (alive.length === 1) {
    state.result = 'winner';
    state.winReason = 'lastAlive';
    state.winnerIds = [alive[0].id];
    pushLog(state, 'system', `对局结束：${alive[0].name} 是最后的存活者，获得胜利！`);
  } else {
    state.result = 'draw';
    state.winReason = null;
    state.winnerIds = [];
    pushLog(state, 'system', '对局结束：场上无存活者，本局平局。');
  }
  return true;
}

function nextAliveIndex(state: SchrodingerState, fromIndex: number): number {
  const total = state.turnOrder.length;
  for (let step = 1; step <= total; step += 1) {
    const index = (fromIndex + step) % total;
    const player = playerById(state, state.turnOrder[index]);
    if (player.alive) return index;
  }
  return fromIndex;
}

function maybeStartShrink(state: SchrodingerState): void {
  if (isShrinkDue(state)) startShrinkPending(state);
}

export function startShrinkPending(state: SchrodingerState): void {
  if (state.phase === 'gameOver' || state.pending) return;
  const batchIndex = state.shrinkBatchesApplied;
  if (batchIndex >= state.shrinkBatches.length) return;
  const batch = state.shrinkBatches[batchIndex];
  const pending: SchrodingerPending = {
    id: state.nextPendingId,
    kind: 'shrink',
    actorId: '',
    stage: 'responses',
    prompts: [],
    responsePrompts: [],
    answers: {},
    allAnswers: {},
    params: { shrinkBatchIndex: batchIndex },
    logStartId: state.nextLogId,
    promptSeq: 0,
  };
  state.nextPendingId += 1;
  pushLog(
    state,
    'system',
    `缩圈开始：本批缩掉 ${batch.map(formatCoord).join('、')}。请所有存活玩家依次确认自己是否在缩圈后的安全区内（不在则直接淘汰）。`,
  );
  const prompts = getSchrodingerOrderedPlayers(state)
    .filter((player) => player.alive)
    .map((player) =>
      makePrompt(
        pending,
        player.id,
        'shrinkSafe',
        `缩圈：本批缩掉 ${batch.map(formatCoord).join('、')}。你是否在缩圈后的安全区内？（选择“不在安全区”会直接淘汰）`,
      ),
    );
  pending.prompts = prompts;
  pending.responsePrompts = prompts;
  state.pending = pending;
}

function finishSchrodingerTurnAfterAction(
  state: SchrodingerState,
  actor: SchrodingerPlayer | null,
  forceEndExtraTurns = false,
): void {
  const current = actor ?? getSchrodingerCurrentPlayer(state);
  current.turnsTaken += 1;
  if (current.alive) {
    if (current.invincibleTurns > 0) current.invincibleTurns -= 1;
  }
  state.turnNumber += 1;
  state.completedTurns += 1;

  let sameActorExtra = false;
  if (!forceEndExtraTurns && current.alive && current.extraTurns > 0) {
    current.extraTurns -= 1;
    sameActorExtra = true;
  }
  if (!sameActorExtra) {
    const nextIndex = nextAliveIndex(state, state.currentPlayerIndex);
    state.currentPlayerIndex = nextIndex;
    const next = playerById(state, state.turnOrder[nextIndex]);
    if (next.alive) {
      while (next.stunSkipTurns > 0) {
        next.stunSkipTurns -= 1;
        next.turnsTaken += 1;
        pushLog(
          state,
          'stun',
          `${next.name} 的回合被跳过（眩晕，剩余 ${next.stunSkipTurns} 个跳过回合）。`,
        );
        state.turnNumber += 1;
        state.completedTurns += 1;
      }
    }
  }
  evaluateSchrodingerGameOver(state);
  if (state.phase !== 'gameOver') maybeStartShrink(state);
}

/** 非调试模式：点击「确认结束回合」。 */
export function confirmSchrodingerTurn(state: SchrodingerState): SchrodingerResult {
  if (state.debugMode) return fail('调试模式下请使用调试模式的结束回合。');
  if (state.phase === 'gameOver') return fail('对局已经结束。');
  if (state.pending || state.pendingFinisher) return fail('请先完成当前报告或补刀结算。');
  if (!state.pendingTurnEnd) return fail('当前没有等待确认结束的回合。');
  const actor = getSchrodingerCurrentPlayer(state);
  state.pendingTurnEnd = false;
  finishSchrodingerTurnAfterAction(state, actor, false);
  return ok(state);
}

/** 调试模式：人类手动结束回合（放弃额外回合）。 */
export function endSchrodingerDebugTurn(state: SchrodingerState): SchrodingerResult {
  if (!state.debugMode) return fail('仅在调试模式下可以手动结束回合。');
  if (state.phase === 'gameOver') return fail('对局已经结束。');
  if (state.pending || state.pendingFinisher) return fail('请先完成当前报告或补刀结算。');
  if (state.pendingTurnEnd) return fail('当前回合已在等待确认结束。');
  const actor = getSchrodingerCurrentPlayer(state);
  if (!actor.alive) return fail('当前玩家已死亡。');
  if (actor.isAi) return fail('AI 玩家不能手动结束回合。');
  actor.extraTurns = 0;
  finishSchrodingerTurnAfterAction(state, actor, true);
  return ok(state);
}

// ---------------------------------------------------------------------------
// 回放快照
// ---------------------------------------------------------------------------

function captureSnapshot(state: SchrodingerState): SchrodingerReplaySnapshot {
  return {
    boardSize: state.boardSize,
    turnNumber: state.turnNumber,
    completedTurns: state.completedTurns,
    currentPlayerIndex: state.currentPlayerIndex,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      isAi: player.isAi,
      hp: player.hp,
      alive: player.alive,
      skills: player.skills.map((entry) => ({ ...entry })),
      possible: player.possible.map(cloneCoord),
      victoryPoints: player.victoryPoints,
      normalAttacksPerformed: player.normalAttacksPerformed,
      shoutStreak: player.shoutStreak,
      invincibleTurns: player.invincibleTurns,
      consecutiveLeCount: player.consecutiveLeCount,
      searchUsesLeft: player.searchUsesLeft,
    })),
    removedCells: state.removedCells.map(cloneCoord),
    shrinkBatchesApplied: state.shrinkBatchesApplied,
    nextShrinkCells: nextShrinkCells(state),
    publicMarks: state.publicMarks
      .filter(
        (mark) =>
          mark.expiresAtTurn === undefined || state.turnNumber < mark.expiresAtTurn,
      )
      .map((mark) => ({
        kind: mark.kind,
        coord: cloneCoord(mark.coord),
        ...(mark.label ? { label: mark.label } : {}),
        ...(mark.playerId ? { playerId: mark.playerId } : {}),
        ...(mark.expiresAtTurn !== undefined ? { expiresAtTurn: mark.expiresAtTurn } : {}),
      })),
    flashlightLine: state.replayFlashlight ? { ...state.replayFlashlight } : null,
    infoHighlight: state.replayInfoHighlight ? { ...state.replayInfoHighlight } : null,
  };
}

function pushReplayStep(
  state: SchrodingerState,
  kind: 'action' | 'shrink',
  actorId: string | undefined,
  actorName: string | undefined,
  label: string,
  detail: string,
): void {
  state.replay.push({
    index: state.replay.length,
    kind,
    ...(actorId ? { actorId } : {}),
    ...(actorName ? { actorName } : {}),
    label,
    detail,
    snapshot: captureSnapshot(state),
  });
  // 手电光束与搜区/查行列标注只属于刚刚记录的这一步；后续步骤不再沿用。
  state.replayFlashlight = null;
  state.replayInfoHighlight = null;
}

// ---------------------------------------------------------------------------
// 调试用：读取可见信息（AI / 测试）
// ---------------------------------------------------------------------------

export function describePossibleSet(coords: Coord[]): string {
  if (coords.length === 0) return '∅';
  if (coords.length >= 30) return `全盘/大量可能（${coords.length} 格）`;
  return coords.map(formatCoord).join('、');
}

export function parseCoordList(text: string): Coord[] {
  return text
    .split(/[、,\s]+/)
    .map((part) => parseCoord(part))
    .filter((coord): coord is Coord => coord !== null);
}

/** 兼容辅助：given a player-like object, check skill（供 UI 复用）。 */
export function schrodingerSkillUses(player: SchrodingerPlayer, skillId: SkillId): number | null | undefined {
  return getPlayerSkillEntry(player, skillId)?.usesLeft;
}

/** 仅用于测试/调试：返回当前棋盘安全区格数。 */
export function safeCellCount(state: SchrodingerState): number {
  return playableCells(state).length;
}
