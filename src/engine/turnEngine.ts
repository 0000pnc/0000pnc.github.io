/**
 * turnEngine.ts — 机器裁判与主回合引擎（完整技能版）。
 *
 * 对外核心 API：
 * - createGame(config, rng?)          创建对局（随机选位/行动顺序）
 * - validateGameConfig(config)        校验入座配置
 * - pickStartPosition(state, id, c)   按顺序秘密选择初始位置（6×6 主棋盘或 2×2 死斗站位）
 * - applyAction(state, action, rng?)  校验并执行一个行动，返回 EngineResult
 * - evaluateGameOver(state)           结算胜负/平局
 *
 * 内容：
 * - 主棋盘阶段：普通操作 1~5、全部 11 个主动技能、3 个被动/触发技能；
 * - 领域触发的死斗阶段：死斗选位（2×2、秘密、可重叠）、死斗回合、技能禁用、
 *   死亡永久、存活者回到进入死斗前的原位置；
 * - 眩晕：双人模式专属，额外行动回合与跳过回合；
 * - 回马枪、足力健、补刀、隐秘等被动/触发在死斗中全部失效。
 */

import {
  AiDifficulty,
  BOARD_SIZE,
  Coord,
  Direction,
  DIRECTIONS,
  GameAction,
  MAX_BOARD_SIZE,
  MIN_BOARD_SIZE,
  SEARCH_AREA_LIMIT,
  SHOUT_NORMAL_ATTACKS_REQUIRED,
  GameState,
  LogEntry,
  LogKind,
  PlayerController,
  PlayerState,
  PublicEvent,
  ReplaySnapshot,
  ReplayStepKind,
  SkillId,
  BoardMark,
  BoardMarkScope,
  activePosition,
  allCoords,
  boardSizeFor,
  addPrivateLog,
  coordKey,
  addPublicLog,
  chebyshev,
  formatCoord,
  getAlivePlayers,
  getCurrentPicker,
  getCurrentPlayer,
  getDuelOrderedPlayers,
  getMainActor,
  getPlayer,
  getTurnOrderedPlayers,
  isInsideBoard,
  isValidBoardSize,
  quadrantOf,
  requirePlayer,
  setActivePosition,
} from './state';
import { validateLe, validateSprint, validateWalkTwo } from './moveRules';
import {
  SHRINK_INITIAL_ROUNDS,
  SHRINK_ROUND_STEP,
  generateShrinkBatches,
  isShrinkRemoved,
  shrinkRemovedKeySet,
} from './shrink';
import {
  applyHalfDamage,
  attackOutcomeLogKind,
  checkFinisherEligibility,
  describeAreaAttackOutcome,
  describeAttackOutcome,
  describeCurseOutcome,
  getCrushTargets,
  getHeavyStrikeTargets,
  getSpikeTargets,
  resolveAreaAttack,
  resolveCellAttack,
  resolveCurse,
  validateBowTarget,
  validateCurseTarget,
  validateGoldenBladeTarget,
  validateNormalAttackTarget,
} from './attackRules';
import {
  describeInspectLine,
  describeQuadrantReveal,
  describeRevealedPositions,
  getPlayersInLine,
  lineLabel,
  resolveSupportTarget,
  validateLineIndex,
} from './infoRules';
import {
  addPlayerSkillUses,
  consumeSkillUse,
  deductPlayerSkillUse,
  formatSkillUses,
  getPlayerSkillUses,
  initialSkillUses,
  isPassiveSkill,
  isSkillId,
  playerHasSkill,
  requiredVictoryPointsFor,
  skillName,
  validateActiveSkill,
  validateLearnedSkill,
} from './skillRules';

export type Rng = () => number;

export type PlayerConfig = {
  name: string;
  skillId: SkillId;
  /** 控制方式：人类热座玩家或本地 AI（默认 human）。 */
  controller?: PlayerController;
  /** AI 难度（默认 normal；只影响 AI 决策，不影响规则）。 */
  aiDifficulty?: AiDifficulty;
};

export type GameConfig = {
  players: PlayerConfig[];
  /** 主棋盘尺寸 N×N（4~10，默认 6）。死斗地图固定 2×2。 */
  boardSize?: number;
  /** 调试模式（默认关闭）：公开裁判面板；人类玩家可连续行动，直到手动结束回合。 */
  debugMode?: boolean;
  /**
   * 非调试模式下人类玩家行动后是否等待手动「确认结束回合」（默认 false）。
   * 界面创建对局时始终传 true；纯引擎测试默认自动推进回合。
   */
  confirmEndTurn?: boolean;
};

export type EngineResult =
  | { ok: true; state: GameState }
  | { ok: false; error: string };

function ok(state: GameState): EngineResult {
  return { ok: true, state };
}

function fail(error: string): EngineResult {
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

// ---------------------------------------------------------------------------
// 开局
// ---------------------------------------------------------------------------

export function validateGameConfig(config: GameConfig): string | null {
  if (!config || !Array.isArray(config.players)) return '对局配置无效。';
  if (config.players.length < 2 || config.players.length > 6) {
    return '玩家人数必须为 2~6 人。';
  }
  if (config.boardSize !== undefined) {
    if (!isValidBoardSize(config.boardSize)) {
      return `棋盘大小必须为 ${MIN_BOARD_SIZE}~${MAX_BOARD_SIZE} 之间的偶数（${MIN_BOARD_SIZE}/${MIN_BOARD_SIZE + 2}/${MIN_BOARD_SIZE + 4}/${MAX_BOARD_SIZE}）。`;
    }
  }
  const seenNames = new Set<string>();
  for (let i = 0; i < config.players.length; i += 1) {
    const player = config.players[i];
    const name = (player.name ?? '').trim();
    if (!name) {
      return `玩家 ${i + 1} 需要一个名字。`;
    }
    if (name.length > 12) {
      return `玩家 ${i + 1} 的名字不能超过 12 个字符。`;
    }
    if (seenNames.has(name)) {
      return `玩家名字不能重复：${name}。`;
    }
    seenNames.add(name);
    if (!isSkillId(player.skillId)) {
      return `玩家 ${i + 1} 选择了不支持的技能。`;
    }
    if (player.skillId === 'stun' && config.players.length !== 2) {
      return `「眩晕」仅在双人模式可用，请更换玩家 ${i + 1}（${name}）的技能。`;
    }
    if (
      player.controller !== undefined &&
      player.controller !== 'human' &&
      player.controller !== 'ai'
    ) {
      return `玩家 ${i + 1} 的控制方式无效。`;
    }
    if (
      player.aiDifficulty !== undefined &&
      player.aiDifficulty !== 'easy' &&
      player.aiDifficulty !== 'normal' &&
      player.aiDifficulty !== 'hard'
    ) {
      return `玩家 ${i + 1} 的 AI 难度无效。`;
    }
  }
  return null;
}

/**
 * 创建一局游戏。入座顺序即玩家编号 p1..pN 与配色顺序；
 * 选位顺序/行动顺序由 rng 洗牌决定。测试可注入确定性 rng。
 */
export function createGame(config: GameConfig, rng: Rng = Math.random): GameState {
  const configError = validateGameConfig(config);
  if (configError) throw new Error(configError);

  const boardSize = config.boardSize ?? BOARD_SIZE;
  const players: PlayerState[] = config.players.map((player, index) => ({
    id: `p${index + 1}`,
    name: player.name.trim(),
    isAi: player.controller === 'ai',
    aiDifficulty: player.controller === 'ai' ? (player.aiDifficulty ?? 'normal') : 'normal',
    boardSize,
    position: null,
    hp: 1,
    alive: true,
    skillId: player.skillId,
    skillUsesLeft: initialSkillUses(player.skillId),
    skills: [{ skillId: player.skillId, usesLeft: initialSkillUses(player.skillId) }],
    publicSkills: [player.skillId],
    secretLearnCount: 0,
    turnsTaken: 0,
    consecutiveLeCount: 0,
    shoutStreak: 0,
    victoryPoints: 0,
    normalAttacksPerformed: 0,
    passiveLearned: isPassiveSkill(player.skillId),
    searchUsesLeft: SEARCH_AREA_LIMIT,
    invincibleTurns: 0,
    footStrengthUsedLastTurn: false,
    extraTurns: 0,
    stunSkipTurns: 0,
    inDuel: false,
  }));

  const turnOrder = shuffle(
    players.map((player) => player.id),
    rng,
  );

  const privateLogs: Record<string, LogEntry[]> = {};
  for (const player of players) privateLogs[player.id] = [];

  const state: GameState = {
    boardSize,
    debugMode: config.debugMode === true,
    debugFootStrengthTriggered: false,
    confirmEndTurn: config.confirmEndTurn === true,
    pendingTurnEnd: false,
    pendingTurnEndFootStrength: false,
    players,
    turnOrder,
    currentPlayerIndex: 0,
    phase: 'picking',
    turnNumber: 0,
    pickIndex: 0,
    pendingFinisher: null,
    pendingKillReward: null,
    duel: null,
    winnerIds: [],
    result: null,
    winReason: null,
    publicLog: [],
    privateLogs,
    nextLogId: 1,
    replay: [],
    boardMarks: [],
    shrinkBatches: generateShrinkBatches(boardSize),
    shrinkBatchesApplied: 0,
    removedCells: [],
  };

  const orderNames = turnOrder.map((id) => requirePlayer(state, id).name).join(' → ');
  addPublicLog(state, 'system', `对局开始：随机决定选位顺序与行动顺序为 ${orderNames}。`);
  if (state.shrinkBatches.length > 0) {
    addPublicLog(
      state,
      'system',
      `本局共有 ${state.shrinkBatches.length} 次缩圈（经典模式），最终安全区为中央 2×2；按行动顺序首位存活玩家的第 ${SHRINK_INITIAL_ROUNDS + 1} 个自己的回合开始前第一次缩圈（之后每 ${SHRINK_ROUND_STEP} 轮一批，跳过与额外回合均计入，提前两轮预警）。`,
    );
  }

  return state;
}

// ---------------------------------------------------------------------------
// 对局回放记录（每个选位/行动步骤都保存真实操作描述与执行后的状态快照）
// ---------------------------------------------------------------------------

function captureReplaySnapshot(state: GameState): ReplaySnapshot {
  return {
    phase: state.phase,
    turnNumber: state.turnNumber,
    boardSize: state.boardSize,
    turnOrder: [...state.turnOrder],
    currentPlayerIndex: state.currentPlayerIndex,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      isAi: player.isAi,
      aiDifficulty: player.aiDifficulty,
      skillId: player.skillId,
      skills: player.skills.map((entry) => ({ ...entry })),
      alive: player.alive,
      hp: player.hp,
      position: player.position ? { ...player.position } : null,
      ...(player.duelPosition ? { duelPosition: { ...player.duelPosition } } : {}),
      inDuel: player.inDuel,
      skillUsesLeft: player.skillUsesLeft,
      consecutiveLeCount: player.consecutiveLeCount,
      shoutStreak: player.shoutStreak,
      victoryPoints: player.victoryPoints,
      normalAttacksPerformed: player.normalAttacksPerformed,
      invincibleTurns: player.invincibleTurns,
    })),
    duel: state.duel
      ? {
          participants: [...state.duel.participants],
          order: [...state.duel.order],
          currentIndex: state.duel.currentIndex,
          activatorId: state.duel.activatorId,
          stage: state.duel.stage,
        }
      : null,
    boardMarks: state.boardMarks
      .filter((mark) => state.turnNumber < mark.expiresAtTurn)
      .map((mark) => ({
        ...mark,
        coord: { ...mark.coord },
      })),
    removedCells: state.removedCells.map((coord) => ({ ...coord })),
    nextShrinkCells: nextClassicShrinkCells(state),
  };
}

function pushReplayStep(
  state: GameState,
  kind: ReplayStepKind,
  actor: PlayerState,
  label: string,
  detail: string,
  action?: GameAction,
): void {
  state.replay.push({
    index: state.replay.length,
    kind,
    actorId: actor.id,
    actorName: actor.name,
    label,
    detail,
    ...(action ? { action: structuredClone(action) } : {}),
    snapshot: captureReplaySnapshot(state),
  });
}

const REPLAY_DIRECTION_LABEL: Record<Direction, string> = {
  up: '上',
  right: '右',
  down: '下',
  left: '左',
};

/** 生成回放时间线里的简短动作标签（对局结束后公开，包含真实技能名/目标/落点）。 */
function describeReplayAction(state: GameState, action: GameAction): string {
  const nameOf = (id: string) => getPlayer(state, id)?.name ?? id;
  switch (action.type) {
    case 'le':
      return action.footStrengthTwo
        ? `足力健「了」→ ${formatCoord(action.to)}`
        : `了 → ${formatCoord(action.to)}`;
    case 'walkTwo':
      return `走 2 步 → ${formatCoord(action.to)}`;
    case 'shout':
      return '呐喊（公开位置）';
    case 'learnSkill':
      return '击杀奖励 · 秘密学习新技能';
    case 'skipLearnSkill':
      return '击杀奖励 · 放弃学习新技能';
    case 'searchArea':
      return `搜区 → ${nameOf(action.targetId)}`;
    case 'inspectLine':
      return `查行列 → ${nameOf(action.targetId)} · 问${action.lineType === 'row' ? '所在行' : '所在列'}`;
    case 'normalAttack':
      return `普通攻击 → ${formatCoord(action.target)}`;
    case 'flashlight':
      return `手电 → ${lineLabel(action.lineType, action.index)}`;
    case 'heavyStrike':
      return '重击';
    case 'goldenBlade':
      return `使用金刀攻击 ${formatCoord(action.target)}`;
    case 'bow':
      return `弓箭 → ${formatCoord(action.target)}`;
    case 'curse':
      return `诅咒 → ${formatCoord(action.target)}`;
    case 'sprint':
      return `疾跑 → ${formatCoord(action.to)}`;
    case 'stun':
      return '眩晕';
    case 'spikes':
      return '尖刺';
    case 'crush':
      return `大压 → ${REPLAY_DIRECTION_LABEL[action.direction]}`;
    case 'invincible':
      return '无敌';
    case 'domain':
      return '领域';
    case 'finisherAttack':
      return `补刀 → ${formatCoord(action.target)}`;
    case 'declineFinisher':
      return '放弃补刀';
  }
  return '行动';
}

/**
 * 秘密选择初始位置。
 * - 主棋盘选位阶段（phase==='picking'）：在 6×6 内选择；可重叠；不写入公开日志地点。
 * - 死斗选位阶段（phase==='duel' && duel.stage==='picking'）：在 2×2 内按死斗行动顺序选择；可重叠。
 */
export function pickStartPosition(state: GameState, playerId: string, coord: Coord): EngineResult {
  // ---- 死斗 2×2 秘密站位 ----
  if (state.phase === 'duel' && state.duel?.stage === 'picking') {
    const duel = state.duel;
    const picker = getCurrentPicker(state);
    if (!picker) return fail('当前没有等待死斗选位的玩家。');
    if (picker.id !== playerId) {
      const player = getPlayer(state, playerId);
      return fail(player ? `还没轮到 ${player.name} 选择死斗站位。` : '玩家不存在，无法选位。');
    }
    if (!isInsideBoard(coord, duel.mapSize)) {
      return fail('死斗站位必须在 2×2 地图内（1a、1b、2a、2b）。');
    }

    picker.duelPosition = { ...coord };
    addPrivateLog(state, picker.id, 'duel', `死斗秘密站位：${formatCoord(coord)}。`);
    addPublicLog(state, 'duel', `${picker.name} 已秘密选好死斗站位。`);

    duel.pickIndex += 1;
    if (duel.pickIndex >= duel.order.length) {
      duel.stage = 'active';
      duel.currentIndex = 0;
      const first = requirePlayer(state, duel.order[0]);
      addPublicLog(
        state,
        'duel',
        `所有死斗参与者已秘密选好站位，死斗正式开始！先手：${first.name}。`,
      );
    }
    pushReplayStep(
      state,
      'duelPick',
      picker,
      `死斗选位 → ${formatCoord(coord)}`,
      `${picker.name} 秘密选择死斗站位：${formatCoord(coord)}。`,
    );
    return ok(state);
  }

  // ---- 主棋盘 6×6 秘密选位 ----
  if (state.phase !== 'picking') return fail('当前不在选位阶段。');
  const picker = getCurrentPicker(state);
  if (!picker) return fail('当前没有等待选位的玩家。');
  if (picker.id !== playerId) {
    const player = getPlayer(state, playerId);
    return fail(player ? `还没轮到 ${player.name} 选位。` : '玩家不存在，无法选位。');
  }
  if (!isInsideBoard(coord, state.boardSize)) return fail('初始位置必须在棋盘内。');

  picker.position = { ...coord };
  addPrivateLog(state, picker.id, 'system', `秘密选择初始位置：${formatCoord(coord)}。`);
  addPublicLog(state, 'system', `${picker.name} 已秘密选好初始位置。`);

  state.pickIndex += 1;
  if (state.pickIndex >= state.turnOrder.length) {
    state.phase = 'normal';
    state.currentPlayerIndex = 0;
    state.turnNumber = 1;
    addPublicLog(state, 'system', '所有玩家已选好初始位置，对局正式开始。');
  }

  pushReplayStep(
    state,
    'pick',
    picker,
    `秘密选位 → ${formatCoord(coord)}`,
    `${picker.name} 秘密选择初始位置：${formatCoord(coord)}。`,
  );
  return ok(state);
}

// ---------------------------------------------------------------------------
// 回合收尾与胜负
// ---------------------------------------------------------------------------

function nextAliveIndex(state: GameState, fromIndex: number): number {
  const total = state.turnOrder.length;
  for (let step = 1; step <= total; step += 1) {
    const index = (fromIndex + step) % total;
    const player = getPlayer(state, state.turnOrder[index]);
    if (player?.alive) return index;
  }
  return fromIndex;
}

/**
 * 一个「自己的回合」结束时的统一计数：
 * - 无敌按自己的回合倒计时，使用当回合也在结束时扣 1；
 * - 记录/清除足力健上一回合触发标记。
 * 被眩晕跳过的回合不会调用本函数，因此不会改变无敌、连续「了」或足力健标记。
 */
function applyEndOfOwnTurnCounters(actor: PlayerState, triggeredFootStrength: boolean): void {
  if (!actor.alive) return;
  actor.turnsTaken += 1;
  if (actor.invincibleTurns > 0) actor.invincibleTurns -= 1;
  actor.footStrengthUsedLastTurn = triggeredFootStrength;
}

/**
 * 主棋盘阶段一个完整回合结束：
 * - 若当前玩家有眩晕带来的额外行动回合（extraTurns>0），消耗 1 个并让同一玩家立即继续行动；
 * - 否则切换到主行动顺序的下一位存活玩家；
 * - 若下一位玩家有眩晕跳过回合（stunSkipTurns>0），连续结算完全部跳过回合（仅双人模式会出现），
 *   再让该玩家正常行动；被跳过的回合只推进回合序号并公开日志，不改变其连续「了」、无敌等计数。
 */
/** 把「自己的回合结束」结构化公开事件附加到本行动最后一条公开日志上（供观察者推导无敌剩余回合数）。 */
function appendOwnTurnEndEvent(state: GameState, actorId: string): void {
  const last = state.publicLog[state.publicLog.length - 1];
  if (!last) return;
  last.events = [...(last.events ?? []), { type: 'own_turn_end', actorId }];
}

function finishOwnTurn(state: GameState, triggeredFootStrength: boolean): void {
  const actor = getMainActor(state);
  applyEndOfOwnTurnCounters(actor, triggeredFootStrength);
  if (actor.alive) appendOwnTurnEndEvent(state, actor.id);
  state.debugFootStrengthTriggered = false;
  state.pendingTurnEnd = false;
  state.pendingTurnEndFootStrength = false;
  state.turnNumber += 1;

  if (actor.alive && actor.extraTurns > 0) {
    actor.extraTurns -= 1;
    maybeApplyClassicShrink(state); // 同一玩家立即获得下一个行动回合；缩圈时点到达时照常缩圈
    return;
  }

  const nextIndex = nextAliveIndex(state, state.currentPlayerIndex);
  state.currentPlayerIndex = nextIndex;
  const next = getPlayer(state, state.turnOrder[nextIndex]);
  if (next && next.alive) {
    while (next.stunSkipTurns > 0) {
      next.stunSkipTurns -= 1;
      next.turnsTaken += 1; // 被跳过的回合同样计入该玩家的回合数（与缩圈轮次一致）
      addPublicLog(
        state,
        'stun',
        `${next.name} 的回合被跳过（眩晕，剩余 ${next.stunSkipTurns} 个跳过回合）。`,
      );
      state.turnNumber += 1;
    }
  }
  // 经典模式缩圈（v3.2）：交给下一位玩家时检查缩圈时点（仅在主棋盘阶段）。
  maybeApplyClassicShrink(state);
}

// ---------------------------------------------------------------------------
// 经典模式缩圈（v3.2）：与薛定谔模式相同的批次与节奏，逐层缩到中央 2×2
// ---------------------------------------------------------------------------

/** 按主行动顺序第一位仍存活的玩家（每一轮从他/她的回合开始）。 */
export function getClassicShrinkLeader(state: GameState): PlayerState | null {
  for (const id of state.turnOrder) {
    const player = getPlayer(state, id);
    if (player?.alive) return player;
  }
  return null;
}

/** 当前所处的「轮」号：以首位仍存活玩家的回合数为准（轮到该玩家时为其即将开始的回合数）。 */
export function classicCurrentRoundNumber(state: GameState): number {
  const leader = getClassicShrinkLeader(state);
  if (!leader) return 1;
  const currentId = state.turnOrder[state.currentPlayerIndex];
  return leader.turnsTaken + (currentId === leader.id ? 1 : 0);
}

/** 下一批缩圈对应的轮次阈值（第 9、11、13… 轮）。 */
export function nextClassicShrinkRoundNumber(state: GameState): number | null {
  if (state.shrinkBatchesApplied >= state.shrinkBatches.length) return null;
  return SHRINK_INITIAL_ROUNDS + 1 + SHRINK_ROUND_STEP * state.shrinkBatchesApplied;
}

/** 下一批将缩掉的格子。 */
export function nextClassicShrinkCells(state: GameState): Coord[] {
  return (state.shrinkBatches[state.shrinkBatchesApplied] ?? []).map((coord) => ({ ...coord }));
}

/** 下一次缩圈实际发生在首位存活玩家的第几个自己的回合开始前。 */
export function nextClassicShrinkLeaderTurnNumber(state: GameState): number | null {
  const round = nextClassicShrinkRoundNumber(state);
  const leader = getClassicShrinkLeader(state);
  if (round === null || !leader) return null;
  return Math.max(round, leader.turnsTaken + 1);
}

/** 距下一次缩圈是否已进入「提前两轮预警」窗口。 */
export function shouldWarnClassicShrink(state: GameState): boolean {
  if (state.phase === 'gameOver') return false;
  const round = nextClassicShrinkRoundNumber(state);
  if (round === null) return false;
  return classicCurrentRoundNumber(state) >= round - SHRINK_ROUND_STEP;
}

/** 是否到达缩圈时点：仅在主棋盘阶段、轮到首位存活玩家且其回合数即将达到阈值时触发（死斗期间不缩圈）。 */
export function isClassicShrinkDue(state: GameState): boolean {
  if (state.phase !== 'normal' || state.duel) return false;
  const round = nextClassicShrinkRoundNumber(state);
  const leader = getClassicShrinkLeader(state);
  if (round === null || !leader) return false;
  const currentId = state.turnOrder[state.currentPlayerIndex];
  if (currentId !== leader.id) return false;
  return leader.turnsTaken + 1 >= round;
}

/** 经典模式主棋盘是否已经缩到中央 2×2（所有缩圈批次均已应用、主棋盘阶段）。 */
export function isClassicTwoByTwoBoard(state: GameState): boolean {
  return (
    state.phase === 'normal' &&
    !state.duel &&
    state.shrinkBatchesApplied >= state.shrinkBatches.length
  );
}

/** 经典模式主棋盘某一格是否已经被缩圈移除（死斗 2×2 棋盘不受影响）。 */
export function isClassicShrinkRemoved(state: GameState, coord: Coord): boolean {
  if (state.removedCells.length === 0) return false;
  if (state.phase === 'duel') return false;
  return isShrinkRemoved(state.removedCells, coord);
}

/** 经典模式主棋盘当前仍可活动的格子（未缩掉）。 */
export function classicPlayableCells(state: GameState): Coord[] {
  const removed = shrinkRemovedKeySet(state.removedCells);
  return allCoords(state.boardSize).filter((coord) => !removed.has(coordKey(coord)));
}

/**
 * 应用下一批缩圈：停止在图中的玩家直接淘汰（hp=0）；公开日志与公开事件记录被缩掉的格子与淘汰者。
 * 阵亡公开标记由 applyAction 在行动结束后统一按「行动中阵亡」写入；这里负责记录日志与结算胜负。
 */
function applyNextClassicShrink(state: GameState): void {
  const batchIndex = state.shrinkBatchesApplied;
  const batch = state.shrinkBatches[batchIndex];
  if (!batch || batch.length === 0) return;
  state.shrinkBatchesApplied += 1;
  const batchKeys = new Set(batch.map(coordKey));
  for (const coord of batch) {
    if (!isShrinkRemoved(state.removedCells, coord)) state.removedCells.push({ ...coord });
  }
  const victims: Array<{ player: PlayerState; coord: Coord }> = [];
  for (const player of state.players) {
    if (!player.alive || player.inDuel) continue;
    const pos = player.position;
    if (pos && batchKeys.has(coordKey(pos))) {
      player.alive = false;
      player.hp = 0;
      victims.push({ player, coord: { ...pos } });
      // 被缩圈淘汰的玩家不再保留待结算的补刀/击杀奖励（否则待领取奖励会指向已死亡玩家，
      // 回合顺延给下一位存活者后行动会被「击杀奖励状态异常」拒绝——大规模自对弈发现）。
      if (state.pendingFinisher?.playerId === player.id) state.pendingFinisher = null;
      if (state.pendingKillReward?.playerId === player.id) state.pendingKillReward = null;
      player.extraTurns = 0;
    }
  }
  const cellsText = batch.map(formatCoord).join('、');
  const victimText =
    victims.length > 0
      ? `${victims
          .map((v) => `${v.player.name} 未能进入安全区，被缩圈淘汰（位置 ${formatCoord(v.coord)}）`)
          .join('；')}。`
      : '所有存活玩家均在安全区内。';
  addPublicLog(state, 'system', `缩圈：本批缩掉 ${cellsText}。${victimText}`, {
    type: 'shrink',
    batchIndex,
    removed: batch.map((coord) => ({ ...coord })),
    victims: victims.map((v) => ({ playerId: v.player.id, coord: { ...v.coord } })),
  });
  if (victims.length > 0) evaluateGameOver(state);
}

/** 缩圈淘汰了当前应行动的玩家时，把回合顺延到下一个存活玩家（并结算其眩晕跳过回合）。 */
function ensureAliveCurrentPlayerAfterShrink(state: GameState): void {
  if (state.phase !== 'normal') return;
  const current = getPlayer(state, state.turnOrder[state.currentPlayerIndex]);
  if (current && current.alive) return;
  const nextIndex = nextAliveIndex(state, state.currentPlayerIndex);
  state.currentPlayerIndex = nextIndex;
  const next = getPlayer(state, state.turnOrder[nextIndex]);
  if (next && next.alive) {
    while (next.stunSkipTurns > 0) {
      next.stunSkipTurns -= 1;
      next.turnsTaken += 1;
      addPublicLog(
        state,
        'stun',
        `${next.name} 的回合被跳过（眩晕，剩余 ${next.stunSkipTurns} 个跳过回合）。`,
      );
      state.turnNumber += 1;
    }
  }
  evaluateGameOver(state);
}

function maybeApplyClassicShrink(state: GameState): void {
  let guard = 0;
  while (guard < 8 && isClassicShrinkDue(state)) {
    guard += 1;
    applyNextClassicShrink(state);
    if (state.phase !== 'normal') break;
    ensureAliveCurrentPlayerAfterShrink(state);
    if (state.phase !== 'normal') break;
  }
}

/**
 * 结算胜负：存活者 ≤1 时立即结束；0 人存活判平局。
 * 死斗进行中不调用本函数（死斗结束清理完毕后由主回合收尾调用）。
 * 返回 true 表示对局已结束。
 */
export function evaluateGameOver(state: GameState): boolean {
  if (state.phase === 'gameOver') return true;
  if (state.phase === 'duel') return false;
  const alive = getAlivePlayers(state);

  // 胜利点数优先：连续「呐喊」达到所需点数（普通 3 点、拥有「眩晕」者 4 点）立即直接获胜。
  const pointWinner = alive.find(
    (player) => player.victoryPoints >= requiredVictoryPointsFor(player),
  );
  if (pointWinner) {
    const target = requiredVictoryPointsFor(pointWinner);
    state.phase = 'gameOver';
    state.pendingFinisher = null;
    state.pendingKillReward = null;
    state.result = 'winner';
    state.winReason = 'victoryPoints';
    state.winnerIds = [pointWinner.id];
    if (state.pickIndex < state.turnOrder.length) state.pickIndex = state.turnOrder.length;
    addPublicLog(
      state,
      'system',
      `对局结束：${pointWinner.name} 通过连续「呐喊」获得 ${target} 个胜利点数，直接获胜！`,
    );
    return true;
  }

  if (alive.length > 1) return false;

  state.phase = 'gameOver';
  state.pendingFinisher = null;
  state.pendingKillReward = null;
  if (state.pickIndex < state.turnOrder.length) state.pickIndex = state.turnOrder.length;

  if (alive.length === 1) {
    const winner = alive[0];
    state.result = 'winner';
    state.winReason = 'lastAlive';
    state.winnerIds = [winner.id];
    addPublicLog(state, 'system', `对局结束：${winner.name} 是最后的存活者，获得胜利！`);
  } else {
    state.result = 'draw';
    state.winReason = null;
    state.winnerIds = [];
    addPublicLog(state, 'system', '对局结束：本次结算后无存活者，本局平局。');
  }
  return true;
}

/**
 * 主棋盘阶段行动结算完成后的统一出口：
 * - 先检查胜负，对局结束则不再推进回合；
 * - 调试模式下，人类玩家行动后不自动结束回合（可连续操作，直到手动结束回合）；
 * - 其他情况正常结算回合末计数并切换/继续回合。
 * @param forceFinish 调试模式手动「确认结束回合」时强制结束当前回合。
 */
function concludeAction(
  state: GameState,
  triggeredFootStrength: boolean,
  forceFinish = false,
): void {
  if (evaluateGameOver(state)) return;
  const actor = getMainActor(state);
  if (!forceFinish && state.debugMode && actor.alive && !actor.isAi) {
    if (triggeredFootStrength) state.debugFootStrengthTriggered = true;
    return;
  }
  // 非调试模式：人类玩家行动与动画结束后等待手动确认；存在击杀奖励待领取时不暂停
  // （先让玩家领取奖励并完成额外行动，额外行动结束后再进入确认）。
  if (
    !forceFinish &&
    !state.debugMode &&
    state.confirmEndTurn &&
    actor.alive &&
    !actor.isAi &&
    !state.pendingKillReward
  ) {
    state.pendingTurnEnd = true;
    state.pendingTurnEndFootStrength = triggeredFootStrength;
    return;
  }
  finishOwnTurn(state, triggeredFootStrength);
}

function resetLeStreak(actor: PlayerState): void {
  actor.consecutiveLeCount = 0;
}

/**
 * 公开日志明确写出技能名的主动技能：使用后该技能进入公开已知技能集合。
 * 若它原本是秘密学习、尚未公开的技能，则同时消耗一次“未公开的秘密学习”计数。
 */
function publiclyRevealSkill(actor: PlayerState, skillId: SkillId): void {
  if (actor.publicSkills.includes(skillId)) return;
  actor.publicSkills.push(skillId);
  if (actor.secretLearnCount > 0) actor.secretLearnCount -= 1;
}

/**
 * 击杀奖励（v2.0）：
 * - 击杀至少一名其他玩家后，击杀者立刻获得一次「秘密学习一个技能」的机会，并再行动一次；
 * - 同一次行动击杀多名玩家只发放一次奖励；
 * - 通过 extraTurns + 1 实现额外行动：击杀行动结算后不切换玩家，先领取技能再继续行动；
 * - 若本次行动直接结束对局（无其他存活者或已达胜利点数），evaluateGameOver 会清空待领取奖励。
 */
function awardKillReward(state: GameState, actor: PlayerState, killedIds: string[]): void {
  if (!actor.alive) return;
  if (!killedIds.some((id) => id !== actor.id)) return;
  if (state.pendingKillReward) return;
  state.pendingKillReward = { playerId: actor.id };
  actor.extraTurns += 1;
}

/**
 * 校验并领取击杀奖励（v2.0 修订）：
 * - 不是替换技能，而是“新增一个技能/给已有技能叠加次数”：
 *   例如金刀还剩 5 次时学习弓箭 → 仍保留 5 次金刀并新增 1 次弓箭；
 *   再学习金刀 → 金刀 5 + 6 = 11 次；
 * - 学习本身是秘密的：不加入 publicSkills（除非该技能本来就公开已知），对手不知道具体学了什么；
 * - 被动技能不能重复学习；「眩晕」仅双人模式可学。
 */
function handleLearnSkill(state: GameState, actor: PlayerState, skillId: SkillId): EngineResult {
  if (!state.pendingKillReward || state.pendingKillReward.playerId !== actor.id) {
    return fail('当前没有待领取的击杀奖励。');
  }
  if (!actor.alive) return fail('已死亡的玩家不能学习技能。');
  const error = validateLearnedSkill(state, actor, skillId);
  if (error) return fail(error);

  const beforeUses = getPlayerSkillUses(actor, skillId);
  const added = initialSkillUses(skillId);
  addPlayerSkillUses(actor, skillId, added);
  const totalUses = getPlayerSkillUses(actor, skillId);
  actor.secretLearnCount += 1;
  if (isPassiveSkill(skillId)) actor.passiveLearned = true;
  state.pendingKillReward = null;

  addPublicLog(
    state,
    'skill',
    `${actor.name} 领取击杀奖励：秘密学习了新技能（具体技能不对外公开），并将继续行动。`,
    { type: 'skill_learned', playerId: actor.id },
  );
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：击杀奖励秘密学习「${skillName(skillId)}」，${
      beforeUses === undefined
        ? `新增技能，次数 ${formatSkillUses(added)}`
        : `叠加次数（${formatSkillUses(beforeUses ?? null)} + ${formatSkillUses(added)}）`
    }，当前该技能剩余 ${formatSkillUses(totalUses ?? null)}；原有技能全部保留，并将继续行动一次。`,
  );
  return ok(state);
}

/** 放弃学习击杀奖励技能，保留当前技能并继续行动一次。 */
function handleSkipLearnSkill(state: GameState, actor: PlayerState): EngineResult {
  if (!state.pendingKillReward || state.pendingKillReward.playerId !== actor.id) {
    return fail('当前没有待领取的击杀奖励。');
  }
  state.pendingKillReward = null;
  addPublicLog(state, 'action', `${actor.name} 放弃学习击杀奖励技能，并将继续行动一次。`);
  addPrivateLog(state, actor.id, 'action', '裁判记录：放弃学习击杀奖励技能，保留当前技能并继续行动一次。');
  return ok(state);
}

function areaLogKind(killedIds: string[], blockedIds: string[]): LogKind {
  if (killedIds.length > 0) return 'death';
  if (blockedIds.length > 0) return 'combat';
  return 'skill';
}

function curseLogKind(outcome: ReturnType<typeof resolveCurse>): LogKind {
  if (outcome.diedIds.length > 0 || outcome.selfDied) return 'death';
  if (
    outcome.affectedIds.length > 0 ||
    outcome.blockedIds.length > 0 ||
    outcome.selfAffected ||
    outcome.selfBlocked
  ) {
    return 'combat';
  }
  return 'skill';
}

// ---------------------------------------------------------------------------
// 行动分发
// ---------------------------------------------------------------------------

/**
 * 校验并执行一个行动。非法行动不会修改 state，也不会推进回合。
 * @param rng 仅「领域」随机决定其他参与者死斗顺序时使用；默认 Math.random。
 */
function applyActionInternal(state: GameState, action: GameAction, rng: Rng): EngineResult {
  if (state.phase === 'gameOver') return fail('对局已经结束，不能继续行动。');
  if (state.phase === 'picking' || (state.phase === 'duel' && state.duel?.stage === 'picking')) {
    return fail('选位阶段尚未完成，不能执行行动。');
  }
  if (state.pendingTurnEnd) {
    return fail('本回合行动已结束：请先点击「确认结束回合」，再交给下一位玩家。');
  }

  // 击杀奖励待领取期间（主棋盘与死斗均适用）：只能先秘密学习一个技能或放弃学习。
  if (state.pendingKillReward) {
    const rewarded = getCurrentPlayer(state);
    if (!rewarded.alive) return fail('当前玩家已死亡，无法领取击杀奖励。');
    if (state.pendingKillReward.playerId !== rewarded.id) {
      return fail('击杀奖励状态异常：当前行动玩家与待领取奖励的玩家不一致。');
    }
    if (!activePosition(rewarded)) return fail('当前玩家尚未选择位置。');
    if (action.type === 'learnSkill') return handleLearnSkill(state, rewarded, action.skillId);
    if (action.type === 'skipLearnSkill') return handleSkipLearnSkill(state, rewarded);
    return fail('击杀奖励尚未领取：请先秘密学习一个技能（或放弃学习），然后再行动。');
  }

  if (state.phase === 'duel') return applyDuelAction(state, action);
  if (state.phase !== 'normal') return fail('当前游戏阶段不支持该行动。');

  const actor = getCurrentPlayer(state);
  if (!actor.alive) return fail('当前玩家已死亡，无法行动。');
  if (!activePosition(actor)) return fail('当前玩家尚未选择初始位置。');

  // 补刀待结算期间，只接受追加攻击或放弃补刀。
  if (state.pendingFinisher) {
    if (state.pendingFinisher.playerId !== actor.id) {
      return fail('补刀状态异常：当前行动玩家与待补刀玩家不一致。');
    }
    if (action.type === 'finisherAttack') return handleFinisherAttack(state, actor, action.target);
    if (action.type === 'declineFinisher') return handleDeclineFinisher(state, actor);
    return fail('「补刀」尚未结算：请选择追加攻击目标，或放弃补刀。');
  }

  switch (action.type) {
    case 'le':
      return handleLe(state, actor, action.to, action.footStrengthTwo === true);
    case 'walkTwo':
      return handleWalkTwo(state, actor, action.to);
    case 'shout':
      return handleShout(state, actor);
    case 'searchArea':
      return handleSearchArea(state, actor, action.targetId);
    case 'inspectLine':
      return handleInspectLine(state, actor, action.targetId, action.lineType);
    case 'normalAttack':
      return handleNormalAttack(state, actor, action.target);
    case 'flashlight':
      return handleFlashlight(state, actor, action.lineType, action.index);
    case 'heavyStrike':
      return handleHeavyStrike(state, actor);
    case 'goldenBlade':
      return handleGoldenBlade(state, actor, action.target);
    case 'bow':
      return handleBow(state, actor, action.target);
    case 'curse':
      return handleCurse(state, actor, action.target);
    case 'sprint':
      return handleSprint(state, actor, action.to);
    case 'stun':
      return handleStun(state, actor);
    case 'spikes':
      return handleSpikes(state, actor);
    case 'crush':
      return handleCrush(state, actor, action.direction);
    case 'invincible':
      return handleInvincible(state, actor);
    case 'domain':
      return handleDomain(state, actor, rng);
    case 'finisherAttack':
    case 'declineFinisher':
      return fail('当前没有待结算的「补刀」。');
    case 'learnSkill':
    case 'skipLearnSkill':
      return fail('当前没有待领取的击杀奖励。');
    default:
      return fail('未知的行动类型。');
  }
}

// ---------------------------------------------------------------------------
// 公开棋盘临时标记：攻击格「×」与阵亡玩家位置公开（均只显示一轮）
// ---------------------------------------------------------------------------

function aliveCountForScope(state: GameState, scope: BoardMarkScope): number {
  const totalAlive = state.players.filter((player) => player.alive).length;
  if (scope === 'duel') {
    if (!state.duel) return totalAlive;
    return state.duel.order.filter((id) => getPlayer(state, id)?.alive).length;
  }
  return state.players.filter((player) => player.alive && !player.inDuel).length;
}

/**
 * 记录一次攻击：在目标格上显示「×」，完整显示一轮（当前存活人数 + 1 个回合序号，
 * 包含攻击者自己的下一次行动；单人对 AI 时人类也能在下一回合看到提示）。
 */
function markAttackCells(
  state: GameState,
  actor: PlayerState,
  cells: Coord[],
  kind: 'attack' | 'curse' = 'attack',
): void {
  const scope: BoardMarkScope = actor.inDuel ? 'duel' : 'main';
  const size = actor.inDuel ? 2 : state.boardSize;
  const expiresAtTurn = state.turnNumber + Math.max(1, aliveCountForScope(state, scope)) + 1;
  const seen = new Set<string>();
  for (const coord of cells) {
    if (!isInsideBoard(coord, size)) continue;
    const key = coordKey(coord);
    if (seen.has(key)) continue;
    seen.add(key);
    state.boardMarks.push({
      kind,
      scope,
      coord: { ...coord },
      expiresAtTurn,
    });
  }
}

type AliveSpotSnapshot = { playerId: string; coord: Coord; scope: BoardMarkScope };

function captureAliveSpots(state: GameState): AliveSpotSnapshot[] {
  const spots: AliveSpotSnapshot[] = [];
  for (const player of state.players) {
    if (!player.alive) continue;
    if (player.inDuel) {
      if (player.duelPosition) {
        spots.push({ playerId: player.id, coord: { ...player.duelPosition }, scope: 'duel' });
      }
    } else if (player.position) {
      spots.push({ playerId: player.id, coord: { ...player.position }, scope: 'main' });
    }
  }
  return spots;
}

function pruneBoardMarks(state: GameState): void {
  if (state.boardMarks.length === 0) return;
  state.boardMarks = state.boardMarks.filter((mark) => state.turnNumber < mark.expiresAtTurn);
}

/** 当前仍在显示期内的公开临时标记（供界面与测试读取；标记只显示一轮）。 */
export function getActiveBoardMarks(state: GameState): BoardMark[] {
  return state.boardMarks.filter((mark) => state.turnNumber < mark.expiresAtTurn);
}

/**
 * 校验并执行一个行动；成功后把这一步（含完整真实操作说明与执行后的状态快照）追加到对局回放。
 * 非法行动不会修改 state、不会推进回合，也不会写入回放。
 */
export function applyAction(state: GameState, action: GameAction, rng: Rng = Math.random): EngineResult {
  const duelBefore = state.phase === 'duel';
  let actorBefore: PlayerState | null = null;
  try {
    actorBefore = getCurrentPlayer(state);
  } catch {
    actorBefore = null;
  }
  const turnAtStart = state.turnNumber;
  const aliveBefore = captureAliveSpots(state);
  const logStartId = state.nextLogId;
  const result = applyActionInternal(state, action, rng);
  if (result.ok) {
    // 连续「呐喊」：除呐喊外的任何成功行动都会打断连续计数（学习/放弃奖励也算该回合内的其他操作）。
    if (action.type !== 'shout' && actorBefore && getPlayer(state, actorBefore.id)?.alive) {
      actorBefore.shoutStreak = 0;
    }
    // 本次行动中阵亡的玩家：公开其倒下时的位置（显示一轮）。
    for (const spot of aliveBefore) {
      const player = getPlayer(state, spot.playerId);
      if (!player || player.alive) continue;
      state.boardMarks.push({
        kind: 'death',
        scope: spot.scope,
        coord: { ...spot.coord },
        playerId: spot.playerId,
        expiresAtTurn: turnAtStart + Math.max(1, aliveCountForScope(state, spot.scope)) + 1,
      });
    }
    pruneBoardMarks(state);
  }
  if (result.ok && actorBefore) {
    const label = describeReplayAction(state, action);
    const publicLogs = state.publicLog
      .filter((entry) => entry.id >= logStartId)
      .map((entry) => entry.text);
    const privateLogs = (state.privateLogs[actorBefore.id] ?? [])
      .filter((entry) => entry.id >= logStartId)
      .map((entry) => entry.text.replace(/^裁判记录：/, ''));
    const detailParts = [...publicLogs];
    for (const note of privateLogs) {
      if (
        note.length > 0 &&
        !detailParts.some((part) => part.includes(note) || note.includes(part))
      ) {
        detailParts.push(note);
      }
    }
    pushReplayStep(
      state,
      duelBefore ? 'duelAction' : 'action',
      actorBefore,
      label,
      detailParts.length > 0 ? detailParts.join(' ') : label,
      action,
    );
  }
  return result;
}

/**
 * 调试模式专用：人类玩家手动「确认结束回合」。
 * - 仅调试模式、且当前行动者是存活的人类玩家时可用；
 * - 必须先完成补刀 / 击杀奖励结算；
 * - 手动结束会放弃当前剩余的额外行动回合（调试模式下可连续操作，不再需要眩晕/击杀的额外回合），
 *   然后按正常回合收尾结算回合末计数、无敌倒计时、足力健标记与眩晕跳过回合，交给下一位玩家。
 */
export function endDebugTurn(state: GameState): EngineResult {
  if (!state.debugMode) return fail('仅在调试模式下可以手动结束回合。');
  if (state.phase === 'gameOver') return fail('对局已经结束，不能继续结束回合。');
  const inDuelActive = state.phase === 'duel' && state.duel?.stage === 'active';
  if (state.phase !== 'normal' && !inDuelActive) return fail('当前阶段不能结束回合。');
  if (state.pendingKillReward) return fail('请先领取击杀奖励，再结束回合。');
  if (state.pendingFinisher) return fail('请先完成补刀结算，再结束回合。');

  const actor = getCurrentPlayer(state);
  if (!actor.alive) return fail('当前玩家已死亡，无法结束回合。');
  if (actor.isAi) return fail('AI 玩家不能手动结束回合。');

  // 调试模式下的连续行动已经覆盖了额外回合；手动停止时直接交给下一位。
  actor.extraTurns = 0;

  if (inDuelActive) {
    concludeDuelAction(state, false, true);
  } else {
    const triggeredFootStrength = state.debugFootStrengthTriggered;
    state.debugFootStrengthTriggered = false;
    concludeAction(state, triggeredFootStrength, true);
  }
  return ok(state);
}

/**
 * 非调试模式专用：人类玩家在行动与动画播放完毕后点击「确认结束回合」。
 * 此时行动已经结算，但回合收尾（回合末计数、无敌/足力健倒计时、额外回合消费、切换玩家与眩晕跳过）
 * 尚未执行；确认后补上收尾，规则与原自动推进完全一致。
 */
export function confirmEndTurn(state: GameState): EngineResult {
  if (state.debugMode) return fail('调试模式下请使用调试模式的结束回合。');
  if (!state.pendingTurnEnd) return fail('当前没有等待确认结束的回合。');
  const inDuelActive = state.phase === 'duel' && state.duel?.stage === 'active';
  if (state.phase !== 'normal' && !inDuelActive) return fail('当前阶段不能确认结束回合。');
  if (state.pendingKillReward) return fail('请先领取击杀奖励，再结束回合。');
  if (state.pendingFinisher) return fail('请先完成补刀结算，再结束回合。');

  state.pendingTurnEnd = false;
  if (inDuelActive) {
    state.pendingTurnEndFootStrength = false;
    concludeDuelAction(state, false, true);
  } else {
    const triggeredFootStrength = state.pendingTurnEndFootStrength;
    state.pendingTurnEndFootStrength = false;
    concludeAction(state, triggeredFootStrength, true);
  }
  return ok(state);
}

// ---------------------------------------------------------------------------
// 主棋盘：普通操作 1~5
// ---------------------------------------------------------------------------

/** 经典模式缩圈（v3.2）：已被缩掉的格子不可进入、不可停留，也不可作为攻击/诅咒目标。 */
const SHRINK_REMOVED_MOVE_ERROR = '该格已被缩圈移除，无法进入。';
const SHRINK_REMOVED_TARGET_ERROR = '该格已被缩圈移除，无法作为目标。';

/** 走 2 步的两格路径：出发格与落点格共用两个相邻中间格（直行时只有一个），且落点本身不能已被缩掉。 */
export function hasClassicWalkTwoPath(state: GameState, origin: Coord, to: Coord): boolean {
  if (isClassicShrinkRemoved(state, to)) return false;
  if (state.removedCells.length === 0) return true;
  const originNeighbors = allCoords(state.boardSize).filter(
    (cell) => Math.abs(cell.row - origin.row) + Math.abs(cell.col - origin.col) === 1,
  );
  const isMiddle = (cell: Coord): boolean =>
    (cell.row !== to.row || cell.col !== to.col) &&
    Math.abs(cell.row - to.row) + Math.abs(cell.col - to.col) === 1;
  const middles = originNeighbors.filter(isMiddle);
  return middles.some((cell) => !isClassicShrinkRemoved(state, cell));
}

function handleLe(
  state: GameState,
  actor: PlayerState,
  to: Coord,
  footStrengthTwo: boolean,
): EngineResult {
  if (!isInsideBoard(to, state.boardSize)) return fail('目标格不在棋盘内。');
  if (isClassicShrinkRemoved(state, to)) return fail(SHRINK_REMOVED_MOVE_ERROR);
  const error = validateLe(actor, to, footStrengthTwo, state.boardSize, {
    twoByTwoBoard: isClassicTwoByTwoBoard(state),
  });
  if (error) return fail(error);

  setActivePosition(actor, to);
  actor.consecutiveLeCount += 1;

  if (footStrengthTwo) {
    addPrivateLog(
      state,
      actor.id,
      'action',
      `裁判记录：触发「足力健」，本次「了」走 2 格并到达 ${formatCoord(to)}（位置不公开）。`,
    );
  }
  // 公开日志只记录行动，不公开位置；足力健触发也只属于裁判记录。
  addPublicLog(state, 'action', `${actor.name} 执行了普通操作「了」。`, {
    type: 'move',
    actorId: actor.id,
    kind: 'le',
  });

  concludeAction(state, footStrengthTwo);
  return ok(state);
}

function handleWalkTwo(state: GameState, actor: PlayerState, to: Coord): EngineResult {
  const origin = activePosition(actor);
  if (!origin) return fail('尚未选择初始位置，无法移动。');
  if (to && isClassicShrinkRemoved(state, to)) return fail(SHRINK_REMOVED_MOVE_ERROR);
  if (to && !hasClassicWalkTwoPath(state, origin, to)) return fail(SHRINK_REMOVED_MOVE_ERROR);
  const error = validateWalkTwo(actor, to);
  if (error) return fail(error);

  setActivePosition(actor, to);
  resetLeStreak(actor);

  // 规则：走 2 步只公开行动开始时的所在格（出发位置），落点保持私密。
  addPublicLog(
    state,
    'action',
    `${actor.name} 执行了普通操作「走 2 步」，出发位置为 ${formatCoord(origin)}。`,
    { type: 'move_walkTwo', actorId: actor.id, origin: { ...origin } },
  );

  // 被动「回马枪」：只对普通操作 2 生效，攻击出发点上的其他玩家（不会伤害自己）。
  if (actor.alive && playerHasSkill(actor, 'returnSpear') && !actor.inDuel) {
    const outcome = resolveCellAttack(state, actor, origin, { selfHarm: false });
    const resultText = describeAttackOutcome(state, outcome, actor.name);
    addPrivateLog(
      state,
      actor.id,
      'skill',
      `裁判记录：触发「回马枪」，攻击出发点 ${formatCoord(origin)}，结果：${resultText}`,
    );
    // 公开日志只记录攻击目标（出发点已公开）与结果，不出现技能名；未命中任何玩家时不额外公开。
    if (outcome.hit) {
      addPublicLog(
        state,
        attackOutcomeLogKind(outcome),
        `${actor.name} 攻击 ${formatCoord(origin)}：${resultText}`,
      );
      markAttackCells(state, actor, [origin]);
    }
    awardKillReward(state, actor, outcome.killedIds);
  }

  concludeAction(state, false);
  return ok(state);
}

/**
 * 普通操作「呐喊」（v2.0）：
 * - 公开广播自己的真实坐标（进入公开日志与公开事件，对手立即得知确切位置）；
 * - 连续使用（中间不能穿插任何其他自己的行动）：从第 2 次起每次获得 1 个胜利点数；
 * - 必须进行过至少 SHOUT_NORMAL_ATTACKS_REQUIRED 次普通攻击（补刀不额外计数；v3.2 起为 1 次）；
 * - 连续使用（中间不能穿插其他自己的行动）：从第 2 次起每次获得 1 个胜利点数；
 * - 胜利点数达到所需点数（普通 3 点、拥有「眩晕」者 4 点）立即直接获胜，即使场上仍有多名存活者；
 * - 改变连续「了」计数（不属于「了」），也不公开其他信息；死斗中不可用。
 */
function handleShout(state: GameState, actor: PlayerState): EngineResult {
  if (actor.inDuel) {
    return fail('死斗中只能使用「了」「走 2 步」或普通攻击（不能进行搜区、查行列或呐喊）。');
  }
  const pos = activePosition(actor);
  if (!pos) return fail('尚未选择初始位置，无法呐喊。');
  if (actor.normalAttacksPerformed < SHOUT_NORMAL_ATTACKS_REQUIRED) {
    return fail(
      `必须先进行至少 ${SHOUT_NORMAL_ATTACKS_REQUIRED} 次普通攻击才能「呐喊」（当前 ${actor.normalAttacksPerformed} 次；补刀不额外计数）。`,
    );
  }

  resetLeStreak(actor);
  actor.shoutStreak += 1;
  const before = actor.victoryPoints;
  const target = requiredVictoryPointsFor(actor);
  const gainedPoint = actor.shoutStreak >= 2 ? 1 : 0;
  if (gainedPoint > 0) {
    actor.victoryPoints = Math.min(target, actor.victoryPoints + gainedPoint);
  }

  const pointText = gainedPoint > 0
    ? `连续呐喊 ${actor.shoutStreak} 次，获得 1 个胜利点数（${before} → ${actor.victoryPoints}/${target}）。`
    : `开始连续呐喊（连续第 2 次起每次获得 1 个胜利点数，达到 ${target} 点直接获胜）。`;
  addPublicLog(
    state,
    gainedPoint > 0 ? 'combat' : 'action',
    `${actor.name} 执行了普通操作「呐喊」，公开自己的位置：${formatCoord(pos)}；${pointText}`,
    [
      { type: 'reveal_positions', positions: [{ playerId: actor.id, coord: { ...pos } }] },
      {
        type: 'shout',
        actorId: actor.id,
        coord: { ...pos },
        shoutStreak: actor.shoutStreak,
        victoryPoints: actor.victoryPoints,
      },
    ],
  );
  addPrivateLog(
    state,
    actor.id,
    'action',
    `裁判记录：执行「呐喊」，公开位置 ${formatCoord(pos)}；连续呐喊 ${actor.shoutStreak} 次，胜利点数 ${actor.victoryPoints}/${target}。`,
  );

  concludeAction(state, false);
  return ok(state);
}

function handleSearchArea(state: GameState, actor: PlayerState, targetId: string): EngineResult {
  // 规则更新：每位玩家一局最多进行 5 次搜区；非法目标不消耗次数。
  if (actor.searchUsesLeft <= 0) {
    return fail(`「搜区」每位玩家一局最多使用 ${SEARCH_AREA_LIMIT} 次，本局次数已用完。`);
  }
  const resolved = resolveSupportTarget(state, actor, targetId);
  if (!resolved.ok) return fail(resolved.error);

  actor.searchUsesLeft -= 1;
  resetLeStreak(actor);
  const targetPos = activePosition(resolved.target);
  addPublicLog(
    state,
    'info',
    `${actor.name} 对 ${resolved.target.name} 执行「搜区」：${describeQuadrantReveal(resolved.target)}`,
    targetPos
      ? {
          type: 'reveal_quadrant',
          targetId: resolved.target.id,
          quadrant: quadrantOf(targetPos, resolved.target.inDuel ? 2 : state.boardSize),
        }
      : undefined,
  );

  concludeAction(state, false);
  return ok(state);
}

function handleInspectLine(
  state: GameState,
  actor: PlayerState,
  targetId: string,
  lineType: 'row' | 'col',
): EngineResult {
  if (lineType !== 'row' && lineType !== 'col') return fail('查行列必须指定询问行或列。');
  const resolved = resolveSupportTarget(state, actor, targetId);
  if (!resolved.ok) return fail(resolved.error);

  resetLeStreak(actor);
  // 规则更新：问目标所在行时，必须同时公开自己所在列；问目标所在列时，必须同时公开自己所在行。
  const publicInfo = describeInspectLine(actor, resolved.target, lineType);
  addPublicLog(state, 'info', publicInfo.text, publicInfo.event);

  concludeAction(state, false);
  return ok(state);
}

/**
 * 攻击未命中任何其他存活玩家时，公开日志本身即证明这些格子内没有其他存活玩家；
 * 把它作为结构化公开事件附加到日志上（仅包含公开日志已表达的信息）。
 */
function attackEmptyEvents(actor: PlayerState, cells: Coord[]): PublicEvent[] {
  return cells.length > 0
    ? [{ type: 'attack_empty', actorId: actor.id, cells: cells.map((coord) => ({ ...coord })) }]
    : [];
}

function handleNormalAttack(state: GameState, actor: PlayerState, target: Coord): EngineResult {
  const error = validateNormalAttackTarget(actor, target);
  if (error) return fail(error);
  if (isClassicShrinkRemoved(state, target)) return fail(SHRINK_REMOVED_TARGET_ERROR);

  resetLeStreak(actor);
  // 普通攻击计数（用于「呐喊」前置条件）：每次普通攻击 +1；其后的补刀不额外计数。
  actor.normalAttacksPerformed += 1;
  const outcome = resolveCellAttack(state, actor, target);
  const resultText = describeAttackOutcome(state, outcome, actor.name);
  addPublicLog(
    state,
    attackOutcomeLogKind(outcome),
    `${actor.name} 攻击 ${formatCoord(target)}：${resultText}`,
    [
      { type: 'attack_declared', actorId: actor.id, kind: 'normalAttack', target: { ...target } },
      ...(outcome.hit ? [] : attackEmptyEvents(actor, [target])),
    ],
  );
  markAttackCells(state, actor, [target]);
  awardKillReward(state, actor, outcome.killedIds);

  // 补刀：仅在普通攻击未命中任何其他玩家、攻击者存活且仍有次数时触发。
  // 触发时不消耗次数，也不占用额外回合；由玩家选择追加攻击或放弃。
  const eligibility = checkFinisherEligibility(actor, outcome);
  if (eligibility.eligible) {
    state.pendingFinisher = { playerId: actor.id };
    const finisherUses = getPlayerSkillUses(actor, 'finisher');
    addPrivateLog(
      state,
      actor.id,
      'skill',
      `「补刀」触发：普通攻击未命中任何玩家，可追加一次普通攻击（剩余 ${formatSkillUses(
        finisherUses ?? null,
      )}）。等待玩家选择。`,
    );
    return ok(state);
  }

  concludeAction(state, false);
  return ok(state);
}

// ---------------------------------------------------------------------------
// 主棋盘：触发技能「补刀」
// ---------------------------------------------------------------------------

function handleFinisherAttack(state: GameState, actor: PlayerState, target: Coord): EngineResult {
  if (!state.pendingFinisher || state.pendingFinisher.playerId !== actor.id) {
    return fail('当前没有待结算的「补刀」。');
  }
  if (!actor.alive) return fail('自己已死亡，不能补刀。');
  if (!playerHasSkill(actor, 'finisher')) return fail('未拥有「补刀」，不能追加攻击。');

  const remaining = getPlayerSkillUses(actor, 'finisher');
  if (remaining === undefined || remaining === null || remaining <= 0) {
    return fail('「补刀」次数已用完。');
  }

  const error = validateNormalAttackTarget(actor, target);
  if (error) return fail(error);
  if (isClassicShrinkRemoved(state, target)) return fail(SHRINK_REMOVED_TARGET_ERROR);

  // 补刀只消耗补刀次数，不增加普通攻击计数（普通攻击 + 补刀合计仍只算 1 次普通攻击）。
  const remainingAfter = deductPlayerSkillUse(actor, 'finisher');
  state.pendingFinisher = null;

  const outcome = resolveCellAttack(state, actor, target);
  const resultText = describeAttackOutcome(state, outcome, actor.name);
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `发动「补刀」：追加普通攻击 ${formatCoord(target)}（剩余 ${remainingAfter ?? 0} 次）。`,
  );
  // 公开日志记录追加攻击的目标与结果，但不出现「补刀」技能名。
  addPublicLog(
    state,
    attackOutcomeLogKind(outcome),
    `${actor.name} 再次攻击 ${formatCoord(target)}：${resultText}`,
    [
      { type: 'attack_declared', actorId: actor.id, kind: 'finisherAttack', target: { ...target } },
      ...(outcome.hit ? [] : attackEmptyEvents(actor, [target])),
    ],
  );
  markAttackCells(state, actor, [target]);
  awardKillReward(state, actor, outcome.killedIds);

  // 不检查、也不再进入补刀状态：补刀不可连锁。
  concludeAction(state, false);
  return ok(state);
}

function handleDeclineFinisher(state: GameState, actor: PlayerState): EngineResult {
  if (!state.pendingFinisher || state.pendingFinisher.playerId !== actor.id) {
    return fail('当前没有待结算的「补刀」。');
  }

  state.pendingFinisher = null;
  addPrivateLog(state, actor.id, 'skill', '放弃发动「补刀」。');
  concludeAction(state, false);
  return ok(state);
}

// ---------------------------------------------------------------------------
// 主棋盘：主动技能
// ---------------------------------------------------------------------------

function handleFlashlight(
  state: GameState,
  actor: PlayerState,
  lineType: 'row' | 'col',
  index: number,
): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'flashlight');
  if (skillError) return fail(skillError);
  if (lineType !== 'row' && lineType !== 'col') return fail('手电必须选择一行或一列。');
  const lineError = validateLineIndex(index, state.boardSize);
  if (lineError) return fail(lineError);

  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'flashlight');
  const players = getPlayersInLine(state, lineType, index);
  // 行写作“照射第 2 行”，列写作“照射 c 列”。
  const lineText = `${lineType === 'col' ? ' ' : ''}${lineLabel(lineType, index)}`;
  addPublicLog(
    state,
    'info',
    `${actor.name} 使用「手电」照射${lineText}：${describeRevealedPositions(players, lineType)}`,
    {
      type: 'reveal_positions',
      positions: players
        .map((player) => ({ playerId: player.id, coord: activePosition(player) }))
        .filter((item): item is { playerId: string; coord: Coord } => !!item.coord)
        .map((item) => ({ playerId: item.playerId, coord: { ...item.coord } })),
    },
  );

  // 手电无限制，不扣次数。
  concludeAction(state, false);
  return ok(state);
}

function handleHeavyStrike(state: GameState, actor: PlayerState): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'heavyStrike');
  if (skillError) return fail(skillError);
  const pos = activePosition(actor);
  if (!pos) return fail('尚未选择初始位置，无法使用「重击」。');

  // 已缩掉的格子不可能有玩家：范围只覆盖仍可活动的格子，避免把已缩掉的格子记为被攻击格。
  const targets = getHeavyStrikeTargets(actor).filter((cell) => !isClassicShrinkRemoved(state, cell));
  if (targets.length === 0) return fail('周围没有可攻击的格子（均已被缩圈移除）。');
  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'heavyStrike');
  consumeSkillUse(state, actor, 'heavyStrike');
  const outcome = resolveAreaAttack(state, actor, targets);
  const summary = describeAreaAttackOutcome(state, outcome);

  addPublicLog(
    state,
    areaLogKind(outcome.killedIds, outcome.blockedIds),
    `${actor.name} 使用「重击」，公开自己的位置：${formatCoord(pos)}；结果：${summary}`,
    [
      { type: 'reveal_positions', positions: [{ playerId: actor.id, coord: { ...pos } }] },
      { type: 'attack_declared', actorId: actor.id, kind: 'heavyStrike', cells: targets.map((c) => ({ ...c })) },
      ...(outcome.killedIds.length === 0 && outcome.blockedIds.length === 0
        ? attackEmptyEvents(actor, targets)
        : []),
    ],
  );
  markAttackCells(state, actor, targets);
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：使用「重击」，位置 ${formatCoord(pos)}，覆盖 ${targets
      .map(formatCoord)
      .join('、')}；结果：${summary}`,
  );
  awardKillReward(state, actor, outcome.killedIds);

  concludeAction(state, false);
  return ok(state);
}

function handleGoldenBlade(state: GameState, actor: PlayerState, target: Coord): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'goldenBlade');
  if (skillError) return fail(skillError);
  const targetError = validateGoldenBladeTarget(actor, target);
  if (targetError) return fail(targetError);
  if (isClassicShrinkRemoved(state, target)) return fail(SHRINK_REMOVED_TARGET_ERROR);

  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'goldenBlade');
  consumeSkillUse(state, actor, 'goldenBlade');
  const outcome = resolveCellAttack(state, actor, target);
  const resultText = describeAttackOutcome(state, outcome, actor.name);

  // v3.1：金刀在所有模式中公开显示技能名与攻击目标。
  addPublicLog(
    state,
    attackOutcomeLogKind(outcome),
    `${actor.name} 使用「金刀」攻击 ${formatCoord(target)}：${resultText}`,
    [
      { type: 'attack_declared', actorId: actor.id, kind: 'goldenBlade', target: { ...target } },
      ...(outcome.hit ? [] : attackEmptyEvents(actor, [target])),
    ],
  );
  markAttackCells(state, actor, [target]);
  // 裁判内部记录：技能名、目标、次数、结果均完整保留。
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：使用「金刀」攻击 ${formatCoord(target)}，结果：${resultText}`,
  );
  awardKillReward(state, actor, outcome.killedIds);

  concludeAction(state, false);
  return ok(state);
}

function handleBow(state: GameState, actor: PlayerState, target: Coord): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'bow');
  if (skillError) return fail(skillError);
  const targetError = validateBowTarget(target, boardSizeFor(actor));
  if (targetError) return fail(targetError);
  if (isClassicShrinkRemoved(state, target)) return fail(SHRINK_REMOVED_TARGET_ERROR);

  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'bow');
  consumeSkillUse(state, actor, 'bow');
  const outcome = resolveCellAttack(state, actor, target);
  const resultText = describeAttackOutcome(state, outcome, actor.name);

  addPublicLog(
    state,
    attackOutcomeLogKind(outcome),
    `${actor.name} 使用「弓箭」攻击 ${formatCoord(target)}：${resultText}`,
    [
      { type: 'attack_declared', actorId: actor.id, kind: 'bow', target: { ...target } },
      ...(outcome.hit ? [] : attackEmptyEvents(actor, [target])),
    ],
  );
  markAttackCells(state, actor, [target]);
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：使用「弓箭」攻击 ${formatCoord(target)}，结果：${resultText}`,
  );
  awardKillReward(state, actor, outcome.killedIds);

  concludeAction(state, false);
  return ok(state);
}

function handleCurse(state: GameState, actor: PlayerState, target: Coord): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'curse');
  if (skillError) return fail(skillError);
  const targetError = validateCurseTarget(target, state.boardSize);
  if (targetError) return fail(targetError);
  if (isClassicShrinkRemoved(state, target)) return fail(SHRINK_REMOVED_TARGET_ERROR);

  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'curse');
  consumeSkillUse(state, actor, 'curse');
  const outcome = resolveCurse(state, actor, target);
  const resultText = describeCurseOutcome(state, outcome, actor.name);

  addPublicLog(
    state,
    curseLogKind(outcome),
    `${actor.name} 使用「诅咒」诅咒 ${formatCoord(target)}：${resultText}`,
    [
      { type: 'attack_declared', actorId: actor.id, kind: 'curse', target: { ...target } },
      ...(outcome.hit ? [] : attackEmptyEvents(actor, [target])),
    ],
  );
  markAttackCells(state, actor, [target], 'curse');
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：使用「诅咒」诅咒 ${formatCoord(target)}，结果：${resultText}`,
  );
  awardKillReward(state, actor, outcome.diedIds);

  concludeAction(state, false);
  return ok(state);
}

function handleSprint(state: GameState, actor: PlayerState, to: Coord): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'sprint');
  if (skillError) return fail(skillError);
  const origin = activePosition(actor);
  if (!origin) return fail('尚未选择初始位置，无法移动。');
  if (isClassicShrinkRemoved(state, to)) return fail(SHRINK_REMOVED_MOVE_ERROR);
  const moveError = validateSprint(actor, to);
  if (moveError) return fail(moveError);

  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'sprint');
  consumeSkillUse(state, actor, 'sprint');
  setActivePosition(actor, to);

  // 公开日志只记录使用了疾跑，不公开出发位置，也不公开落点。
  addPublicLog(state, 'skill', `${actor.name} 使用「疾跑」。`, {
    type: 'move',
    actorId: actor.id,
    kind: 'sprint',
  });
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：使用「疾跑」，从 ${formatCoord(origin)} 移动至 ${formatCoord(to)}（出发位置与落点均不公开）；剩余 ${formatSkillUses(
      getPlayerSkillUses(actor, 'sprint') ?? null,
    )}。`,
  );

  concludeAction(state, false);
  return ok(state);
}

function handleStun(state: GameState, actor: PlayerState): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'stun');
  if (skillError) return fail(skillError);
  if (state.players.length !== 2) return fail('「眩晕」仅在双人模式可用。');

  const opponent = state.players.find((player) => player.id !== actor.id && player.alive);
  if (!opponent) return fail('没有可眩晕的对手。');

  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'stun');
  consumeSkillUse(state, actor, 'stun');
  // v2.0 规则修订：眩晕的回合数是“刷新”而不是“延长”。
  // 再次使用眩晕会把双方剩余眩晕额度刷新为 2，而不会在原有基础上叠加。
  // 因此“晕晕动动动”不合法；等效三连动只能是“晕动晕动动”。
  actor.extraTurns = 2;
  opponent.stunSkipTurns = 2;

  addPublicLog(
    state,
    'stun',
    `${actor.name} 使用「眩晕」：刷新自身 2 个额外行动回合与 ${opponent.name} 的 2 个跳过回合（不叠加延长）。`,
  );
  addPrivateLog(
    state,
    actor.id,
    'stun',
    `裁判记录：使用「眩晕」，刷新自己额外行动回合为 2（当前待执行 ${actor.extraTurns}），刷新 ${opponent.name} 跳过回合为 2（当前待跳过 ${opponent.stunSkipTurns}）；不叠加延长。`,
  );

  concludeAction(state, false);
  return ok(state);
}

function handleSpikes(state: GameState, actor: PlayerState): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'spikes');
  if (skillError) return fail(skillError);
  const pos = activePosition(actor);
  if (!pos) return fail('尚未选择初始位置，无法使用「尖刺」。');

  const targets = getSpikeTargets(actor).filter((cell) => !isClassicShrinkRemoved(state, cell));
  if (targets.length === 0) return fail('周围没有可攻击的格子（均已被缩圈移除）。');
  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'spikes');
  consumeSkillUse(state, actor, 'spikes');
  const outcome = resolveAreaAttack(state, actor, targets);
  const summary = describeAreaAttackOutcome(state, outcome);

  addPublicLog(
    state,
    areaLogKind(outcome.killedIds, outcome.blockedIds),
    `${actor.name} 使用「尖刺」，公开自己的位置：${formatCoord(pos)}；结果：${summary}`,
    [
      { type: 'reveal_positions', positions: [{ playerId: actor.id, coord: { ...pos } }] },
      { type: 'attack_declared', actorId: actor.id, kind: 'spikes', cells: targets.map((c) => ({ ...c })) },
      ...(outcome.killedIds.length === 0 && outcome.blockedIds.length === 0
        ? attackEmptyEvents(actor, targets)
        : []),
    ],
  );
  markAttackCells(state, actor, targets);
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：使用「尖刺」，位置 ${formatCoord(pos)}，覆盖 ${targets
      .map(formatCoord)
      .join('、')}；结果：${summary}`,
  );
  awardKillReward(state, actor, outcome.killedIds);

  concludeAction(state, false);
  return ok(state);
}

function handleCrush(state: GameState, actor: PlayerState, direction: Direction): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'crush');
  if (skillError) return fail(skillError);
  if (!DIRECTIONS.includes(direction)) return fail('大压必须选择上下左右一个方向。');
  if (!activePosition(actor)) return fail('尚未选择初始位置，无法使用「大压」。');

  const rawTargets = getCrushTargets(actor, direction);
  const targets = rawTargets.filter((cell) => !isClassicShrinkRemoved(state, cell));
  if (rawTargets.length > 0 && targets.length === 0) {
    return fail('该方向上的格子均已被缩圈移除，无法攻击。');
  }
  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'crush');
  consumeSkillUse(state, actor, 'crush');
  const outcome = resolveAreaAttack(state, actor, targets);
  const summary = describeAreaAttackOutcome(state, outcome);
  const targetText = targets.length > 0 ? `攻击 ${targets.map(formatCoord).join('、')}` : '该方向没有可攻击的格子';

  addPublicLog(
    state,
    areaLogKind(outcome.killedIds, outcome.blockedIds),
    `${actor.name} 使用「大压」，${targetText}：${summary}`,
    [
      {
        type: 'attack_declared',
        actorId: actor.id,
        kind: 'crush',
        direction,
        cells: targets.map((c) => ({ ...c })),
      },
      ...(outcome.killedIds.length === 0 && outcome.blockedIds.length === 0
        ? attackEmptyEvents(actor, targets)
        : []),
    ],
  );
  markAttackCells(state, actor, targets);
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：使用「大压」，方向 ${direction}，覆盖 ${
      targets.length > 0 ? targets.map(formatCoord).join('、') : '无'
    }；结果：${summary}`,
  );
  awardKillReward(state, actor, outcome.killedIds);

  concludeAction(state, false);
  return ok(state);
}

function handleInvincible(state: GameState, actor: PlayerState): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'invincible');
  if (skillError) return fail(skillError);

  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'invincible');
  consumeSkillUse(state, actor, 'invincible');
  // 使用当回合立即免疫；共覆盖 5 个自己的回合（含当前回合），
  // 当前回合结束时 finishOwnTurn / concludeDuelAction 会将其扣为 4。
  actor.invincibleTurns = 5;

  addPublicLog(
    state,
    'skill',
    `${actor.name} 使用「无敌」：本回合立即免疫伤害，并连续 5 个自己的回合免疫伤害。`,
    { type: 'invincible', actorId: actor.id, turns: actor.invincibleTurns },
  );
  addPrivateLog(
    state,
    actor.id,
    'skill',
    `裁判记录：「无敌」生效，含当前回合共 5 个自己的回合免疫伤害（使用后剩余次数 ${formatSkillUses(
      getPlayerSkillUses(actor, 'invincible') ?? null,
    )}）。`,
  );

  concludeAction(state, false);
  return ok(state);
}

/** 领域：3×3 内多人则拉入 2×2 死斗；只有自己则扣 0.5 血。 */
function handleDomain(state: GameState, actor: PlayerState, rng: Rng): EngineResult {
  const skillError = validateActiveSkill(state, actor, 'domain');
  if (skillError) return fail(skillError);
  const origin = activePosition(actor);
  if (!origin) return fail('尚未选择初始位置，无法发动「领域」。');

  resetLeStreak(actor);
  publiclyRevealSkill(actor, 'domain');

  // 以发动者为中心的 3×3（行、列差均 ≤1）内的全部存活主棋盘玩家。
  const participants = getTurnOrderedPlayers(state).filter((player) => {
    if (!player.alive || player.inDuel) return false;
    const pos = activePosition(player);
    return !!pos && chebyshev(pos, origin) <= 1;
  });

  if (participants.length <= 1) {
    // 只有发动者一人：领域结束，发动者扣 0.5；无敌可挡。
    const result = applyHalfDamage(actor, 0.5);
    let message: string;
    if (result.blocked) {
      message = `${actor.name} 使用「领域」：3×3 范围内没有其他存活玩家；无敌生效，${actor.name} 未扣血。`;
    } else if (result.died) {
      message = `${actor.name} 使用「领域」：3×3 范围内没有其他存活玩家，${actor.name} 扣除 0.5 点血量后死亡。`;
    } else {
      message = `${actor.name} 使用「领域」：3×3 范围内没有其他存活玩家，${actor.name} 扣除 0.5 点血量。`;
    }
    addPublicLog(state, result.died ? 'death' : 'skill', message);
    addPrivateLog(state, actor.id, 'skill', `裁判记录：${message}`);

    concludeAction(state, false);
    return ok(state);
  }

  const others = participants.filter((player) => player.id !== actor.id);
  const order = [actor.id, ...shuffle(others.map((player) => player.id), rng)];

  // 进入死斗：保留主棋盘原位置，重置连续「了」计数，清除可能存在的补刀待结算。
  state.phase = 'duel';
  state.pendingFinisher = null;
  state.duel = {
    participants: participants.map((player) => player.id),
    order,
    currentIndex: 0,
    mapSize: 2,
    stage: 'picking',
    pickIndex: 0,
    activatorId: actor.id,
  };

  for (const player of participants) {
    player.inDuel = true;
    player.originalPosition = player.position ? { ...player.position } : undefined;
    player.duelPosition = undefined;
    player.consecutiveLeCount = 0;
  }

  addPublicLog(
    state,
    'skill',
    `${actor.name} 使用「领域」：将 ${others.map((player) => player.name).join('、')} 拉入 2×2 死斗！参与者：${participants
      .map((player) => player.name)
      .join('、')}；死斗先手：${actor.name}。`,
  );
  addPublicLog(
    state,
    'duel',
    '死斗开始：参与者按死斗行动顺序秘密选择 2×2 初始站位，可重叠。',
    { type: 'duel_start', participants: participants.map((player) => player.id) },
  );

  for (const player of participants) {
    const duelOrder = order.indexOf(player.id) + 1;
    addPrivateLog(
      state,
      player.id,
      'duel',
      `裁判记录：进入死斗，主棋盘原位置 ${
        player.position ? formatCoord(player.position) : '未知'
      } 已记录；死斗行动顺序第 ${duelOrder} 位${
        player.id === actor.id ? '（领域发动者先手）' : ''
      }。`,
    );
  }

  return ok(state);
}

// ---------------------------------------------------------------------------
// 死斗阶段（2×2 子地图）：只允许普通操作 1「了」、2「走 2 步」、4「普通攻击」；
// 规则更新：普通操作 3「搜区」与 5「查行列」在死斗中不可用；技能（含被动）全部不可用
// ---------------------------------------------------------------------------

const DUEL_ORDINARY_ACTIONS = new Set<GameAction['type']>(['le', 'walkTwo', 'normalAttack']);

function applyDuelAction(state: GameState, action: GameAction): EngineResult {
  if (!state.duel || state.duel.stage !== 'active') {
    return fail('死斗尚在选位阶段，不能执行行动。');
  }
  if (action.type === 'searchArea' || action.type === 'inspectLine') {
    return fail(`死斗中不能进行「${action.type === 'searchArea' ? '搜区' : '查行列'}」。`);
  }
  if (action.type === 'shout') {
    return fail('死斗中不能进行「呐喊」。');
  }
  if (!DUEL_ORDINARY_ACTIONS.has(action.type)) {
    return fail('死斗中所有技能不可用（包括被动与触发技能），只能使用「了」「走 2 步」或普通攻击。');
  }

  const actor = getCurrentPlayer(state);
  if (!actor.alive) return fail('当前死斗玩家已死亡，无法行动。');
  if (!actor.inDuel || !activePosition(actor)) return fail('当前玩家尚未选好死斗站位。');

  switch (action.type) {
    case 'le':
      return handleDuelLe(state, actor, action.to, action.footStrengthTwo === true);
    case 'walkTwo':
      return handleDuelWalkTwo(state, actor, action.to);
    case 'normalAttack':
      return handleDuelNormalAttack(state, actor, action.target);
    default:
      return fail('死斗中所有技能不可用（包括被动与触发技能），只能使用「了」「走 2 步」或普通攻击。');
  }
}

function handleDuelLe(
  state: GameState,
  actor: PlayerState,
  to: Coord,
  footStrengthTwo: boolean,
): EngineResult {
  if (footStrengthTwo) return fail('死斗中被动技能无效，不能触发「足力健」。');
  if (!isInsideBoard(to, 2)) return fail('目标格不在 2×2 死斗地图内。');
  const error = validateLe(actor, to, false, 2);
  if (error) return fail(error);

  setActivePosition(actor, to);
  actor.consecutiveLeCount += 1;
  addPublicLog(state, 'action', `${actor.name} 执行了普通操作「了」。`, {
    type: 'move',
    actorId: actor.id,
    kind: 'le',
  });

  concludeDuelAction(state, false);
  return ok(state);
}

function handleDuelWalkTwo(state: GameState, actor: PlayerState, to: Coord): EngineResult {
  const origin = activePosition(actor);
  if (!origin) return fail('尚未选好死斗站位，无法移动。');
  const error = validateWalkTwo(actor, to, 2);
  if (error) return fail(error);

  setActivePosition(actor, to);
  resetLeStreak(actor);

  // 走 2 步只公开出发位置；死斗中回马枪失效。
  addPublicLog(
    state,
    'action',
    `${actor.name} 执行了普通操作「走 2 步」，出发位置为 ${formatCoord(origin)}。`,
    { type: 'move_walkTwo', actorId: actor.id, origin: { ...origin } },
  );

  concludeDuelAction(state, false);
  return ok(state);
}

function handleDuelNormalAttack(state: GameState, actor: PlayerState, target: Coord): EngineResult {
  const error = validateNormalAttackTarget(actor, target, 2);
  if (error) return fail(error);

  resetLeStreak(actor);
  // 死斗中的普通攻击同样计入“已进行普通攻击次数”，回到主棋盘后可据此满足呐喊前置条件。
  actor.normalAttacksPerformed += 1;
  const outcome = resolveCellAttack(state, actor, target);
  const resultText = describeAttackOutcome(state, outcome, actor.name);
  addPublicLog(
    state,
    attackOutcomeLogKind(outcome),
    `${actor.name} 攻击 ${formatCoord(target)}：${resultText}`,
    [
      { type: 'attack_declared', actorId: actor.id, kind: 'normalAttack', target: { ...target } },
      ...(outcome.hit ? [] : attackEmptyEvents(actor, [target])),
    ],
  );
  markAttackCells(state, actor, [target]);
  awardKillReward(state, actor, outcome.killedIds);

  // 死斗中补刀失效：未命中也不会进入补刀待结算。
  concludeDuelAction(state, false);
  return ok(state);
}

/**
 * 死斗回合结束：
 * - 先结算当前行动者的回合末计数（无敌倒计时、足力健标记清理）；
 * - 若还剩 ≥2 名存活参与者：切换到死斗行动顺序中的下一位存活者并继续；
 * - 若只剩 1 人：结束死斗，存活者回到主棋盘原位置，主游戏继续；
 * - 若死斗中无存活者：直接判平局（即使场外还有存活玩家）。
 */
function concludeDuelAction(
  state: GameState,
  triggeredFootStrength: boolean,
  forceFinish = false,
): void {
  const actor = getCurrentPlayer(state);
  const aliveDuelists = getDuelOrderedPlayers(state).filter((player) => player.alive);

  // 调试模式：人类玩家在死斗中同样可连续行动（仍有其他存活死斗者时保持当前行动者），
  // 直到手动结束回合；若本次行动已分出死斗胜负，则仍照常结束死斗。
  if (!forceFinish && state.debugMode && actor.alive && !actor.isAi && aliveDuelists.length > 1) {
    return;
  }
  // 非调试模式：人类玩家在死斗中行动后同样等待「确认结束回合」；
  // 击杀奖励待领取时先不暂停，让玩家完成领取与额外行动。
  if (
    !forceFinish &&
    !state.debugMode &&
    state.confirmEndTurn &&
    actor.alive &&
    !actor.isAi &&
    aliveDuelists.length > 1 &&
    !state.pendingKillReward
  ) {
    state.pendingTurnEnd = true;
    state.pendingTurnEndFootStrength = false;
    return;
  }

  applyEndOfOwnTurnCounters(actor, triggeredFootStrength);
  if (actor.alive) appendOwnTurnEndEvent(state, actor.id);

  if (aliveDuelists.length > 1) {
    // 击杀奖励（或眩晕）带来的额外行动：同一玩家立即继续死斗回合，不切换行动者。
    if (actor.alive && actor.extraTurns > 0) {
      actor.extraTurns -= 1;
      state.turnNumber += 1;
      return;
    }
    const duel = state.duel!;
    const total = duel.order.length;
    for (let step = 1; step <= total; step += 1) {
      const index = (duel.currentIndex + step) % total;
      const candidate = getPlayer(state, duel.order[index]);
      if (candidate?.alive) {
        duel.currentIndex = index;
        break;
      }
    }
    state.turnNumber += 1;
    return;
  }

  finishDuel(state, aliveDuelists[0] ?? null);
}

function finishDuel(state: GameState, survivor: PlayerState | null): void {
  const duel = state.duel;
  if (!duel) return;

  const participantIds = [...duel.participants];
  for (const id of participantIds) {
    const player = requirePlayer(state, id);
    // 存活者回到进入死斗前的原位置；死者也保留主棋盘记录位置（但 alive=false 永久淘汰）。
    if (player.originalPosition) player.position = { ...player.originalPosition };
    player.inDuel = false;
    player.duelPosition = undefined;
    player.originalPosition = undefined;
  }

  state.duel = null;
  state.phase = 'normal';

  if (!survivor) {
    addPublicLog(state, 'duel', '死斗结束：死斗中无存活者。', {
      type: 'duel_end',
      survivorId: null,
    });
    addPublicLog(state, 'system', '对局结束：死斗中无存活者，本局平局。');
    state.phase = 'gameOver';
    state.result = 'draw';
    state.winReason = null;
    state.winnerIds = [];
    state.pendingFinisher = null;
    state.pendingKillReward = null;
    return;
  }

  addPublicLog(
    state,
    'duel',
    `死斗结束：${survivor.name} 是唯一存活者，回到进入死斗前的原位置。`,
    { type: 'duel_end', survivorId: survivor.id },
  );

  // 若死斗的最后一次击杀触发了击杀奖励，把主回合指针直接交给存活者（击杀者），
  // 消耗本次奖励带来的额外行动并推进一个回合序号；死斗回合末计数已在 concludeDuelAction 结算，
  // 这里不能再调用 finishOwnTurn 重复扣无敌/足力健，否则会少算一个无敌回合。
  if (state.pendingKillReward?.playerId === survivor.id) {
    // 若此时已无其他存活者（或已达胜利点数），evaluateGameOver 会结束对局并清空待领取奖励。
    if (evaluateGameOver(state)) return;
    const survivorIndex = state.turnOrder.indexOf(survivor.id);
    if (survivorIndex >= 0) state.currentPlayerIndex = survivorIndex;
    if (survivor.extraTurns > 0) survivor.extraTurns -= 1;
    state.turnNumber += 1;
    return;
  }

  // 结束发动「领域」的主回合：若只剩一名存活者则 evaluateGameOver 立即结束；
  // 否则按主行动顺序从发动者之后继续（跳过死者），并继续处理可能的额外回合/眩晕跳过。
  concludeAction(state, false);
}
