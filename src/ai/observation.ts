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
  BOARD_SIZE,
  Coord,
  DUEL_SIZE,
  GameState,
  LineType,
  PlayerState,
  PublicEvent,
  Quadrant,
  SkillId,
  activePosition,
  allCoords,
  coordKey,
  coordsInCol,
  coordsInRow,
  getCurrentPicker,
  getCurrentPlayer,
  manhattan,
  quadrantOf,
  requirePlayer,
} from '../engine/state';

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
  skillId: SkillId;
  alive: boolean;
  /** 公开可推导：初始 1，公开日志中的每次扣半/死亡都可被所有玩家记录。 */
  hp: number;
  isSelf: boolean;
  isAi: boolean;
  inDuel: boolean;
};

export type SelfObservation = {
  id: string;
  name: string;
  skillId: SkillId;
  alive: boolean;
  hp: number;
  /** 当前实际所在格（主棋盘位置或死斗 2×2 位置）。 */
  activePosition: Coord | null;
  mainPosition: Coord | null;
  duelPosition: Coord | null;
  skillUsesLeft: number | null;
  consecutiveLeCount: number;
  invincibleTurns: number;
  footStrengthUsedLastTurn: boolean;
  extraTurns: number;
  stunSkipTurns: number;
  inDuel: boolean;
  isAi: boolean;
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
  boardSize: 6 | 2;
  self: SelfObservation;
  players: PublicPlayerView[];
  mainOrder: string[];
  currentMainIndex: number;
  currentActorId: string | null;
  currentPickerId: string | null;
  duel: DuelObservation | null;
  /** 当前棋盘（主棋盘或死斗）上各玩家的位置认知；对手未知时为 candidates:null。 */
  beliefs: Record<string, PositionBelief>;
  /** 自己是否处于「补刀」待结算状态。 */
  pendingFinisher: boolean;
};

// ---------------------------------------------------------------------------
// 公开事件 → 位置认知（追踪器）
// ---------------------------------------------------------------------------

type Tracker = {
  context: 'main' | 'duel';
  main: Map<string, PositionBelief>;
  duel: Map<string, PositionBelief>;
};

function unknownBelief(): PositionBelief {
  return { candidates: null, exact: false };
}

function currentMap(tracker: Tracker): Map<string, PositionBelief> {
  return tracker.context === 'duel' ? tracker.duel : tracker.main;
}

function currentContextSize(tracker: Tracker): number {
  return tracker.context === 'duel' ? DUEL_SIZE : BOARD_SIZE;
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

function resolveSkillId(state: GameState, playerId: string): SkillId | null {
  return state.players.find((player) => player.id === playerId)?.skillId ?? null;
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
      return;
    }

    case 'move_walkTwo': {
      // 出发位置公开；落点未知，但一定是恰好 2 步可达的格子（可拐弯/折返）。
      const candidates = twoStepDestinations(event.origin, size);
      map.set(event.actorId, { candidates, exact: candidates.length === 1 });
      return;
    }

    case 'move': {
      // 了 / 疾跑：落点未知。若此前恰好知道其确切位置，可按移动规则缩小范围；否则变为未知。
      const previous = map.get(event.actorId) ?? unknownBelief();
      let candidates: Coord[] | null = null;

      if (previous.exact && previous.candidates && previous.candidates.length === 1) {
        const from = previous.candidates[0];
        if (event.kind === 'sprint') {
          candidates = allCoords(size).filter((coord) => manhattan(from, coord) <= 6);
        } else if (tracker.context === 'main' && resolveSkillId(state, event.actorId) === 'footStrength') {
          // 足力健的「了」可能是 1 格或 2 格；公开日志无法区分，取两种可能性的并集。
          const seen = new Set<string>();
          const union: Coord[] = [];
          for (const coord of [...oneStepDestinations(from, size), ...twoStepDestinations(from, size)]) {
            const key = coordKey(coord);
            if (!seen.has(key)) {
              seen.add(key);
              union.push(coord);
            }
          }
          candidates = union;
        } else {
          candidates = oneStepDestinations(from, size);
        }
      }

      map.set(event.actorId, {
        candidates,
        exact: candidates !== null && candidates.length === 1,
      });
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
  }
}

/** 重放全部公开事件，得到主棋盘/死斗两张地图上的位置认知。 */
function replayPublicEvidence(state: GameState): Tracker {
  const tracker: Tracker = { context: 'main', main: new Map(), duel: new Map() };
  for (const entry of state.publicLog) {
    if (entry.event) applyEvent(state, tracker, entry.event);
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
  const boardSize: 6 | 2 = inDuelContext ? DUEL_SIZE : BOARD_SIZE;

  const picker = getCurrentPicker(state);
  let active: PlayerState | null = null;
  if (state.phase === 'normal' || (state.phase === 'duel' && state.duel?.stage === 'active')) {
    active = getCurrentPlayer(state);
  }

  const tracker = replayPublicEvidence(state);
  const activeMap = tracker.context === 'duel' ? tracker.duel : tracker.main;

  const beliefs: Record<string, PositionBelief> = {};
  for (const player of state.players) {
    if (player.id === self.id) {
      const ownPos = activePosition(player);
      beliefs[player.id] = ownPos
        ? { candidates: [{ ...ownPos }], exact: true }
        : unknownBelief();
      continue;
    }
    beliefs[player.id] = cloneBelief(activeMap.get(player.id) ?? unknownBelief());
  }

  const selfActive = activePosition(self);
  const selfView: SelfObservation = {
    id: self.id,
    name: self.name,
    skillId: self.skillId,
    alive: self.alive,
    hp: self.hp,
    activePosition: selfActive ? { ...selfActive } : null,
    mainPosition: self.position ? { ...self.position } : null,
    duelPosition: self.duelPosition ? { ...self.duelPosition } : null,
    skillUsesLeft: self.skillUsesLeft,
    consecutiveLeCount: self.consecutiveLeCount,
    invincibleTurns: self.invincibleTurns,
    footStrengthUsedLastTurn: self.footStrengthUsedLastTurn,
    extraTurns: self.extraTurns,
    stunSkipTurns: self.stunSkipTurns,
    inDuel: self.inDuel,
    isAi: self.isAi,
  };

  const players: PublicPlayerView[] = state.players.map((player) => ({
    id: player.id,
    name: player.name,
    skillId: player.skillId,
    alive: player.alive,
    hp: player.hp,
    isSelf: player.id === self.id,
    isAi: player.isAi,
    inDuel: player.inDuel,
  }));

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
    pendingFinisher: state.phase === 'normal' && state.pendingFinisher?.playerId === self.id,
  };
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
