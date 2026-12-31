/**
 * staff.ts — 制杖模式（v3.1）独立引擎。
 *
 * 规则摘要：
 * - 2~4 人，3×3 棋盘，秘密选位、隐私交接；行动顺序随机决定。
 * - 每人固定拥有「诅咒」「制杖」「拆杖」，全部无限制使用；没有呐喊、查行列、手电、搜区。
 * - 每格的杖数与归属公开；同一格可以叠放多名玩家的杖，高度 = 该格杖的总数。
 * - 只能停留在空地（高度 0）或拥有自己杖的格子上；每步至多把高度提升 1 格（下降不限）。
 * - 普通攻击：目标必须是自己所在格或上下左右相邻格，且目标格高度 ≤ 自己所在格高度。
 * - 制杖：在自己脚下或周围 8 格中的一格 +1 根自己的杖；若目标格原本是空地，
 *   所有站在该格的其他玩家公开坐标并立刻暗中「了」一次（不计连续「了」、不占回合）；
 *   没有合法落点则当场死亡（位置为公开的坐标）。
 * - 拆杖：任意高度 ≥ 2 的格子，清除该格全部杖，并杀死站在该格上的所有玩家（包括自己）。
 * - 诅咒：任意格；格内其他存活玩家各扣 1/初始人数 血（2 人 0.5、3 人 1/3、4 人 0.25），
 *   只有自己时自己扣同等血量；初始人数取开局人数（含已淘汰玩家，开局后不变）。
 * - 无击杀奖励；最后存活者获胜，无人存活平局。
 */

import {
  BoardMark,
  Coord,
  LogEntry,
  LogKind,
  PlayerController,
  SkillId,
  allCoords,
  coordKey,
  coordsEqual,
  formatCoord,
  isInsideBoard,
  manhattan,
  orthogonalNeighbors,
} from './state';

export type Rng = () => number;

export const STAFF_BOARD_SIZE = 3;
export const STAFF_MIN_PLAYERS = 2;
export const STAFF_MAX_PLAYERS = 4;
export const STAFF_AI_DIFFICULTY = 'hard' as const;
export const STAFF_SKILL_IDS: readonly SkillId[] = ['curse', 'craftStaff', 'dismantleStaff'];
export const STAFF_SKILL_SLOTS = 3;
/** 制杖模式初始血量。 */
export const STAFF_INITIAL_HP = 1;

/**
 * 制杖模式诅咒伤害 = 1 / 初始人数（2 人 0.5、3 人 1/3、4 人 0.25）。
 * 「初始人数」取 turnOrder 的长度（含已淘汰玩家，开局后不变）。
 */
export function getStaffCurseDamage(state: Pick<StaffState, 'turnOrder'>): number {
  const total = Math.max(1, state.turnOrder.length);
  return STAFF_INITIAL_HP / total;
}

/**
 * 以「还能承受的诅咒次数」为单位换算血量（初始 = 初始人数）。
 * 诅咒永远扣 1 个单位的血量，用整数单位运算再换回血量，避免 1/3 这类小数累积误差导致多扛或少扛一次。
 */
function staffHpUnits(state: Pick<StaffState, 'turnOrder'>, hp: number): number {
  const total = Math.max(1, state.turnOrder.length);
  return Math.round((hp / STAFF_INITIAL_HP) * total);
}

/** 承受一次诅咒后的血量（四舍五入到 4 位小数；≤ 0 表示死亡）。 */
function staffHpAfterCurse(state: Pick<StaffState, 'turnOrder'>, hp: number): number {
  const units = staffHpUnits(state, hp) - 1;
  if (units <= 0) return 0;
  const total = Math.max(1, state.turnOrder.length);
  return Math.round((units / total) * 10000) / 10000;
}

/**
 * 格式化制杖模式血量：
 * - 2 人局：0.5；4 人局：0.75 / 0.5 / 0.25；3 人局：2/3、1/3；1 与 0 显示整数。
 * 旧回放快照里的 0.5 等数值同样按初始人数换算显示。
 */
export function formatStaffHp(hp: number, totalPlayers: number): string {
  const total = Math.max(1, Math.round(totalPlayers));
  if (!(hp > 0)) return '0';
  const scaled = hp * total;
  const units = Math.round(scaled);
  if (Math.abs(scaled - units) > 0.02) {
    // 兼容旧回放快照（旧规则下 3/4 人局也会出现 0.5 血等非 1/人数 整数倍的值）：按原值显示。
    return String(Math.round(hp * 100) / 100);
  }
  if (units <= 0) return '0';
  if (units >= total) return '1';
  if (total === 3) return `${units}/3`;
  return String(Math.round((units / total) * 100) / 100);
}

/** 格式化一次诅咒的伤害文本（1/初始人数）。 */
export function formatStaffCurseDamage(totalPlayers: number): string {
  const total = Math.max(2, Math.round(totalPlayers));
  if (total === 2) return '0.5';
  if (total === 3) return '1/3';
  if (total === 4) return '0.25';
  return String(Math.round((1 / total) * 1000) / 1000);
}

export type StaffPlayer = {
  id: string;
  name: string;
  /** 原始入座顺序（0 起），用于玩家配色。 */
  seat: number;
  isAi: boolean;
  /** 制杖模式的 AI 固定为困难难度。 */
  aiDifficulty: 'hard';
  position: Coord | null;
  hp: number;
  alive: boolean;
  /** 连续使用普通操作「了」的自己的回合数（0~2）；强制「了」不计入。 */
  consecutiveLeCount: number;
};

/** 制杖模式公开日志附带的公开事件（供困难 AI 维护对手的可能位置集合）。 */
export type StaffPublicEvent =
  | { type: 'staff_le'; actorId: string }
  | { type: 'staff_walkTwo'; actorId: string; origin: Coord; destinations: Coord[] }
  | {
      type: 'staff_cell_empty';
      actorId: string;
      target: Coord;
      actorAtTarget: boolean;
      /** 产生该事件的行动类型：普通攻击只有相邻/自身且高度足够才能选中目标，可据此反推行动者位置；旧回放可缺省。 */
      via?: 'normalAttack' | 'curse';
    }
  | {
      type: 'staff_hit';
      actorId: string;
      target: Coord;
      hitIds: string[];
      /** 产生该事件的行动类型（同 `staff_cell_empty.via`；旧回放可缺省）。 */
      via?: 'normalAttack' | 'curse';
    }
  | { type: 'staff_reveal'; playerId: string; coord: Coord }
  | { type: 'staff_forced_le'; playerId: string; destinations: Coord[]; died: boolean }
  | {
      type: 'staff_craft';
      actorId: string;
      target: Coord;
      exposedIds: string[];
      /** 制杖前该格是否为空地（空地制杖才会公开并强制同格其他玩家「了」；旧回放可缺省）。 */
      wasEmpty?: boolean;
    }
  | { type: 'staff_dismantle'; actorId: string; target: Coord; killedIds: string[] };

export type StaffLogEntry = Omit<LogEntry, 'events'> & { events?: StaffPublicEvent[] };

export type StaffPendingForcedLe = {
  playerId: string;
  /** 被公开的坐标（触发强制「了」的起点）。 */
  coord: Coord;
};

export type StaffReplayPlayer = {
  id: string;
  name: string;
  seat: number;
  isAi: boolean;
  alive: boolean;
  hp: number;
  position: Coord | null;
  consecutiveLeCount: number;
};

export type StaffReplaySnapshot = {
  phase: StaffPhase;
  turnNumber: number;
  turnOrder: string[];
  currentPlayerIndex: number;
  players: StaffReplayPlayer[];
  /** 每格杖的归属玩家 id 列表（缺失/空数组表示空地）。 */
  staff: Record<string, string[]>;
  boardMarks: BoardMark[];
};

export type StaffReplayStepKind = 'pick' | 'action' | 'forcedLe';

export type StaffReplayStep = {
  index: number;
  kind: StaffReplayStepKind;
  actorId: string;
  actorName: string;
  label: string;
  detail: string;
  snapshot: StaffReplaySnapshot;
};

export type StaffPhase = 'picking' | 'normal' | 'gameOver';

export type StaffState = {
  mode: 'staff';
  boardSize: 3;
  debugMode: boolean;
  /** 非调试模式下人类玩家行动后等待手动「确认结束回合」；引擎默认 false，界面创建对局时传 true。 */
  confirmEndTurn: boolean;
  pendingTurnEnd: boolean;
  players: StaffPlayer[];
  turnOrder: string[];
  currentPlayerIndex: number;
  phase: StaffPhase;
  turnNumber: number;
  pickIndex: number;
  /** 每格杖的归属玩家 id 列表；高度 = 列表长度。 */
  staff: Record<string, string[]>;
  /** 制杖触发的强制「了」队列（按行动顺序排列）。 */
  pendingForcedLe: StaffPendingForcedLe[];
  /** 是否正在结算一次制杖引发的强制「了」（队列清空后才会结束制杖者的回合）。 */
  resolvingCraft: boolean;
  craftActorId: string | null;
  result: 'winner' | 'draw' | null;
  winReason: 'lastAlive' | null;
  winnerIds: string[];
  publicLog: StaffLogEntry[];
  privateLogs: Record<string, StaffLogEntry[]>;
  nextLogId: number;
  boardMarks: BoardMark[];
  replay: StaffReplayStep[];
};

export type StaffAction =
  | { type: 'le'; to: Coord }
  | { type: 'walkTwo'; to: Coord }
  | { type: 'normalAttack'; target: Coord }
  | { type: 'curse'; target: Coord }
  | { type: 'craftStaff'; target: Coord }
  | { type: 'dismantleStaff'; target: Coord };

export type StaffActionType = StaffAction['type'];

export type StaffPlayerConfig = {
  name: string;
  controller?: PlayerController;
};

export type StaffConfig = {
  players: StaffPlayerConfig[];
  debugMode?: boolean;
  confirmEndTurn?: boolean;
};

export type StaffEngineResult = { ok: true; state: StaffState } | { ok: false; error: string };

function ok(state: StaffState): StaffEngineResult {
  return { ok: true, state };
}

function fail(error: string): StaffEngineResult {
  return { ok: false, error };
}

function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const raw = rng();
    const normalized = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999999) : 0;
    const j = Math.floor(normalized * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function cloneCoord(coord: Coord): Coord {
  return { row: coord.row, col: coord.col };
}

function cloneStaff(staff: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, owners] of Object.entries(staff)) out[key] = [...owners];
  return out;
}

function inStaffBoard(coord: Coord | null | undefined): coord is Coord {
  return !!coord && isInsideBoard(coord, STAFF_BOARD_SIZE);
}

// ---------------------------------------------------------------------------
// 配置与开局
// ---------------------------------------------------------------------------

export function validateStaffConfig(config: StaffConfig): string | null {
  if (!config || !Array.isArray(config.players)) return '对局配置无效。';
  if (config.players.length < STAFF_MIN_PLAYERS || config.players.length > STAFF_MAX_PLAYERS) {
    return '制杖模式玩家人数必须为 2~4 人。';
  }
  const seenNames = new Set<string>();
  for (let i = 0; i < config.players.length; i += 1) {
    const player = config.players[i];
    const name = (player.name ?? '').trim();
    if (!name) return `玩家 ${i + 1} 需要一个名字。`;
    if (name.length > 12) return `玩家 ${i + 1} 的名字不能超过 12 个字符。`;
    if (seenNames.has(name)) return `玩家名字不能重复：${name}。`;
    seenNames.add(name);
    if (
      player.controller !== undefined &&
      player.controller !== 'human' &&
      player.controller !== 'ai'
    ) {
      return `玩家 ${i + 1} 的控制方式无效。`;
    }
  }
  return null;
}

export function createStaffGame(config: StaffConfig, rng: Rng = Math.random): StaffState {
  const configError = validateStaffConfig(config);
  if (configError) throw new Error(configError);

  const players: StaffPlayer[] = config.players.map((player, index) => ({
    id: `p${index + 1}`,
    name: player.name.trim(),
    seat: index,
    isAi: player.controller === 'ai',
    aiDifficulty: STAFF_AI_DIFFICULTY,
    position: null,
    hp: STAFF_INITIAL_HP,
    alive: true,
    consecutiveLeCount: 0,
  }));

  const turnOrder = shuffle(
    players.map((player) => player.id),
    rng,
  );
  const privateLogs: Record<string, StaffLogEntry[]> = {};
  for (const player of players) privateLogs[player.id] = [];

  const state: StaffState = {
    mode: 'staff',
    boardSize: STAFF_BOARD_SIZE,
    debugMode: config.debugMode === true,
    confirmEndTurn: config.confirmEndTurn === true,
    pendingTurnEnd: false,
    players,
    turnOrder,
    currentPlayerIndex: 0,
    phase: 'picking',
    turnNumber: 0,
    pickIndex: 0,
    staff: {},
    pendingForcedLe: [],
    resolvingCraft: false,
    craftActorId: null,
    result: null,
    winReason: null,
    winnerIds: [],
    publicLog: [],
    privateLogs,
    nextLogId: 1,
    boardMarks: [],
    replay: [],
  };

  const orderNames = turnOrder.map((id) => getStaffPlayer(state, id).name).join(' → ');
  pushStaffLog(state, 'system', `制杖模式对局开始：随机决定选位顺序与行动顺序为 ${orderNames}。`);
  return state;
}

// ---------------------------------------------------------------------------
// 玩家与查询
// ---------------------------------------------------------------------------

export function getStaffPlayer(state: StaffState, playerId: string): StaffPlayer {
  const player = state.players.find((item) => item.id === playerId);
  if (!player) throw new Error(`玩家不存在：${playerId}`);
  return player;
}

export function getStaffPlayerSafe(state: StaffState, playerId: string): StaffPlayer | undefined {
  return state.players.find((item) => item.id === playerId);
}

export function getStaffOrderedPlayers(state: StaffState): StaffPlayer[] {
  return state.turnOrder
    .map((id) => getStaffPlayerSafe(state, id))
    .filter((player): player is StaffPlayer => !!player);
}

export function getStaffAlivePlayers(state: StaffState): StaffPlayer[] {
  return state.players.filter((player) => player.alive);
}

/** 仅剩 AI 玩家：所有存活玩家均为 AI（含全 AI 对局，以及人类玩家全部淘汰后）。 */
export function isStaffAiOnly(state: StaffState): boolean {
  const alive = getStaffAlivePlayers(state);
  return alive.length > 0 && alive.every((player) => player.isAi);
}

export function getStaffCurrentPlayer(state: StaffState): StaffPlayer {
  const id = state.turnOrder[state.currentPlayerIndex];
  if (!id) throw new Error('当前没有可行动的玩家。');
  return getStaffPlayer(state, id);
}

export function getStaffCurrentPicker(state: StaffState): StaffPlayer | null {
  if (state.phase !== 'picking') return null;
  const id = state.turnOrder[state.pickIndex];
  return id ? getStaffPlayer(state, id) : null;
}

export function getStaffPendingForcedLePlayer(state: StaffState): StaffPlayer | null {
  const pending = state.pendingForcedLe[0];
  return pending ? getStaffPlayerSafe(state, pending.playerId) ?? null : null;
}

// ---------------------------------------------------------------------------
// 棋盘高度、归属与可停留规则
// ---------------------------------------------------------------------------

export function staffCellOwners(state: StaffState, coord: Coord): string[] {
  return state.staff[coordKey(coord)] ?? [];
}

export function staffCellHeight(state: StaffState, coord: Coord): number {
  return state.staff[coordKey(coord)]?.length ?? 0;
}

/** 停留条件：空地（高度 0），或该格至少有 1 根属于自己的杖。 */
export function isStaffStandable(state: StaffState, playerId: string, coord: Coord): boolean {
  const owners = state.staff[coordKey(coord)] ?? [];
  return owners.length === 0 || owners.includes(playerId);
}

/** 单步合法性：相邻 1 格、可停留、目标高度 ≤ 当前高度 + 1。 */
export function canStaffStep(
  state: StaffState,
  playerId: string,
  from: Coord,
  to: Coord,
): boolean {
  if (!inStaffBoard(to)) return false;
  if (manhattan(from, to) !== 1) return false;
  if (!isStaffStandable(state, playerId, to)) return false;
  return staffCellHeight(state, to) <= staffCellHeight(state, from) + 1;
}

/** 普通操作「了」的全部合法落点（受连续「了」限制）。 */
export function getStaffLeDestinations(state: StaffState, playerId: string): Coord[] {
  const player = getStaffPlayer(state, playerId);
  if (!player.alive || !inStaffBoard(player.position)) return [];
  if (player.consecutiveLeCount >= 2) return [];
  const from = player.position;
  return orthogonalNeighbors(from, STAFF_BOARD_SIZE).filter((to) =>
    canStaffStep(state, playerId, from, to),
  );
}

/**
 * 普通操作「走 2 步」的全部合法落点：恰好连续走两步，第二步方向不能与第一步相反
 * （即不能回到出发格），两步都必须满足停留条件与「每步至多提升 1 格高度」。
 */
export function getStaffWalkTwoDestinations(state: StaffState, playerId: string): Coord[] {
  const player = getStaffPlayer(state, playerId);
  if (!player.alive || !inStaffBoard(player.position)) return [];
  const origin = player.position;
  const found = new Map<string, Coord>();
  for (const middle of orthogonalNeighbors(origin, STAFF_BOARD_SIZE)) {
    if (!canStaffStep(state, playerId, origin, middle)) continue;
    for (const destination of orthogonalNeighbors(middle, STAFF_BOARD_SIZE)) {
      if (coordsEqual(destination, origin)) continue; // 第二步方向与第一步相反
      if (!canStaffStep(state, playerId, middle, destination)) continue;
      found.set(coordKey(destination), destination);
    }
  }
  return [...found.values()];
}

/** 制杖触发的强制「了」合法落点：与普通「了」相同的地理/高度/停留限制，但不受连续「了」限制。 */
export function getStaffForcedLeDestinations(state: StaffState, playerId: string): Coord[] {
  const player = getStaffPlayer(state, playerId);
  if (!player.alive || !inStaffBoard(player.position)) return [];
  const from = player.position;
  return orthogonalNeighbors(from, STAFF_BOARD_SIZE).filter((to) =>
    canStaffStep(state, playerId, from, to),
  );
}

/** 普通攻击合法目标：自己所在格或上下左右相邻格，且目标格高度 ≤ 自己所在格高度。 */
export function getStaffNormalAttackTargets(state: StaffState, playerId: string): Coord[] {
  const player = getStaffPlayer(state, playerId);
  if (!player.alive || !inStaffBoard(player.position)) return [];
  const from = player.position;
  const fromHeight = staffCellHeight(state, from);
  const candidates = [from, ...orthogonalNeighbors(from, STAFF_BOARD_SIZE)];
  const seen = new Set<string>();
  const out: Coord[] = [];
  for (const coord of candidates) {
    const key = coordKey(coord);
    if (seen.has(key)) continue;
    seen.add(key);
    if (staffCellHeight(state, coord) <= fromHeight) out.push(coord);
  }
  return out;
}

/** 制杖合法目标：自己所在格或周围 8 格（棋盘内）。 */
export function getStaffCraftTargets(state: StaffState, playerId: string): Coord[] {
  const player = getStaffPlayer(state, playerId);
  if (!player.alive || !inStaffBoard(player.position)) return [];
  const from = player.position;
  return allCoords(STAFF_BOARD_SIZE).filter(
    (coord) => Math.abs(coord.row - from.row) <= 1 && Math.abs(coord.col - from.col) <= 1,
  );
}

/** 拆杖合法目标：任意高度 ≥ 2 的格子。 */
export function getStaffDismantleTargets(state: StaffState): Coord[] {
  return allCoords(STAFF_BOARD_SIZE).filter((coord) => staffCellHeight(state, coord) >= 2);
}

export function getStaffCurseTargets(): Coord[] {
  return allCoords(STAFF_BOARD_SIZE);
}

// ---------------------------------------------------------------------------
// 日志、标记与回放
// ---------------------------------------------------------------------------

function pushStaffLog(
  state: StaffState,
  kind: LogKind,
  text: string,
  events?: StaffPublicEvent[],
): StaffLogEntry {
  const entry: StaffLogEntry = {
    id: state.nextLogId,
    turn: state.turnNumber,
    kind,
    text,
    ...(events && events.length > 0 ? { events } : {}),
  };
  state.nextLogId += 1;
  state.publicLog.push(entry);
  return entry;
}

function pushStaffPrivateLog(
  state: StaffState,
  playerId: string,
  kind: LogKind,
  text: string,
): StaffLogEntry {
  const entry: StaffLogEntry = {
    id: state.nextLogId,
    turn: state.turnNumber,
    kind,
    text,
  };
  state.nextLogId += 1;
  (state.privateLogs[playerId] ??= []).push(entry);
  return entry;
}

function staffAliveCount(state: StaffState): number {
  return state.players.filter((player) => player.alive).length;
}

function markLifetime(state: StaffState): number {
  return state.turnNumber + Math.max(1, staffAliveCount(state)) + 1;
}

function addStaffAttackMarks(
  state: StaffState,
  cells: Coord[],
  kind: 'attack' | 'curse' = 'attack',
): void {
  const expiresAtTurn = markLifetime(state);
  const seen = new Set<string>();
  for (const coord of cells) {
    if (!inStaffBoard(coord)) continue;
    const key = coordKey(coord);
    if (seen.has(key)) continue;
    seen.add(key);
    state.boardMarks.push({
      kind,
      scope: 'main',
      coord: cloneCoord(coord),
      expiresAtTurn,
    });
  }
}

function addStaffDeathMarks(
  state: StaffState,
  deaths: Array<{ player: StaffPlayer; coord: Coord }>,
): void {
  if (deaths.length === 0) return;
  const expiresAtTurn = markLifetime(state);
  for (const death of deaths) {
    state.boardMarks.push({
      kind: 'death',
      scope: 'main',
      coord: cloneCoord(death.coord),
      playerId: death.player.id,
      expiresAtTurn,
    });
  }
}

function pruneStaffMarks(state: StaffState): void {
  if (state.boardMarks.length === 0) return;
  state.boardMarks = state.boardMarks.filter((mark) => state.turnNumber < mark.expiresAtTurn);
}

export function getActiveStaffMarks(state: StaffState): BoardMark[] {
  return state.boardMarks.filter((mark) => state.turnNumber < mark.expiresAtTurn);
}

function captureStaffSnapshot(state: StaffState): StaffReplaySnapshot {
  const turnNumber = state.turnNumber;
  return {
    phase: state.phase,
    turnNumber,
    turnOrder: [...state.turnOrder],
    currentPlayerIndex: state.currentPlayerIndex,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      seat: player.seat,
      isAi: player.isAi,
      alive: player.alive,
      hp: player.hp,
      position: player.position ? cloneCoord(player.position) : null,
      consecutiveLeCount: player.consecutiveLeCount,
    })),
    staff: cloneStaff(state.staff),
    boardMarks: state.boardMarks
      .filter((mark) => turnNumber < mark.expiresAtTurn)
      .map((mark) => ({ ...mark, coord: cloneCoord(mark.coord) })),
  };
}

function pushStaffReplayStep(
  state: StaffState,
  kind: StaffReplayStepKind,
  actor: StaffPlayer,
  label: string,
  detail: string,
): StaffReplayStep {
  const step: StaffReplayStep = {
    index: state.replay.length,
    kind,
    actorId: actor.id,
    actorName: actor.name,
    label,
    detail,
    snapshot: captureStaffSnapshot(state),
  };
  state.replay.push(step);
  return step;
}

function logsSince(state: StaffState, logStartId: number, fallback: string): string {
  const text = state.publicLog
    .filter((entry) => entry.id >= logStartId)
    .map((entry) => entry.text)
    .join(' ');
  return text.length > 0 ? text : fallback;
}

// ---------------------------------------------------------------------------
// 选位
// ---------------------------------------------------------------------------

export function pickStaffStartPosition(
  state: StaffState,
  playerId: string,
  coord: Coord,
): StaffEngineResult {
  if (state.phase !== 'picking') return fail('当前不在选位阶段。');
  const picker = getStaffCurrentPicker(state);
  if (!picker) return fail('当前没有等待选位的玩家。');
  if (picker.id !== playerId) {
    const player = getStaffPlayerSafe(state, playerId);
    return fail(player ? `还没轮到 ${player.name} 选位。` : '玩家不存在，无法选位。');
  }
  if (!inStaffBoard(coord)) return fail('初始位置必须在 3×3 棋盘内。');

  picker.position = cloneCoord(coord);
  pushStaffPrivateLog(state, picker.id, 'system', `秘密选择初始位置：${formatCoord(coord)}。`);
  pushStaffLog(state, 'system', `${picker.name} 已秘密选好初始位置。`);

  state.pickIndex += 1;
  if (state.pickIndex >= state.turnOrder.length) {
    state.phase = 'normal';
    state.currentPlayerIndex = 0;
    state.turnNumber = 1;
    pushStaffLog(state, 'system', '所有玩家已选好初始位置，对局正式开始。');
  }

  pushStaffReplayStep(
    state,
    'pick',
    picker,
    `秘密选位 → ${formatCoord(coord)}`,
    `${picker.name} 秘密选择初始位置：${formatCoord(coord)}。`,
  );
  return ok(state);
}

// ---------------------------------------------------------------------------
// 行动校验
// ---------------------------------------------------------------------------

export function getStaffActionError(
  state: StaffState,
  playerId: string,
  action: StaffAction,
): string | null {
  if (state.phase === 'gameOver') return '对局已经结束，不能继续行动。';
  if (state.phase === 'picking') return '选位阶段尚未完成，不能执行行动。';
  if (state.pendingForcedLe.length > 0) return '请先完成制杖触发的强制「了」结算。';
  if (state.pendingTurnEnd) {
    return '本回合行动已结束：请先点击「确认结束回合」，再交给下一位玩家。';
  }
  const actor = getStaffCurrentPlayer(state);
  if (actor.id !== playerId) return `还没轮到 ${actor.name} 行动。`;
  if (!actor.alive) return '当前玩家已死亡，无法行动。';
  if (!inStaffBoard(actor.position)) return '当前玩家尚未选择初始位置。';
  const from = actor.position;

  switch (action.type) {
    case 'le': {
      if (!inStaffBoard(action.to)) return '目标格不在棋盘内。';
      if (actor.consecutiveLeCount >= 2) {
        return '不能连续三个自己的回合使用「了」，本回合请选择其他行动。';
      }
      if (manhattan(from, action.to) !== 1) return '「了」只能走到上下左右相邻的 1 格。';
      if (staffCellHeight(state, action.to) > staffCellHeight(state, from) + 1) {
        return '每步至多只能将高度提升 1 格。';
      }
      if (!isStaffStandable(state, actor.id, action.to)) {
        return '只能停留在空地或拥有自己杖的格子上。';
      }
      return null;
    }
    case 'walkTwo': {
      if (!inStaffBoard(action.to)) return '目标格不在棋盘内。';
      if (coordsEqual(action.to, from)) {
        return '「走 2 步」不能停在出发格，必须移动到其他格子。';
      }
      if (
        !getStaffWalkTwoDestinations(state, actor.id).some((coord) =>
          coordsEqual(coord, action.to),
        )
      ) {
        return '「走 2 步」必须连续走两步方向不相反的单位步，且每一格都须满足停留条件与高度提升限制（每步至多 +1）。';
      }
      return null;
    }
    case 'normalAttack': {
      if (!inStaffBoard(action.target)) return '目标格不在棋盘内。';
      const adjacent = coordsEqual(action.target, from) || manhattan(from, action.target) === 1;
      if (!adjacent) return '普通攻击只能攻击自己所在格或上下左右相邻格。';
      if (staffCellHeight(state, action.target) > staffCellHeight(state, from)) {
        return '普通攻击只能攻击高度不高于自己所在格的格子。';
      }
      return null;
    }
    case 'curse': {
      if (!inStaffBoard(action.target)) return '目标格不在棋盘内。';
      return null;
    }
    case 'craftStaff': {
      if (!inStaffBoard(action.target)) return '目标格不在棋盘内。';
      if (
        Math.abs(action.target.row - from.row) > 1 ||
        Math.abs(action.target.col - from.col) > 1
      ) {
        return '「制杖」只能选择自己脚下或周围 8 格中的一格。';
      }
      return null;
    }
    case 'dismantleStaff': {
      if (!inStaffBoard(action.target)) return '目标格不在棋盘内。';
      if (staffCellHeight(state, action.target) < 2) {
        return '「拆杖」只能选择高度至少为 2 的格子。';
      }
      return null;
    }
    default:
      return '未知的行动类型。';
  }
}

// ---------------------------------------------------------------------------
// 回合收尾与胜负
// ---------------------------------------------------------------------------

function nextAliveIndex(state: StaffState, fromIndex: number): number {
  const total = state.turnOrder.length;
  for (let step = 1; step <= total; step += 1) {
    const index = (fromIndex + step) % total;
    const player = getStaffPlayerSafe(state, state.turnOrder[index]);
    if (player?.alive) return index;
  }
  return fromIndex;
}

export function evaluateStaffGameOver(state: StaffState): boolean {
  if (state.phase === 'gameOver') return true;
  const alive = state.players.filter((player) => player.alive);
  if (alive.length > 1) return false;

  state.phase = 'gameOver';
  state.pendingTurnEnd = false;
  state.pendingForcedLe = [];
  state.resolvingCraft = false;
  state.craftActorId = null;
  if (alive.length === 1) {
    const winner = alive[0];
    state.result = 'winner';
    state.winReason = 'lastAlive';
    state.winnerIds = [winner.id];
    pushStaffLog(state, 'system', `对局结束：${winner.name} 是最后的存活者，获得胜利！`);
  } else {
    state.result = 'draw';
    state.winReason = null;
    state.winnerIds = [];
    pushStaffLog(state, 'system', '对局结束：本次结算后无存活者，本局平局。');
  }
  return true;
}

function finishStaffOwnTurn(state: StaffState): void {
  state.turnNumber += 1;
  state.pendingTurnEnd = false;
  state.currentPlayerIndex = nextAliveIndex(state, state.currentPlayerIndex);
}

/**
 * 行动结算完成后的统一出口：
 * 1. 先判断胜负；
 * 2. 调试模式下，人类玩家行动后不自动结束回合（可连续操作，直到手动结束回合）；
 * 3. 非调试模式且 confirmEndTurn 开启时，人类玩家行动后等待点击「确认结束回合」；
 * 4. 其余情况（含 AI）正常推进到下一位存活玩家。
 */
function concludeStaffAction(state: StaffState): void {
  if (evaluateStaffGameOver(state)) return;
  const actor = getStaffCurrentPlayer(state);
  if (state.debugMode && actor.alive && !actor.isAi) return;
  if (!state.debugMode && state.confirmEndTurn && actor.alive && !actor.isAi) {
    state.pendingTurnEnd = true;
    return;
  }
  finishStaffOwnTurn(state);
}

function describeStaffCurseOutcome(
  actor: StaffPlayer,
  target: Coord,
  occupantNames: { affected: string[]; died: string[] },
  selfAffected: boolean,
  selfBlocked: boolean,
  selfDied: boolean,
  damageLabel: string,
): { text: string; kind: LogKind } {
  void target;
  if (occupantNames.affected.length > 0) {
    const parts: string[] = [];
    parts.push(
      occupantNames.affected.length > 1
        ? `${occupantNames.affected.join('、')} 各扣 ${damageLabel} 点血量`
        : `${occupantNames.affected[0]} 扣除 ${damageLabel} 点血量`,
    );
    if (occupantNames.died.length > 0) parts.push(`${occupantNames.died.join('、')} 死亡`);
    return {
      text: `命中：${parts.join('；')}。`,
      kind: occupantNames.died.length > 0 ? 'death' : 'combat',
    };
  }
  if (selfBlocked) {
    return { text: `未命中其他玩家；无敌生效，${actor.name} 未扣血。`, kind: 'combat' };
  }
  if (selfDied) {
    return {
      text: `未命中其他玩家；${actor.name} 扣除 ${damageLabel} 点血量后死亡。`,
      kind: 'death',
    };
  }
  if (selfAffected) {
    return { text: `未命中其他玩家；${actor.name} 扣除 ${damageLabel} 点血量。`, kind: 'combat' };
  }
  return { text: '未命中任何玩家。', kind: 'skill' };
}

function actionLabel(action: StaffAction): string {
  switch (action.type) {
    case 'le':
      return `了 → ${formatCoord(action.to)}`;
    case 'walkTwo':
      return `走 2 步 → ${formatCoord(action.to)}`;
    case 'normalAttack':
      return `普通攻击 → ${formatCoord(action.target)}`;
    case 'curse':
      return `诅咒 → ${formatCoord(action.target)}`;
    case 'craftStaff':
      return `制杖 → ${formatCoord(action.target)}`;
    case 'dismantleStaff':
      return `拆杖 → ${formatCoord(action.target)}`;
  }
}

// ---------------------------------------------------------------------------
// 执行行动
// ---------------------------------------------------------------------------

/**
 * 校验并执行一个行动。非法行动不会修改 state，也不会推进回合。
 * 制杖触发强制「了」时，本函数只完成制杖与公开坐标；后续由 resolveStaffForcedLe 逐个结算，
 * 全部结算完毕后才会结束制杖者的回合。
 */
export function applyStaffAction(state: StaffState, action: StaffAction): StaffEngineResult {
  if (state.phase !== 'normal') {
    if (state.phase === 'gameOver') return fail('对局已经结束，不能继续行动。');
    return fail('选位阶段尚未完成，不能执行行动。');
  }
  const actor = getStaffCurrentPlayer(state);
  const error = getStaffActionError(state, actor.id, action);
  if (error) return fail(error);

  const logStartId = state.nextLogId;
  const actorBefore = { ...actor };

  switch (action.type) {
    case 'le': {
      actor.position = cloneCoord(action.to);
      actor.consecutiveLeCount += 1;
      pushStaffPrivateLog(
        state,
        actor.id,
        'action',
        `执行「了」到达 ${formatCoord(action.to)}（位置不公开）。`,
      );
      pushStaffLog(state, 'action', `${actor.name} 执行了普通操作「了」。`, [
        { type: 'staff_le', actorId: actor.id },
      ]);
      concludeStaffAction(state);
      break;
    }

    case 'walkTwo': {
      const origin = cloneCoord(actor.position!);
      const destinations = getStaffWalkTwoDestinations(state, actor.id).map(cloneCoord);
      actor.position = cloneCoord(action.to);
      actor.consecutiveLeCount = 0;
      pushStaffPrivateLog(
        state,
        actor.id,
        'action',
        `执行「走 2 步」从 ${formatCoord(origin)} 到达 ${formatCoord(action.to)}（落点不公开）。`,
      );
      pushStaffLog(
        state,
        'action',
        `${actor.name} 执行了普通操作「走 2 步」，出发位置为 ${formatCoord(origin)}。`,
        [{ type: 'staff_walkTwo', actorId: actor.id, origin, destinations }],
      );
      concludeStaffAction(state);
      break;
    }

    case 'normalAttack': {
      const target = cloneCoord(action.target);
      actor.consecutiveLeCount = 0;
      const actorPos = actor.position!;
      const targetWasOwnCell = coordsEqual(actorPos, target);
      const occupants = state.players.filter(
        (player) =>
          player.alive && player.id !== actor.id && inStaffBoard(player.position) && coordsEqual(player.position, target),
      );
      const killed: StaffPlayer[] = [];
      for (const occupant of occupants) {
        occupant.hp = 0;
        occupant.alive = false;
        killed.push(occupant);
      }
      const selfKilled = targetWasOwnCell && occupants.length === 0;
      if (selfKilled) {
        actor.hp = 0;
        actor.alive = false;
      }
      let outcomeText: string;
      let events: StaffPublicEvent[];
      if (occupants.length > 0) {
        outcomeText = `命中：${occupants.map((p) => p.name).join('、')} 死亡。`;
        events = [
          {
            type: 'staff_hit',
            actorId: actor.id,
            target,
            hitIds: occupants.map((p) => p.id),
            via: 'normalAttack',
          },
        ];
      } else if (selfKilled) {
        outcomeText = `未命中其他玩家；${actor.name} 死亡。`;
        events = [
          {
            type: 'staff_cell_empty',
            actorId: actor.id,
            target,
            actorAtTarget: true,
            via: 'normalAttack',
          },
        ];
      } else {
        outcomeText = '未命中任何玩家。';
        events = [
          {
            type: 'staff_cell_empty',
            actorId: actor.id,
            target,
            actorAtTarget: false,
            via: 'normalAttack',
          },
        ];
      }
      pushStaffLog(
        state,
        occupants.length > 0 || selfKilled ? 'death' : 'action',
        `${actor.name} 攻击 ${formatCoord(target)}：${outcomeText}`,
        events,
      );
      pushStaffPrivateLog(
        state,
        actor.id,
        'action',
        `普通攻击 ${formatCoord(target)}，结果：${outcomeText}`,
      );
      addStaffAttackMarks(state, [target]);
      const deaths = killed.map((player) => ({ player, coord: target }));
      if (selfKilled) deaths.push({ player: actor, coord: target });
      addStaffDeathMarks(state, deaths);
      concludeStaffAction(state);
      break;
    }

    case 'curse': {
      const target = cloneCoord(action.target);
      actor.consecutiveLeCount = 0;
      const actorPos = actor.position!;
      const targetWasOwnCell = coordsEqual(actorPos, target);
      const occupants = state.players.filter(
        (player) =>
          player.alive && player.id !== actor.id && inStaffBoard(player.position) && coordsEqual(player.position, target),
      );
      // 诅咒伤害 = 1 / 初始人数（2 人 0.5、3 人 1/3、4 人 0.25）；按整数「剩余可承受次数」结算。
      const damageLabel = formatStaffCurseDamage(state.turnOrder.length);
      const affected: StaffPlayer[] = [];
      const died: StaffPlayer[] = [];
      for (const occupant of occupants) {
        const nextHp = staffHpAfterCurse(state, occupant.hp);
        if (nextHp > 0) {
          occupant.hp = nextHp;
          affected.push(occupant);
        } else {
          occupant.hp = 0;
          occupant.alive = false;
          affected.push(occupant);
          died.push(occupant);
        }
      }
      let selfAffected = false;
      let selfBlocked = false;
      let selfDied = false;
      if (occupants.length === 0 && targetWasOwnCell) {
        const nextHp = staffHpAfterCurse(state, actor.hp);
        if (nextHp > 0) {
          actor.hp = nextHp;
          selfAffected = true;
        } else {
          actor.hp = 0;
          actor.alive = false;
          selfAffected = true;
          selfDied = true;
        }
      }
      const outcome = describeStaffCurseOutcome(
        actor,
        target,
        {
          affected: affected.map((p) => p.name),
          died: died.map((p) => p.name),
        },
        selfAffected,
        selfBlocked,
        selfDied,
        damageLabel,
      );
      const events: StaffPublicEvent[] =
        occupants.length > 0
          ? [
              {
                type: 'staff_hit',
                actorId: actor.id,
                target,
                hitIds: affected.map((p) => p.id),
                via: 'curse',
              },
            ]
          : [
              {
                type: 'staff_cell_empty',
                actorId: actor.id,
                target,
                actorAtTarget: targetWasOwnCell,
                via: 'curse',
              },
            ];
      pushStaffLog(
        state,
        outcome.kind,
        `${actor.name} 使用「诅咒」诅咒 ${formatCoord(target)}：${outcome.text}`,
        events,
      );
      pushStaffPrivateLog(
        state,
        actor.id,
        'skill',
        `使用「诅咒」诅咒 ${formatCoord(target)}，结果：${outcome.text}`,
      );
      addStaffAttackMarks(state, [target], 'curse');
      const deaths = died.map((player) => ({ player, coord: target }));
      if (selfDied) deaths.push({ player: actor, coord: target });
      addStaffDeathMarks(state, deaths);
      concludeStaffAction(state);
      break;
    }

    case 'craftStaff': {
      const target = cloneCoord(action.target);
      const key = coordKey(target);
      const before = staffCellHeight(state, target);
      const wasEmpty = before === 0;
      (state.staff[key] ??= []).push(actor.id);
      actor.consecutiveLeCount = 0;

      const affected = wasEmpty
        ? getStaffOrderedPlayers(state).filter(
            (player) =>
              player.alive &&
              player.id !== actor.id &&
              inStaffBoard(player.position) &&
              coordsEqual(player.position, target),
          )
        : [];

      pushStaffPrivateLog(
        state,
        actor.id,
        'skill',
        `在 ${formatCoord(target)} 制杖（高度 ${before} → ${before + 1}）。`,
      );
      pushStaffLog(state, 'skill', `${actor.name} 在 ${formatCoord(target)} 制杖（高度 ${before} → ${before + 1}）。`, [
        {
          type: 'staff_craft',
          actorId: actor.id,
          target,
          exposedIds: affected.map((player) => player.id),
          wasEmpty,
        },
      ]);

      const queue: StaffPendingForcedLe[] = [];
      const zeroDeathList: Array<{ player: StaffPlayer; coord: Coord }> = [];
      for (const exposed of affected) {
        pushStaffLog(
          state,
          'info',
          `${exposed.name} 站在 ${formatCoord(target)} 的空地，坐标公开，并立刻暗中执行一次「了」。`,
          [{ type: 'staff_reveal', playerId: exposed.id, coord: target }],
        );
        const legal = getStaffForcedLeDestinations(state, exposed.id);
        if (legal.length === 0) {
          exposed.hp = 0;
          exposed.alive = false;
          exposed.position = cloneCoord(target);
          zeroDeathList.push({ player: exposed, coord: target });
          pushStaffLog(
            state,
            'death',
            `${exposed.name} 因制杖强制「了」没有任何合法落点，当场死亡（位置 ${formatCoord(target)}）。`,
            [{ type: 'staff_forced_le', playerId: exposed.id, destinations: [], died: true }],
          );
        } else {
          queue.push({ playerId: exposed.id, coord: target });
        }
      }
      addStaffDeathMarks(state, zeroDeathList);

      if (queue.length > 0) {
        state.pendingForcedLe = queue;
        state.resolvingCraft = true;
        state.craftActorId = actor.id;
        pruneStaffMarks(state);
        const label = actionLabel(action);
        pushStaffReplayStep(state, 'action', actorBefore, label, logsSince(state, logStartId, label));
        return ok(state);
      }
      concludeStaffAction(state);
      break;
    }

    case 'dismantleStaff': {
      const target = cloneCoord(action.target);
      const key = coordKey(target);
      const before = staffCellHeight(state, target);
      actor.consecutiveLeCount = 0;
      delete state.staff[key];
      const victims = state.players.filter(
        (player) =>
          player.alive && inStaffBoard(player.position) && coordsEqual(player.position, target),
      );
      for (const victim of victims) {
        victim.hp = 0;
        victim.alive = false;
        victim.position = cloneCoord(target);
      }
      const victimNames = victims.map((p) => p.name).join('、');
      const text =
        victims.length > 0
          ? `${actor.name} 在 ${formatCoord(target)} 拆杖（清除 ${before} 根杖），站在该格的 ${victimNames} 死亡。`
          : `${actor.name} 在 ${formatCoord(target)} 拆杖（清除 ${before} 根杖），该格没有玩家。`;
      pushStaffLog(
        state,
        victims.length > 0 ? 'death' : 'skill',
        text,
        [
          {
            type: 'staff_dismantle',
            actorId: actor.id,
            target,
            killedIds: victims.map((p) => p.id),
          },
        ],
      );
      pushStaffPrivateLog(state, actor.id, 'skill', text);
      addStaffAttackMarks(state, [target]);
      addStaffDeathMarks(
        state,
        victims.map((player) => ({ player, coord: target })),
      );
      concludeStaffAction(state);
      break;
    }

    default:
      return fail('未知的行动类型。');
  }

  pruneStaffMarks(state);
  const label = actionLabel(action);
  pushStaffReplayStep(state, 'action', actorBefore, label, logsSince(state, logStartId, label));
  return ok(state);
}

/**
 * 结算一次由制杖触发的强制「了」：由被公开坐标的玩家本人（或 AI）从合法落点中选择一格。
 * - 落点不公开，不写入公开日志；
 * - 不计入连续「了」，不占用回合；
 * - 队列全部结算完毕后，才结束制杖者的回合（或进入「确认结束回合」/ 调试连续行动）。
 */
export function resolveStaffForcedLe(
  state: StaffState,
  playerId: string,
  to: Coord,
): StaffEngineResult {
  if (state.phase === 'gameOver') return fail('对局已经结束。');
  if (state.pendingForcedLe.length === 0) return fail('当前没有等待结算的强制「了」。');
  const pending = state.pendingForcedLe[0];
  if (pending.playerId !== playerId) {
    const next = getStaffPlayerSafe(state, pending.playerId);
    return fail(`请先由 ${next?.name ?? '当前被影响玩家'} 选择强制「了」的落点。`);
  }
  const player = getStaffPlayer(state, playerId);
  if (!player.alive) return fail(`${player.name} 已死亡，无法执行强制「了」。`);
  const legal = getStaffForcedLeDestinations(state, player.id);
  if (!legal.some((coord) => coordsEqual(coord, to))) {
    return fail('该格不是合法的强制「了」落点。');
  }

  const logStartId = state.nextLogId;
  player.position = cloneCoord(to);
  state.pendingForcedLe.shift();

  pushStaffPrivateLog(
    state,
    player.id,
    'action',
    `因制杖触发强制「了」，到达 ${formatCoord(to)}（位置不公开）。`,
  );
  pushStaffLog(
    state,
    'action',
    `${player.name} 因制杖触发的强制「了」已完成（位置不公开）。`,
    [
      {
        type: 'staff_forced_le',
        playerId: player.id,
        destinations: legal.map(cloneCoord),
        died: false,
      },
    ],
  );

  const label = `强制「了」→ ${formatCoord(to)}`;
  const detail = `${player.name} 因制杖触发强制「了」，实际落点 ${formatCoord(to)}（对局中不公开）；不计入连续「了」，也不占用回合。`;
  const step = pushStaffReplayStep(state, 'forcedLe', player, label, detail);

  if (state.pendingForcedLe.length === 0) {
    state.resolvingCraft = false;
    state.craftActorId = null;
    concludeStaffAction(state);
    pruneStaffMarks(state);
    step.snapshot = captureStaffSnapshot(state);
    step.detail = detail;
    void logStartId;
  } else {
    pruneStaffMarks(state);
  }
  return ok(state);
}

// ---------------------------------------------------------------------------
// 手动确认 / 调试模式结束回合
// ---------------------------------------------------------------------------

/** 非调试模式：人类玩家点击「确认结束回合」后补上回合收尾并切换玩家。 */
export function confirmStaffTurn(state: StaffState): StaffEngineResult {
  if (state.debugMode) return fail('调试模式下请使用调试模式的手动结束回合。');
  if (!state.pendingTurnEnd) return fail('当前没有等待确认结束的回合。');
  if (state.phase !== 'normal') return fail('当前阶段不能确认结束回合。');
  if (state.pendingForcedLe.length > 0) return fail('请先完成强制「了」的结算。');
  state.pendingTurnEnd = false;
  finishStaffOwnTurn(state);
  pruneStaffMarks(state);
  return ok(state);
}

/** 调试模式：人类玩家手动结束当前回合（可连续行动任意多次后再结束）。 */
export function endStaffDebugTurn(state: StaffState): StaffEngineResult {
  if (!state.debugMode) return fail('仅在调试模式下可以手动结束回合。');
  if (state.phase === 'gameOver') return fail('对局已经结束，不能继续结束回合。');
  if (state.phase !== 'normal') return fail('当前阶段不能结束回合。');
  if (state.pendingForcedLe.length > 0) return fail('请先完成强制「了」的结算。');
  const actor = getStaffCurrentPlayer(state);
  if (!actor.alive) return fail('当前玩家已死亡，无法结束回合。');
  if (actor.isAi) return fail('AI 玩家不能手动结束回合。');
  state.pendingTurnEnd = false;
  finishStaffOwnTurn(state);
  pruneStaffMarks(state);
  return ok(state);
}
