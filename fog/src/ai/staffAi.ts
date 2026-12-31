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
 * - 候选行动过滤：不攻击/诅咒/拆杖对手不可能所在的格子、不拆空塔、不拆自己脚下的塔；可在对手独占的
 *   相邻杖格叠杖（混合所有权、高度 +1）以打通「走 2 步」路线，但不在己方杖格或自己脚下叠高；
 *   **低命中率的「盲猜攻击」在开局与中局被过滤**（对手可能位置 ≥ 5 格时
 *   不把一步浪费在 1/5 以下命中率的猜测上），优先用制杖（既是搜索也是建设）、走位与藏身经营局面，
 *   随回合数增长逐步放开猜测以保证对局收束；
 * - **开局多样性**：每名玩家第一个自主行动不固定「在自己脚下制杖」，而是在脚下制杖、相邻空格制杖、
 *   先「了」一步、其他高价值行动之间按固定权重随机选择（可用方案按公开局面与 rng 决定），
 *   避免玩家读出「开局必在脚下立杖」的规律后直接诅咒该格；只影响开局第一步，后续仍按完整二层搜索决策；
 * - 自身暴露管理：从公开事件推导「对手眼中的自己」（公开可能集合），行动后与对手回应后若自己的
 *   公开可能集合很小（尤其半血时）都会被重罚——被公开坐标命中后及时用隐藏移动（了 / 走 2 步）脱离；
 *   连用两次「了」会让下一回合无法再「了」（被读过位置时失去主要脱离手段），也计入评估惩罚；
 * - 争夺「底盘」：中心 2b（×3）与十字格 1b/2a/2c/3b（×2）上的杖权重更高，既压缩对手可停留/制杖的
 *   范围，也给自己更多安全落点与机动方向；靠近中心的站位同样加分；
 * - 信念世界用**分层采样**：每名对手的每个可能位置在世界集合中出现次数尽量均等，
 *   避免「能近身秒杀的对手位置恰好没被抽中」导致评估剧烈摇摆；
 * - 二层对抗搜索：对候选中最有价值的行动，模拟下一位对手基于**其自身公开信念的期望**选择最佳回应
 *   （对手对每个目标按命中概率混合「命中世界」与「未命中世界」评估，再在真实采样世界结算——对手
 *   不会偷看我们的真实位置来「神猜」），避免走出让对手下回合必杀或暴露破绽的棋；
 * - 强制「了」落点也通过同样的信念世界评估选择，优先高度 1 的自有杖格与安全位置；
 * - 诅咒伤害 = 1 / 初始人数（2 人 0.5、3 人 1/3、4 人 0.25）：所有血量阈值都按「还需几次诅咒
 *   才能淘汰」判断（「再中一次诅咒即死」= 剩余血量 ≤ 1/初始人数），对手回应同样受命中率门槛约束
 *   （对手不会用低命中率的盲猜赌中我们，因此收割残血对手不会被误判为送死）；
 * - 行动合法性反推位置：按公开日志的时间顺序重建当时的杖分布；普通攻击（`via = 'normalAttack'`）
 *   命中/未命中后把行动者的可能位置收窄到「能合法攻击目标格」的相邻格（命中时含同格）——
 *   不再把诅咒/攻击浪费在对手不可能所在的格子上；
 * - 一层分只作微弱倾向（裁剪 ±4,000 后 × 0.1），主要决策交给包含对手回应与回应后暴露风险的二层评分，
 *   避免「一步击杀概率」盖过「对手回应会反杀」的风险；回应后若轮到自己且对手已进入即死血量，
 *   计入「先手收割奖励」，防止双方只走位不进攻。
 */

import {
  Coord,
  allCoords,
  coordKey,
  coordsEqual,
  isInsideBoard,
  manhattan,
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
  getStaffCurseDamage,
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
/** 二层搜索使用的信念世界数量（分层采样，世界数越多「对手可能恰好位于能秒杀我的格子」的方差越小）。 */
const SEARCH_WORLDS = 36;
/**
 * 一步评分只作为二层结果接近时的微弱倾向项：
 * 一步评估不含对手回应，却包含「击杀对手 +1,000,000 / 自己死亡 −1,000,000」这类终局分；
 * 若给它较高权重，会盖过二层推演里「对手回应后自己同样可能被一步击杀」的真实风险
 * （例如位置已暴露时留在原地赌一把诅咒，一步分 25%×1,000,000 = +250,000，二层其实约等于 0）。
 * 因此裁剪到 ±4,000 后再乘 0.1（最多影响 ±400 分），主要决策交给包含对手回应与回应后暴露风险的二层评分。
 */
const ONE_PLY_TIEBREAK_CLIP = 4_000;
const ONE_PLY_TIEBREAK_WEIGHT = 0.1;
/**
 * 「下一回合先手收割」奖励：对手回应结束后若轮到我们行动，且对手已处于「再中一次诅咒即死」的血量，
 * 任意距离的诅咒可以按我们对其位置的把握（1 / 可能位置数）直接结束对局。把它计入回应后局面，
 * 避免二层推演只看到「双方各扣半血、我掉血更多」而忽略「我先动手、下回合就能收割」的先手价值
 * （否则双方都会一直用「走 2 步」躲避，陷入互不进攻的僵局）。
 */
const NEXT_TURN_KILL_VALUE = 16_000;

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

  // 按公开日志的时间顺序维护「当时」的杖分布：全部制杖/拆杖都会写入公开日志，
  // 因此可以从空棋盘重建每个事件发生时刻的杖与高度，用它判断「了」是否合法、普通攻击能否够到目标。
  const staffMap: Record<string, string[]> = {};
  const staffView = { staff: staffMap } as unknown as StaffState;
  /**
   * 能从这个格位对 `target` 发动普通攻击的格位集合：
   * 自己所在格（仅当 allowSelf，即确实发生了命中/自伤时）或上下左右相邻格，
   * 且该格可被行动者停留（空地或自己的杖格）、高度不低于目标格。
   */
  const normalAttackOrigins = (actorId: string, target: Coord, allowSelf: boolean): Set<string> => {
    const targetHeight = staffCellHeight(staffView, target);
    const out = new Set<string>();
    const consider = (coord: Coord): void => {
      if (!isInsideBoard(coord, 3)) return;
      if (!isStaffStandable(staffView, actorId, coord)) return;
      if (staffCellHeight(staffView, coord) < targetHeight) return;
      out.add(coordKey(coord));
    };
    if (allowSelf) consider(target);
    for (const neighbor of orthogonalNeighbors(target, 3)) consider(neighbor);
    return out;
  };
  /** 用普通攻击合法性收窄行动者的可能位置；结果为空时保留原集合（旧回放/状态不一致时不做错误收窄）。 */
  const restrictActorByNormalAttack = (actorId: string, target: Coord, allowSelf: boolean): void => {
    const current = beliefs.get(actorId);
    if (!current) return;
    const allowed = normalAttackOrigins(actorId, target, allowSelf);
    const filtered = [...current].filter((key) => allowed.has(key));
    if (filtered.length > 0) beliefs.set(actorId, new Set(filtered));
  };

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
              if (canStaffStep(staffView, ev.actorId, from, to)) next.add(coordKey(to));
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
            // 普通攻击只能打自己或相邻格：攻击未命中 ⇒ 行动者必定在能合法攻击该格的相邻格上
            // （诅咒可以指向任意格，不提供位置信息）。
            if (ev.via === 'normalAttack') {
              restrictActorByNormalAttack(ev.actorId, ev.target, false);
            }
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
          if (ev.via === 'normalAttack') {
            // 普通攻击命中：行动者在目标格的相邻格，或与目标同格（攻击自己所在格并杀死同格其他玩家）。
            restrictActorByNormalAttack(ev.actorId, ev.target, true);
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
          // 本步制杖已生效：把杖记入按时间顺序重建的杖分布（供后续事件的合法位置判断）。
          (staffMap[targetKey] ??= []).push(ev.actorId);
          break;
        }
        case 'staff_dismantle': {
          const targetKey = coordKey(ev.target);
          const killed = new Set(ev.killedIds);
          for (const id of killed) beliefs.set(id, new Set([targetKey]));
          for (const [playerId, set] of beliefs) {
            if (!killed.has(playerId)) set.delete(targetKey);
          }
          delete staffMap[targetKey];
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

type OpponentBelief = {
  player: StaffPlayer;
  /** AI 决策使用的可能位置（根局面会剔除近期反复猜空的格子）。 */
  possible: Coord[];
  /**
   * 公开信息是否真正把该对手锁定为唯一位置（依据未剔除的公开信念集合）。
   * 近期猜空剔除可能把多格压缩成单格，但那是启发式而非确定信息：不能据此允许攻击自己所在格等高风险动作
   * （大规模自对弈 3 人局发现：剔除后误以为对手确定在自己格上，普通攻击自己格自杀）。
   */
  certain: boolean;
};

/**
 * 僵局破除（自对弈训练发现）：统计行动者最近在公开日志中对每个格子「攻击/诅咒未命中」的次数。
 * 若同一格在最近 30 条公开日志里被我们猜空 ≥ 3 次，说明对手（尤其走 2 步在两个安全落点间往返时）很可能
 * 一直在避开这个「猜了就死」的落点；继续按均匀信念反复猜同一格只会陷入无限循环。
 * 在对手可能位置集合中暂时剔除这类格子（全部被剔除时保留原集合），促使 AI 改为寻路接近、制杖压缩或换格。
 */
function recentMissCounts(state: StaffState, actorId: string): Map<string, number> {
  const counts = new Map<string, number>();
  const log = state.publicLog ?? [];
  const windowStart = Math.max(0, log.length - 30);
  for (let i = windowStart; i < log.length; i += 1) {
    for (const ev of log[i].events ?? []) {
      if (ev.type === 'staff_cell_empty' && ev.actorId === actorId) {
        const key = coordKey(ev.target);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/** 行动者视角下每名存活对手的可能位置集合（只使用公开日志）。 */
function opponentBeliefs(state: StaffState, actorId: string, logs?: readonly StaffLogEntry[]): OpponentBelief[] {
  const beliefs = buildBeliefs(state, logs);
  // 只有根局面（logs 缺省）读取 state.publicLog 做「反复猜空」剔除；模拟合并日志时不做该启发式。
  const misses = logs ? null : recentMissCounts(state, actorId);
  return state.players
    .filter((player) => player.alive && player.id !== actorId)
    .map((player) => {
      const possible = beliefCoords(beliefs, player.id);
      const certain = possible.length === 1;
      if (!misses || misses.size === 0 || possible.length <= 1) return { player, possible, certain };
      const filtered = possible.filter((cell) => (misses.get(coordKey(cell)) ?? 0) < 3);
      return { player, possible: filtered.length > 0 ? filtered : possible, certain };
    });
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

/**
 * 开局多样性：判断当前是否仍处于该玩家的第一个自主行动（开局）。
 * 条件：正常阶段、第一轮内（turnNumber ≤ 玩家数）、自己尚未拥有任何杖、公开日志中自己还没有行动记录。
 * 主要是为了避免 AI 每局开局都固定「在自己脚下制杖」，被玩家看出规律后直接诅咒该格。
 * 只使用公开状态与自己的资源，不读取其他玩家的隐藏信息。
 */
function isStaffOpeningTurn(state: StaffState, actorId: string): boolean {
  if (state.phase !== 'normal') return false;
  if (state.turnNumber > state.players.length) return false;
  for (const coord of staffCoords()) {
    if (staffCellOwners(state, coord).includes(actorId)) return false;
  }
  for (const entry of state.publicLog ?? []) {
    for (const ev of entry.events ?? []) {
      if ('actorId' in ev && ev.actorId === actorId) return false;
    }
  }
  return true;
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
    // 只有公开信息真正锁定的单格才算「确定有对手」，不能把近期猜空剔除后的单格当作确定。
    if (info.certain) {
      for (const key of keys) certainKeys.add(key);
    }
  }
  const self = state.players.find((player) => player.id === actorId);
  return { possibleKeys, certainKeys, selfKey: self?.position ? coordKey(self.position) : '' };
}

/**
 * 用信念集合生成 count 个「分层采样」的信念世界（不读取真实隐藏位置）：
 * 对每名对手，其每个可能位置在 count 个世界中出现次数尽量均等（每轮打乱集合后整体随机偏移），
 * 既保留随机性，又避免随机采样恰好漏掉某个关键位置导致的评估方差（一个能近身秒杀的对手位置
 * 在 1/6 概率下只出现在 1 个世界里，评估就会在「绝对安全」与「瞬间死亡」之间剧烈摇摆）。
 */
function buildBeliefWorlds(
  state: StaffState,
  beliefs: OpponentBelief[],
  count: number,
  rng: Rng,
): StaffState[] {
  const sequences: Coord[][] = [];
  for (const info of beliefs) {
    const base = info.possible.length > 0 ? info.possible : staffCoords();
    const seq: Coord[] = [];
    while (seq.length < count) {
      const round = base.slice();
      for (let i = round.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = round[i];
        round[i] = round[j];
        round[j] = tmp;
      }
      seq.push(...round);
    }
    const offset = Math.floor(rng() * seq.length);
    sequences.push(Array.from({ length: count }, (_, i) => seq[(i + offset) % seq.length]));
  }
  const template = cloneStaffForSim(state);
  const worlds: StaffState[] = [];
  for (let w = 0; w < count; w += 1) {
    const world = cloneWorld(template);
    for (let idx = 0; idx < beliefs.length; idx += 1) {
      const info = beliefs[idx];
      const target = world.players.find((player) => player.id === info.player.id);
      if (target) target.position = { ...sequences[idx][w] };
    }
    worlds.push(world);
  }
  return worlds;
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

  // 诅咒伤害 = 1 / 初始人数（2 人 0.5、3 人 1/3、4 人 0.25）；「再中一次诅咒即死」= 剩余血量 ≤ 一次诅咒伤害。
  const curseDamage = getStaffCurseDamage(state);
  const lethalInOneCurse = (hp: number): boolean => hp <= curseDamage + 1e-6;

  // 击杀与血量价值：自己血量权重更高；再中一次诅咒即死的对手可被任意距离的诅咒收割，额外加价。
  score += (opponents.length - livingOpponents.length) * 16_000;
  for (const opponent of livingOpponents) {
    score += (1 - opponent.hp) * 5_200;
    if (lethalInOneCurse(opponent.hp)) score += 1_100;
  }
  score -= (1 - actor.hp) * 6_600;
  if (lethalInOneCurse(actor.hp) && livingOpponents.length > 0) score -= 650;

  const actorPos = actor.position;
  let ownStaff = 0;
  let ownHeightOne = 0;
  let ownStacked = 0;
  let oppHeightOne = 0;
  let oppStacked = 0;
  // 「底盘」权重：中心格 2b 最值钱（×3），十字格（1b/2a/2c/3b，×2），四角 ×1。
  let ownCoreWeight = 0;
  let oppCoreWeight = 0;
  let ownSharedWeight = 0;
  for (const coord of staffCoords()) {
    const owners = staffCellOwners(state, coord);
    if (owners.length === 0) continue;
    const coreWeight =
      coord.row === 2 && coord.col === 1 ? 3 : coord.row === 2 || coord.col === 1 ? 2 : 1;
    const mine = owners.filter((id) => id === actorId).length;
    const oppHere = owners.filter((id) => id !== actorId && livingOpponentIds.has(id)).length;
    if (mine > 0) {
      ownStaff += mine;
      if (oppHere === 0) {
        ownCoreWeight += coreWeight;
        if (owners.length === 1) ownHeightOne += 1;
        else ownStacked += 1;
      } else {
        // 混合所有权（在对手领地叠杖）：高度 ≥2 可被任何人拆杖，不是安全屋；
        // 价值在于获得该格的停留/通行权（可作走 2 步的中间格或落点），且让对手也失去独占安全屋。
        ownSharedWeight += coreWeight;
        oppStacked += 1;
      }
    } else if (oppHere > 0) {
      // 对手的杖：高度 1 的对方杖格为对手提供安全屋（我们无法站上去、0 高时也无法普攻到），计入对手资产。
      oppCoreWeight += coreWeight;
      if (owners.length === 1) oppHeightOne += 1;
      else oppStacked += 1;
    }
  }
  // 高度 1 的自有杖格：是安全屋（0 高对手无法普攻、制杖无法暴露、拆杖够不到），价值高于普通杖；
  // 中心与十字格上的杖更关键（v3.2 争夺「底盘」）：中心 2b 是全场枢纽，十字格控制最多出入路线，
  // 抢在对手之前占住这些格子既压缩对手可停留/制杖的范围，也扩大自己的机动与安全落点。
  // 对手领地叠杖（混合所有权）给出通行可能：ownSharedWeight 提供基础价值，实际打通的走 2 步/了落点
  // 还会由下方 getStaffWalkTwoDestinations / getStaffLeDestinations 的机动性项额外计价。
  score += ownStaff * 68 + ownHeightOne * 112 + ownCoreWeight * 40 + ownSharedWeight * 26 - ownStacked * 140;
  score -= oppHeightOne * 36 + oppCoreWeight * 58 + oppStacked * 10;

  if (actorPos) {
    const ownHeight = staffCellHeight(state, actorPos);
    const ownersHere = staffCellOwners(state, actorPos);
    if (ownHeight >= 2) {
      // 站在高度 ≥ 2 的格子上会被任何存活对手的「拆杖」直接杀死。
      if (livingOpponents.length > 0) score -= 3_200;
    } else if (ownHeight === 1 && ownersHere.includes(actorId)) {
      score += 380;
    }
    // 位置分：越靠近中心/十字格，可制杖、可攻击、可撤退的方向越多（争夺「底盘」）。
    const centerDist = Math.abs(actorPos.row - 2) + Math.abs(actorPos.col - 1);
    score += (2 - centerDist) * 30;
  }

  // 机动性：合法移动与制杖落点数量（可到达的空地 / 自有高度 1 杖格）。
  const le = getStaffLeDestinations(state, actorId).length;
  const walkTwo = getStaffWalkTwoDestinations(state, actorId).length;
  const emptyCraft = getStaffCraftTargets(state, actorId).filter(
    (coord) => staffCellHeight(state, coord) === 0,
  ).length;
  // 机动性：可走的落点越多越不容易被逼入死角（尤其半血、位置被猜时）。
  score += le * 46 + walkTwo * 26 + emptyCraft * 10;
  // 连续「了」的余量：连用两次「了」后下一回合无法再「了」，被对手读过位置时将失去最主要的隐藏脱离手段。
  if (actor.consecutiveLeCount >= 2) score -= 300;
  else if (actor.consecutiveLeCount === 1) score -= 50;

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
 * 越容易被诅咒或定点攻击命中。「再中一次诅咒即死」（剩余血量 ≤ 1/初始人数：2 人 0.5、
 * 3 人 1/3、4 人 0.25）时惩罚更重；长局逐步衰减以避免无限避险。
 */
function exposurePenaltyValue(
  exposure: number,
  actor: StaffPlayer | undefined,
  turnNumber: number,
  curseDamage: number,
): number {
  if (!actor || !actor.alive) return 0;
  const patience = Math.max(0.3, 1 - Math.max(0, turnNumber - 20) * 0.018);
  const base = actor.hp <= curseDamage + 1e-6 ? 5_600 : 2_400;
  return exposure * base * patience;
}

/**
 * 若现在轮到 actor 行动，估计「下一步直接用诅咒收割残血对手」的期望价值（仅用于二层回应后的局面评估）。
 * 诅咒可以指向任意格且没有距离限制，因此只要对手已进入「再中一次诅咒即死」的血量，
 * 就能按 1 / |对手可能位置集合| 的概率命中并直接获胜。
 */
function nextTurnKillBonus(
  state: StaffState,
  actorId: string,
  logs: readonly StaffLogEntry[],
): number {
  if (state.phase === 'gameOver') return 0;
  if (state.turnOrder[state.currentPlayerIndex] !== actorId) return 0;
  const actor = state.players.find((player) => player.id === actorId);
  if (!actor || !actor.alive) return 0;
  const curseDamage = getStaffCurseDamage(state);
  const beliefs = opponentBeliefs(state, actorId, logs);
  let bestChance = 0;
  for (const info of beliefs) {
    if (!info.player.alive) continue;
    if (info.player.hp > curseDamage + 1e-6) continue;
    const size = Math.max(1, info.possible.length);
    const chance = 1 / size;
    if (chance > bestChance) bestChance = chance;
  }
  return bestChance * NEXT_TURN_KILL_VALUE;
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
 * - 制杖：空地制杖正常考虑；在对手独占的杖格上叠一根自己的杖（高度 1 → 2，混合所有权）也纳入候选，
 *   这样该格变为自己可停留/可经过的格子，可打通被对手杖格堵住的路线（如作为「走 2 步」的中间格）；
 *   但不在自己脚下或自己的杖格上叠高（不会给自己制造可被拆杖的立足点）；
 * - 拆杖：只拆对手可能所在的塔，且绝不拆自己脚下的塔（拆杖会杀死站在该格的所有人）。
 */
function enumerateStaffActions(
  state: StaffState,
  actor: StaffPlayer,
  constraints?: ActionConstraints,
  guessLimit?: GuessLimit,
  allowOpponentStack = true,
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
    const height = staffCellHeight(state, target);
    if (height > 0) {
      if (!allowOpponentStack) continue;
      // 在对手独占的相邻领地叠杖 → 混合所有权（高度 h → h+1），自己可以停留/经过该格：
      // 典型用法是当前站在自己的高度 ≥ h 杖格上，把相邻的对手高度 h 杖格变成可踏入的高度 h+1 格，
      // 作为「走 2 步」的中间格绕过被堵住的路线。自己已拥有的杖格 / 自己脚下 / 斜对角 / 叠后仍踏不上的格不叠高。
      const owners = staffCellOwners(state, target);
      if (owners.includes(actor.id)) continue;
      if (!actor.position || manhattan(actor.position, target) !== 1) continue;
      const actorHeight = staffCellHeight(state, actor.position);
      if (height + 1 > actorHeight + 1) continue; // 叠后高度需 ≤ 当前高度 + 1 才能作为「了」/走 2 步的一步踏入
    }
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
  const worlds = buildBeliefWorlds(state, beliefs, FORCED_LE_WORLDS, rng);
  for (const world of worlds) {
    world.pendingForcedLe = [];
    world.resolvingCraft = false;
    world.craftActorId = null;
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
 * 对手视角下，某行动「针对其他玩家可能所在格」的目标格：
 * - 普通攻击 / 诅咒 / 拆杖：目标格；制杖：仅当目标格为空地（会暴露同格其他玩家）时算针对性格；
 * - 了 / 走 2 步 / 在已有杖的格子上制杖：不针对其他玩家的位置。
 */
function replyTargetCoord(state: StaffState, action: StaffAction): Coord | null {
  if (action.type === 'le' || action.type === 'walkTwo') return null;
  if (action.type === 'craftStaff') {
    return staffCellHeight(state, action.target) === 0 ? action.target : null;
  }
  return action.target;
}

/**
 * 按对手自己的可能位置集合重新采样「其他玩家」的位置：
 * - avoidKey 非空时尽量避开该格（模拟猜错/未命中）；
 * - force 指定某玩家固定在 forceCoord（模拟猜中/命中）。
 */
function resampleOthersForReply(
  decoy: StaffState,
  beliefList: OpponentBelief[],
  options: { avoidKey?: string; forcePlayerId?: string; forceCoord?: Coord },
  rng: Rng,
): void {
  for (const info of beliefList) {
    const target = decoy.players.find((player) => player.id === info.player.id);
    if (!target) continue;
    if (options.forcePlayerId === info.player.id && options.forceCoord) {
      target.position = { ...options.forceCoord };
      continue;
    }
    const avoid = options.avoidKey;
    const pool = avoid
      ? info.possible.filter((coord) => coordKey(coord) !== avoid)
      : info.possible;
    const usable = pool.length > 0 ? pool : info.possible;
    const coord = usable[Math.floor(rng() * usable.length)] ?? usable[0];
    target.position = { ...coord };
  }
}

/**
 * 在单个采样世界中模拟「下一名对手的最佳回应」：
 * - 对手只按自己的公开信息（公开日志 + 本步新增公开事件）维护其他玩家的可能位置集合；
 * - 对每个候选行动，按对手自己的信念计算**期望收益**：针对某格 T 的攻击 / 诅咒 / 拆杖 / 空制杖，
 *   以「命中概率 p = 1 − Π(1 − 1/|B_i|)」混合「命中世界」（把一名可能位于 T 的对手放到 T）与
 *   「未命中世界」（其他玩家按对手信念重采样并避开 T）的评估值——对手不会偷看真实位置「神猜」；
 * - 对手选择其期望收益最高的行动，再把这个行动放回真实采样世界结算：猜错则落空、猜中才生效。
 */
function simulateOpponentReplyInWorld(
  stateAfterActor: StaffState,
  rootLog: readonly StaffLogEntry[],
  rng: Rng,
  allowOpponentStack = true,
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
  const opponentConstraints = buildConstraints(stateAfterActor, next.id, opponentBeliefList);
  // 对手同样是「不盲猜」的强手：低于当前回合命中率门槛（<18 回合 25%、18~27 12%、≥28 0）的
  // 攻击 / 诅咒 / 拆杖不会进入其候选，避免推演里对手拿 1/9 的彩票攻击赌中我们的真实位置
  // （否则 AI 会误以为「杀死一个对手后，剩下那个会在 9 格里随手蒙中我」而不敢收人头）。
  const opponentGuessLimit: GuessLimit = {
    minProb: minGuessProbability(stateAfterActor.turnNumber),
    hitProbAt: (coord) => hitProbabilityAt(opponentBeliefList, coord),
  };
  const constrainedOpponentActions = enumerateStaffActions(
    stateAfterActor,
    next,
    opponentConstraints,
    opponentGuessLimit,
    allowOpponentStack,
  );
  const opponentActions =
    constrainedOpponentActions.length > 0
      ? constrainedOpponentActions
      : enumerateStaffActions(stateAfterActor, next, opponentConstraints, undefined, allowOpponentStack);
  if (opponentActions.length === 0) return stateAfterActor;

  /** 以指定「其他玩家位置布局」模拟对手行动并评估（从对手视角）。 */
  const evalReplyInLayout = (
    action: StaffAction,
    layout: { avoidKey?: string; forcePlayerId?: string; forceCoord?: Coord },
  ): number | null => {
    const sim = cloneWorld(stateAfterActor);
    sim.publicLog = []; // 只统计对手本步新增的公开事件
    resampleOthersForReply(sim, opponentBeliefList, layout, rng);
    const result = applyStaffAction(sim, action);
    if (!result.ok) return null;
    resolveSimulatedForcedLe(sim);
    return evaluateStaffState(sim, next.id);
  };

  let bestAction: StaffAction | null = null;
  let bestScore = -Infinity;
  for (const action of opponentActions) {
    const target = replyTargetCoord(stateAfterActor, action);
    let perceived: number | null;
    if (!target) {
      perceived = evalReplyInLayout(action, {});
    } else {
      const key = coordKey(target);
      let noHit = 1;
      let forced: OpponentBelief | null = null;
      let certain = false;
      for (const info of opponentBeliefList) {
        const size = info.possible.length;
        if (size <= 0) continue;
        if (!info.possible.some((coord) => coordKey(coord) === key)) continue;
        if (!forced) forced = info;
        if (size === 1) certain = true;
        noHit *= 1 - 1 / size;
      }
      const p = certain ? 1 : 1 - noHit;
      if (!forced || p <= 0) {
        // 对手认为该格不可能有其他人：行动只相当于未命中（仍可能自伤等）
        perceived = evalReplyInLayout(action, { avoidKey: undefined });
      } else {
        const hitEval = evalReplyInLayout(action, {
          avoidKey: key,
          forcePlayerId: forced.player.id,
          forceCoord: target,
        });
        if (hitEval === null) continue;
        if (p >= 1 - 1e-9) {
          perceived = hitEval;
        } else {
          const missEval = evalReplyInLayout(action, { avoidKey: key });
          if (missEval === null) continue;
          perceived = p * hitEval + (1 - p) * missEval;
        }
      }
    }
    if (perceived === null) continue;
    const score = perceived + rng() * 1.2;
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
type StaffActionScore = {
  action: StaffAction;
  onePly: number;
  lookahead?: number;
  value: number;
};

/**
 * 给全部候选行动打分（chooseStaffAction 的内部主干；返回 immediate 表示已能立即获胜）。
 * 拆出为独立函数便于诊断/测试查看一歩评分与二层对抗评分。
 */
function scoreStaffActions(
  state: StaffState,
  rng: Rng,
  stackMode: StaffStackMode = 'all',
  openingDiversity: StaffOpeningDiversity = true,
): { immediate: StaffAction | null; scores: StaffActionScore[] } {
  const empty = { immediate: null, scores: [] as StaffActionScore[] };
  if (state.phase !== 'normal' || state.pendingForcedLe.length > 0) return empty;
  const actor = getStaffCurrentPlayer(state);
  if (!actor.alive || !actor.position) return empty;
  const rootLog = state.publicLog ?? [];
  const beliefs = opponentBeliefs(state, actor.id);
  const constraints = buildConstraints(state, actor.id, beliefs);
  const guessLimit: GuessLimit = {
    minProb: minGuessProbability(state.turnNumber),
    hitProbAt: (coord) => hitProbabilityAt(beliefs, coord),
  };
  const allowSelfStack = stackMode !== 'none';
  const allowReplyStack = stackMode === 'all';
  const filtered = enumerateStaffActions(state, actor, constraints, guessLimit, allowSelfStack);
  // 过滤后若确实没有任何候选（例如被堵死且没有空位制杖），退回全部合法行动，保证不会卡住。
  const actions =
    filtered.length > 0
      ? filtered
      : enumerateStaffActions(state, actor, constraints, undefined, allowSelfStack);
  if (actions.length === 0) return empty;

  const worlds = buildBeliefWorlds(state, beliefs, WORLD_COUNT, rng);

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
          value -= exposurePenaltyValue(
            1 / Math.max(1, publicBelief.size),
            selfAfter,
            state.turnNumber,
            getStaffCurseDamage(state),
          );
        }
      }
      total += value;
      count += 1;
    }
    if (count === 0) continue;
    onePly.push({ action, score: total / count + rng() * 2.2 });
  }
  if (onePly.length === 0) return { immediate: actions[0], scores: [] };
  onePly.sort((a, b) => b.score - a.score);
  // 已经能确定获胜的行动直接选择，无需进入回应搜索
  if (onePly[0].score >= 900_000) return { immediate: onePly[0].action, scores: [] };

  // 二层束搜索：行动者行动 → 对手最佳回应 → 局面评估（从行动者视角）
  // 束中同时保留整体一步评分最高的行动与每个类别的最优行动，避免纯避险/走位行动因一步评分偏低而被剪掉。
  const beam: typeof onePly = [];
  const picked = new Set<string>();
  const addToBeam = (entry: (typeof onePly)[number]): void => {
    const key = actionKeyOf(entry.action);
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
  // 开局多样性：如果仍处于开局，保证「脚下制杖 / 相邻空格制杖 / 了 / 其他」四类开局方案
  // 各自最优的代表都进入二层评估，避免相邻制杖或「了」因一步分略低而被剪掉后无从选择。
  if (openingDiversity !== false && isStaffOpeningTurn(state, actor.id)) {
    const selfPos = actor.position;
    const isSelfCraft = (action: StaffAction): boolean =>
      action.type === 'craftStaff' && selfPos !== null && coordsEqual(action.target, selfPos);
    const addBest = (predicate: (action: StaffAction) => boolean): void => {
      const best = onePly.find((entry) => predicate(entry.action));
      if (best) addToBeam(best);
    };
    addBest(isSelfCraft);
    addBest(
      (action) =>
        action.type === 'craftStaff' && !isSelfCraft(action) && !isCornerStaffCoord(action.target),
    );
    addBest((action) => action.type === 'le');
    addBest(
      (action) =>
        action.type === 'normalAttack' ||
        action.type === 'curse' ||
        action.type === 'dismantleStaff',
    );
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
          finalState = simulateOpponentReplyInWorld(sim, rootLog, rng, allowReplyStack);
        }
      }
      let finalValue = evaluateStaffState(finalState, actor.id);
      if (finalState.phase !== 'gameOver') {
        const selfAfter = finalState.players.find((player) => player.id === actor.id);
        if (selfAfter && selfAfter.alive) {
          // 对手回应后，自己下一回合仍要面对「公开可能位置集合」大小带来的被猜中风险。
          const replyLogs = finalState !== sim ? (finalState.publicLog ?? []) : [];
          const mergedLog = [...rootLog, ...(sim.publicLog ?? []), ...replyLogs];
          const beliefKeys = publicBeliefKeysFor(finalState, actor.id, mergedLog);
          finalValue -= exposurePenaltyValue(
            1 / Math.max(1, beliefKeys.size),
            selfAfter,
            state.turnNumber + 1,
            getStaffCurseDamage(state),
          );
          finalValue += nextTurnKillBonus(finalState, actor.id, mergedLog);
        }
      }
      total += finalValue;
      count += 1;
    }
    const lookaheadScore = count > 0 ? total / count : entry.score;
    const tiebreak =
      Math.max(-ONE_PLY_TIEBREAK_CLIP, Math.min(ONE_PLY_TIEBREAK_CLIP, entry.score)) *
      ONE_PLY_TIEBREAK_WEIGHT;
    return {
      action: entry.action,
      onePly: entry.score,
      lookahead: lookaheadScore,
      value: lookaheadScore + tiebreak + rng() * 1.5,
    };
  });
  const beamKeys = new Set(beam.map((entry) => actionKeyOf(entry.action)));
  const nonBeamScores: StaffActionScore[] = onePly
    .filter((entry) => !beamKeys.has(actionKeyOf(entry.action)))
    .map((entry) => ({
      action: entry.action,
      onePly: entry.score,
      value: -Infinity,
    }));
  return { immediate: null, scores: [...valued, ...nonBeamScores] };
}

function actionKeyOf(action: StaffAction): string {
  if (action.type === 'le' || action.type === 'walkTwo') return `${action.type}:${coordKey(action.to)}`;
  return `${action.type}:${coordKey(action.target)}`;
}

/**
 * 开局方案权重：
 * - 脚下制杖（立起自己的高度 1 安全屋）
 * - 相邻空格制杖（把杖立在旁边，玩家容易误诅咒空杖格；下一回合仍可踏入）
 * - 先「了」一步再经营（不公开信息，换一个位置再制杖）
 * - 其他：有高价值攻击/诅咒机会时保留少量比例（2 人局开局命中率不足，不会进入候选）
 * 权重合计不必为 1，按可用方案归一化。开局不再固定走在脚下制杖，避免被玩家读出规律后直接诅咒。
 */
export type StaffOpeningPlan = 'self' | 'adjacent' | 'le' | 'other';
export type StaffOpeningWeight = { plan: StaffOpeningPlan; weight: number };
/** 布尔值仅用于对抗测试开关：false 关闭开局多样性（旧策略基线）；也可传入自定义权重表做策略对照。 */
export type StaffOpeningDiversity = boolean | readonly StaffOpeningWeight[];

/**
 * 2 人局：没有第三方威胁，先「了」一步会白白让出先手节奏，实测胜率明显低于立杖开局；
 * 因此 2 人局只在「脚下制杖」与「相邻非角落空格制杖」之间大致对半选择（留少量战术行动）。
 * 相邻角落格会把自身公开可能位置收窄到 4 格，容易被对手针对，故不作为相邻制杖目标。
 */
const TWO_PLAYER_OPENING_WEIGHTS: ReadonlyArray<StaffOpeningWeight> = [
  { plan: 'self', weight: 0.38 },
  { plan: 'adjacent', weight: 0.6 },
  { plan: 'le', weight: 0.0 },
  { plan: 'other', weight: 0.02 },
];
/** 3 人及以上：后手在角落相邻制杖风险大（会被大分差门槛剔除），保留先「了」与战术行动作为变化。 */
const MULTI_PLAYER_OPENING_WEIGHTS: ReadonlyArray<StaffOpeningWeight> = [
  { plan: 'self', weight: 0.3 },
  { plan: 'adjacent', weight: 0.32 },
  { plan: 'le', weight: 0.33 },
  { plan: 'other', weight: 0.05 },
];

function openingWeightsFor(state: StaffState): readonly StaffOpeningWeight[] {
  return state.players.length <= 2 ? TWO_PLAYER_OPENING_WEIGHTS : MULTI_PLAYER_OPENING_WEIGHTS;
}

/** 3×3 棋盘上的四角（行 1/3 且列 a/c）：其 3×3 邻域只有 4 格，附近制杖会收窄自身位置，开局不主动选。 */
function isCornerStaffCoord(coord: Coord): boolean {
  return coord.row !== 2 && coord.col !== 1;
}

/**
 * 某个开局方案与最佳方案差距过大（> 3,500 分）时不再纳入随机，防止为了多样而选出明显劣着。
 * 3 人/4 人局后手玩家若相邻制杖会把自身公开可能位置收窄到角落 4 格（对手可 25% 赌杀），
 * 这类方案与脚下制杖差距达数十万分，会被此门槛剔除；而先「了」一步通常只差约 2,000~3,000 分，
 * 仍会保留，从而让后手开局也能在「脚下制杖」与「先隐藏走位」之间变化。
 */
const OPENING_PLAN_MAX_GAP = 3_500;

/**
 * 从已评估的开局方案中按权重随机选择一个：
 * - 面对对手位置全未知（2 人局命中率不足）时，候选只有脚下制杖、相邻空格制杖与「了」；
 * - 每个方案取评估最高（含对手最佳回应）的代表行动，避免随机选到同方案内的劣质落点；
 * - 与最佳方案差距超过 1,500 分的方案会被剔除，权重在剩余方案间归一化；
 * - 返回值只取决于公开局面、自身状态与 rng，保持信息对称。
 */
function chooseOpeningActionFor(
  state: StaffState,
  actorId: string,
  scores: StaffActionScore[],
  rng: Rng,
  weights: readonly StaffOpeningWeight[],
): StaffAction | null {
  const actor = state.players.find((player) => player.id === actorId);
  const selfPos = actor?.position;
  if (!selfPos) return null;
  const valued = scores.filter((entry) => Number.isFinite(entry.value));
  if (valued.length === 0) return null;
  let bestValue = -Infinity;
  for (const entry of valued) {
    if (entry.value > bestValue) bestValue = entry.value;
  }
  const bestEntry = (predicate: (action: StaffAction) => boolean): StaffActionScore | null => {
    let best: StaffActionScore | null = null;
    for (const entry of valued) {
      if (!predicate(entry.action)) continue;
      if (entry.value < bestValue - OPENING_PLAN_MAX_GAP) continue;
      if (!best || entry.value > best.value) best = entry;
    }
    return best;
  };
  const isSelfCraft = (action: StaffAction): boolean =>
    action.type === 'craftStaff' && coordsEqual(action.target, selfPos);
  const entries: Record<StaffOpeningPlan, StaffActionScore | null> = {
    self: bestEntry(isSelfCraft),
    adjacent: bestEntry(
      (action) =>
        action.type === 'craftStaff' && !isSelfCraft(action) && !isCornerStaffCoord(action.target),
    ),
    le: bestEntry((action) => action.type === 'le'),
    other: bestEntry(
      (action) =>
        action.type === 'normalAttack' ||
        action.type === 'curse' ||
        action.type === 'dismantleStaff',
    ),
  };
  const plans: Array<{ weight: number; action: StaffAction }> = [];
  for (const { plan, weight } of weights) {
    const entry = entries[plan];
    if (entry && weight > 0) plans.push({ weight, action: entry.action });
  }
  if (plans.length === 0) return null;
  if (plans.length === 1) return plans[0].action;
  const total = plans.reduce((sum, item) => sum + item.weight, 0);
  let roll = rng() * total;
  for (const item of plans) {
    roll -= item.weight;
    if (roll <= 0) return item.action;
  }
  return plans[plans.length - 1].action;
}

/**
 * stackMode 仅用于对抗测试/难度对照：
 * - 'all'（默认）：自己与推演中的对手都可在对手领地叠杖通行；
 * - 'self'：仅自己启用，推演对手按旧策略不叠高；
 * - 'none'：双方都不在已有杖的格子上叠高（旧策略基线）。
 */
export type StaffStackMode = 'all' | 'self' | 'none';

export function chooseStaffAction(
  state: StaffState,
  rng: Rng = Math.random,
  stackMode: StaffStackMode = 'all',
  openingDiversity: StaffOpeningDiversity = true,
): StaffAction | null {
  const { immediate, scores } = scoreStaffActions(state, rng, stackMode, openingDiversity);
  if (immediate) return immediate;
  if (scores.length === 0) return null;
  const actor = getStaffCurrentPlayer(state);
  let best = scores[0];
  for (const entry of scores) {
    if (entry.value > best.value) best = entry;
  }
  // 只在整体最优行动属于开局经营类（制杖 / 了）时进行开局随机化；
  // 若整体最优已是普通攻击、诅咒、拆杖或走 2 步等战术行动（例如确定的残血收割），直接执行最优行动。
  if (
    openingDiversity !== false &&
    isStaffOpeningTurn(state, actor.id) &&
    best.value > -Infinity &&
    (best.action.type === 'craftStaff' || best.action.type === 'le')
  ) {
    const weights =
      typeof openingDiversity === 'boolean' ? openingWeightsFor(state) : openingDiversity;
    const picked = chooseOpeningActionFor(state, actor.id, scores, rng, weights);
    if (picked) return picked;
  }
  return best.value === -Infinity ? scores[0].action : best.action;
}

export const _staffAiHelpers = {
  buildBeliefs,
  buildConstraints,
  isStaffOpeningTurn,
  enumerateStaffActions,
  evaluateStaffState,
  chooseForcedLeQuick,
  opponentBeliefs,
  hitProbabilityAt,
  minGuessProbability,
  publicBeliefKeysFor,
  scoreStaffActions,
  simulateOpponentReplyInWorld,
  buildBeliefWorlds,
};

// 保留导出以防外部引用
export { isInsideBoard, isStaffStandable };
