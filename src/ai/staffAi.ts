/**
 * staffAi.ts — 制杖模式（v3.1）困难 AI（v3.1 强化）。
 *
 * 信息对称：AI 只读取公开信息（公开的杖与归属、公开日志与公开事件、自己的真实位置与血量；
 * 所有玩家的存活与血量由公开日志可推导），并通过公开事件维护每名对手的「可能位置集合」。
 * 不读取任何对手的隐藏真实位置。
 *
 * 强化要点：
 * - 用可能位置集合采样多个「信念世界」（determinization），在每个世界中用真实规则模拟候选行动
 *   （包括制杖暴露 → 对手强制「了」→ 可能的无落点死亡、拆杖/攻击/诅咒/移动），再按公开可观察的
 *   局面评估求平均：期望击杀/扣血、自身安全（尤其避免站在高度 ≥ 2 的格子上被拆杖秒杀）、
 *   杖的控制与机动性、暴露出对手坐标的信息收益等；
 * - 枚举全部合法行动（了 / 走 2 步 / 普通攻击 / 诅咒 / 制杖 / 拆杖），不再依赖手写小权重导致的短视；
 * - 强制「了」落点也通过同样的信念世界评估选择，优先高度 1 的自有杖格与安全位置。
 */

import {
  Coord,
  allCoords,
  coordKey,
  isInsideBoard,
  orthogonalNeighbors,
  parseCoord,
} from '../engine/state';
import {
  StaffAction,
  StaffPlayer,
  StaffState,
  applyStaffAction,
  canStaffStep,
  getStaffCraftTargets,
  getStaffCurrentPlayer,
  getStaffDismantleTargets,
  getStaffForcedLeDestinations,
  getStaffLeDestinations,
  getStaffNormalAttackTargets,
  getStaffWalkTwoDestinations,
  isStaffStandable,
  resolveStaffForcedLe,
  staffCellHeight,
  staffCellOwners,
} from '../engine/staff';

export type Rng = () => number;

type Beliefs = Map<string, Set<string>>;

const WORLD_COUNT = 24;
const FORCED_LE_WORLDS = 18;
/** 根行动束搜索：一步评分最高的若干行动 + 每个行动类别的最优行动（保证走位等防守行动进入搜索）。 */
const SEARCH_TOP = 4;
const SEARCH_WORLDS = 14;

function staffCoords(): Coord[] {
  return allCoords(3);
}

function coordFromKey(key: string): Coord | null {
  return parseCoord(key);
}

function cloneStaffForSim(state: StaffState): StaffState {
  return structuredClone({
    ...state,
    replay: [],
    publicLog: [],
    privateLogs: {},
    boardMarks: [],
  });
}

// ---------------------------------------------------------------------------
// 公开信息 → 对手可能位置集合
// ---------------------------------------------------------------------------

/** 根据公开事件重建每名玩家的可能位置集合。 */
function buildBeliefs(state: StaffState): Beliefs {
  const allKeys = staffCoords().map(coordKey);
  const beliefs: Beliefs = new Map();
  for (const player of state.players) beliefs.set(player.id, new Set(allKeys));
  const nearTargetKeys = (target: Coord): string[] =>
    staffCoords()
      .filter(
        (coord) =>
          Math.abs(coord.row - target.row) <= 1 && Math.abs(coord.col - target.col) <= 1,
      )
      .map(coordKey);

  for (const entry of state.publicLog ?? []) {
    for (const ev of entry.events ?? []) {
      switch (ev.type) {
        case 'staff_le': {
          const current = beliefs.get(ev.actorId);
          if (!current) break;
          const next = new Set<string>();
          for (const key of current) {
            const from = coordFromKey(key);
            if (!from) continue;
            for (const to of orthogonalNeighbors(from, 3)) {
              if (canStaffStep(state, ev.actorId, from, to)) next.add(coordKey(to));
            }
          }
          if (next.size > 0) beliefs.set(ev.actorId, next);
          break;
        }
        case 'staff_walkTwo': {
          beliefs.set(ev.actorId, new Set(ev.destinations.map(coordKey)));
          break;
        }
        case 'staff_cell_empty': {
          const targetKey = coordKey(ev.target);
          for (const [playerId, set] of beliefs) {
            if (playerId !== ev.actorId) set.delete(targetKey);
          }
          if (ev.actorAtTarget) {
            beliefs.set(ev.actorId, new Set([targetKey]));
          } else {
            beliefs.get(ev.actorId)?.delete(targetKey);
          }
          break;
        }
        case 'staff_hit': {
          const targetKey = coordKey(ev.target);
          const hitIds = new Set(ev.hitIds);
          for (const [playerId, set] of beliefs) {
            if (hitIds.has(playerId)) {
              beliefs.set(playerId, new Set([targetKey]));
            } else if (playerId !== ev.actorId) {
              set.delete(targetKey);
            }
          }
          break;
        }
        case 'staff_reveal': {
          beliefs.set(ev.playerId, new Set([coordKey(ev.coord)]));
          break;
        }
        case 'staff_forced_le': {
          beliefs.set(
            ev.playerId,
            ev.died ? new Set<string>() : new Set(ev.destinations.map(coordKey)),
          );
          break;
        }
        case 'staff_craft': {
          const targetKey = coordKey(ev.target);
          for (const id of ev.exposedIds) beliefs.set(id, new Set([targetKey]));
          // 制杖目标必须在自己脚下或周围 8 格 → 制杖者位于目标周围 9 格内
          const actorSet = beliefs.get(ev.actorId);
          if (actorSet) {
            const near = new Set(nearTargetKeys(ev.target));
            const filtered = [...actorSet].filter((key) => near.has(key));
            if (filtered.length > 0) beliefs.set(ev.actorId, new Set(filtered));
          }
          break;
        }
        case 'staff_dismantle': {
          const targetKey = coordKey(ev.target);
          const killed = new Set(ev.killedIds);
          for (const id of killed) beliefs.set(id, new Set([targetKey]));
          for (const [playerId, set] of beliefs) {
            if (!killed.has(playerId)) set.delete(targetKey);
          }
          break;
        }
        default:
          break;
      }
    }
  }
  return beliefs;
}

function beliefCoords(beliefs: Beliefs, playerId: string): Coord[] {
  const keys = beliefs.get(playerId);
  const coords: Coord[] = [];
  if (keys) {
    for (const key of keys) {
      const coord = coordFromKey(key);
      if (coord) coords.push(coord);
    }
  }
  if (coords.length > 0) return coords;
  return staffCoords();
}

type OpponentBelief = { player: StaffPlayer; possible: Coord[] };

function opponentBeliefs(state: StaffState, actorId: string): OpponentBelief[] {
  const beliefs = buildBeliefs(state);
  return state.players
    .filter((player) => player.alive && player.id !== actorId)
    .map((player) => ({ player, possible: beliefCoords(beliefs, player.id) }));
}

/** 在克隆状态中用信念集合随机采样对手位置（不读取真实隐藏位置）。 */
function buildBeliefWorld(
  state: StaffState,
  actorId: string,
  beliefs: OpponentBelief[],
  rng: Rng,
): StaffState {
  void actorId;
  const world = cloneStaffForSim(state);
  for (const info of beliefs) {
    const coord = info.possible[Math.floor(rng() * info.possible.length)] ?? info.possible[0];
    const target = world.players.find((player) => player.id === info.player.id);
    if (target) target.position = { ...coord };
  }
  return world;
}

/** 若存在多个可能世界，克隆一个已采样的世界用于模拟。 */
function cloneWorld(world: StaffState): StaffState {
  return structuredClone(world);
}

// ---------------------------------------------------------------------------
// 局面评估（只使用公开信息 + 自己的真实状态）
// ---------------------------------------------------------------------------

function evaluateStaffState(state: StaffState, actorId: string): number {
  const actor = state.players.find((player) => player.id === actorId);
  if (!actor) return -1_000_000;
  if (state.phase === 'gameOver') {
    if (state.result === 'winner') {
      return state.winnerIds.includes(actorId) ? 1_000_000 : -1_000_000;
    }
    return state.result === 'draw' ? (actor.alive ? -120_000 : -280_000) : 0;
  }
  if (!actor.alive) return -900_000;

  let score = 0;
  const opponents = state.players.filter((player) => player.id !== actorId);
  const livingOpponents = opponents.filter((player) => player.alive);
  score += (opponents.length - livingOpponents.length) * 14_000;
  for (const opponent of livingOpponents) score += (1 - opponent.hp) * 4_000;
  score -= (1 - actor.hp) * 4_600;

  const actorPos = actor.position;
  let ownStaff = 0;
  let safeHighCells = 0;
  for (const coord of staffCoords()) {
    const owners = staffCellOwners(state, coord);
    ownStaff += owners.filter((id) => id === actorId).length;
    if (owners.length >= 2 && !(actorPos && coord.row === actorPos.row && coord.col === actorPos.col)) {
      safeHighCells += 1;
    }
  }
  score += ownStaff * 62;
  if (livingOpponents.length > 0) score += Math.min(safeHighCells, 3) * 48;

  if (actorPos) {
    const ownHeight = staffCellHeight(state, actorPos);
    const ownersHere = staffCellOwners(state, actorPos);
    if (ownHeight >= 2) {
      // 站在高度 ≥ 2 的格子上会被任何存活对手的「拆杖」直接杀死
      if (livingOpponents.length > 0) score -= 900;
    } else if (ownHeight === 1 && ownersHere.includes(actorId)) {
      score += 170; // 自己的杖、高度 1：安全且拥有高度优势
    }
    const centerDist = Math.abs(actorPos.row - 2) + Math.abs(actorPos.col - 1);
    score += (2 - centerDist) * 22;
  }

  const le = getStaffLeDestinations(state, actorId).length;
  const walkTwo = getStaffWalkTwoDestinations(state, actorId).length;
  const attacks = getStaffNormalAttackTargets(state, actorId).length;
  score += le * 28 + walkTwo * 18 + attacks * 15;
  if (actor.consecutiveLeCount >= 2) score -= 35;

  // 本步公开的新信息（仅在模拟状态中 publicLog 只包含本步新增日志）
  for (const entry of state.publicLog ?? []) {
    for (const ev of entry.events ?? []) {
      if (ev.type === 'staff_reveal' && ev.playerId !== actorId) score += 135;
      if (ev.type === 'staff_cell_empty' && ev.actorId === actorId) score += 8;
    }
  }
  return score;
}

// ---------------------------------------------------------------------------
// 模拟与枚举
// ---------------------------------------------------------------------------

/** 模拟世界中其他玩家的强制「了」快速策略（只使用公开的杖信息与自身已知位置）。 */
function chooseForcedLeQuick(state: StaffState, playerId: string): Coord | null {
  const options = getStaffForcedLeDestinations(state, playerId);
  if (options.length === 0) return null;
  let best = options[0];
  let bestScore = -Infinity;
  for (const coord of options) {
    const height = staffCellHeight(state, coord);
    const centerDist = Math.abs(coord.row - 2) + Math.abs(coord.col - 1);
    const score =
      (height === 0 ? 12 : height === 1 ? 20 : 1) - centerDist * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = coord;
    }
  }
  return { ...best };
}

function resolveSimulatedForcedLe(state: StaffState): void {
  let guard = 0;
  while (
    state.pendingForcedLe.length > 0 &&
    state.phase !== 'gameOver' &&
    guard < 16
  ) {
    guard += 1;
    const pending = state.pendingForcedLe[0];
    const to = chooseForcedLeQuick(state, pending.playerId);
    if (!to) break;
    const result = resolveStaffForcedLe(state, pending.playerId, to);
    if (!result.ok) break;
  }
}

function enumerateStaffActions(state: StaffState, actor: StaffPlayer): StaffAction[] {
  const actions: StaffAction[] = [];
  const push = (action: StaffAction): void => {
    actions.push(action);
  };
  for (const to of getStaffLeDestinations(state, actor.id)) push({ type: 'le', to: { ...to } });
  for (const to of getStaffWalkTwoDestinations(state, actor.id)) {
    push({ type: 'walkTwo', to: { ...to } });
  }
  for (const target of getStaffNormalAttackTargets(state, actor.id)) {
    push({ type: 'normalAttack', target: { ...target } });
  }
  for (const target of staffCoords()) push({ type: 'curse', target: { ...target } });
  for (const target of getStaffCraftTargets(state, actor.id)) {
    push({ type: 'craftStaff', target: { ...target } });
  }
  for (const target of getStaffDismantleTargets(state)) {
    push({ type: 'dismantleStaff', target: { ...target } });
  }
  return actions;
}

// ---------------------------------------------------------------------------
// 对外接口
// ---------------------------------------------------------------------------

/** 困难 AI 选位：偏好中心与边格（拥有更多制杖/攻击方向），但保留随机性。 */
export function chooseStaffStartPosition(
  state: StaffState,
  playerId: string,
  rng: Rng = Math.random,
): Coord {
  void state;
  void playerId;
  const coords = staffCoords();
  const weights = coords.map((coord) => {
    const center = coord.row === 2 && coord.col === 1;
    const edge = coord.row === 2 || coord.col === 1;
    return center ? 5 : edge ? 2 : 1;
  });
  const total = weights.reduce((sum, n) => sum + n, 0);
  let roll = rng() * total;
  for (let i = 0; i < coords.length; i += 1) {
    roll -= weights[i];
    if (roll <= 0) return { ...coords[i] };
  }
  return { ...coords[coords.length - 1] };
}

/**
 * 困难 AI 选择强制「了」落点：
 * 用公开信息（自己的公开坐标 + 公开的杖）与对手可能位置集合采样多个世界，
 * 评估每个合法落点后的局面；优先安全的高度 1 自有杖格与中心位置，避开高度 ≥ 2 的拆杖陷阱。
 */
export function chooseStaffForcedLe(
  state: StaffState,
  playerId: string,
  rng: Rng = Math.random,
): Coord | null {
  const options = getStaffForcedLeDestinations(state, playerId);
  if (options.length === 0) return null;
  if (options.length === 1) return { ...options[0] };

  const beliefs = opponentBeliefs(state, playerId);
  let best = options[0];
  let bestScore = -Infinity;
  const worlds: StaffState[] = [];
  for (let i = 0; i < FORCED_LE_WORLDS; i += 1) {
    const world = buildBeliefWorld(state, playerId, beliefs, rng);
    world.pendingForcedLe = [];
    world.resolvingCraft = false;
    world.craftActorId = null;
    worlds.push(world);
  }
  for (const dest of options) {
    let total = 0;
    for (const world of worlds) {
      const sim = cloneWorld(world);
      const self = sim.players.find((player) => player.id === playerId);
      if (!self) continue;
      self.position = { ...dest };
      total += evaluateStaffState(sim, playerId);
    }
    const score = total / worlds.length + rng() * 1.5;
    if (score > bestScore) {
      bestScore = score;
      best = dest;
    }
  }
  return { ...best };
}

/**
 * 在单个采样世界中模拟「下一名对手的最佳回应」：
 * 对手只按自己的公开信息评估（evaluateStaffState 不读取其他玩家真实位置），
 * 从全部合法行动中选择对自己最有利的一项。
 */
function simulateOpponentReplyInWorld(stateAfterActor: StaffState, rng: Rng): StaffState {
  if (stateAfterActor.phase === 'gameOver') return stateAfterActor;
  let next: StaffPlayer;
  try {
    next = getStaffCurrentPlayer(stateAfterActor);
  } catch {
    return stateAfterActor;
  }
  if (!next.alive || !next.position) return stateAfterActor;
  const opponentActions = enumerateStaffActions(stateAfterActor, next);
  if (opponentActions.length === 0) return stateAfterActor;

  let bestState = stateAfterActor;
  let bestScore = -Infinity;
  for (const action of opponentActions) {
    const sim = cloneWorld(stateAfterActor);
    const result = applyStaffAction(sim, action);
    if (!result.ok) continue;
    resolveSimulatedForcedLe(sim);
    const score = evaluateStaffState(sim, next.id) + rng() * 1.2;
    if (score > bestScore) {
      bestScore = score;
      bestState = sim;
    }
  }
  return bestState;
}

/**
 * 困难 AI 选择一个合法行动：
 * 1. 枚举全部合法行动，在信念采样世界上模拟并用公开局面评分做一步评估；
 * 2. 取一步评分最高的若干行动进入二层束搜索：对每个采样世界模拟下一名对手的最佳回应，
 *    再以对手回应后的局面评分作为该行动的主要价值（极小极大），避免走出让对手下回合必杀的棋。
 */
export function chooseStaffAction(state: StaffState, rng: Rng = Math.random): StaffAction | null {
  if (state.phase !== 'normal' || state.pendingForcedLe.length > 0) return null;
  const actor = getStaffCurrentPlayer(state);
  if (!actor.alive || !actor.position) return null;
  const actions = enumerateStaffActions(state, actor);
  if (actions.length === 0) return null;

  const beliefs = opponentBeliefs(state, actor.id);
  const worlds: StaffState[] = [];
  for (let i = 0; i < WORLD_COUNT; i += 1) {
    worlds.push(buildBeliefWorld(state, actor.id, beliefs, rng));
  }

  // 一步评估（全部合法行动）
  const onePly: Array<{ action: StaffAction; score: number }> = [];
  for (const action of actions) {
    let total = 0;
    let count = 0;
    for (const world of worlds) {
      const sim = cloneWorld(world);
      const result = applyStaffAction(sim, action);
      if (!result.ok) continue;
      resolveSimulatedForcedLe(sim);
      total += evaluateStaffState(sim, actor.id);
      count += 1;
    }
    if (count === 0) continue;
    onePly.push({ action, score: total / count + rng() * 2.2 });
  }
  if (onePly.length === 0) return actions[0];
  onePly.sort((a, b) => b.score - a.score);
  // 已经能确定获胜的行动直接选择，无需进入回应搜索
  if (onePly[0].score >= 900_000) return onePly[0].action;

  // 二层束搜索：行动者行动 → 对手最佳回应 → 局面评估（从行动者视角）
  // 束中同时保留整体一步评分最高的行动与每个类别的最优行动，避免纯避险/走位行动因一步评分偏低而被剪掉。
  const actionKey = (action: StaffAction): string => {
    if (action.type === 'le' || action.type === 'walkTwo') return `${action.type}:${coordKey(action.to)}`;
    return `${action.type}:${coordKey(action.target)}`;
  };
  const beam: typeof onePly = [];
  const picked = new Set<string>();
  const addToBeam = (entry: (typeof onePly)[number]): void => {
    const key = actionKey(entry.action);
    if (picked.has(key)) return;
    picked.add(key);
    beam.push(entry);
  };
  for (const entry of onePly.slice(0, SEARCH_TOP)) addToBeam(entry);
  for (const category of [
    'le',
    'walkTwo',
    'normalAttack',
    'curse',
    'craftStaff',
    'dismantleStaff',
  ] as const) {
    const bestOfCategory = onePly.find((entry) => entry.action.type === category);
    if (bestOfCategory) addToBeam(bestOfCategory);
  }
  const searchWorlds = worlds.slice(0, Math.min(SEARCH_WORLDS, worlds.length));
  const valued = beam.map((entry) => {
    let total = 0;
    let count = 0;
    for (const world of searchWorlds) {
      const sim = cloneWorld(world);
      const result = applyStaffAction(sim, entry.action);
      if (!result.ok) continue;
      resolveSimulatedForcedLe(sim);
      let finalState = sim;
      if (sim.phase !== 'gameOver') {
        let next: StaffPlayer | null = null;
        try {
          next = getStaffCurrentPlayer(sim);
        } catch {
          next = null;
        }
        if (next && next.id !== actor.id && next.alive) {
          finalState = simulateOpponentReplyInWorld(sim, rng);
        }
      }
      total += evaluateStaffState(finalState, actor.id);
      count += 1;
    }
    const lookaheadScore = count > 0 ? total / count : entry.score;
    return {
      action: entry.action,
      value: lookaheadScore * 0.72 + entry.score * 0.28 + rng() * 1.5,
    };
  });
  valued.sort((a, b) => b.value - a.value);
  return valued[0]?.action ?? onePly[0].action;
}

export const _staffAiHelpers = {
  buildBeliefs,
  evaluateStaffState,
  chooseForcedLeQuick,
};

// 保留导出以防外部引用
export { isInsideBoard, isStaffStandable };
