/**
 * agent.ts — 信息对称的启发式 AI 玩家。
 *
 * 重要约束：本文件只依赖 Observation（见 observation.ts）里的信息，不接触 GameState。
 * AI 的「位置认知」来自公开日志事件的推演：只知道公开揭示过的位置、搜区/查行列给出的
 * 可能范围，以及从已知位置按移动规则推导出的可能范围；对手的真实隐藏位置对它不可见。
 *
 * 决策方式：从 Observation 生成全部合法候选行动，按启发式打分并选最高分；
 * 分数相同时用注入的 rng 打破平局（保证可测试、可复现）。
 */

import type { AiDifficulty, Coord, Direction, GameAction, LineType, SkillId } from '../engine/state';
import { SHOUT_NORMAL_ATTACKS_REQUIRED, STUN_VICTORY_POINTS_TO_WIN, VICTORY_POINTS_TO_WIN } from '../engine/state';
import { isActiveSkill, isPassiveSkill, SKILL_ORDER, SKILLS } from '../engine/skillRules';
import type { Observation, PositionBelief, PublicPlayerView } from './observation';

type Rng = () => number;

const DUEL_SIZE = 2;
const DIRECTIONS: Direction[] = ['up', 'right', 'down', 'left'];

// ---------------------------------------------------------------------------
// 纯几何辅助（不访问任何全局对局状态）
// ---------------------------------------------------------------------------

function rand(rng: Rng): number {
  const value = rng();
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.999999999) : 0;
}

function inside(coord: Coord, size: number): boolean {
  return (
    Number.isInteger(coord.row) &&
    Number.isInteger(coord.col) &&
    coord.row >= 1 &&
    coord.row <= size &&
    coord.col >= 0 &&
    coord.col < size
  );
}

function sameCoord(a: Coord | null | undefined, b: Coord | null | undefined): boolean {
  return !!a && !!b && a.row === b.row && a.col === b.col;
}

function coordKey(coord: Coord): string {
  return `${coord.row},${coord.col}`;
}

function allCells(size: number): Coord[] {
  const cells: Coord[] = [];
  for (let row = 1; row <= size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      cells.push({ row, col });
    }
  }
  return cells;
}

// ---------------------------------------------------------------------------
// v3.2 经典模式新规则辅助：缩圈（已缩掉格子 / 落点安全评分）与对手无敌（公开信息推导）
// ---------------------------------------------------------------------------

/** 对手是否处于「无敌」（公开事件推导：无敌期间任何攻击/诅咒都不会对其造成伤害）。 */
function isInvincibleOpponent(opponent: PublicPlayerView): boolean {
  return opponent.alive && opponent.invincibleTurns > 0;
}

/** 可被伤害的对手（排除无敌中的对手）；用于攻击/技能/诅咒候选生成与击杀估计。 */
function hittableOpponents(opponents: PublicPlayerView[]): PublicPlayerView[] {
  return opponents.filter((opponent) => !isInvincibleOpponent(opponent));
}

/** 经典模式缩圈：该格是否已被缩掉（仅主棋盘；死斗 2×2 棋盘不受缩圈影响）。 */
function isRemovedCell(obs: Observation, coord: Coord): boolean {
  if (obs.phase !== 'main') return false;
  return obs.shrink.removedCells.some((cell) => sameCoord(cell, coord));
}

/** 两步移动（走 2 步 / 足力健走 2 格）是否存在不经过已缩掉格子的路径（落点本身也不能已被缩掉）。 */
function hasSafeTwoStepPath(obs: Observation, origin: Coord, to: Coord): boolean {
  if (isRemovedCell(obs, to)) return false;
  if (obs.phase !== 'main' || obs.shrink.removedCells.length === 0) return true;
  const size = obs.boardSize;
  const originNeighbors = orthNeighbors(origin, size);
  const middles = originNeighbors.filter(
    (cell) => !sameCoord(cell, to) && manhattan(cell, to) === 1,
  );
  return middles.some((cell) => !isRemovedCell(obs, cell));
}

/**
 * 经典模式缩圈：对某个落点 / 停留位置的评分（正数偏好，负数惩罚）。
 * - 已缩掉的格子不可进入：返回极大惩罚（候选生成处也会过滤）；
 * - 下一批将缩掉的格子：若缩圈迫在眉睫（本次行动后先于自己下次行动发生）则留在那里必被淘汰，重罚；
 *   越接近缩圈惩罚越大，促使 AI 提前向安全区靠拢；
 * - 不在下一批的格子（下一批之后仍安全）：在缩圈临近时给予少量安全加分。
 */
function shrinkPositionScore(obs: Observation, coord: Coord): number {
  if (obs.phase !== 'main') return 0;
  const shrink = obs.shrink;
  if (shrink.nextRound === null || shrink.batchesLeft <= 0) return 0;
  if (isRemovedCell(obs, coord)) return -1000;
  const gap = shrink.nextRound - shrink.currentRound;
  const inNext = shrink.nextShrinkCells.some((cell) => sameCoord(cell, coord));
  if (inNext) {
    if (gap <= 1) return -60; // 行动结束后缩圈立即 / 先于自己下次行动发生：留在该格 = 被淘汰
    if (gap === 2) return -9; // 还有一次行动机会逃离
    if (gap === 3) return -3.5;
    if (gap <= 5) return -1.2;
    return -0.35;
  }
  return gap <= 2 ? 0.45 : 0.12;
}

function orthNeighbors(coord: Coord, size: number): Coord[] {
  const candidates: Coord[] = [
    { row: coord.row - 1, col: coord.col },
    { row: coord.row, col: coord.col + 1 },
    { row: coord.row + 1, col: coord.col },
    { row: coord.row, col: coord.col - 1 },
  ];
  return candidates.filter((c) => inside(c, size));
}

function diagonalNeighbors(coord: Coord, size: number): Coord[] {
  const candidates: Coord[] = [
    { row: coord.row - 1, col: coord.col - 1 },
    { row: coord.row - 1, col: coord.col + 1 },
    { row: coord.row + 1, col: coord.col - 1 },
    { row: coord.row + 1, col: coord.col + 1 },
  ];
  return candidates.filter((c) => inside(c, size));
}

function twoStepDestinations(from: Coord, size: number): Coord[] {
  const found = new Map<string, Coord>();
  for (const middle of orthNeighbors(from, size)) {
    for (const destination of orthNeighbors(middle, size)) {
      found.set(coordKey(destination), destination);
    }
  }
  return [...found.values()];
}

/** 普通操作「走 2 步」的合法落点：恰好两步且不能回到出发格（足力健的「了」仍可用 twoStepDestinations）。 */
function walkTwoDestinations(from: Coord, size: number): Coord[] {
  return twoStepDestinations(from, size).filter((destination) => !sameCoord(destination, from));
}

function stepAlong(coord: Coord, direction: Direction, distance: number): Coord {
  switch (direction) {
    case 'up':
      return { row: coord.row - distance, col: coord.col };
    case 'right':
      return { row: coord.row, col: coord.col + distance };
    case 'down':
      return { row: coord.row + distance, col: coord.col };
    case 'left':
      return { row: coord.row, col: coord.col - distance };
  }
}

function manhattan(a: Coord, b: Coord): number {
  return Math.abs(a.row - b.row) + Math.abs(a.col - b.col);
}

function lineCells(lineType: LineType, index: number, size: number): Coord[] {
  if (index < 0 || index >= size) return [];
  const cells: Coord[] = [];
  if (lineType === 'row') {
    for (let col = 0; col < size; col += 1) cells.push({ row: index + 1, col });
  } else {
    for (let row = 1; row <= size; row += 1) cells.push({ row, col: index });
  }
  return cells;
}

// ---------------------------------------------------------------------------
// 信息集查询辅助
// ---------------------------------------------------------------------------

function isDuelPhase(obs: Observation): boolean {
  return obs.phase === 'duel' || obs.phase === 'duelPicking';
}

function onCurrentBoard(obs: Observation, player: PublicPlayerView): boolean {
  return player.inDuel === isDuelPhase(obs);
}

function aliveOpponents(obs: Observation): PublicPlayerView[] {
  return obs.players.filter(
    (player) => player.alive && player.id !== obs.selfId && onCurrentBoard(obs, player),
  );
}

// ---------------------------------------------------------------------------
// v2.0 多技能库存辅助（全部只读取 Observation）
// ---------------------------------------------------------------------------

/** 自己是否拥有指定技能（不论剩余次数）。 */
function selfHasSkill(obs: Observation, skillId: SkillId): boolean {
  return obs.self.skills.some((entry) => entry.skillId === skillId);
}

/** 自己指定技能的剩余次数；undefined 表示未拥有，null 表示无限制。 */
function selfSkillUses(obs: Observation, skillId: SkillId): number | null | undefined {
  const entry = obs.self.skills.find((item) => item.skillId === skillId);
  return entry ? entry.usesLeft : undefined;
}

/** 自己的指定技能当前是否可用（已拥有且次数未耗尽；不检查阶段/死斗/目标）。 */
function selfCanUseSkill(obs: Observation, skillId: SkillId): boolean {
  const uses = selfSkillUses(obs, skillId);
  if (uses === undefined) return false;
  return uses === null || uses > 0;
}

function selfHasPassiveSkill(obs: Observation): boolean {
  return obs.self.passiveLearned || obs.self.skills.some((entry) => isPassiveSkill(entry.skillId));
}

function selfVictoryTarget(obs: Observation): number {
  return obs.self.victoryPointsToWin ?? (selfHasSkill(obs, 'stun') ? STUN_VICTORY_POINTS_TO_WIN : VICTORY_POINTS_TO_WIN);
}

/** 对手公开已知的技能（不含秘密学习、未知的技能）。 */
function opponentHasKnownSkill(opponent: PublicPlayerView, skillId: SkillId): boolean {
  return opponent.publicSkills.includes(skillId);
}

function beliefOf(obs: Observation, playerId: string): PositionBelief {
  return obs.beliefs[playerId] ?? { candidates: null, exact: false };
}

function boardCellCount(obs: Observation): number {
  return obs.boardSize * obs.boardSize;
}

function probabilityAt(obs: Observation, playerId: string, coord: Coord): number {
  const belief = beliefOf(obs, playerId);
  if (!belief.candidates) return 1 / boardCellCount(obs);
  if (belief.candidates.length === 0) return 0;
  return belief.candidates.some((c) => sameCoord(c, coord)) ? 1 / belief.candidates.length : 0;
}

function probabilityInCells(obs: Observation, playerId: string, cells: Coord[]): number {
  const belief = beliefOf(obs, playerId);
  const keys = new Set(cells.map(coordKey));
  if (!belief.candidates) {
    return Math.min(1, keys.size / boardCellCount(obs));
  }
  if (belief.candidates.length === 0) return 0;
  let count = 0;
  for (const candidate of belief.candidates) {
    if (keys.has(coordKey(candidate))) count += 1;
  }
  return count / belief.candidates.length;
}

/** 目标格集合内「期望存在的对手数量」（概率之和）。 */
function expectedOpponentsIn(obs: Observation, cells: Coord[], opponents: PublicPlayerView[]): number {
  let total = 0;
  for (const opponent of opponents) {
    total += probabilityInCells(obs, opponent.id, cells);
  }
  return total;
}

/**
 * 目标格集合内「至少存在一名对手」的概率：1 − ∏(1 − p_i)（各对手位置独立均匀）。
 * 用于「领域」这类只需要范围内有任意一名对手即生效的行动：多人局中概率之和可能超过 1，
 * 不能直接把期望人数当作命中概率（大规模自对弈发现：6 人局把 5 个各 20% 的对手当成 100% 命中，
 * 导致三成领域空放扣血、残血时甚至自杀）。
 */
function probabilityAnyOpponentIn(
  obs: Observation,
  cells: Coord[],
  opponents: PublicPlayerView[],
): number {
  let miss = 1;
  for (const opponent of opponents) {
    miss *= 1 - clamp01(probabilityInCells(obs, opponent.id, cells));
  }
  return 1 - miss;
}

function exactOpponentsIn(obs: Observation, cells: Coord[], opponents: PublicPlayerView[]): number {
  return opponents.filter((opponent) => {
    const belief = beliefOf(obs, opponent.id);
    return (
      belief.exact &&
      belief.candidates &&
      belief.candidates.length === 1 &&
      cells.some((cell) => sameCoord(cell, belief.candidates![0]))
    );
  }).length;
}

/** 0~1：对该对手位置的不确定程度（1 表示完全未知，0 表示已知确切位置）。 */
function uncertaintyOf(obs: Observation, opponent: PublicPlayerView): number {
  const belief = beliefOf(obs, opponent.id);
  if (belief.exact) return 0;
  if (!belief.candidates) return 1;
  return Math.min(1, belief.candidates.length / boardCellCount(obs));
}

function quadrantKey(coord: Coord, size: number): string {
  const half = size / 2;
  const top = coord.row <= Math.ceil(half);
  const left = coord.col < half;
  return `${top ? 'T' : 'B'}${left ? 'L' : 'R'}`;
}

/**
 * 估计一次信息行动能减少多少候选位置：1 - 揭示后的期望候选数 / 当前候选数。
 * 只根据 AI 当前掌握的可能位置集合计算；完全未知时按棋盘全部格子均匀分布估计。
 * kind='search' 表示询问分区；'row'/'col' 表示询问行/列（无需指定哪一行/列，公开的是目标实际所在行/列）。
 */
function informationStats(
  obs: Observation,
  opponent: PublicPlayerView,
  kind: 'search' | 'row' | 'col',
): { gain: number; remaining: number } {
  const belief = beliefOf(obs, opponent.id);
  if (belief.exact) return { gain: 0, remaining: 1 };
  const current = belief.candidates ?? allCells(obs.boardSize);
  const total = current.length;
  if (total <= 1) return { gain: 0, remaining: total };

  const groups = new Map<string, number>();
  for (const coord of current) {
    const key =
      kind === 'search'
        ? quadrantKey(coord, obs.boardSize)
        : kind === 'row'
          ? `r${coord.row}`
          : `c${coord.col}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }

  let expectedRemaining = 0;
  for (const count of groups.values()) {
    expectedRemaining += (count * count) / total;
  }
  return {
    gain: Math.max(0, 1 - expectedRemaining / total),
    remaining: expectedRemaining,
  };
}

/** 信息行动后剩余候选数越少越好（同样信息比例下，优先能直接锁定唯一格的询问）。 */
function informationCertaintyBonus(remaining: number): number {
  if (remaining <= 1.05) return 0.4;
  if (remaining <= 2.05) return 0.16;
  return 0;
}

function isTargetable(obs: Observation, opponent: PublicPlayerView): boolean {
  if (!opponent.alive || opponent.id === obs.selfId) return false;
  if (opponent.inDuel !== isDuelPhase(obs)) return false;
  // 隐秘只在主棋盘生效；死斗中被动失效。存在秘密学习/未知技能时无法排除其拥有隐秘，
  // 为避免把行动浪费在会被裁判拒绝的目标上，保守地不将其作为搜区/查行列目标。
  if (
    !isDuelPhase(obs) &&
    (opponentHasKnownSkill(opponent, 'stealth') || opponent.hasUnknownSkills)
  ) {
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// v2.0：呐喊（胜利点数）与击杀奖励（秘密学习技能）
// ---------------------------------------------------------------------------

/** 对手是否（可能）拥有攻击性技能；技能未知时按有攻击性保守处理。 */
function isAggressiveSkill(skillId: SkillId | null): boolean {
  if (!skillId) return true;
  return !(
    skillId === 'flashlight' ||
    skillId === 'footStrength' ||
    skillId === 'invincible' ||
    skillId === 'stealth'
  );
}

/** 对对手位置的平均认知距离（未知时按棋盘均匀分布的平均距离估算）。 */
function believedDistance(obs: Observation, opponent: PublicPlayerView, from: Coord): number {
  const belief = beliefOf(obs, opponent.id);
  const cells = belief.candidates && belief.candidates.length > 0 ? belief.candidates : allCells(obs.boardSize);
  if (cells.length === 0) return 0;
  let total = 0;
  for (const cell of cells) total += manhattan(from, cell);
  return total / cells.length;
}

/** 对手所有可能位置中离 from 最近的距离（用于保守判断相邻威胁）。 */
function nearestPossibleDistance(obs: Observation, opponent: PublicPlayerView, from: Coord): number {
  const belief = beliefOf(obs, opponent.id);
  const cells = belief.candidates && belief.candidates.length > 0 ? belief.candidates : allCells(obs.boardSize);
  let best = Infinity;
  for (const cell of cells) best = Math.min(best, manhattan(from, cell));
  return Number.isFinite(best) ? best : 0;
}

/**
 * 对方是否已构成「呐喊」威胁：已开始连续呐喊（位置已公开）或接近靠呐喊直接获胜。
 * 面对这种对手应优先攻击/逼近制止，而不是与对方互相呐喊赛跑。
 */
function isShoutThreat(opponent: PublicPlayerView): boolean {
  if (!opponent.alive) return false;
  const target = opponent.victoryPointsToWin ?? VICTORY_POINTS_TO_WIN;
  return opponent.shoutStreak >= 1 || opponent.victoryPoints >= target - 1;
}

function hasShoutThreat(opponents: PublicPlayerView[]): boolean {
  return opponents.some((opponent) => isShoutThreat(opponent));
}

/**
 * 呐喊是否“值得纳入候选”：
 * - 再喊一次就能达到 3 点直接获胜：永远值得（立即胜利，不给对手反应机会）；
 * - 若对手已开始呐喊或接近靠呐喊获胜，不再互相喊话，改由逼近/攻击制止；
 * - 否则只建议在“没有攻击性技能存活、对手普遍被认为距离 ≥4”时开始/继续攒分，
 *   避免在有弓箭/诅咒/大压/领域等威胁时公开自己坐标而暴毙。
 */
function shoutSafety(obs: Observation, opponents: PublicPlayerView[]): {
  winNow: boolean;
  gainsPoint: boolean;
  safe: boolean;
  aggressiveCount: number;
  believedDistance: number;
} {
  const self = obs.self;
  const pos = self.activePosition;
  const target = selfVictoryTarget(obs);
  const gainsPoint = self.shoutStreak >= 1;
  const nextPoints = Math.min(target, self.victoryPoints + (gainsPoint ? 1 : 0));
  const winNow = nextPoints >= target;
  if (!pos) {
    return { winNow, gainsPoint, safe: false, aggressiveCount: opponents.length, believedDistance: 0 };
  }
  let aggressiveCount = 0;
  let minBelieved = Infinity;
  let nearest = Infinity;
  for (const opponent of opponents) {
    if (!opponent.alive) continue;
    if (
      opponent.hasUnknownSkills ||
      opponent.publicSkills.some((skillId) => isAggressiveSkill(skillId))
    ) {
      aggressiveCount += 1;
    }
    minBelieved = Math.min(minBelieved, believedDistance(obs, opponent, pos));
    nearest = Math.min(nearest, nearestPossibleDistance(obs, opponent, pos));
  }
  const adjacentPresence = expectedOpponentsIn(obs, [pos, ...orthNeighbors(pos, obs.boardSize)], opponents);
  const safe =
    opponents.length === 0 ||
    (aggressiveCount === 0 &&
      (minBelieved >= 4 || !Number.isFinite(minBelieved)) &&
      nearest >= 2 &&
      adjacentPresence <= 0.17);
  return {
    winNow,
    gainsPoint,
    safe,
    aggressiveCount,
    believedDistance: Number.isFinite(minBelieved) ? minBelieved : 0,
  };
}

function shoutCandidate(obs: Observation, opponents: PublicPlayerView[]): ScoredAction | null {
  if (obs.phase !== 'main') return null;
  // 规则：必须进行过至少 SHOUT_NORMAL_ATTACKS_REQUIRED 次普通攻击（补刀不额外计数）才能呐喊（v3.2 起为 1 次）。
  if (obs.self.normalAttacksPerformed < SHOUT_NORMAL_ATTACKS_REQUIRED) return null;
  const info = shoutSafety(obs, opponents);
  if (!info.winNow && (!info.safe || hasShoutThreat(opponents))) return null;
  const self = obs.self;
  let score: number;
  if (info.winNow) {
    score = 80;
  } else if (info.gainsPoint) {
    score = 3.6 + self.victoryPoints * 1.6;
  } else {
    score = 1.8 + self.victoryPoints * 0.8 + Math.min(1.2, Math.max(0, info.believedDistance - 4) * 0.2);
  }
  return { action: { type: 'shout' }, score };
}

/** 某个技能作为击杀奖励的粗略价值（只依赖 Observation）。 */
function killRewardSkillScore(obs: Observation, opponents: PublicPlayerView[], skillId: SkillId): number {
  const self = obs.self;
  const pos = self.activePosition;
  const size = obs.boardSize;
  const knownThreat = opponents.some(
    (opponent) =>
      opponent.alive &&
      (opponentHasKnownSkill(opponent, 'bow') ||
        opponentHasKnownSkill(opponent, 'curse') ||
        opponentHasKnownSkill(opponent, 'heavyStrike')),
  );
  let score = 1.2;
  switch (skillId) {
    case 'bow':
      score = opponents.length > 0 ? 4.6 + (opponents.some((o) => beliefOf(obs, o.id).exact) ? 1.5 : 0) : 0.2;
      break;
    case 'heavyStrike': {
      const cells: Coord[] = [];
      if (pos) {
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            if (dr === 0 && dc === 0) continue;
            const coord = { row: pos.row + dr, col: pos.col + dc };
            if (inside(coord, size)) cells.push(coord);
          }
        }
      }
      score = pos ? 2.6 + expectedOpponentsIn(obs, cells, opponents) * 2.2 : 0.2;
      break;
    }
    case 'goldenBlade':
      score = pos ? 2.8 + expectedOpponentsIn(obs, diagonalNeighbors(pos, size), opponents) * 2.0 : 0.2;
      break;
    case 'spikes': {
      const cells: Coord[] = [];
      if (pos) {
        for (const direction of DIRECTIONS) {
          for (const distance of [1, 2]) {
            const coord = stepAlong(pos, direction, distance);
            if (inside(coord, size)) cells.push(coord);
          }
        }
      }
      score = pos ? 2.5 + expectedOpponentsIn(obs, cells, opponents) * 2.0 : 0.2;
      break;
    }
    case 'crush': {
      let best = 0;
      if (pos) {
        for (const direction of DIRECTIONS) {
          const cells: Coord[] = [];
          for (let distance = 1; distance <= 3; distance += 1) {
            const coord = stepAlong(pos, direction, distance);
            if (inside(coord, size)) cells.push(coord);
          }
          best = Math.max(best, expectedOpponentsIn(obs, cells, opponents));
        }
      }
      score = 2.8 + best * 2.0;
      break;
    }
    case 'curse':
      score = 2.8 + (opponents.some((o) => o.alive && o.hp <= 0.5) ? 2.0 : 0);
      break;
    case 'sprint':
      score = 2.6 + (self.hp <= 0.5 ? 1.0 : 0);
      break;
    case 'stun':
      score = obs.players.length === 2 && opponents.length > 0 ? 6.0 : 0;
      break;
    case 'finisher':
      score = 2.4;
      break;
    case 'invincible':
      score = 2.2 + (self.hp <= 0.5 ? 2.4 : 0) + (knownThreat ? 1.2 : 0);
      break;
    case 'domain':
      score = pos
        ? 2.4 + probabilityAnyOpponentIn(obs, domainZoneCells(pos, size), opponents) * 2.4
        : 0.2;
      break;
    case 'flashlight':
      score = 2.2 + opponents.filter((o) => uncertaintyOf(obs, o) > 0.05).length * 0.7;
      break;
    case 'footStrength':
      score = 3.1;
      break;
    case 'returnSpear':
      score = 2.9;
      break;
    case 'stealth':
      score = 2.7;
      break;
  }
  // 已拥有的技能再次学习会叠加次数：有限次数的主动/触发技能有额外价值；无限制技能再学无收益。
  const existingUses = selfSkillUses(obs, skillId);
  if (existingUses !== undefined) {
    if (existingUses === null) score = Math.min(score, 0.1);
    else score += 0.4;
  }
  return score;
}

function chooseKillRewardSkill(obs: Observation, rng: Rng, difficulty: AiDifficulty): GameAction {
  if (obs.pendingKillReward !== true) return { type: 'skipLearnSkill' };
  const opponents = aliveOpponents(obs);
  const candidates: Array<{ action: GameAction; score: number }> = [];
  for (const skillId of SKILL_ORDER) {
    if (SKILLS[skillId].requiresTwoPlayers && obs.players.length !== 2) continue;
    if (isPassiveSkill(skillId) && selfHasPassiveSkill(obs)) continue;
    const score = killRewardSkillScore(obs, opponents, skillId);
    candidates.push({ action: { type: 'learnSkill', skillId }, score });
  }
  if (candidates.length === 0) return { type: 'skipLearnSkill' };
  if (difficulty === 'easy') {
    // 简单 AI 不会精细挑技能：只在较优的几个里随机，但会用奖励避免变成白板。
    const sorted = [...candidates].sort((a, b) => b.score - a.score);
    const pool = sorted.slice(0, Math.min(4, sorted.length));
    return pool[Math.floor(rand(rng) * pool.length)].action;
  }
  if (difficulty === 'hard') {
    return pickWithNoise(candidates, rng, 0.2);
  }
  return pickWithNoise(candidates, rng, 0.08);
}

function centrality(coord: Coord, size: number): number {
  const centerRow = (size + 1) / 2;
  const centerCol = (size - 1) / 2;
  const maxDistance = size + (size - 1);
  const distance = Math.abs(coord.row - centerRow) + Math.abs(coord.col - centerCol);
  return Math.max(0, 1 - distance / maxDistance);
}

// ---------------------------------------------------------------------------
// 候选行动打分
// ---------------------------------------------------------------------------

type ScoredAction = {
  action: GameAction;
  score: number;
};

function pickBest(candidates: ScoredAction[], rng: Rng): GameAction {
  if (candidates.length === 0) {
    throw new Error('AI 没有可用的候选行动。');
  }
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const candidate of candidates) {
    const noisyScore = candidate.score + rand(rng) * 0.001;
    if (noisyScore > bestScore) {
      best = candidate;
      bestScore = noisyScore;
    }
  }
  return best.action;
}

/** 从 Observation 计算一个移动落点的位置价值（不读取任何隐藏位置）。 */
function movementScore(
  obs: Observation,
  destination: Coord,
  base: number,
  opponents: PublicPlayerView[],
): number {
  const pos = obs.self.activePosition;
  if (!pos) return -Infinity;
  const size = obs.boardSize;
  const samePresence = expectedOpponentsIn(obs, [destination], opponents);
  const adjacencyCells = orthNeighbors(destination, size);
  const adjacencyPresence = expectedOpponentsIn(obs, adjacencyCells, opponents);
  const adjacencyExact = exactOpponentsIn(obs, adjacencyCells, opponents);
  const center = centrality(destination, size);

  // 对有公开线索的对手，按「可能位置集合」的平均曼哈顿距离给出靠近梯度：
  // 只知道大致范围（如搜区/查行列）时也会逐步靠近，而不是原地绕圈。
  let approach = 0;
  for (const opponent of opponents) {
    const belief = beliefOf(obs, opponent.id);
    if (!belief.candidates || belief.candidates.length === 0) continue;
    let totalDistance = 0;
    for (const candidate of belief.candidates) totalDistance += manhattan(destination, candidate);
    // 对正在呐喊或接近靠呐喊获胜的对手给予更高的逼近权重，优先制止对方。
    const priority = isShoutThreat(opponent) ? 1.9 : 1;
    approach -= 0.3 * priority * (totalDistance / belief.candidates.length);
  }

  // 经典模式缩圈（v3.2）：留在即将缩掉的格子会被淘汰，提前向下一批安全区靠拢。
  const shrink = shrinkPositionScore(obs, destination);
  if (sameCoord(destination, pos)) {
    // 原地/折返：基础分较低；同样要计入与已知/推测敌人的距离，否则会原地绕圈。
    return base * 0.55 + center * 0.12 - samePresence * 1.4 + approach + shrink;
  }

  // 走到敌人可能所在的格子（重叠）有风险：对方可能反手攻击自己所在格；
  // 走到敌人相邻格则有利于下回合普通攻击。
  return (
    base +
    adjacencyPresence * 2.0 +
    adjacencyExact * 1.2 -
    samePresence * 1.8 +
    center * 0.2 +
    approach +
    shrink
  );
}

function addCandidate(
  candidates: ScoredAction[],
  action: GameAction,
  score: number,
): void {
  if (Number.isFinite(score)) candidates.push({ action, score });
}

/** 连续「了」上限：死斗 2×2 与缩到中央 2×2 后的主棋盘为 1（不能连续两次「了」），其余为 2。 */
function maxConsecutiveLeForObs(obs: Observation): number {
  if (obs.phase === 'duel') return 1;
  if (obs.phase === 'main' && obs.shrink.batchesLeft <= 0) return 1;
  return 2;
}

function candidatesForLe(obs: Observation, opponents: PublicPlayerView[]): ScoredAction[] {
  const pos = obs.self.activePosition;
  if (!pos) return [];
  const candidates: ScoredAction[] = [];
  const self = obs.self;

  // 连续「了」达到上限后不能再用「了」：普通棋盘最多连续 2 次；缩到 2×2 后与死斗中最多连续 1 次。
  if (self.consecutiveLeCount >= maxConsecutiveLeForObs(obs)) return candidates;

  for (const destination of orthNeighbors(pos, obs.boardSize)) {
    if (isRemovedCell(obs, destination)) continue; // 已缩掉的格子不可进入
    addCandidate(
      candidates,
      { type: 'le', to: destination },
      movementScore(obs, destination, 1.0, opponents),
    );
  }

  // 足力健：非死斗、本回合可触发时可用「了」走 2 格（不公开位置，仍计入连续「了」）。
  // v2.0：足力健走 2 格同样不能回到出发格。
  if (
    obs.phase === 'main' &&
    selfHasSkill(obs, 'footStrength') &&
    !self.footStrengthUsedLastTurn
  ) {
    for (const destination of walkTwoDestinations(pos, obs.boardSize)) {
      if (!hasSafeTwoStepPath(obs, pos, destination)) continue;
      addCandidate(
        candidates,
        { type: 'le', to: destination, footStrengthTwo: true },
        movementScore(obs, destination, 1.05, opponents) + 0.05,
      );
    }
  }

  return candidates;
}

function candidatesForWalkTwo(
  obs: Observation,
  opponents: PublicPlayerView[],
): ScoredAction[] {
  const pos = obs.self.activePosition;
  if (!pos) return [];
  const candidates: ScoredAction[] = [];
  const isReturnSpear = obs.phase === 'main' && selfHasSkill(obs, 'returnSpear');
  const ownCellPresence = expectedOpponentsIn(obs, [pos], opponents);
  const ownCellExact = exactOpponentsIn(obs, [pos], opponents);

  for (const destination of walkTwoDestinations(pos, obs.boardSize)) {
    if (!hasSafeTwoStepPath(obs, pos, destination)) continue; // 落点或两条必经中间格均已被缩掉
    let score = movementScore(obs, destination, 0.62, opponents);
    // 走 2 步会公开出发点；略低于「了」的隐蔽性。
    if (isReturnSpear) {
      score += ownCellPresence * 3.5 + ownCellExact * 2.5;
    }
    addCandidate(candidates, { type: 'walkTwo', to: destination }, score);
  }
  return candidates;
}

function candidatesForSprint(
  obs: Observation,
  opponents: PublicPlayerView[],
): ScoredAction[] {
  if (obs.phase !== 'main') return [];
  const self = obs.self;
  if (!selfCanUseSkill(obs, 'sprint')) return [];
  const pos = self.activePosition;
  if (!pos) return [];

  const candidates: ScoredAction[] = [];
  const base = self.consecutiveLeCount >= maxConsecutiveLeForObs(obs) ? 0.7 : 0.42;
  for (const destination of allCells(obs.boardSize)) {
    if (manhattan(pos, destination) > 6) continue;
    if (isRemovedCell(obs, destination)) continue; // 已缩掉的格子不可进入
    addCandidate(
      candidates,
      { type: 'sprint', to: destination },
      movementScore(obs, destination, base, opponents) - 0.1,
    );
  }
  return candidates;
}

function candidatesForNormalAttack(
  obs: Observation,
  opponents: PublicPlayerView[],
): ScoredAction[] {
  const pos = obs.self.activePosition;
  if (!pos) return [];
  const candidates: ScoredAction[] = [];
  const size = obs.boardSize;
  const targets = [pos, ...orthNeighbors(pos, size)];
  // 处于「无敌」的对手不会受到伤害：不把攻击浪费在他们身上（只统计可被伤害的对手）。
  const hittable = hittableOpponents(opponents);

  for (const target of targets) {
    if (isRemovedCell(obs, target)) continue; // 已缩掉的格子不可能有玩家
    const isOwnCell = sameCoord(target, pos);
    // 期望击杀数（允许多名对手同格时叠加）用于价值评分；是否存在至少一名对手用独立事件概率。
    const presence = expectedOpponentsIn(obs, [target], hittable);
    const anyPresence = probabilityAnyOpponentIn(obs, [target], hittable);
    const exact = exactOpponentsIn(obs, [target], hittable);

    if (isOwnCell) {
      // 攻击自己所在格：格内有其他玩家时击杀对方且自己存活；无其他玩家时自杀（无敌可挡）。
      // 只有在有较确定把握时才这么做（若格内只可能有处于无敌的对手，不视为有效目标）。
      if (anyPresence >= 0.45 || exact > 0) {
        const score = 6.2 + presence * 4 + exact * 3;
        addCandidate(candidates, { type: 'normalAttack', target }, score);
      }
    } else if (presence > 0) {
      addCandidate(
        candidates,
        { type: 'normalAttack', target },
        2.2 + presence * 5.5 + exact * 2.5,
      );
    }
  }
  return candidates;
}

/** 主棋盘上的信息行动（搜区 / 查行列）；死斗中不能进行搜区和查行列，因此不在死斗评估。 */
function candidatesForInfo(obs: Observation, opponents: PublicPlayerView[]): ScoredAction[] {
  const candidates: ScoredAction[] = [];

  const bowThreat = opponents.some((other) => other.alive && opponentHasKnownSkill(other, 'bow'));

  // 若对手已经很可能就在自己身边（自己格或上下左右相邻格），继续原地搜区/查行列的收益下降：
  // 先出手或转移比继续探路更重要（完全未知时 5/36≈0.14 仍低于阈值，不影响正常的先手搜区）。
  const selfPos = obs.self.activePosition;
  const adjacentPresence =
    selfPos && !obs.phase.startsWith('duel')
      ? expectedOpponentsIn(obs, [selfPos, ...orthNeighbors(selfPos, obs.boardSize)], opponents)
      : 0;
  const closeQuartersFactor =
    adjacentPresence >= 0.17 ? Math.max(0.5, 1 - adjacentPresence * 1.6) : 1;

  for (const opponent of opponents) {
    if (!isTargetable(obs, opponent)) continue;
    if (uncertaintyOf(obs, opponent) <= 0.001) continue; // 已确切知道位置，不再浪费行动

    const searchStats = informationStats(obs, opponent, 'search');
    if (obs.self.searchUsesLeft > 0 && searchStats.gain > 0.04) {
      const score =
        (1.2 + 3.4 * Math.pow(searchStats.gain, 1.25) + informationCertaintyBonus(searchStats.remaining)) *
        closeQuartersFactor;
      addCandidate(candidates, { type: 'searchArea', targetId: opponent.id }, score);
    }

    for (const lineType of ['row', 'col'] as const) {
      const stats = informationStats(obs, opponent, lineType);
      const gain = stats.gain;
      if (gain <= 0.04) continue;
      const base =
        1.2 + 3.2 * Math.pow(gain, 1.25) + informationCertaintyBonus(stats.remaining);
      // 规则更新后的自我暴露成本：问目标所在行会公开自己所在列，问列会公开自己所在行，搜区不暴露自己。
      // 用乘法折扣（而不是固定减分）：信息量相当时优先搜区；残血或被弓箭手狙击时风险更高；
      // 同时保证信息行动仍优先于盲目攻击与移动，让 AI 能持续缩小范围直至锁定目标。
      const exposure = Math.min(
        0.35,
        0.15 + (obs.self.hp <= 0.5 ? 0.05 : 0) + (bowThreat ? 0.05 : 0),
      );
      const score = base * (1 - exposure) * closeQuartersFactor;
      if (score > 0) {
        addCandidate(
          candidates,
          { type: 'inspectLine', targetId: opponent.id, lineType },
          score,
        );
      }
    }
  }
  return candidates;
}

function candidatesForFlashlight(
  obs: Observation,
  opponents: PublicPlayerView[],
): ScoredAction[] {
  if (obs.phase !== 'main' || !selfCanUseSkill(obs, 'flashlight')) return [];
  const candidates: ScoredAction[] = [];
  const size = obs.boardSize;

  for (const lineType of ['row', 'col'] as const) {
    for (let index = 0; index < size; index += 1) {
      const cells = lineCells(lineType, index, size);
      let expectedUnknown = 0;
      for (const opponent of opponents) {
        if (!opponent.alive) continue;
        const uncertainty = uncertaintyOf(obs, opponent);
        if (uncertainty <= 0.02) continue; // 已知确切位置的敌人被照到也不增加认知
        expectedUnknown += probabilityInCells(obs, opponent.id, cells);
      }
      if (expectedUnknown > 0.05) {
        addCandidate(
          candidates,
          { type: 'flashlight', lineType, index },
          1.05 + 1.6 * expectedUnknown,
        );
      }
    }
  }
  return candidates;
}

function canUseOwnedSkill(obs: Observation, skillId: SkillId): boolean {
  if (obs.phase !== 'main') return false;
  if (!isActiveSkill(skillId)) return false;
  if (SKILLS[skillId].requiresTwoPlayers && obs.players.length !== 2) return false;
  return selfCanUseSkill(obs, skillId);
}

function candidatesForSkills(
  obs: Observation,
  opponents: PublicPlayerView[],
): ScoredAction[] {
  if (obs.phase !== 'main') return [];
  const candidates: ScoredAction[] = [];
  const self = obs.self;
  const pos = self.activePosition;
  if (!pos) return candidates;
  const size = obs.boardSize;
  const hasTargets = opponents.length > 0;
  // 处于「无敌」的对手不会受到伤害：攻击类技能只针对可被伤害的对手（不浪费技能次数）。
  const hittable = hittableOpponents(opponents);

  // 金刀：斜对角相邻 1 格
  if (canUseOwnedSkill(obs, 'goldenBlade')) {
    for (const target of diagonalNeighbors(pos, size)) {
      if (isRemovedCell(obs, target)) continue;
      const presence = expectedOpponentsIn(obs, [target], hittable);
      const exact = exactOpponentsIn(obs, [target], hittable);
      if (presence >= 0.2 || exact > 0) {
        addCandidate(
          candidates,
          { type: 'goldenBlade', target },
          2.8 + 7 * presence + exact * 3,
        );
      }
    }
  }

  // 弓箭：任意一格。只射有较高概率命中或确切已知的目标格。
  if (canUseOwnedSkill(obs, 'bow')) {
    for (const target of allCells(size)) {
      if (isRemovedCell(obs, target)) continue;
      const isOwnCell = sameCoord(target, pos);
      const presence = expectedOpponentsIn(obs, [target], hittable);
      const anyPresence = probabilityAnyOpponentIn(obs, [target], hittable);
      const exact = exactOpponentsIn(obs, [target], hittable);
      if (exact > 0) {
        addCandidate(candidates, { type: 'bow', target }, 5.0 + 7 * presence + exact * 3);
      } else if (presence >= 0.3) {
        if (isOwnCell && anyPresence < 0.6) continue; // 自己格无把握时不赌自伤（按独立事件概率）
        addCandidate(candidates, { type: 'bow', target }, 4.2 + 6 * presence - (isOwnCell ? 1.2 : 0));
      }
    }
  }

  // 重击：周围 8 格（不含自己格；已缩掉的格子不可能有玩家，不计入覆盖）
  if (canUseOwnedSkill(obs, 'heavyStrike')) {
    const cells: Coord[] = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        if (dr === 0 && dc === 0) continue;
        const coord = { row: pos.row + dr, col: pos.col + dc };
        if (inside(coord, size) && !isRemovedCell(obs, coord)) cells.push(coord);
      }
    }
    const presence = expectedOpponentsIn(obs, cells, hittable);
    const exact = exactOpponentsIn(obs, cells, hittable);
    if (presence >= 0.5 || exact > 0) {
      addCandidate(
        candidates,
        { type: 'heavyStrike' },
        2.4 + 5 * presence + exact * 1.5,
      );
    }
  }

  // 尖刺：四方向距离 1、2
  if (canUseOwnedSkill(obs, 'spikes')) {
    const cells: Coord[] = [];
    for (const direction of DIRECTIONS) {
      for (const distance of [1, 2]) {
        const coord = stepAlong(pos, direction, distance);
        if (inside(coord, size) && !isRemovedCell(obs, coord)) cells.push(coord);
      }
    }
    const presence = expectedOpponentsIn(obs, cells, hittable);
    const exact = exactOpponentsIn(obs, cells, hittable);
    if (cells.length > 0 && (presence >= 0.5 || exact > 0)) {
      addCandidate(
        candidates,
        { type: 'spikes' },
        2.4 + 5 * presence + exact * 1.5,
      );
    }
  }

  // 大压：四方向距离 1~3
  if (canUseOwnedSkill(obs, 'crush')) {
    for (const direction of DIRECTIONS) {
      const cells: Coord[] = [];
      for (let distance = 1; distance <= 3; distance += 1) {
        const coord = stepAlong(pos, direction, distance);
        if (inside(coord, size) && !isRemovedCell(obs, coord)) cells.push(coord);
      }
      if (cells.length === 0) continue;
      const presence = expectedOpponentsIn(obs, cells, hittable);
      const exact = exactOpponentsIn(obs, cells, hittable);
      if (presence >= 0.5 || exact > 0) {
        addCandidate(
          candidates,
          { type: 'crush', direction },
          2.3 + 5 * presence + exact * 1.5,
        );
      }
    }
  }

  // 诅咒：任一格，格内其他存活玩家各扣 0.5（hp≤0.5 时致死）；同格有其他玩家时自己不受影响。
  // 无敌中的对手不受诅咒影响，不计入诅咒价值。
  if (canUseOwnedSkill(obs, 'curse')) {
    for (const target of allCells(size)) {
      if (isRemovedCell(obs, target)) continue;
      const isOwnCell = sameCoord(target, pos);
      let value = 0;
      let exactHere = 0;
      for (const opponent of hittable) {
        const p = probabilityAt(obs, opponent.id, target);
        if (p <= 0) continue;
        value += p * (opponent.hp <= 0.5 ? 3.0 : 1.2);
        const belief = beliefOf(obs, opponent.id);
        if (belief.exact && belief.candidates && sameCoord(belief.candidates[0], target)) {
          exactHere += 1;
        }
      }
      if (value <= 0.05) continue;
      if (isOwnCell && exactHere === 0 && probabilityInCells(obs, obs.selfId, [target]) > 0) {
        // 诅咒自己格且无其他玩家时自己扣 0.5；按「至少有一名对手同格」的独立事件概率判断把握。
        const enemyPresence = probabilityAnyOpponentIn(obs, [target], opponents);
        if (enemyPresence < 0.5) continue;
      }
      addCandidate(
        candidates,
        { type: 'curse', target },
        1.55 + 2.2 * value + exactHere * 0.5,
      );
    }
  }

  // 眩晕：仅双人模式；对方跳过 2 回合，自己获得 2 个额外行动回合，非常强。
  if (canUseOwnedSkill(obs, 'stun') && obs.players.length === 2 && hasTargets) {
    addCandidate(candidates, { type: 'stun' }, 9.0);
  }

  // 无敌：预计附近有威胁或自己血量偏低时使用。
  if (canUseOwnedSkill(obs, 'invincible') && self.invincibleTurns === 0) {
    const nearby: Coord[] = [];
    for (let dr = -2; dr <= 2; dr += 1) {
      for (let dc = -2; dc <= 2; dc += 1) {
        if (dr === 0 && dc === 0) continue;
        const coord = { row: pos.row + dr, col: pos.col + dc };
        if (inside(coord, size)) nearby.push(coord);
      }
    }
    const threat = expectedOpponentsIn(obs, nearby, opponents);
    if (self.hp <= 0.5 || threat >= 0.6) {
      addCandidate(
        candidates,
        { type: 'invincible' },
        3.3 + (self.hp <= 0.5 ? 2.5 : 0) + threat * 1.5,
      );
    }
  }

  // 领域：3×3 内预计有对手时才发动；范围内只有自己会扣 0.5。
  if (canUseOwnedSkill(obs, 'domain') && hasTargets) {
    const nearby: Coord[] = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        const coord = { row: pos.row + dr, col: pos.col + dc };
        if (inside(coord, size)) nearby.push(coord);
      }
    }
    const presence = probabilityAnyOpponentIn(obs, nearby, opponents);
    const exact = exactOpponentsIn(obs, nearby, opponents);
    if (presence >= 0.6 || exact > 0) {
      addCandidate(
        candidates,
        { type: 'domain' },
        3.6 + 2.0 * presence + exact * 1.0 - (self.hp <= 0.5 ? 0.8 : 0),
      );
    }
  }

  return candidates;
}

// ---------------------------------------------------------------------------
// 难度分级：简单 / 普通 / 困难
// ---------------------------------------------------------------------------
// 三档 AI 共用同一份 Observation（公开信息 + 自己的私密信息），都不读取对手隐藏状态。
// - 简单：沿用基础候选，但信息与技能权重更低、随机性更大，偶尔随手落子；
// - 普通：原有启发式（位置认知 → 搜区/查行列 → 靠近 → 攻击/技能）；
// - 困难：在合法候选中做更细致的一步收益评估——击杀期望、被击杀威胁、下回合攻击范围、
//   靠近梯度、资源消耗与连续「了」节奏，并主动规避对手可能反击的落位。

type HardActionEffects = {
  killed: number[];
  damaged: number[];
  selfDeathProb: number;
  selfDamageProb: number;
  infoValue: number;
};

type HardContext = {
  obs: Observation;
  opponents: PublicPlayerView[];
  pos: Coord;
  size: number;
  inDuel: boolean;
  invincibleActive: boolean;
  killValue: number;
};

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * 估计对手在下一回合击杀位于 cell 的我们的概率。
 * 只使用公开的对手技能与 AI 对对手位置的可能范围（均匀分布假设），不读取任何隐藏位置/次数。
 */
function opponentKillThreat(
  obs: Observation,
  opponent: PublicPlayerView,
  cell: Coord,
  inDuel: boolean,
): number {
  if (!opponent.alive) return 0;
  const size = obs.boardSize;
  const direct = probabilityInCells(obs, opponent.id, [cell, ...orthNeighbors(cell, size)]);
  if (inDuel) return direct; // 死斗中只有普通攻击可以造成伤害
  let survive = 1;
  for (const skillId of opponent.publicSkills) {
    let skillThreat = 0;
    switch (skillId) {
      case 'goldenBlade':
        skillThreat = 0.9 * probabilityInCells(obs, opponent.id, diagonalNeighbors(cell, size));
        break;
      case 'heavyStrike':
        // 对手位于 cell 的斜邻格时可用重击覆盖 cell（正交邻格已计入普通攻击）。
        skillThreat = 0.5 * probabilityInCells(obs, opponent.id, diagonalNeighbors(cell, size));
        break;
      case 'spikes': {
        const cells: Coord[] = [];
        for (const direction of DIRECTIONS) {
          for (const distance of [1, 2]) {
            const coord = stepAlong(cell, direction, distance);
            if (inside(coord, size)) cells.push(coord);
          }
        }
        skillThreat = 0.5 * probabilityInCells(obs, opponent.id, cells);
        break;
      }
      case 'crush': {
        const cells: Coord[] = [];
        for (const direction of DIRECTIONS) {
          for (let distance = 1; distance <= 3; distance += 1) {
            const coord = stepAlong(cell, direction, distance);
            if (inside(coord, size)) cells.push(coord);
          }
        }
        skillThreat = 0.6 * probabilityInCells(obs, opponent.id, cells);
        break;
      }
      case 'bow':
        // 弓箭可打任意格；对手剩余次数不可见，这里取折中的“可能还留着”估计。
        skillThreat = 0.28;
        break;
      case 'curse':
        // 诅咒可指定任意格：若对手已知道我们的位置且我们血量 ≤ 0.5，下一回合会被直接诅咒致死。
        // 位置隐蔽时的实际风险由行动暴露度（exposure）另行折算。
        skillThreat = obs.self.hp <= 0.5 ? 1 : 0;
        break;
      default:
        break;
    }
    survive *= 1 - clamp01(skillThreat);
  }
  // 秘密学习/强化后的未知内容：无法判断具体技能，按“可能是远程/范围技能”的保守基线计入威胁。
  if (opponent.hasUnknownSkills) {
    survive *= 1 - (obs.self.hp <= 0.5 ? 0.18 : 0.08);
  }
  return clamp01(1 - (1 - direct) * survive);
}

function emptyEffects(opponents: PublicPlayerView[]): HardActionEffects {
  return {
    killed: opponents.map(() => 0),
    damaged: opponents.map(() => 0),
    selfDeathProb: 0,
    selfDamageProb: 0,
    infoValue: 0,
  };
}

function cellAttackEffects(
  obs: Observation,
  opponents: PublicPlayerView[],
  target: Coord,
  pos: Coord,
): HardActionEffects {
  // 无敌中的对手免疫伤害：击杀概率为 0（但格内存在无敌对手时仍会挡下对自己的反伤）。
  const rawPresence = opponents.map((opponent) => probabilityAt(obs, opponent.id, target));
  const perOpponent = opponents.map((opponent, index) =>
    isInvincibleOpponent(opponent) ? 0 : rawPresence[index],
  );
  // 格内没有任何其他存活玩家（含无敌玩家也算占格阻挡自伤）才会伤到自己：∏(1 − p_i)。
  const noneAtTarget = rawPresence.reduce((miss, p) => miss * (1 - clamp01(p)), 1);
  const selfDeathProb = sameCoord(target, pos) ? clamp01(noneAtTarget) : 0;
  return {
    killed: perOpponent,
    damaged: opponents.map(() => 0),
    selfDeathProb,
    selfDamageProb: 0,
    infoValue: 0,
  };
}

function areaEffects(
  obs: Observation,
  opponents: PublicPlayerView[],
  cells: Coord[],
): HardActionEffects {
  return {
    killed: opponents.map((opponent) =>
      isInvincibleOpponent(opponent) ? 0 : probabilityInCells(obs, opponent.id, cells),
    ),
    damaged: opponents.map(() => 0),
    selfDeathProb: 0,
    selfDamageProb: 0,
    infoValue: 0,
  };
}

function curseEffects(
  obs: Observation,
  opponents: PublicPlayerView[],
  target: Coord,
  pos: Coord,
): HardActionEffects {
  const perOpponent = opponents.map((opponent) => probabilityAt(obs, opponent.id, target));
  const killed = opponents.map((opponent, index) =>
    isInvincibleOpponent(opponent) ? 0 : opponent.hp <= 0.5 ? perOpponent[index] : 0,
  );
  const damaged = opponents.map((opponent, index) =>
    isInvincibleOpponent(opponent) ? 0 : opponent.hp <= 0.5 ? 0 : perOpponent[index],
  );
  let selfDeathProb = 0;
  let selfDamageProb = 0;
  if (sameCoord(target, pos)) {
    const hadOther = probabilityAnyOpponentIn(obs, [target], opponents);
    if (obs.self.hp <= 0.5) {
      // 半血时诅咒自己格且格内没有其他玩家会直接致死。
      selfDeathProb = 1 - hadOther;
    } else {
      selfDamageProb = 1 - hadOther; // 自己格没有其他玩家时，施术者自己扣 0.5
    }
  }
  return {
    killed,
    damaged,
    selfDeathProb,
    selfDamageProb,
    infoValue: 0,
  };
}

/** 若对手已完全知道我们的位置，他们下一回合击杀位于 cell 的我们的估计概率。 */
function killThreatIfLocated(
  obs: Observation,
  opponents: PublicPlayerView[],
  cell: Coord,
  inDuel: boolean,
  killedProbs: number[],
): number {
  let survive = 1;
  for (let i = 0; i < opponents.length; i += 1) {
    const aliveProb = 1 - clamp01(killedProbs[i] ?? 0);
    if (aliveProb <= 0) continue;
    const p = opponentKillThreat(obs, opponents[i], cell, inDuel);
    survive *= 1 - p * aliveProb;
  }
  return 1 - survive;
}

/**
 * 下一回合被击杀的期望代价。
 * 当我们的位置已被对手通过公开信息高度锁定时，对手的一次必杀威胁不只是“少量风险”：
 * 留在原地继续搜区/查行列/空过，很可能直接把本局输掉，因此对高暴露下的致命威胁提高权重；
 * 位置隐蔽时仍保留较低权重，避免 AI 因对手可能有远程技能而完全不敢行动。
 */
const SURVIVAL_RISK_WEIGHT = 60;
/**
 * 困难 AI 的下回合死亡风险权重（v3.2 大规模对抗训练调参）：
 * 原值与普通 AI 相同（60），实测会让困难 AI 过度避战、错过先手与收割时机（对普通 AI 仅约 49%）；
 * 下调到 30 后困难 AI 对普通 AI 约 61%、对简单 AI 约 74%，且平均对局更短。
 */
const HARD_SURVIVAL_RISK_WEIGHT = 45;
/** 困难 AI 的额外击杀倾向（自对弈训练调参：0 → 22 让困难对普通从约 50% 提升到约 57%）。 */
const HARD_KILL_BONUS = 22;
/**
 * 立即获胜的绝对优先奖励（大规模自对弈发现）：旧评分只给击杀 +22，而站在下一批缩圈格上时
 * shrinkPositionScore 会扣 −60，导致 AI 在能一箭/一击杀死最后一名对手直接获胜时仍选择逃离缩圈格，
 * 错过必胜机会（3~6 人局自对弈中每 7200 局出现 138~209 次）。确定击杀全部对手或呐喊凑满点数
 * 直接获胜时加此项，保证压过任何位置/资源/风险修正。
 */
const IMMEDIATE_WIN_BONUS = 100_000;
function nextTurnDeathPenalty(
  obs: Observation,
  exposure: number,
  threatIfLocated: number,
  weight: number = SURVIVAL_RISK_WEIGHT,
): number {
  const patience = Math.max(0.15, 1 - Math.max(0, obs.turnNumber - 36) * 0.012);
  const riskFactor = Math.min(1, exposure + 0.28);
  const exposureScale = exposure >= 0.5 ? 1 : exposure >= 0.25 ? 0.55 : 0.25;
  return riskFactor * clamp01(threatIfLocated) * weight * exposureScale * patience;
}

/** 某个行动结算后，下一回合被对手击杀的期望代价（普通/困难难度共用）。 */
function actionSurvivalPenalty(
  ctx: HardContext,
  action: GameAction,
  weight: number = SURVIVAL_RISK_WEIGHT,
): number {
  if (ctx.invincibleActive || action.type === 'invincible') return 0;
  const ourPos = actionResultPosition(ctx, action);
  const killed = actionKilledProbabilities(ctx, action);
  const exposure = exposureAfterAction(ctx.obs, action, ourPos);
  const threatIfLocated = killThreatIfLocated(
    ctx.obs,
    ctx.opponents,
    ourPos,
    ctx.inDuel,
    killed,
  );
  let selfDeathRisk = 0;
  const target = 'target' in action ? action.target : null;
  if (target && sameCoord(target, ctx.pos)) {
    const isSelfKillAttack =
      action.type === 'normalAttack' ||
      action.type === 'finisherAttack' ||
      action.type === 'goldenBlade' ||
      action.type === 'bow' ||
      (action.type === 'curse' && ctx.obs.self.hp <= 0.5);
    if (isSelfKillAttack) {
      // 格内有任意其他存活玩家（即使无敌，引擎判定也阻止自伤）即可避免自伤；
      // 必须用「至少一人在格内」的独立事件概率 1 − ∏(1 − p_i)，不能把多名对手的概率之和当成存在概率。
      const hadOther = probabilityAnyOpponentIn(ctx.obs, [target], ctx.opponents);
      selfDeathRisk = 1 - hadOther;
    }
  }
  // 残血时发动「领域」且 3×3 内没有其他玩家会直接扣 0.5 致死。
  if (action.type === 'domain' && ctx.obs.self.hp <= 0.5) {
    const zone: Coord[] = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        const coord = { row: ctx.pos.row + dr, col: ctx.pos.col + dc };
        if (inside(coord, ctx.size)) zone.push(coord);
      }
    }
    const presence = probabilityAnyOpponentIn(ctx.obs, zone, ctx.opponents);
    selfDeathRisk = Math.max(selfDeathRisk, 1 - presence);
  }
  return nextTurnDeathPenalty(ctx.obs, exposure, threatIfLocated, weight) + selfDeathRisk * 70;
}

/**
 * 对手可能所在格子的并集（任意对手完全未知时返回 null，表示全盘皆有可能）。
 * 用于约束攻击候选：不能把技能/攻击浪费在对手不可能存在的格子上。
 */
function possibleOpponentCellKeys(obs: Observation, opponents: PublicPlayerView[]): Set<string> | null {
  const keys = new Set<string>();
  const removed = obs.phase === 'main' ? obs.shrink.removedCells : [];
  for (const opponent of opponents) {
    if (!opponent.alive) continue;
    // 处于「无敌」的对手不会受到伤害：不把攻击/诅咒浪费在他们可能所在（且只可能在他们）的格子上。
    if (isInvincibleOpponent(opponent)) continue;
    const belief = beliefOf(obs, opponent.id);
    if (!belief.candidates) return null;
    for (const cell of belief.candidates) {
      if (removed.some((gone) => sameCoord(gone, cell))) continue; // 已缩掉的格子不可能有存活玩家
      keys.add(coordKey(cell));
    }
  }
  return keys;
}

/** 该行动实际攻击/影响的格子（仅攻击类行动；非攻击返回 null）。 */
function attackCellsForAction(
  action: GameAction,
  pos: Coord,
  size: number,
  inDuel: boolean,
): Coord[] | null {
  switch (action.type) {
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow':
    case 'curse':
      return [{ ...action.target }];
    case 'heavyStrike': {
      const cells: Coord[] = [];
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const coord = { row: pos.row + dr, col: pos.col + dc };
          if (inside(coord, size)) cells.push(coord);
        }
      }
      return cells;
    }
    case 'spikes': {
      const cells: Coord[] = [];
      for (const direction of DIRECTIONS) {
        for (const distance of [1, 2]) {
          const coord = stepAlong(pos, direction, distance);
          if (inside(coord, size)) cells.push(coord);
        }
      }
      return cells;
    }
    case 'crush': {
      const cells: Coord[] = [];
      for (let distance = 1; distance <= 3; distance += 1) {
        const coord = stepAlong(pos, action.direction, distance);
        if (inside(coord, size)) cells.push(coord);
      }
      return cells;
    }
    default:
      void inDuel;
      return null;
  }
}

/**
 * 过滤攻击不可能格子的候选：
 * - 单格攻击目标必须位于至少一名对手的可能位置集合内；
 * - 范围攻击必须至少覆盖一个对手可能位置；
 * - 任一对手位置完全未知时不进行过滤（全盘皆有可能）。
 */
function filterCandidatesByPossibleSet(
  ctx: HardContext,
  candidates: ScoredAction[],
): ScoredAction[] {
  const possible = possibleOpponentCellKeys(ctx.obs, ctx.opponents);
  if (!possible) return candidates;
  return candidates.filter((candidate) => {
    const cells = attackCellsForAction(candidate.action, ctx.pos, ctx.size, ctx.inDuel);
    if (!cells) return true;
    if (cells.length === 0) return false;
    return cells.some((cell) => possible.has(coordKey(cell)));
  });
}

function filterHardCandidatesByPossibleSet(
  ctx: HardContext,
  candidates: HardCandidate[],
): HardCandidate[] {
  const possible = possibleOpponentCellKeys(ctx.obs, ctx.opponents);
  if (!possible) return candidates;
  return candidates.filter((candidate) => {
    const cells = attackCellsForAction(candidate.action, ctx.pos, ctx.size, ctx.inDuel);
    if (!cells) return true;
    if (cells.length === 0) return false;
    return cells.some((cell) => possible.has(coordKey(cell)));
  });
}

/**
 * 执行 action 后，对手仅凭公开信息把我们的真实位置定位到「ourPosAfter」的概率。
 * 与 observation.ts 重放公开事件的规则保持一致（只使用公开事件与自己的公开配置）。
 */
function exposureAfterAction(obs: Observation, action: GameAction, ourPosAfter: Coord): number {
  const size = obs.boardSize;
  const boardCells = size * size;
  const current = obs.selfExposure;
  const currentSet = current.candidates;

  const probFromSet = (cells: Coord[] | null, cell: Coord): number => {
    if (!cells) return 1 / boardCells;
    if (cells.length === 0) return 0;
    return cells.some((c) => sameCoord(c, cell)) ? 1 / cells.length : 0;
  };

  switch (action.type) {
    case 'le':
    case 'sprint': {
      if (!currentSet) return 1 / boardCells;
      const next = new Set<string>();
      for (const from of currentSet) {
        if (action.type === 'sprint') {
          for (const coord of allCells(size)) {
            if (manhattan(from, coord) <= 6) next.add(coordKey(coord));
          }
        } else {
          for (const coord of orthNeighbors(from, size)) next.add(coordKey(coord));
          if (obs.self.publicSkills.includes('footStrength') && obs.phase === 'main') {
            // 足力健走 2 格同样不能回到出发格。
            for (const coord of walkTwoDestinations(from, size)) next.add(coordKey(coord));
          }
        }
      }
      if (next.size >= boardCells) return 1 / boardCells;
      return next.has(coordKey(ourPosAfter)) ? 1 / next.size : 0;
    }
    case 'walkTwo': {
      const origin = obs.self.activePosition;
      if (!origin) return 1 / boardCells;
      const cells = walkTwoDestinations(origin, size);
      return cells.some((c) => sameCoord(c, ourPosAfter)) ? 1 / cells.length : 0;
    }
    case 'shout':
      // 呐喊直接向所有人广播自己的确切坐标。
      return 1;
    case 'inspectLine': {
      // 问目标所在行会公开自己所在列，问所在列会公开自己所在行。
      const revealedLineType: LineType = action.lineType === 'row' ? 'col' : 'row';
      const index = revealedLineType === 'row' ? ourPosAfter.row - 1 : ourPosAfter.col;
      const line = lineCells(revealedLineType, index, size);
      if (!currentSet) return 1 / line.length;
      const allowed = new Set(line.map(coordKey));
      const intersection = currentSet.filter((coord) => allowed.has(coordKey(coord)));
      const cells = intersection.length > 0 ? intersection : line;
      return cells.some((c) => sameCoord(c, ourPosAfter)) ? 1 / cells.length : 0;
    }
    case 'normalAttack':
    case 'finisherAttack': {
      // 普通攻击/补刀只能打自己所在格或上下左右相邻格：公开攻击格后，对手把我们的可能位置
      // 收窄为「此前公开范围 ∩ {目标格及其上下左右相邻格}」（与 observation.ts 的 attack_declared 一致）。
      // 例如已被搜区锁定在左下分区（3×3）后原地攻击 5d：合法起点 {5c,5d,5e,4d} ∩ 左下 = {5c}，位置完全暴露。
      const origins = [{ ...action.target }, ...orthNeighbors(action.target, size)];
      const allowed = new Set(origins.map(coordKey));
      const next = currentSet ? currentSet.filter((coord) => allowed.has(coordKey(coord))) : origins;
      if (next.length === 0) return probFromSet(currentSet, ourPosAfter);
      return next.some((coord) => sameCoord(coord, ourPosAfter)) ? 1 / next.length : 0;
    }
    case 'goldenBlade': {
      // 金刀只能打斜对角相邻格：对手把我们的可能位置收窄为斜邻格（再与此前公开范围取交集）。
      const origins = diagonalNeighbors(action.target, size);
      const allowed = new Set(origins.map(coordKey));
      const next = currentSet ? currentSet.filter((coord) => allowed.has(coordKey(coord))) : origins;
      if (next.length === 0) return probFromSet(currentSet, ourPosAfter);
      return next.some((coord) => sameCoord(coord, ourPosAfter)) ? 1 / next.length : 0;
    }
    case 'crush':
      // 大压的覆盖格与方向唯一决定起点（首格的反方向一格），起点就是自己当前位置 → 位置完全公开。
      return 1;
    case 'heavyStrike':
    case 'spikes':
      // 规则要求公开使用者的确切位置
      return 1;
    case 'bow':
    case 'curse':
    case 'domain':
    case 'stun':
    case 'invincible':
    case 'searchArea':
    case 'learnSkill':
    case 'skipLearnSkill':
    case 'declineFinisher': {
      // 不额外暴露位置（可指向任意格或只影响状态）
      return probFromSet(currentSet, ourPosAfter);
    }
    case 'flashlight': {
      // 手电公开所选行/列上的所有存活玩家（包括自己）：若自己在该行/列上则位置完全公开。
      const lineIndex = action.lineType === 'row' ? ourPosAfter.row - 1 : ourPosAfter.col;
      return action.index === lineIndex ? 1 : probFromSet(currentSet, ourPosAfter);
    }
    default:
      return probFromSet(currentSet, ourPosAfter);
  }
}

const HARD_ACTION_COST: Partial<Record<GameAction['type'], number>> = {
  sprint: 0.35,
  goldenBlade: 0.15,
  bow: 0.4,
  heavyStrike: 0.55,
  spikes: 0.55,
  crush: 0.45,
  curse: 0.2,
  invincible: 0.55,
  domain: 0,
  flashlight: 0,
  searchArea: 0,
  inspectLine: 0,
  stun: 0,
};

function isAttackActionType(type: GameAction['type']): boolean {
  return (
    type === 'normalAttack' ||
    type === 'finisherAttack' ||
    type === 'goldenBlade' ||
    type === 'bow' ||
    type === 'heavyStrike' ||
    type === 'spikes' ||
    type === 'crush' ||
    type === 'curse'
  );
}

/** 攻击即使未命中也会通过公开日志排除空格，为后续行动提供探测价值。 */
function probeInfoValue(ctx: HardContext, action: GameAction, effects: HardActionEffects): number {
  if (!isAttackActionType(action.type)) return 0;
  const { obs, opponents, pos, size } = ctx;
  let cellsCleared = 0;
  switch (action.type) {
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow':
    case 'curse':
      cellsCleared = 1;
      break;
    case 'heavyStrike': {
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          if (inside({ row: pos.row + dr, col: pos.col + dc }, size)) cellsCleared += 1;
        }
      }
      break;
    }
    case 'spikes': {
      for (const direction of DIRECTIONS) {
        for (const distance of [1, 2]) {
          if (inside(stepAlong(pos, direction, distance), size)) cellsCleared += 1;
        }
      }
      break;
    }
    case 'crush': {
      for (let distance = 1; distance <= 3; distance += 1) {
        if (inside(stepAlong(pos, action.direction, distance), size)) cellsCleared += 1;
      }
      break;
    }
    default:
      break;
  }
  if (cellsCleared === 0) return 0;
  const anyHit =
    1 -
    opponents.reduce(
      (prod, _opponent, index) =>
        prod * (1 - clamp01((effects.killed[index] ?? 0) + (effects.damaged[index] ?? 0))),
      1,
    );
  const missProb = clamp01(1 - anyHit);
  const uncertainty = opponents.reduce(
    (sum, opponent) => sum + (opponent.alive ? uncertaintyOf(obs, opponent) : 0),
    0,
  );
  const boardCells = size * size;
  return missProb * (cellsCleared / boardCells) * (1.4 + uncertainty * 1.6);
}

/**
 * 有限次数进攻技能的机会成本权重（v3.2 训练修订）。
 * 技能次数是稀缺资源，时机评估的核心是「命中把握」：次数越少、命中概率越低，
 * 把技能浪费在低概率尝试上的期望损失越大——例如仅 1 次的弓箭不应为了 1/3（甚至更低）
 * 概率的击杀轻易出手，而应留给确定击杀或高把握时机。
 */
const SCARCE_ATTACK_SKILL_WEIGHT: Partial<Record<SkillId, number>> = {
  bow: 14.0,
  heavyStrike: 10.0,
  spikes: 10.0,
  crush: 5.0,
  goldenBlade: 1.6,
  curse: 1.2,
};

function skillScarcityPenalty(
  obs: Observation,
  action: GameAction,
  killProb: number,
  damageProb: number,
): number {
  const skillId = actionSkillId(action);
  if (!skillId) return 0;
  const weight = SCARCE_ATTACK_SKILL_WEIGHT[skillId];
  if (!weight) return 0;
  const usesLeft = selfSkillUses(obs, skillId);
  if (usesLeft === null || usesLeft === undefined) return 0;
  const totalUses = SKILLS[skillId].uses;
  if (totalUses === null) return 0;
  const precision = clamp01(killProb + damageProb * 0.5);
  // 只剩最后一次时更保守；多次技能按剩余比例略微递减。
  const scarcity =
    usesLeft <= 1
      ? weight * 1.3
      : weight * (0.6 + 0.4 * Math.min(1, Math.max(0, usesLeft / totalUses)));
  return (1 - precision) * scarcity;
}

function hardScoreAction(
  ctx: HardContext,
  action: GameAction,
  effects: HardActionEffects,
  resourceCostOverride?: number,
): number {
  const { obs, opponents, pos, size, inDuel, invincibleActive, killValue } = ctx;
  const self = obs.self;
  const ourPosAfter =
    action.type === 'le' || action.type === 'walkTwo' || action.type === 'sprint'
      ? action.to
      : pos;
  const invincibleAfter = invincibleActive || action.type === 'invincible';

  let score = 0;

  // 1. 击杀/伤害收益（多个对手被同时击杀时略微递减）
  let expectedKills = 0;
  for (let i = 0; i < opponents.length; i += 1) {
    const killProb = clamp01(effects.killed[i] ?? 0);
    if (killProb > 0) {
      score += killProb * killValue * Math.max(0.7, 1 - 0.1 * expectedKills);
      expectedKills += killProb;
    }
    const damageProb = clamp01(effects.damaged[i] ?? 0);
    if (damageProb > 0) score += damageProb * 2.8;
  }

  // 1.5 有限次数进攻技能的时机成本：低命中把握时不要拿稀缺技能去赌小概率击杀。
  {
    let killProbSum = 0;
    let damageProbSum = 0;
    for (let i = 0; i < opponents.length; i += 1) {
      killProbSum += clamp01(effects.killed[i] ?? 0);
      damageProbSum += clamp01(effects.damaged[i] ?? 0);
    }
    score -= skillScarcityPenalty(obs, action, clamp01(killProbSum), clamp01(damageProbSum));
  }

  // 2. 自己的即时风险（攻击自己所在空格自杀 / 诅咒自己格扣血）
  const selfDeathProb = clamp01(effects.selfDeathProb);
  const selfDamageProb = clamp01(effects.selfDamageProb);
  if (invincibleAfter) {
    // 无敌期间不死也不扣血
  } else {
    // 参数重新评估：自杀是不可逆的巨大损失，明显重于普通击杀收益（尤其死斗 2×2 猜格时）。
    if (selfDeathProb > 0) score -= selfDeathProb * 70;
    if (selfDamageProb > 0) {
      score -= selfDamageProb * (self.hp <= 0.5 ? 14 : 2.6);
    }
  }

  // 3. 下一回合行动前被击杀的威胁：按「对手能通过公开信息把我们定位到这里的概率」加权，
  //    同时保留少量「即使没被定位，贴近对手也容易被盲探/搜后顺手攻击」的基线风险。
  //    回合数很大时（久攻不下）逐步降低避战权重，避免双方无限隐藏/换位拖延对局。
  if (!invincibleAfter) {
    const exposure = exposureAfterAction(obs, action, ourPosAfter);
    const threatIfLocated = killThreatIfLocated(obs, opponents, ourPosAfter, inDuel, effects.killed);
    score -= nextTurnDeathPenalty(obs, exposure, threatIfLocated, HARD_SURVIVAL_RISK_WEIGHT);
  }

  // 4. 下回合可攻击到的期望对手数（同格或上下左右相邻）
  const reachCells = [ourPosAfter, ...orthNeighbors(ourPosAfter, size)];
  let reach = 0;
  for (let i = 0; i < opponents.length; i += 1) {
    const aliveProb = 1 - clamp01(effects.killed[i] ?? 0);
    if (aliveProb <= 0) continue;
    reach += aliveProb * probabilityInCells(obs, opponents[i].id, reachCells);
  }
  score += reach * 2.1;

  // 5. 向已知/推测对手靠近 + 轻微中心偏好；
  //    落到对手可能所在格会送给对手「攻击自己格」的机会，且移动本身不造成伤害，必须明显扣分。
  let approach = 0;
  for (const opponent of opponents) {
    const belief = beliefOf(obs, opponent.id);
    if (!belief.candidates || belief.candidates.length === 0) continue;
    let total = 0;
    for (const candidate of belief.candidates) total += manhattan(ourPosAfter, candidate);
    // 对手正在呐喊或接近靠呐喊获胜时，更积极地逼近以制止对方。
    const priority = isShoutThreat(opponent) ? 1.9 : 1;
    approach -= 0.5 * priority * (total / belief.candidates.length);
  }
  score += approach + 0.16 * centrality(ourPosAfter, size);
  // 经典模式缩圈（v3.2）：停留在即将缩掉的格子会被淘汰；提前向下一批安全区靠拢。
  // 攻击/信息行动不会改变位置，因此若当前就站在危险格上，这一项会推动 AI 先逃离。
  score += shrinkPositionScore(obs, ourPosAfter);
  if (inDuel && (action.type === 'le' || action.type === 'walkTwo')) {
    const overlapProb = clamp01(expectedOpponentsIn(obs, [ourPosAfter], opponents));
    score -= overlapProb * 3.0;
  }

  // 6. 信息行动的价值（沿用普通难度的信息量公式）
  score += effects.infoValue;

  // 7. 资源成本与节奏
  score -= resourceCostOverride ?? HARD_ACTION_COST[action.type] ?? 0;
  if (action.type === 'le' && self.consecutiveLeCount === 1) score -= 0.15;
  if (action.type === 'walkTwo') {
    score -= 0.3; // 公开出发点
    if (self.consecutiveLeCount >= 1) score += 0.2; // 重置连续「了」
    if (sameCoord(action.to, pos)) {
      score -= 0.45; // 原地折返不应成为反复空过的默认选择
    } else if (selfHasSkill(obs, 'returnSpear')) {
      const originPresence = expectedOpponentsIn(obs, [pos], opponents);
      score += originPresence * 1.6;
    }
  }
  if (action.type === 'sprint') {
    score -= 0.1;
    if (self.consecutiveLeCount >= 1) score += 0.1;
  }
  // 参数重新评估：长局逐步加强进攻与探测，避免久攻不下或无限避战。
  if (isAttackActionType(action.type)) {
    score += Math.min(3.6, Math.max(0, obs.turnNumber - 24) * 0.055);
  }

  return score;
}

// ---------------------------------------------------------------------------
// 困难 AI 的简单搜索：自己的候选行动 → 采样对手可能位置 → 对手最佳反击 / 自己下一回合机会
// 只使用 Observation（对手位置来自公开信息推导出的可能范围），不读取任何隐藏状态。
// ---------------------------------------------------------------------------

function actionResultPosition(ctx: HardContext, action: GameAction): Coord {
  if (action.type === 'le' || action.type === 'walkTwo' || action.type === 'sprint') {
    return action.to;
  }
  return ctx.pos;
}

/** 该行动预计击杀各对手的概率（与 hardEffectsForAction 使用同一套公开信息估计）。 */
function actionKilledProbabilities(ctx: HardContext, action: GameAction): number[] {
  const { obs, opponents, pos, size } = ctx;
  switch (action.type) {
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow':
      return opponents.map((opponent) =>
        isInvincibleOpponent(opponent) ? 0 : probabilityAt(obs, opponent.id, action.target),
      );
    case 'heavyStrike': {
      const cells: Coord[] = [];
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const coord = { row: pos.row + dr, col: pos.col + dc };
          if (inside(coord, size)) cells.push(coord);
        }
      }
      return areaEffects(obs, opponents, cells).killed;
    }
    case 'spikes': {
      const cells: Coord[] = [];
      for (const direction of DIRECTIONS) {
        for (const distance of [1, 2]) {
          const coord = stepAlong(pos, direction, distance);
          if (inside(coord, size)) cells.push(coord);
        }
      }
      return areaEffects(obs, opponents, cells).killed;
    }
    case 'crush': {
      const cells: Coord[] = [];
      for (let distance = 1; distance <= 3; distance += 1) {
        const coord = stepAlong(pos, action.direction, distance);
        if (inside(coord, size)) cells.push(coord);
      }
      return areaEffects(obs, opponents, cells).killed;
    }
    case 'curse':
      return opponents.map((opponent) =>
        !isInvincibleOpponent(opponent) && opponent.hp <= 0.5
          ? probabilityAt(obs, opponent.id, action.target)
          : 0,
      );
    default:
      return opponents.map(() => 0);
  }
}

/** 从对手的可能位置集合中确定性地均匀取样（未知时覆盖整个棋盘的代表性格子）。 */
function sampleBeliefCells(
  obs: Observation,
  playerId: string,
  maxSamples: number,
): Coord[] {
  const belief = beliefOf(obs, playerId);
  const cells = belief.candidates ?? allCells(obs.boardSize);
  if (cells.length === 0) return [];
  if (cells.length <= maxSamples) return cells;
  const picked: Coord[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < maxSamples; i += 1) {
    let index = Math.floor((i * cells.length) / maxSamples);
    while (index < cells.length - 1 && seen.has(coordKey(cells[index]))) index += 1;
    const cell = cells[index];
    if (seen.has(coordKey(cell))) continue;
    seen.add(coordKey(cell));
    picked.push(cell);
  }
  return picked;
}

/**
 * 若攻击者位于 from、目标位于 target，下一步直接击杀目标的概率估计。
 * 含位置/技能形状判断；技能剩余次数未知时按保守系数折算（只依赖公开技能与可能位置）。
 */
function publicSkillAvail(skillId: SkillId | null, turnNumber: number): number {
  // 未知技能：不知道是什么、也不知道剩余次数，按中等可用性保守折算。
  if (!skillId) return 0.45;
  switch (skillId) {
    case 'goldenBlade':
      return 0.96;
    case 'curse':
      return 0.95;
    case 'stun':
    case 'sprint':
    case 'crush':
    case 'finisher':
      return clamp01(0.86 - Math.max(0, turnNumber - 12) * 0.006);
    case 'bow':
    case 'heavyStrike':
    case 'spikes':
    case 'invincible':
      return clamp01(0.74 - Math.max(0, turnNumber - 8) * 0.009);
    default:
      return 1;
  }
}

function immediateKillChance(
  obs: Observation,
  skillId: SkillId | null,
  from: Coord,
  target: Coord,
  inDuel: boolean,
  targetHp: number,
  skillAvail = 1,
  treatUnknownAsThreat = true,
): number {
  const size = obs.boardSize;
  // 普通攻击覆盖自己所在格与上下左右相邻格。
  if (sameCoord(from, target) || orthNeighbors(target, size).some((cell) => sameCoord(cell, from))) {
    return 1;
  }
  if (inDuel || skillAvail <= 0) return 0;
  if (!skillId) {
    if (!treatUnknownAsThreat) return 0;
    return clamp01((targetHp <= 0.5 ? 0.22 : 0.1) * skillAvail);
  }
  let chance = 0;
  switch (skillId) {
    case 'goldenBlade':
      if (diagonalNeighbors(target, size).some((cell) => sameCoord(cell, from))) chance = 0.9;
      break;
    case 'heavyStrike': {
      const chebyshev = Math.max(Math.abs(from.row - target.row), Math.abs(from.col - target.col));
      if (chebyshev === 1 && !sameCoord(from, target)) chance = 0.85;
      break;
    }
    case 'spikes': {
      const distance = manhattan(from, target);
      if ((from.row === target.row || from.col === target.col) && distance >= 1 && distance <= 2) {
        chance = 0.9;
      }
      break;
    }
    case 'crush': {
      const distance = manhattan(from, target);
      if ((from.row === target.row || from.col === target.col) && distance >= 1 && distance <= 3) {
        chance = 0.85;
      }
      break;
    }
    case 'bow':
      chance = 0.35;
      break;
    case 'curse':
      if (targetHp <= 0.5) chance = 0.45;
      break;
    default:
      break;
  }
  return clamp01(chance * skillAvail);
}

function minManhattanToCells(from: Coord, cells: Coord[]): number {
  let best = Infinity;
  for (const cell of cells) best = Math.min(best, manhattan(from, cell));
  return best;
}

function minMoveTurns(distance: number, sprintAvail: number): number {
  if (distance <= 0) return 0;
  if (sprintAvail >= 0.35) {
    if (distance <= 6) return 1;
    return 1 + Math.ceil((distance - 6) / 2);
  }
  return Math.ceil(distance / 2);
}

function skillAttackOrigins(
  skillId: SkillId,
  target: Coord,
  size: number,
): { cells: Coord[]; factor: number } | null {
  switch (skillId) {
    case 'goldenBlade':
      return { cells: diagonalNeighbors(target, size), factor: 0.9 };
    case 'heavyStrike': {
      const cells: Coord[] = [];
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const coord = { row: target.row + dr, col: target.col + dc };
          if (inside(coord, size)) cells.push(coord);
        }
      }
      return { cells, factor: 0.85 };
    }
    case 'spikes': {
      const cells: Coord[] = [];
      for (const direction of DIRECTIONS) {
        for (const distance of [1, 2]) {
          const coord = stepAlong(target, direction, distance);
          if (inside(coord, size)) cells.push(coord);
        }
      }
      return { cells, factor: 0.9 };
    }
    case 'crush': {
      const cells: Coord[] = [];
      for (const direction of DIRECTIONS) {
        for (let distance = 1; distance <= 3; distance += 1) {
          const coord = stepAlong(target, direction, distance);
          if (inside(coord, size)) cells.push(coord);
        }
      }
      return { cells, factor: 0.85 };
    }
    default:
      return null;
  }
}

/**
 * 更深视界的击杀搜索：返回从 from 出发、在 horizon 个行动回合内击杀位于 target 目标的概率估计。
 * 综合考虑普通攻击、对手/自己持有的公开技能形状、移动速度（走 2 步 / 足力健 / 疾跑）与技能可用性。
 */
function killChanceWithinTurns(
  obs: Observation,
  skillId: SkillId | null,
  skillAvail: number,
  from: Coord,
  target: Coord,
  targetHp: number,
  inDuel: boolean,
  horizon: number,
): number {
  const size = obs.boardSize;
  const sprintAvail = skillId === 'sprint' ? skillAvail : 0;
  let bestChance = 0;
  const consider = (turns: number, chance: number): void => {
    if (turns <= horizon && chance > bestChance) bestChance = chance;
  };

  // 普通攻击路径：进入目标所在格或上下左右相邻格。
  const normalOrigins = [target, ...orthNeighbors(target, size)];
  const normalDist = minManhattanToCells(from, normalOrigins);
  if (normalDist === 0) {
    consider(1, 1);
  } else {
    const moveTurns = minMoveTurns(normalDist, sprintAvail);
    const sprintFactor = sprintAvail >= 0.35 ? clamp01(0.6 + 0.4 * sprintAvail) : 1;
    consider(1 + moveTurns, sprintFactor);
  }

  if (!inDuel && skillId && skillAvail > 0) {
    if (skillId === 'bow') {
      consider(1, 0.35 * skillAvail);
    } else if (skillId === 'curse') {
      if (targetHp <= 0.5) consider(1, 0.45 * skillAvail);
    } else if (skillId === 'returnSpear') {
      if (sameCoord(from, target)) consider(1, 0.8 * skillAvail);
    } else {
      const shape = skillAttackOrigins(skillId, target, size);
      if (shape) {
        const dist = minManhattanToCells(from, shape.cells);
        if (dist === 0) {
          consider(1, shape.factor * skillAvail);
        } else {
          const moveTurns = minMoveTurns(dist, sprintAvail);
          const sprintFactor = sprintAvail >= 0.35 ? clamp01(0.6 + 0.4 * sprintAvail) : 1;
          consider(1 + moveTurns, shape.factor * skillAvail * sprintFactor);
        }
      }
    }
  }
  return clamp01(bestChance);
}

function domainZoneCells(target: Coord, size: number): Coord[] {
  const cells: Coord[] = [];
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      const coord = { row: target.row + dr, col: target.col + dc };
      if (inside(coord, size)) cells.push(coord);
    }
  }
  return cells;
}

function searchActionKey(action: GameAction): string {
  switch (action.type) {
    case 'le':
      return `le:${action.to.row},${action.to.col}:${action.footStrengthTwo ? 1 : 0}`;
    case 'walkTwo':
    case 'sprint':
      return `${action.type}:${action.to.row},${action.to.col}`;
    case 'normalAttack':
    case 'goldenBlade':
    case 'bow':
    case 'curse':
    case 'finisherAttack':
      return `${action.type}:${action.target.row},${action.target.col}`;
    case 'crush':
      return `crush:${action.direction}`;
    case 'searchArea':
    case 'inspectLine':
      return `${action.type}:${action.targetId}:${action.type === 'inspectLine' ? action.lineType : ''}`;
    case 'flashlight':
      return `flashlight:${action.lineType}:${action.index}`;
    default:
      return action.type;
  }
}

function normalAttackCanHit(from: Coord, target: Coord, size: number): boolean {
  return sameCoord(from, target) || orthNeighbors(target, size).some((cell) => sameCoord(cell, from));
}

/** 行动会消耗的技能（没有则返回 null）。 */
function actionSkillId(action: GameAction): SkillId | null {
  const map: Partial<Record<GameAction['type'], SkillId>> = {
    flashlight: 'flashlight',
    goldenBlade: 'goldenBlade',
    bow: 'bow',
    curse: 'curse',
    sprint: 'sprint',
    heavyStrike: 'heavyStrike',
    spikes: 'spikes',
    crush: 'crush',
    stun: 'stun',
    invincible: 'invincible',
    domain: 'domain',
    finisherAttack: 'finisher',
  };
  return map[action.type] ?? null;
}

const KILL_CAPABLE_SKILLS = new Set<SkillId>([
  'goldenBlade',
  'heavyStrike',
  'spikes',
  'crush',
  'bow',
  'curse',
  'sprint',
  'returnSpear',
]);

/** 执行 action 后，我方剩余可用的击杀相关技能（多技能库存；用于后续回合反击机会估计）。 */
function ourFollowUpSkills(
  obs: Observation,
  action: GameAction,
): Array<{ skillId: SkillId | null; avail: number }> {
  const used = actionSkillId(action);
  const list: Array<{ skillId: SkillId | null; avail: number }> = [{ skillId: null, avail: 1 }];
  for (const entry of obs.self.skills) {
    if (!KILL_CAPABLE_SKILLS.has(entry.skillId)) continue;
    let uses = entry.usesLeft;
    if (used === entry.skillId && uses !== null) uses = Math.max(0, uses - 1);
    if (uses !== null && uses <= 0) continue;
    list.push({ skillId: entry.skillId, avail: 1 });
  }
  return list;
}

/** 对手公开已知（以及未知秘密学习）的击杀相关技能与可用性估计。 */
function opponentThreatSkills(
  obs: Observation,
  opponent: PublicPlayerView,
  inDuel: boolean,
): Array<{ skillId: SkillId | null; avail: number }> {
  // 基线：普通攻击（不依赖技能；skillId=null 且 avail=0 只触发普通攻击路径）。
  const list: Array<{ skillId: SkillId | null; avail: number }> = [
    { skillId: null, avail: 0 },
  ];
  for (const skillId of opponent.publicSkills) {
    if (!inDuel && KILL_CAPABLE_SKILLS.has(skillId)) {
      list.push({ skillId, avail: publicSkillAvail(skillId, obs.turnNumber) });
    }
  }
  if (!inDuel && opponent.hasUnknownSkills) {
    list.push({ skillId: null, avail: publicSkillAvail(null, obs.turnNumber) });
  }
  return list;
}

/**
 * 浅层前瞻搜索：对每个候选行动采样对手可能位置，估算对手下一回合的直接击杀反击
 * 与我方下一回合的反击机会，并按公开暴露度加权扣除风险。
 */
const LOOKAHEAD_RISK_TWO = 0.25;
const LOOKAHEAD_RISK_THREE = 0.06;
const LOOKAHEAD_OPP_TWO = 0.12;
const LOOKAHEAD_OPP_THREE = 0.04;

function simpleSearchAdjustment(ctx: HardContext, action: GameAction): number {
  if (action.type === 'domain' || action.type === 'stun') return 0;
  const { obs, opponents, inDuel } = ctx;
  const ourPos = actionResultPosition(ctx, action);
  const invincibleAfter = ctx.invincibleActive || action.type === 'invincible';
  const killed = actionKilledProbabilities(ctx, action);
  let selfDeathRisk = 0;
  if (
    !invincibleAfter &&
    (action.type === 'normalAttack' ||
      action.type === 'finisherAttack' ||
      action.type === 'goldenBlade' ||
      action.type === 'bow') &&
    sameCoord(action.target, ctx.pos)
  ) {
    const hitProb = probabilityAnyOpponentIn(obs, [ctx.pos], opponents);
    selfDeathRisk = 1 - hitProb;
  }
  const exposure = exposureAfterAction(obs, action, ourPos);
  const riskFactor = Math.min(1, exposure + 0.28);
  const ourSkills = ourFollowUpSkills(obs, action);
  const maxSamples = 8;

  let survive = 1;
  let surviveTwo = 1;
  let surviveThree = 1;
  let followUp = 0;
  let followTwo = 0;
  let followThree = 0;
  for (let i = 0; i < opponents.length; i += 1) {
    const opponent = opponents[i];
    const aliveProb = 1 - clamp01(killed[i] ?? 0);
    if (aliveProb <= 0.02) continue;
    const samples = sampleBeliefCells(obs, opponent.id, maxSamples);
    if (samples.length === 0) continue;
    const oppThreatSkills = opponentThreatSkills(obs, opponent, inDuel);
    const domainAvail = inDuel
      ? 0
      : opponent.publicSkills.includes('domain')
        ? publicSkillAvail('domain', obs.turnNumber)
        : 0;
    const stunAvail =
      !inDuel && obs.players.length === 2 && opponent.publicSkills.includes('stun')
        ? publicSkillAvail('stun', obs.turnNumber)
        : 0;
    let opponentKill = 0;
    let opponentKillTwo = 0;
    let opponentKillThree = 0;
    let ourKill = 0;
    let ourKillTwo = 0;
    let ourKillThree = 0;
    let domainRiskTwo = 0;
    let domainRiskThree = 0;
    for (const sample of samples) {
      if (!invincibleAfter) {
        let sampleNow = 0;
        let sampleTwo = 0;
        let sampleThree = 0;
        for (const threatSkill of oppThreatSkills) {
          sampleNow = Math.max(
            sampleNow,
            immediateKillChance(
              obs,
              threatSkill.skillId,
              sample,
              ourPos,
              inDuel,
              obs.self.hp,
              threatSkill.avail,
              true,
            ),
          );
          sampleTwo = Math.max(
            sampleTwo,
            killChanceWithinTurns(
              obs,
              threatSkill.skillId,
              threatSkill.avail,
              sample,
              ourPos,
              obs.self.hp,
              inDuel,
              2,
            ),
          );
          sampleThree = Math.max(
            sampleThree,
            killChanceWithinTurns(
              obs,
              threatSkill.skillId,
              threatSkill.avail,
              sample,
              ourPos,
              obs.self.hp,
              inDuel,
              3,
            ),
          );
        }
        opponentKill += sampleNow;
        opponentKillTwo = Math.max(opponentKillTwo, sampleTwo);
        opponentKillThree = Math.max(opponentKillThree, sampleThree);
        // 对手「领域」：能在 1~3 回合内把 3×3 范围覆盖到我们时，提前拉开距离。
        if (domainAvail > 0) {
          const zone = domainZoneCells(ourPos, obs.boardSize);
          const dist = minManhattanToCells(sample, zone);
          const turns = 1 + minMoveTurns(dist, 0);
          if (turns <= 2) domainRiskTwo = Math.max(domainRiskTwo, 0.55 * domainAvail);
          if (turns <= 3) domainRiskThree = Math.max(domainRiskThree, 0.55 * domainAvail);
        }
      }
      let sampleOurNow = 0;
      let sampleOurTwo = 0;
      let sampleOurThree = 0;
      for (const ourSkill of ourSkills) {
        sampleOurNow = Math.max(
          sampleOurNow,
          immediateKillChance(
            obs,
            ourSkill.skillId,
            ourPos,
            sample,
            inDuel,
            opponent.hp,
            ourSkill.avail,
            false,
          ),
        );
        sampleOurTwo = Math.max(
          sampleOurTwo,
          killChanceWithinTurns(
            obs,
            ourSkill.skillId,
            ourSkill.avail,
            ourPos,
            sample,
            opponent.hp,
            inDuel,
            2,
          ),
        );
        sampleOurThree = Math.max(
          sampleOurThree,
          killChanceWithinTurns(
            obs,
            ourSkill.skillId,
            ourSkill.avail,
            ourPos,
            sample,
            opponent.hp,
            inDuel,
            3,
          ),
        );
      }
      ourKill += sampleOurNow;
      ourKillTwo = Math.max(ourKillTwo, sampleOurTwo);
      ourKillThree = Math.max(ourKillThree, sampleOurThree);
    }
    const count = samples.length;
    opponentKill /= count;
    opponentKillTwo /= count;
    opponentKillThree /= count;
    ourKill /= count;
    ourKillTwo /= count;
    ourKillThree /= count;
    let threatNow = opponentKill;
    let threatTwo = opponentKillTwo;
    let threatThree = opponentKillThree;
    // 对手「眩晕」（仅双人）：不依赖位置的强节奏技能，击杀持有者可消除该威胁。
    if (stunAvail > 0) {
      threatTwo = Math.max(threatTwo, 0.5 * stunAvail);
      threatThree = Math.max(threatThree, 0.5 * stunAvail);
    }
    survive *= 1 - aliveProb * threatNow;
    surviveTwo *= 1 - aliveProb * Math.max(threatNow, threatTwo, domainRiskTwo);
    surviveThree *= 1 - aliveProb * Math.max(threatNow, threatTwo, threatThree, domainRiskThree);
    followUp += aliveProb * ourKill;
    followTwo += aliveProb * Math.max(0, ourKillTwo - ourKill);
    followThree += aliveProb * Math.max(0, ourKillThree - ourKillTwo);
  }

  const retaliation = 1 - survive;
  const retaliationTwo = Math.max(0, clamp01(1 - surviveTwo) - retaliation);
  const retaliationThree = Math.max(0, clamp01(1 - surviveThree) - retaliation - retaliationTwo);
  const patience = Math.max(0.15, 1 - Math.max(0, obs.turnNumber - 36) * 0.012);
  const dangerPenalty =
    retaliation * riskFactor * 3.2 +
    retaliation * retaliation * 4.2 +
    retaliationTwo * riskFactor * LOOKAHEAD_RISK_TWO +
    retaliationThree * riskFactor * LOOKAHEAD_RISK_THREE;
  return (
    -dangerPenalty * patience -
    selfDeathRisk * 10 +
    followUp * 0.55 +
    followTwo * LOOKAHEAD_OPP_TWO +
    followThree * LOOKAHEAD_OPP_THREE
  );
}

// ---------------------------------------------------------------------------
// 困难 AI 深度搜索（v1.5）：信念小范围时的采样世界 4 层前瞻（对手技能 + 移动）
// ---------------------------------------------------------------------------

const LOOK_WORLDS_MAX = 2;
const LOOK_PLIES = 4;
const LOOK_ROOT_LIMIT = 4;
const LOOK_WEIGHT = 0.5;

const SEARCH_SKILL_USES: Record<SkillId, number | null> = {
  flashlight: null,
  heavyStrike: 1,
  goldenBlade: 6,
  bow: 1,
  curse: 4,
  footStrength: null,
  sprint: 2,
  stun: 2,
  spikes: 1,
  crush: 2,
  finisher: 4,
  invincible: 1,
  domain: null,
  returnSpear: null,
  stealth: null,
  craftStaff: null,
  dismantleStaff: null,
};

type LookSkill = {
  /** 公开已知的技能；null 表示对手存在秘密学习/未知技能（按通用威胁估计）。 */
  skill: SkillId | null;
  /** 仅自己的技能维护真实剩余次数；对手用 avail 概率估计。 */
  uses: number | null;
  avail: number;
};

type LookActor = {
  id: string;
  self: boolean;
  /** 多技能库存：自己为真实全部技能；对手为公开已知技能 + 可选的未知技能占位。 */
  skills: LookSkill[];
  hp: number;
  alive: boolean;
  pos: Coord;
  inv: number;
  extra: number;
  skip: number;
  le: number;
};

type LookWorld = {
  size: number;
  duel: boolean;
  /** 本世界连续「了」上限（死斗 / 主棋盘缩到 2×2 后为 1，其余为 2）。 */
  leLimit: number;
  turn: number;
  order: string[];
  idx: number;
  actors: Record<string, LookActor>;
  selfId: string;
  survive: number;
  exposure: number;
  anchor: Coord;
  oppCount: number;
};

type LookOppMove =
  | {
      kind: 'attack';
      prob: number;
      lethal: boolean;
      damage: number;
      consume: boolean;
      /** 该攻击对应的技能（normalAttack 为 null；未知技能为 null 且 consume=true）。 */
      skill: SkillId | null;
    }
  | { kind: 'move'; to: Coord; sprint: boolean }
  | { kind: 'stun' }
  | { kind: 'invincible' };

function looksEligible(obs: Observation, opponents: PublicPlayerView[]): boolean {
  if (opponents.length === 0) return false;
  return opponents.every((opponent) => {
    const belief = beliefOf(obs, opponent.id);
    return !!belief.candidates && belief.candidates.length <= LOOK_WORLDS_MAX;
  });
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    [x, y] = [y, x % y];
  }
  return x || 1;
}

function lookClone(world: LookWorld): LookWorld {
  const actors: Record<string, LookActor> = {};
  for (const id of Object.keys(world.actors)) {
    const actor = world.actors[id];
    actors[id] = {
      ...actor,
      pos: { ...actor.pos },
      skills: actor.skills.map((entry) => ({ ...entry })),
    };
  }
  return { ...world, order: [...world.order], actors, anchor: { ...world.anchor } };
}

function estimateAnchor(obs: Observation): Coord {
  const size = obs.boardSize;
  const center = { row: Math.ceil(size / 2), col: Math.floor((size - 1) / 2) };
  const belief = obs.selfExposure;
  if (!belief.candidates || belief.candidates.length === 0) return center;
  let row = 0;
  let col = 0;
  for (const cell of belief.candidates) {
    row += cell.row;
    col += cell.col;
  }
  return {
    row: Math.min(size, Math.max(1, Math.round(row / belief.candidates.length))),
    col: Math.min(size - 1, Math.max(0, Math.round(col / belief.candidates.length))),
  };
}

function currentExposure(obs: Observation): number {
  const candidates = obs.selfExposure.candidates;
  if (!candidates) return 1 / boardCellCount(obs);
  if (candidates.length === 0) return 1;
  return 1 / candidates.length;
}

function buildLookWorlds(
  obs: Observation,
  opponents: PublicPlayerView[],
  ctx: HardContext,
): LookWorld[] {
  const cellLists = opponents.map((opponent) => ({
    opponent,
    cells: beliefOf(obs, opponent.id).candidates ?? [],
  }));
  let count = 1;
  for (const item of cellLists) {
    const len = Math.max(1, item.cells.length);
    count = (count * len) / gcd(count, len);
    if (count > LOOK_WORLDS_MAX * 2) break;
  }
  if (count > 6 || !Number.isFinite(count)) count = LOOK_WORLDS_MAX;
  count = Math.max(1, Math.min(6, count));

  const order = ctx.inDuel && obs.duel ? [...obs.duel.order] : [...obs.mainOrder];
  const idx = ctx.inDuel && obs.duel ? obs.duel.currentIndex : obs.currentMainIndex;
  const anchor = estimateAnchor(obs);
  const worlds: LookWorld[] = [];
  for (let w = 0; w < count; w += 1) {
    const actors: Record<string, LookActor> = {
      [obs.selfId]: {
        id: obs.selfId,
        self: true,
        skills: obs.self.skills.map((entry) => ({
          skill: entry.skillId,
          uses: entry.usesLeft,
          avail: 1,
        })),
        hp: obs.self.hp,
        alive: obs.self.alive,
        pos: { ...(obs.self.activePosition ?? { row: 1, col: 0 }) },
        inv: obs.self.invincibleTurns,
        extra: obs.self.extraTurns,
        skip: obs.self.stunSkipTurns,
        le: obs.self.consecutiveLeCount,
      },
    };
    for (const item of cellLists) {
      const cells = item.cells;
      if (cells.length === 0) continue;
      const skills: LookSkill[] = item.opponent.publicSkills.map((skillId) => ({
        skill: skillId,
        uses: null,
        avail: publicSkillAvail(skillId, obs.turnNumber),
      }));
      if (item.opponent.hasUnknownSkills) {
        skills.push({ skill: null, uses: null, avail: publicSkillAvail(null, obs.turnNumber) });
      }
      actors[item.opponent.id] = {
        id: item.opponent.id,
        self: false,
        skills,
        hp: item.opponent.hp,
        alive: true,
        pos: { ...cells[w % cells.length] },
        inv: 0,
        extra: 0,
        skip: 0,
        le: 0,
      };
    }
    worlds.push({
      size: obs.boardSize,
      duel: ctx.inDuel,
      leLimit: maxConsecutiveLeForObs(obs),
      turn: obs.turnNumber,
      order,
      idx,
      actors,
      selfId: obs.selfId,
      survive: 1,
      exposure: currentExposure(obs),
      anchor,
      oppCount: opponents.length,
    });
  }
  return worlds;
}

function lookNextAlive(world: LookWorld, fromIndex: number): number {
  const len = world.order.length;
  for (let step = 1; step <= len; step += 1) {
    const index = (fromIndex + step) % len;
    const actor = world.actors[world.order[index]];
    if (actor && actor.alive) return index;
  }
  return fromIndex;
}

function lookAdvance(world: LookWorld): void {
  const actor = world.actors[world.order[world.idx]];
  if (actor) {
    if (actor.alive && actor.inv > 0) actor.inv -= 1;
    if (actor.alive && actor.extra > 0) {
      actor.extra -= 1;
      world.turn += 1;
      return;
    }
  }
  world.idx = lookNextAlive(world, world.idx);
  world.turn += 1;
}

function lookSkillUses(skill: SkillId | null): number | null {
  return skill ? SEARCH_SKILL_USES[skill] : null;
}

function lookActorHasSkill(actor: LookActor, skill: SkillId): boolean {
  return actor.skills.some((entry) => entry.skill === skill);
}

function lookFindSkill(actor: LookActor, skill: SkillId | null): LookSkill | undefined {
  if (skill === null) return actor.skills.find((entry) => entry.skill === null);
  return actor.skills.find((entry) => entry.skill === skill);
}

function lookConsume(actor: LookActor, skillId: SkillId | null = null): void {
  const entry = lookFindSkill(actor, skillId);
  if (!entry) return;
  if (actor.self) {
    if (entry.uses !== null) entry.uses = Math.max(0, entry.uses - 1);
    return;
  }
  if (!entry.skill) return;
  const uses = lookSkillUses(entry.skill);
  if (uses === null) return;
  entry.avail = uses <= 1 ? 0 : Math.max(0, entry.avail - 1 / uses);
}

function skillIdForAttackAction(type: GameAction['type']): SkillId | null {
  switch (type) {
    case 'goldenBlade':
      return 'goldenBlade';
    case 'bow':
      return 'bow';
    case 'heavyStrike':
      return 'heavyStrike';
    case 'spikes':
      return 'spikes';
    case 'crush':
      return 'crush';
    case 'curse':
      return 'curse';
    case 'finisherAttack':
      return 'finisher';
    default:
      return null;
  }
}

function lookAttackCells(pos: Coord, action: GameAction, size: number): Coord[] | null {
  switch (action.type) {
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow':
      return [{ ...action.target }];
    case 'heavyStrike': {
      const cells: Coord[] = [];
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const cell = { row: pos.row + dr, col: pos.col + dc };
          if (inside(cell, size)) cells.push(cell);
        }
      }
      return cells;
    }
    case 'spikes': {
      const cells: Coord[] = [];
      for (const dir of DIRECTIONS) {
        for (const dist of [1, 2]) {
          const cell = stepAlong(pos, dir, dist);
          if (inside(cell, size)) cells.push(cell);
        }
      }
      return cells;
    }
    case 'crush': {
      const cells: Coord[] = [];
      for (let dist = 1; dist <= 3; dist += 1) {
        const cell = stepAlong(pos, action.direction, dist);
        if (inside(cell, size)) cells.push(cell);
      }
      return cells;
    }
    default:
      return null;
  }
}

function lookResolveCells(
  world: LookWorld,
  actor: LookActor,
  cells: Coord[],
  selfHarm: boolean,
  half: boolean,
): void {
  const keys = new Set(cells.map(coordKey));
  let otherAtTarget = false;
  for (const id of Object.keys(world.actors)) {
    if (id === actor.id) continue;
    const target = world.actors[id];
    if (!target || !target.alive) continue;
    if (!keys.has(coordKey(target.pos))) continue;
    otherAtTarget = true;
    if (target.inv > 0) continue;
    target.hp -= half ? 0.5 : 1;
    if (target.hp <= 0) {
      target.hp = 0;
      target.alive = false;
    }
  }
  if (selfHarm && keys.has(coordKey(actor.pos)) && !otherAtTarget && actor.inv <= 0) {
    actor.hp -= half ? 0.5 : 1;
    if (actor.hp <= 0) {
      actor.hp = 0;
      actor.alive = false;
    }
  }
}

function lookApplySelf(world: LookWorld, action: GameAction): void {
  const self = world.actors[world.selfId];
  if (!self || !self.alive) return;
  const before = { ...self.pos };
  if (action.type === 'le') {
    self.pos = { ...action.to };
    self.le += 1;
  } else if (action.type === 'walkTwo') {
    const origin = { ...self.pos };
    self.pos = { ...action.to };
    self.le = 0;
    if (!world.duel && lookActorHasSkill(self, 'returnSpear')) {
      lookResolveCells(world, self, [origin], false, false);
    }
  } else if (action.type === 'sprint') {
    self.pos = { ...action.to };
    self.le = 0;
    lookConsume(self, 'sprint');
  } else if (action.type === 'curse') {
    lookResolveCells(world, self, [{ ...action.target }], true, true);
    lookConsume(self, 'curse');
  } else if (action.type === 'invincible') {
    self.inv = 5;
    lookConsume(self, 'invincible');
  } else if (action.type === 'stun') {
    // 眩晕刷新而不是延长：直接设为 2。
    for (const id of world.order) {
      if (id === self.id) continue;
      const other = world.actors[id];
      if (other && other.alive) {
        other.skip = 2;
        break;
      }
    }
    self.extra = 2;
    lookConsume(self, 'stun');
  } else {
    const cells = lookAttackCells(before, action, world.size);
    if (cells) {
      lookResolveCells(world, self, cells, action.type !== 'heavyStrike' && action.type !== 'spikes' && action.type !== 'crush', false);
      const skillId = skillIdForAttackAction(action.type);
      if (skillId) lookConsume(self, skillId);
    }
  }
  // 公开暴露度更新（简化模型，与 simpleSearchAdjustment 的暴露判断保持一致）。
  switch (action.type) {
    case 'le':
    case 'sprint':
      world.exposure = Math.max(0.1, world.exposure * 0.55);
      break;
    case 'walkTwo':
      world.exposure = Math.max(0.12, world.exposure * 0.5);
      world.anchor = before;
      break;
    case 'heavyStrike':
    case 'spikes':
      world.exposure = 1;
      world.anchor = { ...self.pos };
      break;
    case 'inspectLine':
      world.exposure = Math.max(world.exposure, 0.5);
      break;
    case 'invincible':
      world.exposure = Math.max(world.exposure, 0.25);
      break;
    default:
      break;
  }
}

function lookSelfCanUse(actor: LookActor, skill: SkillId): boolean {
  const entry = actor.skills.find((item) => item.skill === skill);
  return !!entry && (entry.uses === null || entry.uses > 0);
}

function lookSelfActions(world: LookWorld): GameAction[] {
  const self = world.actors[world.selfId];
  if (!self || !self.alive) return [];
  const enemies = world.order
    .map((id) => world.actors[id])
    .filter((actor): actor is LookActor => !!actor && !actor.self && actor.alive);
  if (enemies.length === 0) return [];
  const pos = self.pos;
  const size = world.size;
  const actions: GameAction[] = [];
  const seen = new Set<string>();
  const push = (action: GameAction): void => {
    const key = searchActionKey(action);
    if (seen.has(key)) return;
    seen.add(key);
    actions.push(action);
  };
  const targets = new Map<string, Coord>();
  for (const enemy of enemies) targets.set(coordKey(enemy.pos), { ...enemy.pos });

  for (const target of [pos, ...orthNeighbors(pos, size)]) {
    if (enemies.some((enemy) => sameCoord(enemy.pos, target))) {
      push({ type: 'normalAttack', target: { ...target } });
    }
  }
  if (!world.duel) {
    if (lookSelfCanUse(self, 'goldenBlade')) {
      for (const target of diagonalNeighbors(pos, size)) {
        if (enemies.some((enemy) => sameCoord(enemy.pos, target))) {
          push({ type: 'goldenBlade', target: { ...target } });
        }
      }
    }
    if (lookSelfCanUse(self, 'bow')) {
      for (const target of [...targets.values()].slice(0, 2)) push({ type: 'bow', target });
    }
    if (
      lookSelfCanUse(self, 'heavyStrike') &&
      enemies.some(
        (enemy) =>
          !sameCoord(enemy.pos, pos) &&
          Math.max(Math.abs(enemy.pos.row - pos.row), Math.abs(enemy.pos.col - pos.col)) === 1,
      )
    ) {
      push({ type: 'heavyStrike' });
    }
    if (lookSelfCanUse(self, 'spikes')) {
      const hit = enemies.some((enemy) => {
        const dist = manhattan(enemy.pos, pos);
        return (enemy.pos.row === pos.row || enemy.pos.col === pos.col) && dist >= 1 && dist <= 2;
      });
      if (hit) push({ type: 'spikes' });
    }
    if (lookSelfCanUse(self, 'crush')) {
      for (const direction of DIRECTIONS) {
        const cells: Coord[] = [];
        for (let dist = 1; dist <= 3; dist += 1) {
          const cell = stepAlong(pos, direction, dist);
          if (inside(cell, size)) cells.push(cell);
        }
        if (enemies.some((enemy) => cells.some((cell) => sameCoord(cell, enemy.pos)))) {
          push({ type: 'crush', direction });
        }
      }
    }
    if (lookSelfCanUse(self, 'curse')) {
      for (const target of [...targets.values()].slice(0, 2)) push({ type: 'curse', target });
    }
    if (lookSelfCanUse(self, 'stun') && world.oppCount === 1) push({ type: 'stun' });
    if (lookSelfCanUse(self, 'invincible') && self.inv <= 0) push({ type: 'invincible' });
  }

  const nearest = (cell: Coord): number => {
    let best = Infinity;
    for (const enemy of enemies) best = Math.min(best, manhattan(cell, enemy.pos));
    return best;
  };
  if (self.le < (world.leLimit ?? (world.duel ? 1 : 2))) {
    for (const to of orthNeighbors(pos, size).sort((a, b) => nearest(a) - nearest(b)).slice(0, 2)) {
      push({ type: 'le', to });
    }
    if (!world.duel && self.skills.some((entry) => entry.skill === 'footStrength')) {
      for (const to of walkTwoDestinations(pos, size).sort((a, b) => nearest(a) - nearest(b)).slice(0, 2)) {
        push({ type: 'le', to, footStrengthTwo: true });
      }
    }
  }
  for (const to of walkTwoDestinations(pos, size).sort((a, b) => nearest(a) - nearest(b)).slice(0, 2)) {
    push({ type: 'walkTwo', to });
  }
  if (!world.duel && lookSelfCanUse(self, 'sprint')) {
    const cells = allCells(size)
      .filter((cell) => manhattan(pos, cell) <= 6)
      .sort((a, b) => nearest(a) - nearest(b));
    for (const to of cells.slice(0, 2)) push({ type: 'sprint', to });
  }
  return actions.slice(0, 10);
}

function lookQuickSelfScore(world: LookWorld, action: GameAction): number {
  const self = world.actors[world.selfId];
  if (!self || !self.alive) return -Infinity;
  const enemies = world.order
    .map((id) => world.actors[id])
    .filter((actor): actor is LookActor => !!actor && !actor.self && actor.alive);
  if (enemies.length === 0) return 0;
  let score = 0;
  let killed = 0;
  let damaged = 0;
  let selfDies = false;
  let newPos = self.pos;
  if (action.type === 'le' || action.type === 'walkTwo' || action.type === 'sprint') {
    newPos = action.to;
    if (action.type === 'walkTwo' && !world.duel && lookActorHasSkill(self, 'returnSpear')) {
      killed += enemies.filter((enemy) => sameCoord(enemy.pos, self.pos) && enemy.inv <= 0).length;
    }
  } else if (action.type === 'curse') {
    let others = 0;
    for (const enemy of enemies) {
      if (sameCoord(enemy.pos, action.target)) {
        others += 1;
        if (enemy.inv <= 0) {
          if (enemy.hp <= 0.5) killed += 1;
          else damaged += 1;
        }
      }
    }
    if (sameCoord(self.pos, action.target) && others === 0 && self.inv <= 0) {
      if (self.hp <= 0.5) selfDies = true;
      else score -= 2;
    }
  } else if (action.type === 'invincible') {
    const near = enemies.some((enemy) => manhattan(enemy.pos, self.pos) <= 2);
    score += near || self.hp <= 0.5 ? 2.4 : 0.3;
  } else if (action.type === 'stun') {
    score += world.oppCount === 1 ? 8 : 0;
  } else {
    const cells = lookAttackCells(self.pos, action, world.size);
    if (cells) {
      const keys = new Set(cells.map(coordKey));
      let others = 0;
      for (const enemy of enemies) {
        if (!keys.has(coordKey(enemy.pos))) continue;
        others += 1;
        if (enemy.inv <= 0) killed += 1;
      }
      const selfHarm =
        action.type !== 'heavyStrike' && action.type !== 'spikes' && action.type !== 'crush';
      if (selfHarm && !others && self.inv <= 0) selfDies = true;
    }
  }
  if (selfDies) return -32;
  score += killed * 13 + damaged * 3.5;
  if (action.type === 'le' || action.type === 'walkTwo' || action.type === 'sprint') {
    let nearest = Infinity;
    for (const enemy of enemies) nearest = Math.min(nearest, manhattan(newPos, enemy.pos));
    score -= Math.min(nearest, 8) * 0.3;
    if (enemies.some((enemy) => sameCoord(enemy.pos, newPos))) score -= 2.5;
  }
  if (
    action.type === 'goldenBlade' ||
    action.type === 'bow' ||
    action.type === 'heavyStrike' ||
    action.type === 'spikes' ||
    action.type === 'crush' ||
    action.type === 'curse'
  ) {
    score -= 0.25;
  }
  return score;
}

function lookGreedySelfTurn(world: LookWorld): void {
  const actions = lookSelfActions(world);
  if (actions.length === 0) {
    lookAdvance(world);
    return;
  }
  let best = actions[0];
  let bestScore = -Infinity;
  for (const action of actions) {
    const score = lookQuickSelfScore(world, action);
    if (score > bestScore) {
      bestScore = score;
      best = action;
    }
  }
  lookApplySelf(world, best);
  lookAdvance(world);
}

function lookOppMoves(world: LookWorld, actor: LookActor): LookOppMove[] {
  const self = world.actors[world.selfId];
  if (!self || !self.alive || world.survive <= 0.01) return [];
  const size = world.size;
  const selfPos = self.pos;
  const invincible = self.inv > 0;
  const sight = clamp01(world.exposure + 0.12);
  const moves: LookOppMove[] = [];
  const addAttack = (
    prob: number,
    lethal: boolean,
    damage: number,
    consume: boolean,
    skill: SkillId | null,
  ): void => {
    const p = invincible ? 0 : clamp01(prob);
    if (p <= 0.01) return;
    const existing = moves.find(
      (move) =>
        move.kind === 'attack' &&
        move.lethal === lethal &&
        move.damage === damage &&
        move.skill === skill,
    );
    if (existing && existing.kind === 'attack') {
      if (p > existing.prob) existing.prob = p;
      existing.consume = existing.consume || consume;
      return;
    }
    moves.push({ kind: 'attack', prob: p, lethal, damage, consume, skill });
  };
  if (normalAttackCanHit(actor.pos, selfPos, size)) addAttack(sight, true, 1, false, null);
  if (!world.duel) {
    for (const entry of actor.skills) {
      const skill = entry.skill;
      const avail = entry.avail;
      if (avail <= 0) continue;
      if (skill === null) {
        // 秘密技能未知：按通用远程/范围威胁基线估计。
        addAttack(avail * (0.08 + 0.25 * world.exposure), true, 1, true, null);
        continue;
      }
      if (skill === 'goldenBlade' && diagonalNeighbors(selfPos, size).some((c) => sameCoord(c, actor.pos))) {
        addAttack(sight * 0.95 * avail, true, 1, true, skill);
      } else if (
        skill === 'heavyStrike' &&
        !sameCoord(actor.pos, selfPos) &&
        Math.max(Math.abs(actor.pos.row - selfPos.row), Math.abs(actor.pos.col - selfPos.col)) === 1
      ) {
        addAttack(sight * 0.95 * avail, true, 1, true, skill);
      } else if (skill === 'spikes') {
        const dist = manhattan(actor.pos, selfPos);
        if ((actor.pos.row === selfPos.row || actor.pos.col === selfPos.col) && dist >= 1 && dist <= 2) {
          addAttack(sight * 0.95 * avail, true, 1, true, skill);
        }
      } else if (skill === 'crush') {
        const dist = manhattan(actor.pos, selfPos);
        if ((actor.pos.row === selfPos.row || actor.pos.col === selfPos.col) && dist >= 1 && dist <= 3) {
          addAttack(sight * 0.95 * avail, true, 1, true, skill);
        }
      } else if (skill === 'bow') {
        addAttack(avail * (0.12 + 0.76 * world.exposure), true, 1, true, skill);
      } else if (skill === 'curse') {
        if (self.hp <= 0.5) addAttack(avail * (0.15 + 0.75 * world.exposure), true, 1, true, skill);
        else addAttack(avail * (0.12 + 0.55 * world.exposure), false, 0.5, true, skill);
      } else if (skill === 'returnSpear' && sameCoord(actor.pos, selfPos)) {
        addAttack(Math.max(world.exposure, 0.15) * 0.9 * avail, true, 1, false, skill);
      } else if (skill === 'stun' && world.oppCount === 1) {
        if (!moves.some((move) => move.kind === 'stun')) moves.push({ kind: 'stun' });
      } else if (skill === 'invincible' && actor.inv <= 0) {
        if (!moves.some((move) => move.kind === 'invincible')) moves.push({ kind: 'invincible' });
      }
    }
  }
  const target = world.exposure >= 0.5 ? selfPos : world.anchor;
  const distTo = (cell: Coord): number => manhattan(cell, target);
  const current = distTo(actor.pos);
  const addMove = (to: Coord, sprint: boolean): void => {
    if (sameCoord(to, actor.pos)) return;
    if (moves.some((move) => move.kind === 'move' && sameCoord(move.to, to))) return;
    moves.push({ kind: 'move', to: { ...to }, sprint });
  };
  if (!world.duel && actor.skills.some((entry) => entry.skill === 'footStrength' && entry.avail > 0)) {
    const two = walkTwoDestinations(actor.pos, size).sort((a, b) => distTo(a) - distTo(b));
    if (two.length > 0 && distTo(two[0]) < current) addMove(two[0], false);
  }
  const le = orthNeighbors(actor.pos, size).sort((a, b) => distTo(a) - distTo(b));
  if (le.length > 0 && distTo(le[0]) < current) addMove(le[0], false);
  const walk = walkTwoDestinations(actor.pos, size).sort((a, b) => distTo(a) - distTo(b));
  if (walk.length > 0 && distTo(walk[0]) < current) addMove(walk[0], false);
  if (!world.duel && actor.skills.some((entry) => entry.skill === 'sprint' && entry.avail >= 0.15)) {
    const sprint = allCells(size)
      .filter((cell) => manhattan(actor.pos, cell) <= 6)
      .sort((a, b) => distTo(a) - distTo(b));
    if (sprint.length > 0 && distTo(sprint[0]) < current) addMove(sprint[0], true);
  }
  if (moves.length === 0) {
    const fallback = le[0] ?? walk[0] ?? orthNeighbors(actor.pos, size)[0];
    if (fallback) addMove(fallback, false);
  }
  return moves;
}

function lookWorstOppMove(world: LookWorld, actor: LookActor): LookOppMove {
  const moves = lookOppMoves(world, actor);
  if (moves.length === 0) {
    const fallback = orthNeighbors(actor.pos, world.size)[0] ?? actor.pos;
    return { kind: 'move', to: { ...fallback }, sprint: false };
  }
  const self = world.actors[world.selfId];
  const selfPos = self?.pos ?? actor.pos;
  const target = world.exposure >= 0.5 ? selfPos : world.anchor;
  let best = moves[0];
  let bestHarm = -Infinity;
  for (const move of moves) {
    let harm = 0;
    if (move.kind === 'attack') {
      harm = move.lethal ? move.prob * 30 : move.prob * move.damage * 12;
    } else if (move.kind === 'stun') {
      harm = 10;
    } else if (move.kind === 'invincible') {
      let ourKill = 0;
      for (const entry of self?.skills ?? []) {
        ourKill = Math.max(
          ourKill,
          searchImmediateKillChance(
            world.size,
            world.duel,
            entry.skill,
            entry.avail,
            selfPos,
            actor.pos,
            actor.hp,
          ),
        );
      }
      harm = ourKill * 7;
    } else {
      const before = manhattan(actor.pos, target);
      const after = manhattan(move.to, target);
      harm = (before - after) * 0.75;
      const domainAvail = world.duel
        ? 0
        : actor.skills
            .filter((entry) => entry.skill === 'domain')
            .reduce((best, entry) => Math.max(best, entry.avail), 0);
      if (domainAvail > 0) {
        const chebyshev = Math.max(
          Math.abs(move.to.row - selfPos.row),
          Math.abs(move.to.col - selfPos.col),
        );
        if (chebyshev <= 1) harm += 1.6 * domainAvail;
      }
    }
    if (harm > bestHarm) {
      bestHarm = harm;
      best = move;
    }
  }
  return best;
}

function searchImmediateKillChance(
  size: number,
  duel: boolean,
  skill: SkillId | null,
  avail: number,
  from: Coord,
  target: Coord,
  targetHp: number,
): number {
  if (sameCoord(from, target) || orthNeighbors(target, size).some((cell) => sameCoord(cell, from))) {
    return 1;
  }
  if (duel || !skill || avail <= 0) return 0;
  let chance = 0;
  if (skill === 'goldenBlade' && diagonalNeighbors(target, size).some((c) => sameCoord(c, from))) chance = 0.9;
  else if (skill === 'heavyStrike') {
    if (!sameCoord(from, target) && Math.max(Math.abs(from.row - target.row), Math.abs(from.col - target.col)) === 1) chance = 0.85;
  } else if (skill === 'spikes') {
    const d = manhattan(from, target);
    if ((from.row === target.row || from.col === target.col) && d >= 1 && d <= 2) chance = 0.9;
  } else if (skill === 'crush') {
    const d = manhattan(from, target);
    if ((from.row === target.row || from.col === target.col) && d >= 1 && d <= 3) chance = 0.85;
  } else if (skill === 'bow') chance = 0.35;
  else if (skill === 'curse' && targetHp <= 0.5) chance = 0.45;
  return clamp01(chance * avail);
}

function lookApplyOppMove(world: LookWorld, actor: LookActor, move: LookOppMove): void {
  const self = world.actors[world.selfId];
  if (move.kind === 'attack') {
    if (self && self.alive && self.inv <= 0) {
      if (move.lethal) world.survive *= 1 - move.prob;
      else if (move.damage > 0) self.hp = Math.max(0, self.hp - move.damage * move.prob);
    }
    if (move.consume) {
      lookConsume(actor, move.skill);
    }
    return;
  }
  if (move.kind === 'move') {
    actor.pos = { ...move.to };
    if (move.sprint) {
      lookConsume(actor, 'sprint');
    }
    return;
  }
  if (move.kind === 'stun') {
    // 眩晕刷新而不是延长。
    if (self) self.skip = 2;
    actor.extra = 2;
    lookConsume(actor, 'stun');
    return;
  }
  actor.inv = 5;
  lookConsume(actor, 'invincible');
}

function lookStep(world: LookWorld): void {
  const id = world.order[world.idx];
  const actor = world.actors[id];
  if (!actor || !actor.alive) {
    world.idx = lookNextAlive(world, world.idx);
    return;
  }
  if (actor.skip > 0) {
    actor.skip = Math.max(0, actor.skip - 1);
    world.idx = lookNextAlive(world, world.idx);
    world.turn += 1;
    return;
  }
  if (actor.self) {
    lookGreedySelfTurn(world);
  } else {
    const move = lookWorstOppMove(world, actor);
    lookApplyOppMove(world, actor, move);
    lookAdvance(world);
  }
}

function lookEval(world: LookWorld): number {
  const self = world.actors[world.selfId];
  const opps = world.order
    .map((id) => world.actors[id])
    .filter((actor): actor is LookActor => !!actor && !actor.self);
  const aliveOpps = opps.filter((opponent) => opponent.alive);
  const alive = !!self && self.alive;
  const survive = alive ? clamp01(world.survive) : 0;
  const ownHp = alive && self ? self.hp : 0;
  const oppHp = aliveOpps.reduce((sum, opponent) => sum + Math.max(0, opponent.hp), 0);
  const killed = world.oppCount - aliveOpps.length;
  let score = ownHp * 10 + killed * 10 - oppHp * 3;
  if (self && self.inv > 0) score += 1.5;
  if (alive && self) {
    for (const opponent of aliveOpps) {
      score -= Math.min(manhattan(self.pos, opponent.pos), 6) * 0.12;
      const domainAvail = world.duel
        ? 0
        : opponent.skills
            .filter((entry) => entry.skill === 'domain')
            .reduce((best, entry) => Math.max(best, entry.avail), 0);
      if (domainAvail > 0) {
        const chebyshev = Math.max(
          Math.abs(opponent.pos.row - self.pos.row),
          Math.abs(opponent.pos.col - self.pos.col),
        );
        if (chebyshev <= 1) score -= 2.2 * domainAvail;
      }
    }
  }
  return survive * score + (1 - survive) * -24;
}

function lookRollout(world: LookWorld): number {
  for (let ply = 0; ply < LOOK_PLIES; ply += 1) {
    const self = world.actors[world.selfId];
    if (!self || !self.alive || world.survive <= 0.01) break;
    lookStep(world);
  }
  return lookEval(world);
}

function lookActionValue(
  worlds: LookWorld[],
  obs: Observation,
  action: GameAction,
  ctx: HardContext,
): number {
  const exposure = exposureAfterAction(obs, action, actionResultPosition(ctx, action));
  let total = 0;
  for (const base of worlds) {
    const world = lookClone(base);
    lookApplySelf(world, action);
    world.exposure = exposure;
    if (exposure >= 0.5) {
      const self = world.actors[world.selfId];
      if (self) world.anchor = { ...self.pos };
    }
    lookAdvance(world);
    total += lookRollout(world);
  }
  return total / Math.max(1, worlds.length);
}

function lookBaseline(worlds: LookWorld[]): number {
  let total = 0;
  for (const base of worlds) {
    const world = lookClone(base);
    lookAdvance(world);
    total += lookRollout(world);
  }
  return total / Math.max(1, worlds.length);
}

/** 对手已经很可能贴在自己身边时，继续原地搜集信息的价值下降：先出手或拉开距离更重要。 */
function hardCloseQuartersFactor(ctx: HardContext): number {
  if (ctx.inDuel) return 1;
  const { obs, opponents, pos, size } = ctx;
  const presence = expectedOpponentsIn(obs, [pos, ...orthNeighbors(pos, size)], opponents);
  return presence >= 0.17 ? Math.max(0.5, 1 - presence * 1.6) : 1;
}

function hardEffectsForAction(
  ctx: HardContext,
  action: GameAction,
  infoValue: number,
  resourceCostOverride?: number,
): number {
  const { obs, opponents, pos, size, invincibleActive } = ctx;
  const effects = emptyEffects(opponents);

  switch (action.type) {
    case 'normalAttack':
    case 'finisherAttack':
    case 'goldenBlade':
    case 'bow': {
      const cellEffects = cellAttackEffects(obs, opponents, action.target, pos);
      effects.killed = cellEffects.killed;
      effects.selfDeathProb = cellEffects.selfDeathProb;
      break;
    }
    case 'heavyStrike': {
      const cells: Coord[] = [];
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const coord = { row: pos.row + dr, col: pos.col + dc };
          if (inside(coord, size)) cells.push(coord);
        }
      }
      effects.killed = areaEffects(obs, opponents, cells).killed;
      break;
    }
    case 'spikes': {
      const cells: Coord[] = [];
      for (const direction of DIRECTIONS) {
        for (const distance of [1, 2]) {
          const coord = stepAlong(pos, direction, distance);
          if (inside(coord, size)) cells.push(coord);
        }
      }
      effects.killed = areaEffects(obs, opponents, cells).killed;
      break;
    }
    case 'crush': {
      const cells: Coord[] = [];
      for (let distance = 1; distance <= 3; distance += 1) {
        const coord = stepAlong(pos, action.direction, distance);
        if (inside(coord, size)) cells.push(coord);
      }
      effects.killed = areaEffects(obs, opponents, cells).killed;
      break;
    }
    case 'curse': {
      const curse = curseEffects(obs, opponents, action.target, pos);
      effects.killed = curse.killed;
      effects.damaged = curse.damaged;
      effects.selfDeathProb = curse.selfDeathProb;
      effects.selfDamageProb = curse.selfDamageProb;
      break;
    }
    case 'domain': {
      const cells: Coord[] = [];
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          const coord = { row: pos.row + dr, col: pos.col + dc };
          if (inside(coord, size)) cells.push(coord);
        }
      }
      const anyNearby = probabilityAnyOpponentIn(obs, cells, opponents);
      // 3×3 内没有其他玩家时会扣自己 0.5（自己半血时即死亡）；有对手时进入自己先手的死斗。
      if (obs.self.hp <= 0.5) {
        effects.selfDeathProb = 1 - anyNearby;
        effects.selfDamageProb = 0;
      } else {
        effects.selfDeathProb = 0;
        effects.selfDamageProb = 1 - anyNearby;
      }
      return hardScoreAction(ctx, action, effects, -(2.2 + 5.0 * anyNearby));
    }
    case 'shout': {
      const info = shoutSafety(obs, opponents);
      if (info.winNow) {
        effects.infoValue = 100;
      } else if (info.gainsPoint) {
        effects.infoValue = 4.8 + obs.self.victoryPoints * 2.0;
      } else {
        effects.infoValue = 2.0 + obs.self.victoryPoints * 0.8;
      }
      break;
    }
    case 'invincible': {
      // 无敌覆盖接下来 5 个自己的回合：只有当对手确实可能威胁到自己或自己残血时才值得开启。
      const threatIfLocated = killThreatIfLocated(obs, opponents, pos, false, opponents.map(() => 0));
      const urgency = clamp01(threatIfLocated);
      const bonus =
        1.9 * urgency +
        (ctx.obs.self.hp <= 0.5 ? 0.9 : 0) +
        (opponents.length <= 2 ? 0.25 : 0);
      return hardScoreAction(ctx, action, effects, -bonus);
    }
    case 'stun':
      return hardScoreAction(ctx, action, effects, -11);
    case 'searchArea':
      effects.infoValue =
        infoValue * 0.36 * hardCloseQuartersFactor(ctx) * Math.max(0.3, 1 - Math.max(0, obs.turnNumber - 24) * 0.022);
      break;
    case 'inspectLine':
      // 问行/问列还会公开自己的一条线；额外风险由下文按公开暴露度计入
      effects.infoValue =
        infoValue * 0.36 * hardCloseQuartersFactor(ctx) * Math.max(0.3, 1 - Math.max(0, obs.turnNumber - 24) * 0.022) -
        0.18;
      break;
    case 'flashlight':
      effects.infoValue =
        infoValue * 0.32 * hardCloseQuartersFactor(ctx) * Math.max(0.3, 1 - Math.max(0, obs.turnNumber - 24) * 0.022);
      break;
    default:
      break;
  }

  if (invincibleActive) {
    effects.selfDeathProb = 0;
    effects.selfDamageProb = 0;
  }
  effects.infoValue += probeInfoValue(ctx, action, effects);
  return hardScoreAction(ctx, action, effects, resourceCostOverride);
}

function buildHardContext(
  obs: Observation,
  opponents: PublicPlayerView[],
  inDuel: boolean,
): HardContext | null {
  const pos = obs.self.activePosition;
  if (!pos) return null;
  const count = opponents.length;
  return {
    obs,
    opponents,
    pos,
    size: obs.boardSize,
    inDuel,
    invincibleActive: obs.self.invincibleTurns > 0,
    // v2.0：击杀不仅淘汰对手，还会获得一次秘密学习技能与额外行动，因此提高击杀价值。
    killValue: count <= 1 ? 18 : count === 2 ? 14 : 12,
  };
}

type HardCandidate = {
  action: GameAction;
  infoValue?: number;
};

/**
 * 混合候选池：沿用普通难度的候选筛选阈值（技能/攻击只在有较高命中把握时进入候选），
 * 再交给困难评分统一评估（击杀期望、暴露、下回合风险、技能时机成本等）。
 */
function normalPoolMainCandidates(
  obs: Observation,
  opponents: PublicPlayerView[],
): HardCandidate[] {
  const shout = shoutCandidate(obs, opponents);
  const raw: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
    ...candidatesForSprint(obs, opponents),
    ...candidatesForInfo(obs, opponents),
    ...candidatesForFlashlight(obs, opponents),
    ...candidatesForSkills(obs, opponents),
    ...(shout ? [shout] : []),
  ];
  const infoTypes = new Set<GameAction['type']>(['searchArea', 'inspectLine', 'flashlight']);
  return raw.map((candidate) => ({
    action: candidate.action,
    infoValue: infoTypes.has(candidate.action.type) ? candidate.score : 0,
  }));
}

function hardMainCandidates(
  obs: Observation,
  opponents: PublicPlayerView[],
  ctx: HardContext,
): HardCandidate[] {
  const { pos, size, invincibleActive } = ctx;
  const self = obs.self;
  const candidates: HardCandidate[] = [];
  // 处于「无敌」的对手不会受到伤害：攻击/技能候选只考虑可被伤害的对手（避免浪费一步）。
  const hittable = hittableOpponents(opponents);

  // 普通攻击：自己所在格与上下左右相邻格（有命中可能就纳入评估；已缩掉的格子与无敌对手不纳入）
  for (const target of [pos, ...orthNeighbors(pos, size)]) {
    if (isRemovedCell(obs, target)) continue;
    const presence = expectedOpponentsIn(obs, [target], hittable);
    if (presence > 0.02) candidates.push({ action: { type: 'normalAttack', target } });
  }

  // 了 / 足力健（已缩掉的格子不可进入；走 2 格还需存在不经过已缩掉格子的路径）
  if (self.consecutiveLeCount < maxConsecutiveLeForObs(obs)) {
    for (const destination of orthNeighbors(pos, size)) {
      if (isRemovedCell(obs, destination)) continue;
      candidates.push({ action: { type: 'le', to: destination } });
    }
    if (selfHasSkill(obs, 'footStrength') && !self.footStrengthUsedLastTurn) {
      for (const destination of walkTwoDestinations(pos, size)) {
        if (!hasSafeTwoStepPath(obs, pos, destination)) continue;
        candidates.push({ action: { type: 'le', to: destination, footStrengthTwo: true } });
      }
    }
  }

  // 走 2 步（不能回到出发格；落点与必经中间格都不能已被缩掉）
  for (const destination of walkTwoDestinations(pos, size)) {
    if (!hasSafeTwoStepPath(obs, pos, destination)) continue;
    candidates.push({ action: { type: 'walkTwo', to: destination } });
  }

  // 呐喊：需先进行至少 SHOUT_NORMAL_ATTACKS_REQUIRED 次普通攻击；可直接凑满所需点数获胜，或安全局面攒分。
  if (obs.phase === 'main' && self.normalAttacksPerformed >= SHOUT_NORMAL_ATTACKS_REQUIRED) {
    const shoutInfo = shoutSafety(obs, opponents);
    if (shoutInfo.winNow || (shoutInfo.safe && !hasShoutThreat(opponents))) {
      candidates.push({ action: { type: 'shout' } });
    }
  }

  // 疾跑（落点不能已被缩掉）
  if (selfCanUseSkill(obs, 'sprint')) {
    for (const destination of allCells(size)) {
      if (manhattan(pos, destination) <= 6 && !isRemovedCell(obs, destination)) {
        candidates.push({ action: { type: 'sprint', to: destination } });
      }
    }
  }

  // 信息行动（主棋盘）：沿用普通难度对搜区/查行列/手电的候选筛选与信息量评分
  for (const infoCandidate of [
    ...candidatesForInfo(obs, opponents),
    ...candidatesForFlashlight(obs, opponents),
  ]) {
    candidates.push({ action: infoCandidate.action, infoValue: infoCandidate.score });
  }

  // 金刀：斜对角相邻格（已缩掉的格子与只会命中无敌对手的格子不纳入）
  if (canUseOwnedSkill(obs, 'goldenBlade')) {
    for (const target of diagonalNeighbors(pos, size)) {
      if (isRemovedCell(obs, target)) continue;
      if (expectedOpponentsIn(obs, [target], hittable) > 0.02) {
        candidates.push({ action: { type: 'goldenBlade', target } });
      }
    }
  }

  // 弓箭：任意有命中可能的格子
  if (canUseOwnedSkill(obs, 'bow')) {
    for (const target of allCells(size)) {
      if (isRemovedCell(obs, target)) continue;
      if (expectedOpponentsIn(obs, [target], hittable) > 0.02) {
        candidates.push({ action: { type: 'bow', target } });
      }
    }
  }

  // 重击 / 尖刺 / 大压：需要覆盖范围内有足够对手可能性才纳入，避免开局盲目交技能并公开自己位置。
  // 已缩掉的格子不可能有玩家，不计入覆盖；无敌中的对手不计入。
  const nearby8: Coord[] = [];
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      if (dr === 0 && dc === 0) continue;
      const coord = { row: pos.row + dr, col: pos.col + dc };
      if (inside(coord, size) && !isRemovedCell(obs, coord)) nearby8.push(coord);
    }
  }
  if (canUseOwnedSkill(obs, 'heavyStrike')) {
    if (
      nearby8.length > 0 &&
      (expectedOpponentsIn(obs, nearby8, hittable) >= 0.4 ||
        exactOpponentsIn(obs, nearby8, hittable) > 0)
    ) {
      candidates.push({ action: { type: 'heavyStrike' } });
    }
  }
  if (canUseOwnedSkill(obs, 'spikes')) {
    const cross: Coord[] = [];
    for (const direction of DIRECTIONS) {
      for (const distance of [1, 2]) {
        const coord = stepAlong(pos, direction, distance);
        if (inside(coord, size) && !isRemovedCell(obs, coord)) cross.push(coord);
      }
    }
    if (
      cross.length > 0 &&
      (expectedOpponentsIn(obs, cross, hittable) >= 0.35 ||
        exactOpponentsIn(obs, cross, hittable) > 0)
    ) {
      candidates.push({ action: { type: 'spikes' } });
    }
  }
  if (canUseOwnedSkill(obs, 'crush')) {
    for (const direction of DIRECTIONS) {
      const cells: Coord[] = [];
      for (let distance = 1; distance <= 3; distance += 1) {
        const coord = stepAlong(pos, direction, distance);
        if (inside(coord, size) && !isRemovedCell(obs, coord)) cells.push(coord);
      }
      if (
        cells.length > 0 &&
        (expectedOpponentsIn(obs, cells, hittable) >= 0.35 ||
          exactOpponentsIn(obs, cells, hittable) > 0)
      ) {
        candidates.push({ action: { type: 'crush', direction } });
      }
    }
  }

  // 诅咒：只评估自己所在格与有（可被伤害的）对手可能性的格子；已缩掉的格子不可能有玩家
  if (canUseOwnedSkill(obs, 'curse')) {
    for (const target of allCells(size)) {
      if (isRemovedCell(obs, target) && !sameCoord(target, pos)) continue;
      if (sameCoord(target, pos) || expectedOpponentsIn(obs, [target], hittable) > 0.02) {
        candidates.push({ action: { type: 'curse', target } });
      }
    }
  }

  // 眩晕（仅双人）
  if (canUseOwnedSkill(obs, 'stun') && obs.players.length === 2 && opponents.length > 0) {
    candidates.push({ action: { type: 'stun' } });
  }

  // 无敌：对手在附近（可能攻击到自己）或残血时纳入考虑
  if (canUseOwnedSkill(obs, 'invincible') && self.invincibleTurns === 0) {
    const threatIfLocated = killThreatIfLocated(obs, opponents, pos, false, opponents.map(() => 0));
    if (self.hp <= 0.5 || threatIfLocated >= 0.25) {
      candidates.push({ action: { type: 'invincible' } });
    }
  }

  // 领域：双人局只有确切知道对手在 3×3 内才主动开死斗（避免把先手优势赌在随机站位上）；
  // 多人局在 3×3 内至少有较高概率存在对手（期望 ≥ 0.75）时才考虑。
  if (canUseOwnedSkill(obs, 'domain') && hittable.length > 0) {
    const cells: Coord[] = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        const coord = { row: pos.row + dr, col: pos.col + dc };
        if (inside(coord, size) && !isRemovedCell(obs, coord)) cells.push(coord);
      }
    }
    const anyNearby = probabilityAnyOpponentIn(obs, cells, hittable);
    const exact = exactOpponentsIn(obs, cells, hittable);
    if (exact > 0 || anyNearby >= 0.55) {
      candidates.push({ action: { type: 'domain' } });
    }
  }

  // 若没有任何候选（理论上极少见），退回普通候选生成器
  if (candidates.length === 0) {
    for (const fallback of [
      ...candidatesForNormalAttack(obs, opponents),
      ...candidatesForLe(obs, opponents),
      ...candidatesForWalkTwo(obs, opponents),
    ]) {
      candidates.push({ action: fallback.action });
    }
  }
  if (candidates.length === 0 && invincibleActive) {
    // 保底：理论不可达
  }
  return candidates;
}

/**
 * 困难 AI 的附加修正项（v3.2 训练版）：
 * - 技能时机成本：有限次数进攻技能命中把握越低，浪费次数的期望损失越大；
 * - 先手/保命细节在共享的 actionSurvivalPenalty 与 nextTurnDeathPenalty 中。
 */
/** 确定击杀全部存活对手或呐喊直接凑满胜利点数：立即获胜，压过任何缩圈/暴露/资源修正。 */
function immediateWinBonus(
  obs: Observation,
  opponents: PublicPlayerView[],
  action: GameAction,
  ctx: HardContext | null,
): number {
  if (action.type === 'shout') {
    return shoutSafety(obs, opponents).winNow ? IMMEDIATE_WIN_BONUS : 0;
  }
  if (!ctx) return 0;
  if (
    action.type !== 'normalAttack' &&
    action.type !== 'finisherAttack' &&
    action.type !== 'goldenBlade' &&
    action.type !== 'bow' &&
    action.type !== 'curse' &&
    action.type !== 'heavyStrike' &&
    action.type !== 'spikes' &&
    action.type !== 'crush'
  ) {
    return 0;
  }
  const killed = actionKilledProbabilities(ctx, action);
  const allKilled =
    opponents.length > 0 && opponents.every((_, index) => clamp01(killed[index] ?? 0) >= 0.999);
  return allKilled ? IMMEDIATE_WIN_BONUS : 0;
}

function hardV2Extras(ctx: HardContext, action: GameAction): number {
  const killed = actionKilledProbabilities(ctx, action);
  let killProb = 0;
  for (const p of killed) killProb += clamp01(p);
  let damageProb = 0;
  if (action.type === 'curse' && 'target' in action) {
    for (const opponent of ctx.opponents) {
      if (opponent.hp > 0.5) damageProb += probabilityAt(ctx.obs, opponent.id, action.target);
    }
  }
  let extra = -skillScarcityPenalty(ctx.obs, action, clamp01(killProb), clamp01(damageProb));
  // 击杀倾向（大规模自对弈训练结果）：在普通难度评分上叠加「期望击杀概率 × 22」的额外奖励，
  // 让困难 AI 更果断地兑现确定/高把握击杀与补刀收尾（对普通 AI 约 57%，对简单 AI 约 68%）。
  extra += clamp01(killProb) * HARD_KILL_BONUS;
  const guaranteedWinByKill =
    ctx.opponents.length > 0 && ctx.opponents.every((_, index) => clamp01(killed[index] ?? 0) >= 0.999);
  const guaranteedWinByShout =
    action.type === 'shout' && shoutSafety(ctx.obs, ctx.opponents).winNow;
  if (guaranteedWinByKill || guaranteedWinByShout) extra += IMMEDIATE_WIN_BONUS;
  // 浅层前瞻（对手下一回合击杀反击、我方后续机会、领域/眩晕威胁）作为安全与追击的补充修正。
  extra += simpleSearchAdjustment(ctx, action);
  return extra;
}

function chooseHardMainAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const ctx = buildHardContext(obs, opponents, false);
  if (!ctx) {
    return { type: 'le', to: { ...(obs.self.activePosition ?? { row: 1, col: 0 }) } };
  }
  const shout = shoutCandidate(obs, opponents);
  const raw: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
    ...candidatesForSprint(obs, opponents),
    ...candidatesForInfo(obs, opponents),
    ...candidatesForFlashlight(obs, opponents),
    ...candidatesForSkills(obs, opponents),
    ...(shout ? [shout] : []),
  ];
  const filtered = filterCandidatesByPossibleSet(ctx, raw);
  const candidates = (filtered.length > 0 ? filtered : raw).map((candidate) => ({
    action: candidate.action,
    score:
      candidate.score -
      actionSurvivalPenalty(ctx, candidate.action, HARD_SURVIVAL_RISK_WEIGHT) +
      shrinkPositionScore(obs, actionResultPosition(ctx, candidate.action)) +
      hardV2Extras(ctx, candidate.action),
  }));
  return pickBest(candidates, rng);
}

function chooseHardDuelAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const ctx = buildHardContext(obs, opponents, true);
  if (!ctx) {
    return chooseDuelAction(obs, rng);
  }
  const { pos, size, invincibleActive } = ctx;
  const self = obs.self;
  const candidates: GameAction[] = [];
  // 无敌中的对手不会受到伤害：不把死斗中的普通攻击浪费在他们身上。
  const hittable = hittableOpponents(opponents);

  for (const target of [pos, ...orthNeighbors(pos, size)]) {
    if (isRemovedCell(obs, target)) continue;
    const presence = expectedOpponentsIn(obs, [target], hittable);
    if (presence > 0.02 || (sameCoord(target, pos) && invincibleActive)) {
      candidates.push({ type: 'normalAttack', target });
    }
  }
  if (self.consecutiveLeCount < maxConsecutiveLeForObs(obs)) {
    for (const destination of orthNeighbors(pos, size)) {
      if (isRemovedCell(obs, destination)) continue;
      candidates.push({ type: 'le', to: destination });
    }
  }
  for (const destination of walkTwoDestinations(pos, size)) {
    if (!hasSafeTwoStepPath(obs, pos, destination)) continue;
    candidates.push({ type: 'walkTwo', to: destination });
  }

  const filteredCandidates = filterCandidatesByPossibleSet(
    ctx,
    candidates.map((action) => ({ action, score: 0 })),
  ).map((item) => item.action);
  const pre: ScoredAction[] = [];
  for (const action of filteredCandidates.length > 0 ? filteredCandidates : candidates) {
    const baseScore = hardEffectsForAction(ctx, action, 0);
    if (Number.isFinite(baseScore)) {
      pre.push({ action, score: baseScore + simpleSearchAdjustment(ctx, action) });
    }
  }
  if (pre.length === 0) return chooseDuelAction(obs, rng);
  if (looksEligible(obs, opponents)) {
    // 死斗中只对攻击行动做深层推演，避免双方为了规避风险无限换位（保证对局收束）。
    const deepPick = pre
      .filter((item) => item.action.type === 'normalAttack')
      .sort((a, b) => b.score - a.score)
      .slice(0, LOOK_ROOT_LIMIT);
    if (deepPick.length > 0) {
      const keys = new Set(deepPick.map((item) => searchActionKey(item.action)));
      const worlds = buildLookWorlds(obs, opponents, ctx);
      const baseline = lookBaseline(worlds);
      const scored = pre.map((item) => {
        if (!keys.has(searchActionKey(item.action))) return item;
        const value = lookActionValue(worlds, obs, item.action, ctx);
        return { action: item.action, score: item.score + (value - baseline) * LOOK_WEIGHT };
      });
      return pickWithNoise(scored, rng, 0.015);
    }
  }
  return pickWithNoise(pre, rng, 0.015);
}

function chooseHardFinisherAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const ctx = buildHardContext(obs, opponents, false);
  if (!ctx) return { type: 'declineFinisher' };
  const { pos, size } = ctx;

  const declineScore = hardEffectsForAction(ctx, { type: 'declineFinisher' }, 0, 0);
  const scored: ScoredAction[] = [];
  // 补刀也只能对可被伤害的对手使用（无敌中的对手不会受伤）。
  const hittable = hittableOpponents(opponents);
  const possible = possibleOpponentCellKeys(obs, hittable);
  for (const target of [pos, ...orthNeighbors(pos, size)]) {
    if (isRemovedCell(obs, target)) continue;
    if (possible && !possible.has(coordKey(target))) continue;
    const presence = expectedOpponentsIn(obs, [target], hittable);
    if (presence <= 0.02) continue;
    const action: GameAction = { type: 'finisherAttack', target };
    const score =
      hardEffectsForAction(ctx, action, 0, 0.6) + immediateWinBonus(obs, opponents, action, ctx);
    if (Number.isFinite(score)) scored.push({ action, score });
  }
  if (scored.length === 0) return { type: 'declineFinisher' };
  const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
  // 与「放弃补刀」相比收益足够高才消耗一次补刀次数
  if (best.score - declineScore < 0.85) return { type: 'declineFinisher' };
  // 用引入噪声的方式在相近候选中随机选择
  let chosen = scored[0];
  let bestNoisy = -Infinity;
  for (const candidate of scored) {
    if (candidate.score - declineScore < 0.85) continue;
    const noisy = candidate.score + rand(rng) * 0.001;
    if (noisy > bestNoisy) {
      bestNoisy = noisy;
      chosen = candidate;
    }
  }
  return chosen.action;
}

function pickWithNoise(candidates: ScoredAction[], rng: Rng, noise: number): GameAction {
  if (candidates.length === 0) throw new Error('AI 没有可用的候选行动。');
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const candidate of candidates) {
    const noisy = candidate.score + rand(rng) * noise;
    if (noisy > bestScore) {
      best = candidate;
      bestScore = noisy;
    }
  }
  return best.action;
}

/** 简单难度的随手落子概率（v3.2 自对弈训练由 0.12 调为 0.22，使简单 < 普通 < 困难的梯度更清晰）。 */
const EASY_RANDOM_ACTION_RATE = 0.22;

/** 简单难度不会主动使用技能，也几乎不会抓住补刀机会。 */
function chooseEasyFinisherAction(_obs: Observation, _rng: Rng): GameAction {
  return { type: 'declineFinisher' };
}

/**
 * 简单难度：只会基础移动与普通攻击，不会主动搜区/查行列或使用技能；
 * 并且更倾向于停在原地试探相邻格，较少主动转移位置，容易被有耐心的对手锁定。
 */
function chooseEasyMainAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const ctx = buildHardContext(obs, opponents, false);
  const shout = shoutCandidate(obs, opponents);
  const basicCandidates: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
    ...(shout ? [shout] : []),
  ];
  const filtered = ctx ? filterCandidatesByPossibleSet(ctx, basicCandidates) : basicCandidates;
  const candidates = (filtered.length > 0 ? filtered : basicCandidates)
    .filter(
      (candidate) =>
        (candidate.action.type === 'le' &&
          !(candidate.action.type === 'le' && candidate.action.footStrengthTwo)) ||
        candidate.action.type === 'walkTwo' ||
        candidate.action.type === 'normalAttack' ||
        candidate.action.type === 'shout',
    )
    .map((candidate) => ({
      action: candidate.action,
      score:
        (candidate.action.type === 'normalAttack' || candidate.action.type === 'shout'
          ? candidate.score
          : candidate.score * (candidate.action.type === 'le' ? 0.28 : 0.14)) +
        (ctx ? shrinkPositionScore(obs, actionResultPosition(ctx, candidate.action)) : 0),
    }));
  if (candidates.length === 0) return chooseMainAction(obs, rng);
  // 简单难度保留「偶尔随手落子」的失误率：自对弈训练把 12% 调到 22%，普通对简单约 65% 胜率，梯度更清晰。
  if (rand(rng) < EASY_RANDOM_ACTION_RATE) {
    return candidates[Math.floor(rand(rng) * candidates.length)].action;
  }
  return pickWithNoise(candidates, rng, 1.4);
}

function chooseEasyDuelAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const ctx = buildHardContext(obs, opponents, true);
  const base: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
  ];
  const filtered = ctx ? filterCandidatesByPossibleSet(ctx, base) : base;
  const candidates: ScoredAction[] = (filtered.length > 0 ? filtered : base).map((candidate) => ({
    action: candidate.action,
    score:
      candidate.action.type === 'normalAttack'
        ? candidate.score
        : candidate.score * 0.45,
  }));
  if (rand(rng) < EASY_RANDOM_ACTION_RATE) {
    return candidates[Math.floor(rand(rng) * candidates.length)].action;
  }
  return pickWithNoise(candidates, rng, 1.4);
}

// ---------------------------------------------------------------------------
// 决策入口
// ---------------------------------------------------------------------------

/** 主棋盘初始选位：没有对手位置信息，在当前 N×N 棋盘全部格子中随机选择（由 rng 决定）。 */
export function chooseStartPosition(obs: Observation, rng: Rng = Math.random): Coord {
  const cells = allCells(obs.boardSize);
  return cells[Math.floor(rand(rng) * cells.length)];
}

/** 死斗 2×2 秘密站位：同样不利用任何隐藏信息，在 1a/1b/2a/2b 中随机选择。 */
export function chooseDuelStartPosition(_obs: Observation, rng: Rng = Math.random): Coord {
  const cells = allCells(DUEL_SIZE);
  return { ...cells[Math.floor(rand(rng) * cells.length)] };
}

function chooseFinisherAction(obs: Observation, rng: Rng): GameAction {
  const pos = obs.self.activePosition;
  if (!pos) return { type: 'declineFinisher' };
  const opponents = aliveOpponents(obs);
  const candidates: ScoredAction[] = [];
  // 补刀不浪费在无敌中的对手或已缩掉的格子上。
  const hittable = hittableOpponents(opponents);
  const possible = possibleOpponentCellKeys(obs, hittable);

  const targets = [pos, ...orthNeighbors(pos, obs.boardSize)];
  for (const target of targets) {
    if (isRemovedCell(obs, target)) continue;
    if (possible && !possible.has(coordKey(target))) continue;
    const isOwnCell = sameCoord(target, pos);
    const presence = expectedOpponentsIn(obs, [target], hittable);
    const exact = exactOpponentsIn(obs, [target], hittable);
    if (isOwnCell) {
      if (presence >= 0.5 || exact > 0) {
        addCandidate(
          candidates,
          { type: 'finisherAttack', target },
          4.5 + presence * 4 + exact * 4,
        );
      }
    } else if (presence > 0) {
      addCandidate(
        candidates,
        { type: 'finisherAttack', target },
        presence * 6 + exact * 3,
      );
    }
  }

  if (candidates.length === 0) return { type: 'declineFinisher' };
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const candidate of candidates) {
    const noisy = candidate.score + rand(rng) * 0.001;
    if (noisy > bestScore) {
      best = candidate;
      bestScore = noisy;
    }
  }
  // 命中把握太低时放弃补刀，保留次数。
  return best.score >= 1.0 ? best.action : { type: 'declineFinisher' };
}

function chooseMainAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const shout = shoutCandidate(obs, opponents);
  const ctx = buildHardContext(obs, opponents, false);
  const raw: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
    ...candidatesForSprint(obs, opponents),
    ...candidatesForInfo(obs, opponents),
    ...candidatesForFlashlight(obs, opponents),
    ...candidatesForSkills(obs, opponents),
    ...(shout ? [shout] : []),
  ];
  const filtered = ctx ? filterCandidatesByPossibleSet(ctx, raw) : raw;
  const candidates = (filtered.length > 0 ? filtered : raw).map((candidate) => ({
    action: candidate.action,
    score:
      candidate.score -
      (ctx ? actionSurvivalPenalty(ctx, candidate.action) : 0) +
      // 经典模式缩圈：留在即将缩掉的格子会被淘汰，提前进入下一批安全区。
      (ctx ? shrinkPositionScore(obs, actionResultPosition(ctx, candidate.action)) : 0) +
      // 确定击杀最后一名对手 / 呐喊凑满点数直接获胜时，压过缩圈逃离等一切修正。
      immediateWinBonus(obs, opponents, candidate.action, ctx),
  }));
  return pickBest(candidates, rng);
}

/** 死斗中只能使用普通操作 1「了」、2「走 2 步」、4「普通攻击」；不能进行搜区和查行列。 */
function chooseDuelAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const ctx = buildHardContext(obs, opponents, true);
  const raw: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
  ];
  const filtered = ctx ? filterCandidatesByPossibleSet(ctx, raw) : raw;
  const candidates = (filtered.length > 0 ? filtered : raw).map((candidate) => ({
    action: candidate.action,
    score: candidate.score - (ctx ? actionSurvivalPenalty(ctx, candidate.action) : 0),
  }));
  return pickBest(candidates, rng);
}

/**
 * AI 的主决策入口：返回一个基于 Observation 的合法行动。
 * 不要求 AI 一定在正确回合被调用；调用方应只在 currentActorId===selfId 且未结束时调用。
 * difficulty 默认取观察中的自身公开配置 aiDifficulty（缺省为 normal）。
 */
export function chooseAction(
  obs: Observation,
  rng: Rng = Math.random,
  difficulty: AiDifficulty = obs.self.aiDifficulty ?? 'normal',
): GameAction {
  if (!obs.self.alive) throw new Error('AI 玩家已死亡，不能行动。');
  if (obs.phase === 'duelPicking' || obs.phase === 'picking' || obs.phase === 'gameOver') {
    throw new Error('当前不是 AI 可执行行动的阶段。');
  }
  if (obs.pendingKillReward) {
    return chooseKillRewardSkill(obs, rng, difficulty);
  }
  if (obs.phase === 'duel') {
    if (difficulty === 'hard') return chooseHardDuelAction(obs, rng);
    if (difficulty === 'easy') return chooseEasyDuelAction(obs, rng);
    return chooseDuelAction(obs, rng);
  }
  if (obs.pendingFinisher) {
    if (difficulty === 'hard') return chooseHardFinisherAction(obs, rng);
    if (difficulty === 'easy') return chooseEasyFinisherAction(obs, rng);
    return chooseFinisherAction(obs, rng);
  }
  if (difficulty === 'hard') return chooseHardMainAction(obs, rng);
  if (difficulty === 'easy') return chooseEasyMainAction(obs, rng);
  return chooseMainAction(obs, rng);
}

/**
 * 紧急回退列表：当（理论上不应发生的）AI 行动被裁判拒绝时，控制器可按顺序尝试这些
 * 仅由 Observation 推导出的普通行动。不会读取任何隐藏信息。
 */
export function emergencyActions(obs: Observation): GameAction[] {
  const fallback: GameAction[] = [];
  if (!obs.self.alive) return fallback;
  if (obs.pendingKillReward) {
    fallback.push({ type: 'skipLearnSkill' });
    return fallback;
  }
  if (obs.phase === 'duel') {
    const pos = obs.self.activePosition;
    if (pos) {
      if (obs.self.consecutiveLeCount < maxConsecutiveLeForObs(obs)) {
        for (const destination of orthNeighbors(pos, DUEL_SIZE)) {
          fallback.push({ type: 'le', to: destination });
        }
      }
      for (const destination of walkTwoDestinations(pos, DUEL_SIZE)) {
        fallback.push({ type: 'walkTwo', to: destination });
      }
    }
    fallback.push({ type: 'skipLearnSkill' });
    return fallback;
  }
  if (obs.phase !== 'main') return fallback;
  if (obs.pendingFinisher) {
    fallback.push({ type: 'declineFinisher' });
    return fallback;
  }
  const pos = obs.self.activePosition;
  const size = obs.boardSize;
  if (pos) {
    // 紧急回退同样避开已被缩掉的格子（落点与两步路径）。
    if (obs.self.consecutiveLeCount < maxConsecutiveLeForObs(obs)) {
      for (const destination of orthNeighbors(pos, size)) {
        if (isRemovedCell(obs, destination)) continue;
        fallback.push({ type: 'le', to: destination });
      }
    }
    for (const destination of walkTwoDestinations(pos, size)) {
      if (!hasSafeTwoStepPath(obs, pos, destination)) continue;
      fallback.push({ type: 'walkTwo', to: destination });
    }
  }
  if (obs.self.normalAttacksPerformed >= SHOUT_NORMAL_ATTACKS_REQUIRED) {
    fallback.push({ type: 'shout' });
  }
  if (obs.self.searchUsesLeft > 0) {
    for (const opponent of aliveOpponents(obs)) {
      if (isTargetable(obs, opponent)) {
        fallback.push({ type: 'searchArea', targetId: opponent.id });
      }
    }
  }
  return fallback;
}

/** 训练 / 诊断用导出：保留旧版困难评分的各个部件，便于对照与后续调参。 */
export const _classicAiInternals = {
  filterHardCandidatesByPossibleSet,
  normalPoolMainCandidates,
  hardMainCandidates,
  hardEffectsForAction,
  simpleSearchAdjustment,
  hardScoreAction,
  skillScarcityPenalty,
  exposureAfterAction,
  nextTurnDeathPenalty,
  probabilityAnyOpponentIn,
  maxConsecutiveLeForObs,
};
