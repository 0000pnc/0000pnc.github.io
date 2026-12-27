/**
 * staffAi.ts — 制杖模式（v3.1）困难 AI（v3.2 强化）。
 *
 * 信息对称：AI 只读取公开信息（公开的杖与归属、公开日志与公开事件、自己的真实位置与血量；
 * 所有玩家的存活与血量由公开日志可推导），并通过公开事件维护每名对手的「可能位置集合」。
 * 不读取任何对手的隐藏真实位置。
 *
 * 策略要点（v3.2）：
 * - 用公开可能位置集合采样多个「信念世界」（determinization），在每个世界中用真实规则模拟候选行动，
 *   再按公开可观察的局面评估求平均：期望击杀/扣血、自身安全（尤其避免站在高度 ≥ 2 的格子上被拆杖秒杀）、
 *   杖的控制与机动性、暴露出对手坐标的信息收益等；
 * - 候选行动过滤：不攻击/诅咒/拆杖对手不可能所在的格子、不拆空塔、不拆自己脚下的塔、
 *   不在已有杖的格子上叠高；**低命中率的「盲猜攻击」在开局与中局被过滤**（对手可能位置 ≥ 5 格时
 *   不把一步浪费在 1/5 以下命中率的猜测上），优先用制杖（既是搜索也是建设）、走位与藏身经营局面，
 *   随回合数增长逐步放开猜测以保证对局收束；
 * - 自身暴露管理：从公开事件推导「对手眼中的自己」（公开可能集合），行动后若自己的公开可能集合很小
 *   （尤其半血时）会被重罚——被公开坐标命中后及时用隐藏移动（了 / 走 2 步）脱离；
 * - 二层对抗搜索：对候选中最有价值的行动，模拟下一位对手基于**其自身公开信念的期望**选择最佳回应
 *   （对手在若干「诱饵世界」上评估每个候选行动的平均收益，再在真实世界中结算该行动——对手不会
 *   偷看我们的真实位置来「神猜」），避免走出让对手下回合必杀或暴露破绽的棋；
 * - 强制「了」落点也通过同样的信念世界评估选择，优先高度 1 的自有杖格与安全位置。
 */

import {
  Coord,
  allCoords,
  coordKey,
  coordsEqual,
  isInsideBoard,
  orthogonalNeighbors,
  parseCoord,
} from '../engine/state';
import {
  StaffAction,
  StaffLogEntry,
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

/** 一步评估的信念世界数量。 */
const WORLD_COUNT = 36;
/** 强制「了」落点评估的信念世界数量。 */
const FORCED_LE_WORLDS = 24;
/** 根行动束搜索：一步评分最高的若干行动 + 每个行动类别的最优行动（保证走位、制杖等经营行动进入搜索）。 */
const SEARCH_TOP = 4;
/** 二层搜索使用的信念世界数量。 */
const SEARCH_WORLDS = 14;
/** 对手回应评估时，按对手自身信念重采样其他玩家位置的诱饵世界数量（避免对手「神猜」真实位置）。 */
const REPLY_DECOY_SAMPLES = 2;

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

/** 根据公开事件重建每名玩家的可能位置集合（logs 缺省为 state.publicLog）。 */
function buildBeliefs(state: StaffState, logs?: readonly StaffLogEntry[]): Beliefs {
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

  for (const entry of logs ?? state.publicLog ?? []) {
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
          // 空地制杖只会暴露「其他」玩家：若该格原本是空地且没有暴露任何其他玩家，
          // 说明其他存活玩家都不在该格（制杖者本人仍可能在）。
          if (ev.wasEmpty === true && ev.exposedIds.length === 0) {
            for (const [playerId, set] of beliefs) {
              if (playerId !== ev.actorId) set.delete(targetKey);
            }
          }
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

/** 行动者视角下每名存活对手的可能位置集合（只使用公开日志）。 */
function opponentBeliefs(state: StaffState, actorId: string, logs?: readonly StaffLogEntry[]): OpponentBelief[] {
  const beliefs = buildBeliefs(state, logs);
  return state.players
    .filter((player) => player.alive && player.id !== actorId)
    .map((player) => ({ player, possible: beliefCoords(beliefs, player.id) }));
}

/** 其他人眼中的某玩家（公开可能位置集合的键）；用于评估自己行动后的暴露程度。 */
function publicBeliefKeysFor(
  state: StaffState,
  playerId: string,
  logs: readonly StaffLogEntry[],
): Set<string> {
  const beliefs = buildBeliefs(state, logs);
  const keys = beliefs.get(playerId);
  if (keys && keys.size > 0) return keys;
  return new Set(staffCoords().map(coordKey));
}

/** 任意一名对手位于该格的估计概率（各对手独立、在其可能位置集合上均匀）。 */
function hitProbabilityAt(beliefs: OpponentBelief[], coord: Coord): number {
  const key = coordKey(coord);
  let miss = 1;
  for (const info of beliefs) {
    const size = info.possible.length;
    if (size <= 0) continue;
    if (info.possible.some((cell) => coordKey(cell) === key)) miss *= 1 - 1 / size;
  }
  return 1 - miss;
}

/**
 * 允许「猜测性攻击/诅咒/拆杖」的最低命中率：
 * - 开局与中局（回合 < 18）：至少 25%（1v1 时对手可能位置 ≤ 4 格），避免把一步浪费在低命中率盲猜上，
 *   优先用制杖（既能抓人又能建立自己的高度 1 安全屋）、走位与藏身经营局面；
 * - 回合 ≥ 18：放宽到 12%；回合 ≥ 28：完全放开（配合长局进攻压力，保证对局收束）。
 */
function minGuessProbability(turnNumber: number): number {
  if (turnNumber >= 28) return 0;
  if (turnNumber >= 18) return 0.12;
  return 0.25;
}

/** 候选行动的公开信息约束：可能位置并集、确定有对手的格子、行动者自己所在格。 */
type ActionConstraints = {
  possibleKeys: Set<string>;
  certainKeys: Set<string>;
  selfKey: string;
};

function buildConstraints(
  state: StaffState,
  actorId: string,
  beliefs: OpponentBelief[],
): ActionConstraints {
  const possibleKeys = new Set<string>();
  const certainKeys = new Set<string>();
  for (const info of beliefs) {
    const keys = new Set(info.possible.map(coordKey));
    for (const key of keys) possibleKeys.add(key);
    if (keys.size === 1) {
      for (const key of keys) certainKeys.add(key);
    }
  }
  const self = state.players.find((player) => player.id === actorId);
  return { possibleKeys, certainKeys, selfKey: self?.position ? coordKey(self.position) : '' };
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
  const livingOpponentIds = new Set(livingOpponents.map((player) => player.id));

  // 击杀与血量价值：自己血量权重更高；残血对手（0.5 血）可被任意距离的诅咒收割，额外加价。
  score += (opponents.length - livingOpponents.length) * 16_000;
  for (const opponent of livingOpponents) {
    score += (1 - opponent.hp) * 5_200;
    if (opponent.hp <= 0.5) score += 1_100;
  }
  score -= (1 - actor.hp) * 6_600;
  if (actor.hp <= 0.5 && livingOpponents.length > 0) score -= 650;

  const actorPos = actor.position;
  let ownStaff = 0;
  let ownHeightOne = 0;
  let ownStacked = 0;
  let oppHeightOne = 0;
  let oppStacked = 0;
  for (const coord of staffCoords()) {
    const owners = staffCellOwners(state, coord);
    if (owners.length === 0) continue;
    const mine = owners.filter((id) => id === actorId).length;
    if (mine > 0) {
      ownStaff += mine;
      if (owners.length === 1) ownHeightOne += 1;
      if (owners.length >= 2) ownStacked += 1;
    } else if (owners.some((id) => livingOpponentIds.has(id))) {
      // 对手的杖：高度 1 的对方杖格为对手提供安全屋（我们无法站上去、0 高时也无法普攻到），计入对手资产。
      if (owners.length === 1) oppHeightOne += 1;
      else oppStacked += 1;
    }
  }
  // 高度 1 的自有杖格：是安全屋（0 高对手无法普攻、制杖无法暴露、拆杖够不到），价值高于普通杖。
  score += ownStaff * 68 + ownHeightOne * 112 - ownStacked * 140;
  score -= oppHeightOne * 36 + oppStacked * 10;

  if (actorPos) {
    const ownHeight = staffCellHeight(state, actorPos);
    const ownersHere = staffCellOwners(state, actorPos);
    if (ownHeight >= 2) {
      // 站在高度 ≥ 2 的格子上会被任何存活对手的「拆杖」直接杀死。
      if (livingOpponents.length > 0) score -= 3_200;
    } else if (ownHeight === 1 && ownersHere.includes(actorId)) {
      score += 380;
    }
    const centerDist = Math.abs(actorPos.row - 2) + Math.abs(actorPos.col - 1);
    score += (2 - centerDist) * 18;
  }

  // 机动性：合法移动与制杖落点数量（可到达的空地 / 自有高度 1 杖格）。
  const le = getStaffLeDestinations(state, actorId).length;
  const walkTwo = getStaffWalkTwoDestinations(state, actorId).length;
  const emptyCraft = getStaffCraftTargets(state, actorId).filter(
    (coord) => staffCellHeight(state, coord) === 0,
  ).length;
  score += le * 28 + walkTwo * 17 + emptyCraft * 10;
  if (actor.consecutiveLeCount >= 2) score -= 70;

  // 本步公开的新信息（仅在模拟状态中 publicLog 只包含本步新增日志）
  for (const entry of state.publicLog ?? []) {
    for (const ev of entry.events ?? []) {
      if (ev.type === 'staff_reveal' && ev.playerId !== actorId) score += 260;
    }
  }
  return score;
}

/**
 * 行动后的「自身暴露惩罚」：从公开事件看，对手眼中的自己剩余可能位置越少（越容易被猜中），
 * 越容易被诅咒（半血直接致死）或定点攻击命中。半血惩罚更重；长局逐步衰减以避免无限避险。
 */
function exposurePenaltyValue(
  exposure: number,
  actor: StaffPlayer | undefined,
  turnNumber: number,
): number {
  if (!actor || !actor.alive) return 0;
  const patience = Math.max(0.3, 1 - Math.max(0, turnNumber - 20) * 0.018);
  const base = actor.hp <= 0.5 ? 4_600 : 1_500;
  return exposure * base * patience;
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

/** 猜测性攻击/诅咒/拆杖的命中率约束（只在行动者自己的候选生成中使用）。 */
type GuessLimit = {
  minProb: number;
  hitProbAt: (coord: Coord) => number;
};

/**
 * 枚举全部合法行动；提供 constraints 时按公开可能位置集合过滤「明知无效」或「自伤」的行动：
 * - 普通攻击 / 诅咒：只考虑对手可能所在的格子；自己所在格只有在确定有对手时才允许（否则会自杀/自伤）；
 * - 当提供 guessLimit 时，对非自己格的普通攻击 / 诅咒 / 拆杖还要求命中率不低于下限（避免盲猜浪费一步）；
 * - 制杖：只在空格上制杖（已有杖的格子叠高只会送给对手拆杖机会）；
 * - 拆杖：只拆对手可能所在的塔，且绝不拆自己脚下的塔（拆杖会杀死站在该格的所有人）。
 */
function enumerateStaffActions(
  state: StaffState,
  actor: StaffPlayer,
  constraints?: ActionConstraints,
  guessLimit?: GuessLimit,
): StaffAction[] {
  const actions: StaffAction[] = [];
  const push = (action: StaffAction): void => {
    actions.push(action);
  };
  const possible = constraints?.possibleKeys;
  const certain = constraints?.certainKeys;
  const selfKey = constraints?.selfKey ?? '';
  const targetAllowed = (key: string): boolean => {
    if (!possible) return true;
    if (key === selfKey) return certain?.has(key) === true;
    return possible.has(key);
  };
  const guessAllowed = (target: Coord): boolean => {
    if (!guessLimit) return true;
    const key = coordKey(target);
    if (constraints && key === selfKey) return true; // 自己格由 targetAllowed 的「确定有对手」规则约束
    return guessLimit.hitProbAt(target) + 1e-9 >= guessLimit.minProb;
  };

  for (const to of getStaffLeDestinations(state, actor.id)) push({ type: 'le', to: { ...to } });
  for (const to of getStaffWalkTwoDestinations(state, actor.id)) {
    push({ type: 'walkTwo', to: { ...to } });
  }
  for (const target of getStaffNormalAttackTargets(state, actor.id)) {
    if (!targetAllowed(coordKey(target)) || !guessAllowed(target)) continue;
    push({ type: 'normalAttack', target: { ...target } });
  }
  for (const target of staffCoords()) {
    if (!targetAllowed(coordKey(target)) || !guessAllowed(target)) continue;
    push({ type: 'curse', target: { ...target } });
  }
  for (const target of getStaffCraftTargets(state, actor.id)) {
    if (staffCellHeight(state, target) > 0) continue;
    push({ type: 'craftStaff', target: { ...target } });
  }
  for (const target of getStaffDismantleTargets(state)) {
    if (actor.position && coordsEqual(actor.position, target)) continue;
    if (possible && !possible.has(coordKey(target))) continue;
    if (!guessAllowed(target)) continue;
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

/** 在克隆状态中按「对手相信的其他玩家位置分布」重新采样其他存活玩家的位置（用于对手回应的诱饵世界）。 */
function sampleDecoyWorld(
  source: StaffState,
  beliefList: OpponentBelief[],
  rng: Rng,
): StaffState {
  const decoy = cloneWorld(source);
  for (const info of beliefList) {
    const coord = info.possible[Math.floor(rng() * info.possible.length)] ?? info.possible[0];
    const target = decoy.players.find((player) => player.id === info.player.id);
    if (target) target.position = { ...coord };
  }
  return decoy;
}

/**
 * 在单个采样世界中模拟「下一名对手的最佳回应」：
 * - 对手只按自己的公开信息（公开日志 + 本步新增公开事件）维护其他玩家的可能位置集合；
 * - 对手在若干「诱饵世界」上评估每个候选行动的平均收益（其他玩家的位置按对手自己的可能位置集合
 *   重新采样，**不使用采样世界里的真实位置**），据此选出其认为最优的行动；
 * - 再把这个被选中的行动放回真实的采样世界中结算：若对手猜错我们的位置，攻击/诅咒就会落空。
 *   这样既不会让对手「神猜」隐藏位置，也能正确体现「位置已暴露时会被对手稳定击杀」。
 */
function simulateOpponentReplyInWorld(
  stateAfterActor: StaffState,
  rootLog: readonly StaffLogEntry[],
  rng: Rng,
): StaffState {
  if (stateAfterActor.phase === 'gameOver') return stateAfterActor;
  let next: StaffPlayer;
  try {
    next = getStaffCurrentPlayer(stateAfterActor);
  } catch {
    return stateAfterActor;
  }
  if (!next.alive || !next.position) return stateAfterActor;
  const mergedLog = [...rootLog, ...stateAfterActor.publicLog];
  const opponentBeliefList = opponentBeliefs(stateAfterActor, next.id, mergedLog);
  const opponentActions = enumerateStaffActions(
    stateAfterActor,
    next,
    buildConstraints(stateAfterActor, next.id, opponentBeliefList),
  );
  if (opponentActions.length === 0) return stateAfterActor;

  const decoys: StaffState[] = [];
  for (let i = 0; i < REPLY_DECOY_SAMPLES; i += 1) {
    decoys.push(sampleDecoyWorld(stateAfterActor, opponentBeliefList, rng));
  }

  let bestAction: StaffAction | null = null;
  let bestScore = -Infinity;
  for (const action of opponentActions) {
    let total = 0;
    let count = 0;
    for (const decoyBase of decoys) {
      const sim = cloneWorld(decoyBase);
      sim.publicLog = []; // 只统计对手本步新增的公开事件
      const result = applyStaffAction(sim, action);
      if (!result.ok) continue;
      resolveSimulatedForcedLe(sim);
      total += evaluateStaffState(sim, next.id);
      count += 1;
    }
    if (count === 0) continue;
    const score = total / count + rng() * 1.2;
    if (score > bestScore) {
      bestScore = score;
      bestAction = action;
    }
  }
  if (!bestAction) return stateAfterActor;

  // 对手按其信念期望选择行动；在真实（采样）世界中结算实际结果。
  const actual = cloneWorld(stateAfterActor);
  actual.publicLog = [];
  const applied = applyStaffAction(actual, bestAction);
  if (!applied.ok) return stateAfterActor;
  resolveSimulatedForcedLe(actual);
  return actual;
}

/**
 * 困难 AI 选择一个合法行动：
 * 1. 使用公开可能位置集合过滤候选行动（不打不可能格、不拆空塔、不叠高自困），
 *    并过滤命中率过低的盲猜攻击/诅咒/拆杖（优先经营制杖、走位与藏身）；
 * 2. 枚举全部有意义的行动，在信念采样世界上模拟并用公开局面评分做一步评估
 *    （附加「自身公开暴露」惩罚：位置越容易被对手猜中越危险，半血时尤甚）；
 * 3. 取一步评分最高的若干行动进入二层束搜索：对每个采样世界模拟下一名对手基于其自身信念的最佳回应，
 *    再以对手回应后的局面评分作为该行动的主要价值（极小极大），避免走出让对手下回合必杀的棋。
 */
export function chooseStaffAction(state: StaffState, rng: Rng = Math.random): StaffAction | null {
  if (state.phase !== 'normal' || state.pendingForcedLe.length > 0) return null;
  const actor = getStaffCurrentPlayer(state);
  if (!actor.alive || !actor.position) return null;
  const rootLog = state.publicLog ?? [];
  const beliefs = opponentBeliefs(state, actor.id);
  const constraints = buildConstraints(state, actor.id, beliefs);
  const guessLimit: GuessLimit = {
    minProb: minGuessProbability(state.turnNumber),
    hitProbAt: (coord) => hitProbabilityAt(beliefs, coord),
  };
  const filtered = enumerateStaffActions(state, actor, constraints, guessLimit);
  // 过滤后若确实没有任何候选（例如被堵死且没有空位制杖），退回全部合法行动，保证不会卡住。
  const actions = filtered.length > 0 ? filtered : enumerateStaffActions(state, actor, constraints);
  if (actions.length === 0) return null;

  const worlds: StaffState[] = [];
  for (let i = 0; i < WORLD_COUNT; i += 1) {
    worlds.push(buildBeliefWorld(state, actor.id, beliefs, rng));
  }

  // 一步评估（全部候选行动）：局面分 − 自身公开暴露惩罚
  const onePly: Array<{ action: StaffAction; score: number }> = [];
  for (const action of actions) {
    let total = 0;
    let count = 0;
    for (const world of worlds) {
      const sim = cloneWorld(world);
      const result = applyStaffAction(sim, action);
      if (!result.ok) continue;
      resolveSimulatedForcedLe(sim);
      let value = evaluateStaffState(sim, actor.id);
      if (sim.phase !== 'gameOver') {
        const selfAfter = sim.players.find((player) => player.id === actor.id);
        if (selfAfter && selfAfter.alive) {
          const mergedLog = [...rootLog, ...(sim.publicLog ?? [])];
          const publicBelief = publicBeliefKeysFor(sim, actor.id, mergedLog);
          value -= exposurePenaltyValue(1 / Math.max(1, publicBelief.size), selfAfter, state.turnNumber);
        }
      }
      total += value;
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
          finalState = simulateOpponentReplyInWorld(sim, rootLog, rng);
        }
      }
      total += evaluateStaffState(finalState, actor.id);
      count += 1;
    }
    const lookaheadScore = count > 0 ? total / count : entry.score;
    return {
      action: entry.action,
      value: lookaheadScore * 0.74 + entry.score * 0.26 + rng() * 1.5,
    };
  });
  valued.sort((a, b) => b.value - a.value);
  return valued[0]?.action ?? onePly[0].action;
}

export const _staffAiHelpers = {
  buildBeliefs,
  buildConstraints,
  enumerateStaffActions,
  evaluateStaffState,
  chooseForcedLeQuick,
  opponentBeliefs,
  hitProbabilityAt,
  minGuessProbability,
  publicBeliefKeysFor,
};

// 保留导出以防外部引用
export { isInsideBoard, isStaffStandable };
