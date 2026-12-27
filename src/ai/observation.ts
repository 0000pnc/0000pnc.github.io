/**
 * observation.ts — 构造 AI 的「信息集」。
 *
 * 信息对称保证：
 * - 只包含公开状态（阶段、回合、公开的玩家名单/技能/存活/血量、死斗顺序等）
 *   与自己的私密状态（自己的位置、技能次数、无敌/连续「了」/额外回合/跳过回合等）；
 * - 对手位置只通过重放公开日志中的结构化 PublicEvent 得到「可能位置集合」；
 * - 不读取对手真实位置、对手的 duellPosition、privateLogs、对手未公开的技能次数/标记；
 * - 对手血量视为公开可推导信息：初始 1，所有扣血（诅咒、领域单人）与死亡都写在公开日志中。
 *
 * AI 决策模块（agent.ts）只接收此文件定义的 Observation，而不接触 GameState。
 */

import {
  AiDifficulty,
  Coord,
  DUEL_SIZE,
  GameState,
  LineType,
  PlayerSkill,
  PlayerState,
  PublicEvent,
  Quadrant,
  SkillId,
  activePosition,
  allCoords,
  coordKey,
  coordsInCol,
  coordsInRow,
  diagonalNeighbors,
  getCurrentPicker,
  getCurrentPlayer,
  manhattan,
  orthogonalNeighbors,
  quadrantOf,
  requirePlayer,
} from '../engine/state';
import { requiredVictoryPointsFor } from '../engine/skillRules';
import { SHRINK_INITIAL_ROUNDS, SHRINK_ROUND_STEP } from '../engine/shrink';

export type ViewPhase = 'picking' | 'main' | 'duelPicking' | 'duel' | 'gameOver';

export type PositionBelief = {
  /** null 表示完全没有信息（可能在任何格）；否则为当前仍可能所在的格子。 */
  candidates: Coord[] | null;
  /** 是否确定知道当前位置。 */
  exact: boolean;
};

export type PublicPlayerView = {
  id: string;
  name: string;
  /**
   * 主技能 / 首个公开已知技能（兼容字段）；
   * v2.0 起技能不再替换，公开已知的全部技能见 publicSkills。
   */
  skillId: SkillId | null;
  /** 公开已知拥有的技能列表（初始技能 + 公开使用过的具名技能）。 */
  publicSkills: SkillId[];
  /** 是否存在尚未公开的秘密学习/强化（对手不知道具体技能与次数）。 */
  hasUnknownSkills: boolean;
  alive: boolean;
  /** 公开可推导：初始 1，公开日志中的每次扣半/死亡都可被所有玩家记录。 */
  hp: number;
  /** 公开的胜利点数与连续呐喊次数（由公开日志中的呐喊与得分记录推导）。 */
  victoryPoints: number;
  shoutStreak: number;
  /** 该玩家直接获胜所需的胜利点数（普通 3；拥有眩晕 4）。 */
  victoryPointsToWin: number;
  /** 已进行过的普通攻击次数（公开日志可推导；补刀不额外计数）。 */
  normalAttacksPerformed: number;
  /**
   * 剩余无敌回合数（v3.2 公开信息：使用「无敌」会公开宣布连续 5 个自己的回合免疫伤害，
   * 每个自己的回合结束公开可数；0 表示未处于无敌）。无敌期间攻击/诅咒该玩家不会造成伤害。
   */
  invincibleTurns: number;
  isSelf: boolean;
  isAi: boolean;
  inDuel: boolean;
};

/** 经典模式缩圈（公开信息，主棋盘）。 */
export type ShrinkObservation = {
  /** 主棋盘上已被缩掉的格子。 */
  removedCells: Coord[];
  /** 下一批将缩掉的格子（无剩余批次时为空）。 */
  nextShrinkCells: Coord[];
  /** 尚未应用的缩圈批次数。 */
  batchesLeft: number;
  /** 当前轮号（按主行动顺序首位存活玩家的回合数计）。 */
  currentRound: number;
  /** 下一批缩圈对应的轮号；null 表示缩圈已全部完成。 */
  nextRound: number | null;
  /** 首位存活玩家（每一轮从其回合开始）。 */
  leaderId: string | null;
};

export type SelfObservation = {
  id: string;
  name: string;
  /** 开局主技能（兼容字段）。 */
  skillId: SkillId;
  /** 全部已拥有技能及剩余次数（自己可见的真实技能库存）。 */
  skills: PlayerSkill[];
  /** 其他玩家公开已知的技能列表。 */
  publicSkills: SkillId[];
  alive: boolean;
  hp: number;
  victoryPoints: number;
  /** 自己直接获胜所需胜利点数（普通 3；拥有眩晕 4）。 */
  victoryPointsToWin: number;
  shoutStreak: number;
  /** 已进行过的普通攻击次数（补刀不额外计数，用于判断能否呐喊）。 */
  normalAttacksPerformed: number;
  /** 是否已拥有/学习过被动技能（决定击杀奖励能否再学习被动）。 */
  passiveLearned: boolean;
  /** 当前实际所在格（主棋盘位置或死斗 2×2 位置）。 */
  activePosition: Coord | null;
  mainPosition: Coord | null;
  duelPosition: Coord | null;
  /** 主技能剩余次数（兼容字段；具体各技能次数见 skills）。 */
  skillUsesLeft: number | null;
  /** 本局剩余「搜区」次数（公开可推导：初始 5，每次成功搜区公开记录一次）。 */
  searchUsesLeft: number;
  consecutiveLeCount: number;
  invincibleTurns: number;
  footStrengthUsedLastTurn: boolean;
  extraTurns: number;
  stunSkipTurns: number;
  inDuel: boolean;
  isAi: boolean;
  /** AI 难度（来自公开配置；不影响规则或信息集）。 */
  aiDifficulty: AiDifficulty;
};

export type DuelObservation = {
  participants: string[];
  order: string[];
  currentIndex: number;
  stage: 'picking' | 'active';
  pickIndex: number;
  activatorId: string;
  mapSize: 2;
};

export type Observation = {
  selfId: string;
  phase: ViewPhase;
  turnNumber: number;
  /** 当前行动棋盘尺寸：主棋盘为对局自定义 N×N，死斗固定 2×2。 */
  boardSize: number;
  self: SelfObservation;
  players: PublicPlayerView[];
  mainOrder: string[];
  currentMainIndex: number;
  currentActorId: string | null;
  currentPickerId: string | null;
  duel: DuelObservation | null;
  /** 当前棋盘（主棋盘或死斗）上各玩家的位置认知；对手未知时为 candidates:null。 */
  beliefs: Record<string, PositionBelief>;
  /**
   * 仅凭公开事件重放得到的「其他人眼中的自己」的位置范围（不包含自己的真实位置覆盖）。
   * 由于所有玩家看到的公开事件相同，这就是对手通过公开信息能推导出的关于自己位置的全部信息；
   * 用于评估公开暴露程度（例如查行列会公开自己的一行/列，重击/尖刺会公开确切位置）。
   */
  selfExposure: PositionBelief;
  /** 自己是否处于「补刀」待结算状态。 */
  pendingFinisher: boolean;
  /** 自己是否处于击杀奖励待领取状态（需先秘密学习技能或放弃，然后继续行动）。 */
  pendingKillReward: boolean;
  /** 经典模式缩圈公开信息（死斗 2×2 棋盘不受缩圈影响，removedCells 仍为当前主棋盘状态）。 */
  shrink: ShrinkObservation;
};

// ---------------------------------------------------------------------------
// 公开事件 → 位置认知（追踪器）
// ---------------------------------------------------------------------------

type Tracker = {
  context: 'main' | 'duel';
  main: Map<string, PositionBelief>;
  duel: Map<string, PositionBelief>;
  /** 主棋盘尺寸（N×N）。 */
  mainSize: number;
  /** 公开推导的无敌剩余回合数（使用「无敌」时设为 5，每个自己的回合结束 -1）。 */
  invincible: Map<string, number>;
};

function unknownBelief(): PositionBelief {
  return { candidates: null, exact: false };
}

function currentMap(tracker: Tracker): Map<string, PositionBelief> {
  return tracker.context === 'duel' ? tracker.duel : tracker.main;
}

function currentContextSize(tracker: Tracker): number {
  return tracker.context === 'duel' ? DUEL_SIZE : tracker.mainSize;
}

function quadrantCells(quadrant: Quadrant, size: number): Coord[] {
  return allCoords(size).filter((coord) => quadrantOf(coord, size) === quadrant);
}

function lineCells(lineType: LineType, index: number, size: number): Coord[] {
  if (!Number.isInteger(index) || index < 0 || index >= size) return [];
  return lineType === 'row' ? coordsInRow(index + 1, size) : coordsInCol(index, size);
}

function intersectBelief(previous: PositionBelief, cells: Coord[]): PositionBelief {
  if (previous.candidates && previous.candidates.length > 0) {
    const allowed = new Set(cells.map(coordKey));
    const intersection = previous.candidates.filter((coord) => allowed.has(coordKey(coord)));
    if (intersection.length > 0) {
      return {
        candidates: intersection,
        exact: intersection.length === 1,
      };
    }
  }
  return { candidates: cells, exact: cells.length === 1 };
}

/** 只读取公开已知技能列表（秘密学习后的真实技能对观察者不可见）。 */
function resolvePublicSkills(state: GameState, playerId: string): SkillId[] {
  return state.players.find((player) => player.id === playerId)?.publicSkills ?? [];
}

function applyEvent(state: GameState, tracker: Tracker, event: PublicEvent): void {
  const size = currentContextSize(tracker);
  const map = currentMap(tracker);

  switch (event.type) {
    case 'reveal_positions': {
      for (const item of event.positions) {
        map.set(item.playerId, { candidates: [{ ...item.coord }], exact: true });
      }
      return;
    }

    case 'reveal_quadrant': {
      const cells = quadrantCells(event.quadrant, size);
      const previous = map.get(event.targetId) ?? unknownBelief();
      map.set(event.targetId, intersectBelief(previous, cells));
      return;
    }

    case 'reveal_line': {
      const cells = lineCells(event.lineType, event.index, size);
      const previous = map.get(event.targetId) ?? unknownBelief();
      map.set(event.targetId, intersectBelief(previous, cells));
      // 规则更新：查行列的询问者也要公开自己对应的一条线（问行→自己所在列；问列→自己所在行）。
      if (event.actorReveal) {
        const actorCells = lineCells(event.actorReveal.lineType, event.actorReveal.index, size);
        const previousActor = map.get(event.actorReveal.playerId) ?? unknownBelief();
        map.set(event.actorReveal.playerId, intersectBelief(previousActor, actorCells));
      }
      return;
    }

    case 'move_walkTwo': {
      // 出发位置公开；落点未知，但一定是恰好 2 步可达且不回到出发格的格子（可拐弯）。
      const candidates = walkTwoDestinations(event.origin, size);
      map.set(event.actorId, { candidates, exact: candidates.length === 1 });
      return;
    }

    case 'shout': {
      // 呐喊公开广播自己的真实坐标。
      map.set(event.actorId, { candidates: [{ ...event.coord }], exact: true });
      return;
    }

    case 'skill_learned': {
      // 公开只知道「学习了新技能」，不知道具体技能，也不影响位置认知。
      return;
    }

    case 'move': {
      // 了 / 疾跑：落点未知。按移动规则把此前的「可能位置集合」向外扩散：
      // - 此前没有任何信息（null）→ 仍为未知；
      // - 此前有确切位置或可能范围（搜区/查行列/走 2 步等）→ 取每个可能位置按移动规则
      //   可到达格子的并集（足力健走 1 或 2 格，取两种可能性的并集；疾跑取 ≤6 格）。
      const previous = map.get(event.actorId) ?? unknownBelief();
      let candidates: Coord[] | null = null;

      if (previous.candidates && previous.candidates.length > 0) {
        const sources = previous.candidates;
        if (event.kind === 'sprint') {
          candidates = unionOf(
            sources.map((from) => allCoords(size).filter((coord) => manhattan(from, coord) <= 6)),
          );
        } else if (tracker.context === 'main' && resolvePublicSkills(state, event.actorId).includes('footStrength')) {
          // 足力健的「了」可走 1 格或 2 格（v2.0 起 2 格同样不能回到出发格）。
          candidates = unionOf(
            sources.map((from) => [
              ...oneStepDestinations(from, size),
              ...walkTwoDestinations(from, size),
            ]),
          );
        } else {
          candidates = unionOf(sources.map((from) => oneStepDestinations(from, size)));
        }
        // 若可能范围已覆盖整个棋盘，就等同于完全未知。
        if (candidates.length >= allCoords(size).length) candidates = null;
      }

      map.set(event.actorId, {
        candidates,
        exact: candidates !== null && candidates.length === 1,
      });
      return;
    }

    case 'attack_declared': {
      // 公开攻击方式与目标/方向会暴露攻击者的可能起点：
      // - 普通攻击/补刀只能打自己所在格或上下左右相邻格；
      // - 金刀只能打斜对角相邻格；
      // - 大压从起点沿一个方向覆盖 1~3 格，由首格与方向反推起点；
      // - 弓箭/诅咒可打任意格，重击/尖刺已公开确切位置，这里不额外限制。
      const previous = map.get(event.actorId) ?? unknownBelief();
      let origins: Coord[] | null = null;
      if ((event.kind === 'normalAttack' || event.kind === 'finisherAttack') && event.target) {
        origins = [
          { ...event.target },
          ...orthogonalNeighbors(event.target, size),
        ];
      } else if (event.kind === 'goldenBlade' && event.target) {
        origins = diagonalNeighbors(event.target, size);
      } else if (event.kind === 'crush' && event.direction && event.cells && event.cells.length > 0) {
        const delta: Record<string, [number, number]> = {
          up: [-1, 0],
          right: [0, 1],
          down: [1, 0],
          left: [0, -1],
        };
        const [dr, dc] = delta[event.direction];
        const origin = {
          row: event.cells[0].row - dr,
          col: event.cells[0].col - dc,
        };
        if (
          origin.row >= 1 &&
          origin.row <= size &&
          origin.col >= 0 &&
          origin.col < size
        ) {
          origins = [origin];
        }
      }
      if (!origins || origins.length === 0) return;
      const allowed = new Set(origins.map(coordKey));
      const next = previous.candidates
        ? previous.candidates.filter((coord) => allowed.has(coordKey(coord)))
        : origins;
      if (next.length > 0) {
        map.set(event.actorId, { candidates: next, exact: next.length === 1 });
      }
      return;
    }

    case 'attack_empty': {
      // 公开攻击未命中任何其他存活玩家：这些格子内没有攻击者以外的存活玩家。
      // 只用于缩小其他玩家的可能位置；攻击者自己的位置不会因此被排除（可能攻击的是自己所在格）。
      const cleared = new Set(event.cells.map(coordKey));
      if (cleared.size === 0) return;
      const ids = new Set<string>([...map.keys(), ...state.players.map((player) => player.id)]);
      for (const playerId of ids) {
        if (playerId === event.actorId) continue;
        const previous = map.get(playerId) ?? unknownBelief();
        const candidates = previous.candidates ?? allCoords(size);
        const remaining = candidates.filter((coord) => !cleared.has(coordKey(coord)));
        // 若该玩家此前被认定为在格内（理论上只会是已死亡或已不在场的玩家），保持旧认知不变。
        if (remaining.length === 0) continue;
        map.set(playerId, { candidates: remaining, exact: remaining.length === 1 });
      }
      return;
    }

    case 'duel_start': {
      tracker.context = 'duel';
      tracker.duel = new Map();
      return;
    }

    case 'duel_end': {
      tracker.context = 'main';
      tracker.duel = new Map();
      return;
    }

    case 'invincible': {
      tracker.invincible.set(event.actorId, Math.max(0, event.turns));
      return;
    }

    case 'own_turn_end': {
      const remaining = tracker.invincible.get(event.actorId) ?? 0;
      if (remaining > 0) tracker.invincible.set(event.actorId, remaining - 1);
      return;
    }

    case 'shrink': {
      // 缩圈：被缩掉的格子不可能有存活玩家（victims 已在此淘汰）；从所有可能位置中排除这些格子。
      const removed = new Set(event.removed.map(coordKey));
      for (const [playerId, belief] of tracker.main) {
        if (!belief.candidates) continue;
        const remaining = belief.candidates.filter((coord) => !removed.has(coordKey(coord)));
        tracker.main.set(playerId, { candidates: remaining, exact: remaining.length === 1 });
      }
      for (const victim of event.victims) {
        tracker.main.set(victim.playerId, { candidates: [{ ...victim.coord }], exact: true });
      }
      return;
    }
  }
}

/** 重放全部公开事件，得到主棋盘/死斗两张地图上的位置认知。 */
function replayPublicEvidence(state: GameState): Tracker {
  const tracker: Tracker = {
    context: 'main',
    main: new Map(),
    duel: new Map(),
    mainSize: state.boardSize,
    invincible: new Map(),
  };
  for (const entry of state.publicLog) {
    if (!entry.events) continue;
    for (const event of entry.events) applyEvent(state, tracker, event);
  }
  return tracker;
}

function viewPhase(state: GameState): ViewPhase {
  if (state.phase === 'picking') return 'picking';
  if (state.phase === 'normal') return 'main';
  if (state.phase === 'gameOver') return 'gameOver';
  return state.duel?.stage === 'picking' ? 'duelPicking' : 'duel';
}

function cloneBelief(belief: PositionBelief): PositionBelief {
  return {
    candidates: belief.candidates ? belief.candidates.map((coord) => ({ ...coord })) : null,
    exact: belief.exact,
  };
}

/**
 * 构造指定玩家 id 的信息集。
 * 这是 AI 与真实 GameState 之间唯一的桥梁；AI 决策代码只允许看到该返回值。
 */
export function buildObservation(state: GameState, playerId: string): Observation {
  const self = requirePlayer(state, playerId);
  const phase = viewPhase(state);
  const inDuelContext = phase === 'duel' || phase === 'duelPicking';
  const boardSize: number = inDuelContext ? DUEL_SIZE : state.boardSize;

  const picker = getCurrentPicker(state);
  let active: PlayerState | null = null;
  if (state.phase === 'normal' || (state.phase === 'duel' && state.duel?.stage === 'active')) {
    active = getCurrentPlayer(state);
  }

  const tracker = replayPublicEvidence(state);
  const activeMap = tracker.context === 'duel' ? tracker.duel : tracker.main;
  // 经典模式缩圈（公开信息）：主棋盘上已被缩掉的格子不可能有存活玩家。
  const removedKeys = new Set(state.removedCells.map(coordKey));
  const withoutRemoved = (belief: PositionBelief): PositionBelief => {
    if (inDuelContext || !belief.candidates || state.removedCells.length === 0) return belief;
    const remaining = belief.candidates.filter((coord) => !removedKeys.has(coordKey(coord)));
    if (remaining.length === 0 || remaining.length === belief.candidates.length) return belief;
    return { candidates: remaining, exact: remaining.length === 1 };
  };
  const selfExposure = withoutRemoved(cloneBelief(activeMap.get(self.id) ?? unknownBelief()));

  const beliefs: Record<string, PositionBelief> = {};
  for (const player of state.players) {
    if (player.id === self.id) {
      const ownPos = activePosition(player);
      beliefs[player.id] = ownPos
        ? { candidates: [{ ...ownPos }], exact: true }
        : unknownBelief();
      continue;
    }
    beliefs[player.id] = withoutRemoved(cloneBelief(activeMap.get(player.id) ?? unknownBelief()));
  }

  // 缩圈公开信息（经典模式）：已缩掉 / 下一批将缩掉的格子、剩余批次与轮次。
  const shrinkLeader =
    state.turnOrder
      .map((id) => state.players.find((player) => player.id === id))
      .find((player) => player?.alive) ?? null;
  const currentMainId = state.turnOrder[state.currentPlayerIndex] ?? null;
  const shrinkBatchesLeft = Math.max(0, state.shrinkBatches.length - state.shrinkBatchesApplied);
  const shrinkInfo: ShrinkObservation = {
    removedCells: state.removedCells.map((coord) => ({ ...coord })),
    nextShrinkCells: (state.shrinkBatches[state.shrinkBatchesApplied] ?? []).map((coord) => ({
      ...coord,
    })),
    batchesLeft: shrinkBatchesLeft,
    currentRound: shrinkLeader
      ? shrinkLeader.turnsTaken + (currentMainId === shrinkLeader.id ? 1 : 0)
      : 1,
    nextRound:
      shrinkBatchesLeft > 0
        ? SHRINK_INITIAL_ROUNDS + 1 + SHRINK_ROUND_STEP * state.shrinkBatchesApplied
        : null,
    leaderId: shrinkLeader?.id ?? null,
  };

  const selfActive = activePosition(self);
  const selfView: SelfObservation = {
    id: self.id,
    name: self.name,
    skillId: self.skillId,
    skills: self.skills.map((entry) => ({ ...entry })),
    publicSkills: [...self.publicSkills],
    alive: self.alive,
    hp: self.hp,
    victoryPoints: self.victoryPoints,
    victoryPointsToWin: requiredVictoryPointsFor(self),
    shoutStreak: self.shoutStreak,
    normalAttacksPerformed: self.normalAttacksPerformed,
    passiveLearned: self.passiveLearned,
    activePosition: selfActive ? { ...selfActive } : null,
    mainPosition: self.position ? { ...self.position } : null,
    duelPosition: self.duelPosition ? { ...self.duelPosition } : null,
    skillUsesLeft: self.skillUsesLeft,
    searchUsesLeft: self.searchUsesLeft,
    consecutiveLeCount: self.consecutiveLeCount,
    invincibleTurns: self.invincibleTurns,
    footStrengthUsedLastTurn: self.footStrengthUsedLastTurn,
    extraTurns: self.extraTurns,
    stunSkipTurns: self.stunSkipTurns,
    inDuel: self.inDuel,
    isAi: self.isAi,
    aiDifficulty: self.aiDifficulty,
  };

  const players: PublicPlayerView[] = state.players.map((player) => {
    const isSelf = player.id === self.id;
    const publicSkills = isSelf ? player.skills.map((entry) => entry.skillId) : [...player.publicSkills];
    return {
      id: player.id,
      name: player.name,
      skillId: publicSkills[0] ?? null,
      publicSkills,
      hasUnknownSkills: !isSelf && player.secretLearnCount > 0,
      alive: player.alive,
      hp: player.hp,
      victoryPoints: player.victoryPoints,
      shoutStreak: player.shoutStreak,
      victoryPointsToWin: requiredVictoryPointsFor(player),
      normalAttacksPerformed: player.normalAttacksPerformed,
      // 自己的真实无敌回合取自自身状态；对手的无敌剩余回合数只由公开事件推导（信息对称）。
      invincibleTurns: !player.alive
        ? 0
        : isSelf
          ? player.invincibleTurns
          : (tracker.invincible.get(player.id) ?? 0),
      isSelf,
      isAi: player.isAi,
      inDuel: player.inDuel,
    };
  });

  return {
    selfId: self.id,
    phase,
    turnNumber: state.turnNumber,
    boardSize,
    self: selfView,
    players,
    mainOrder: [...state.turnOrder],
    currentMainIndex: state.currentPlayerIndex,
    currentActorId: active?.id ?? null,
    currentPickerId: picker?.id ?? null,
    duel: state.duel
      ? {
          participants: [...state.duel.participants],
          order: [...state.duel.order],
          currentIndex: state.duel.currentIndex,
          stage: state.duel.stage,
          pickIndex: state.duel.pickIndex,
          activatorId: state.duel.activatorId,
          mapSize: 2,
        }
      : null,
    beliefs,
    selfExposure,
    pendingFinisher: state.phase === 'normal' && state.pendingFinisher?.playerId === self.id,
    pendingKillReward:
      (state.phase === 'normal' || state.phase === 'duel') &&
      state.pendingKillReward?.playerId === self.id &&
      active?.id === self.id,
    shrink: shrinkInfo,
  };
}

/** 合并多个格子列表并去重。 */
function unionOf(lists: Coord[][]): Coord[] {
  const seen = new Set<string>();
  const union: Coord[] = [];
  for (const list of lists) {
    for (const coord of list) {
      const key = coordKey(coord);
      if (!seen.has(key)) {
        seen.add(key);
        union.push(coord);
      }
    }
  }
  return union;
}

// 本地几何辅助：避免在观察模块中引入含有隐藏状态查询的接口。
function oneStepDestinations(from: Coord, size: number): Coord[] {
  const candidates: Coord[] = [
    { row: from.row - 1, col: from.col },
    { row: from.row, col: from.col + 1 },
    { row: from.row + 1, col: from.col },
    { row: from.row, col: from.col - 1 },
  ];
  return candidates.filter((coord) => inside(coord, size));
}

function twoStepDestinations(from: Coord, size: number): Coord[] {
  const found = new Map<string, Coord>();
  for (const middle of oneStepDestinations(from, size)) {
    for (const destination of oneStepDestinations(middle, size)) {
      found.set(coordKey(destination), destination);
    }
  }
  return [...found.values()];
}

/** 普通操作「走 2 步」的合法落点：不能回到出发格（足力健的「了」仍可用 twoStepDestinations）。 */
function walkTwoDestinations(from: Coord, size: number): Coord[] {
  return twoStepDestinations(from, size).filter((destination) => !sameCoord(destination, from));
}

function sameCoord(a: Coord, b: Coord): boolean {
  return a.row === b.row && a.col === b.col;
}

function inside(coord: Coord, size: number): boolean {
  return (
    coord.row >= 1 &&
    coord.row <= size &&
    coord.col >= 0 &&
    coord.col < size &&
    Number.isInteger(coord.row) &&
    Number.isInteger(coord.col)
  );
}
