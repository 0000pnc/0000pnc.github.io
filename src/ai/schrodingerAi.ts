/**
 * schrodingerAi.ts — 薛定谔模式的困难 AI（v3.0，v3.1 强化）。
 *
 * 信息集与所有玩家相同：薛定谔模式没有隐藏的真实坐标，所有玩家的可能位置集合、
 * 血量、技能次数与缩圈进度都是公开信息，因此 AI 可以完整地推演每种行动的后果。
 *
 * 强化要点：
 * - 行动选择：对每个合法行动在状态副本上完整模拟（参数报告 → 所有玩家依次报告 → 行动结算 → 可能的缩圈），
 *   再用局面评估函数（胜负、击杀、血量、胜利点数、无敌/眩晕/额外回合、自身可能集合的安全性、
 *   对手可能集合被压缩程度、下回合可击杀机会、资源保留等）挑选期望收益最高的行动；
 * - 报告回答：始终自洽，同时考虑「缩小对手可能集合」与「保护自己不被下回合必杀」，
 *   在被迫公开/被查行列/搜区/手电时选择最安全的答案；
 * - 攻击目标：优先确定击杀；若无法确定击杀则选择能最大程度压缩对手可能集合、为下回合必杀做准备的格子；
 * - 技能与移动：会主动使用眩晕、无敌、呐喊（在安全或可立即获胜时）、搜索/查行列/手电以及移动来规避威胁。
 */

import {
  COL_LETTERS,
  Coord,
  Direction,
  LineType,
  Quadrant,
  SHOUT_NORMAL_ATTACKS_REQUIRED,
  SkillId,
  allCoords,
  coordKey,
  coordsEqual,
  formatCoord,
  isInsideBoard,
  manhattan,
  orthogonalNeighbors,
} from '../engine/state';
import {
  SCHRODINGER_ACTION_TYPES,
  SchrodingerActionType,
  SchrodingerAnswer,
  SchrodingerPlayer,
  SchrodingerPrompt,
  SchrodingerState,
  canStartSchrodingerAction,
  getPlayerSkillEntry,
  getSchrodingerAlivePlayers,
  getSchrodingerCurrentPlayer,
  getSchrodingerOrderedPlayers,
  getSchrodingerPlayer,
  getSchrodingerPrompt,
  nextShrinkCells,
  nextShrinkThreshold,
  playableCells as gameplayCellsForAi,
  schrodingerPlayerHasSkill,
  schrodingerRequiredVictoryPoints,
  startSchrodingerAction,
  submitSchrodingerAnswer,
} from '../engine/schrodinger';
import { getWalkTwoDestinations } from '../engine/moveRules';

export type Rng = () => number;

const DIRECTIONS: Direction[] = ['up', 'right', 'down', 'left'];

function pickRandom<T>(items: T[], rng: Rng): T {
  return items[Math.floor(rng() * items.length)] ?? items[0];
}

function shuffle<T>(items: T[], rng: Rng): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function usableSkill(player: SchrodingerPlayer, skillId: SkillId): boolean {
  const entry = getPlayerSkillEntry(player, skillId);
  return !!entry && (entry.usesLeft === null || entry.usesLeft > 0);
}

function playableSet(state: SchrodingerState): Set<string> {
  return new Set(gameplayCellsForAi(state).map(coordKey));
}

function normalOrigins(possible: Coord[], target: Coord): Coord[] {
  return possible.filter(
    (origin) =>
      coordsEqual(origin, target) ||
      Math.abs(origin.row - target.row) + Math.abs(origin.col - target.col) === 1,
  );
}

function diagonalOrigins(possible: Coord[], target: Coord): Coord[] {
  return possible.filter(
    (origin) => Math.abs(origin.row - target.row) === 1 && Math.abs(origin.col - target.col) === 1,
  );
}

function crushPattern(state: SchrodingerState, origin: Coord, direction: Direction): Coord[] {
  const delta: Record<Direction, Coord> = {
    up: { row: -1, col: 0 },
    right: { row: 0, col: 1 },
    down: { row: 1, col: 0 },
    left: { row: 0, col: -1 },
  };
  const d = delta[direction];
  const playable = playableSet(state);
  const out: Coord[] = [];
  for (let dist = 1; dist <= 3; dist += 1) {
    const coord = { row: origin.row + d.row * dist, col: origin.col + d.col * dist };
    if (!isInsideBoard(coord, state.boardSize)) break;
    if (playable.has(coordKey(coord))) out.push(coord);
  }
  return out;
}

function rangeTargets(
  state: SchrodingerState,
  actionType: 'heavyStrike' | 'spikes' | 'crush',
  origin: Coord,
  cells?: Coord[],
): Coord[] {
  if (actionType === 'crush') return cells ?? [];
  const playable = playableSet(state);
  const offsets =
    actionType === 'heavyStrike'
      ? [
          [-1, -1],
          [-1, 0],
          [-1, 1],
          [0, -1],
          [0, 1],
          [1, -1],
          [1, 0],
          [1, 1],
        ]
      : [
          [-2, 0],
          [-1, 0],
          [1, 0],
          [2, 0],
          [0, -2],
          [0, -1],
          [0, 1],
          [0, 2],
        ];
  const out: Coord[] = [];
  for (const [dr, dc] of offsets) {
    const coord = { row: origin.row + dr, col: origin.col + dc };
    if (isInsideBoard(coord, state.boardSize) && playable.has(coordKey(coord))) out.push(coord);
  }
  return out;
}

function sortedKeyList(coords: Coord[]): string {
  return [...new Set(coords.map(coordKey))].sort().join('|');
}

function crushOriginsOf(state: SchrodingerState, possible: Coord[], cells: Coord[]): Coord[] {
  const wanted = sortedKeyList(cells);
  const origins: Coord[] = [];
  for (const origin of possible) {
    for (const direction of DIRECTIONS) {
      const pattern = crushPattern(state, origin, direction);
      if (pattern.length > 0 && sortedKeyList(pattern) === wanted) {
        origins.push(origin);
        break;
      }
    }
  }
  return origins;
}

function safeCellsAfterNextBatch(state: SchrodingerState): Set<string> {
  const removed = new Set<string>(state.removedCells.map(coordKey));
  const batch = state.shrinkBatches[state.shrinkBatchesApplied] ?? [];
  for (const cell of batch) removed.add(coordKey(cell));
  return new Set(
    allCoords(state.boardSize)
      .filter((coord) => !removed.has(coordKey(coord)))
      .map(coordKey),
  );
}

// ---------------------------------------------------------------------------
// 威胁评估
// ---------------------------------------------------------------------------

function threatWeight(state: SchrodingerState, opponent: SchrodingerPlayer): number {
  void state;
  let weight = 1;
  weight += (1 - opponent.hp) * 0.8;
  if (opponent.possible.length <= 2) weight += 0.6;
  if (usableSkill(opponent, 'bow')) weight += 0.25;
  if (
    usableSkill(opponent, 'heavyStrike') ||
    usableSkill(opponent, 'spikes') ||
    usableSkill(opponent, 'crush')
  ) {
    weight += 0.2;
  }
  if (opponent.victoryPoints >= schrodingerRequiredVictoryPoints(opponent) - 1) weight += 0.35;
  return weight;
}

/**
 * 攻击者 `attacker` 能否在下一回合用一次行动保证击杀可能位置集合为 defenderPossible 的防守者。
 * 只使用公开信息（攻击者的可能位置集合与可用技能）。
 */
function canKillSet(
  state: SchrodingerState,
  attacker: SchrodingerPlayer,
  defenderPossible: Coord[],
  defenderHp: number,
  defenderInvincibleTurns: number,
  attackerPossible: Coord[] = attacker.possible,
): boolean {
  void state;
  if (defenderPossible.length === 0) return false;
  if (defenderInvincibleTurns > 0) return false;
  const size = defenderPossible.length;
  const isCovered = (cells: Coord[]): boolean => {
    if (cells.length === 0) return false;
    const keys = new Set(cells.map(coordKey));
    return defenderPossible.every((cell) => keys.has(coordKey(cell)));
  };

  if (size === 1) {
    const target = defenderPossible[0];
    // 普通攻击永远可用
    if (normalOrigins(attackerPossible, target).length > 0) return true;
    if (usableSkill(attacker, 'goldenBlade') && diagonalOrigins(attackerPossible, target).length > 0) {
      return true;
    }
    if (usableSkill(attacker, 'bow')) return true;
    if (defenderHp <= 0.5 && usableSkill(attacker, 'curse')) return true;
  }
  if (size > 8) return false;

  if (usableSkill(attacker, 'heavyStrike')) {
    for (const origin of attackerPossible) {
      if (isCovered(rangeTargets(state, 'heavyStrike', origin))) return true;
    }
  }
  if (usableSkill(attacker, 'spikes')) {
    for (const origin of attackerPossible) {
      if (isCovered(rangeTargets(state, 'spikes', origin))) return true;
    }
  }
  if (size <= 3 && usableSkill(attacker, 'crush')) {
    for (const origin of attackerPossible) {
      for (const direction of DIRECTIONS) {
        if (isCovered(crushPattern(state, origin, direction))) return true;
      }
    }
  }
  return false;
}

/**
 * 血量 ≤ 0.5 时被对手「诅咒」猜中的期望风险：
 * 诅咒可指定任意格，对手从我们的可能位置中选一格；可能位置越少、越容易被诅咒致死。
 * 单格可能位置已在 countOpponentKills/canKillSet 中按确定击杀计入，这里只补充多格风险。
 */
function curseGuessRisk(
  state: SchrodingerState,
  defenderId: string,
  defenderPossible: Coord[],
): number {
  if (defenderPossible.length <= 1) return 0;
  const defender = getSchrodingerPlayer(state, defenderId);
  if (defender.hp > 0.5 || defender.invincibleTurns > 0) return 0;
  let curseOpponents = 0;
  for (const opponent of getSchrodingerAlivePlayers(state)) {
    if (opponent.id === defenderId) continue;
    if (opponent.stunSkipTurns > 0) continue;
    if (usableSkill(opponent, 'curse')) curseOpponents += 1;
  }
  if (curseOpponents === 0) return 0;
  return Math.min(1, curseOpponents / defenderPossible.length);
}

function countOpponentKills(
  state: SchrodingerState,
  defenderId: string,
  defenderPossible: Coord[],
  excludedOpponentIds?: Set<string>,
): number {
  if (defenderPossible.length === 0) return 0;
  const defender = getSchrodingerPlayer(state, defenderId);
  if (defender.invincibleTurns > 0) return 0;
  let count = 0;
  for (const opponent of getSchrodingerAlivePlayers(state)) {
    if (opponent.id === defenderId) continue;
    if (excludedOpponentIds?.has(opponent.id)) continue;
    if (opponent.stunSkipTurns > 0) continue; // 下个回合被跳过，暂时不构成威胁
    if (canKillSet(state, opponent, defenderPossible, defender.hp, defender.invincibleTurns)) {
      count += 1;
    }
  }
  return count;
}

/** 评估一个可能位置子集对某玩家而言的「安全程度」：越大且越难被对手一次覆盖越好。 */
function subsetSafetyScore(state: SchrodingerState, playerId: string, subset: Coord[]): number {
  void state;
  if (subset.length === 0) return -1e9;
  const player = getSchrodingerPlayer(state, playerId);
  let score = subset.length * 14;
  const threats = countOpponentKills(state, playerId, subset);
  score -= threats * (player.hp <= 0.5 ? 105 : 88);
  // 半血时被对手诅咒猜中的风险：可能位置越少越危险。
  const curseRisk = curseGuessRisk(state, playerId, subset);
  if (curseRisk > 0) score -= curseRisk * 150;
  const nextBatch = new Set(nextShrinkCells(state).map(coordKey));
  const inNext = subset.filter((cell) => nextBatch.has(coordKey(cell))).length;
  // 缩圈是必然发生的确定性死亡：可能位置全部落在下一批缩掉的格子里时，若不离开就会在缩圈结算时被淘汰。
  // 原惩罚仅 −170（在局面评估中再乘 ~0.3 只剩 ~50），远小于击杀/血量/进攻收益，导致 AI 为了保留击杀
  // 机会选择把可能集合留在缩圈区，实测约 5%~7% 的对局出现可避免的缩圈死亡（大规模自对弈发现）。
  if (inNext === subset.length) score -= 50_000;
  else score -= inNext * 400;
  return score;
}

/**
 * 选择报告答案（被查行列 / 搜区 / 走 2 步出发点等）时的综合评分：
 * 在自身安全之外，也保留「下回合能确定击杀对手」的进攻威胁——对手在回答时同样会这样选择，
 * 因此模拟中不会把对手当成会主动放弃击杀机会的「配合型」玩家。
 */
function subsetChoiceScore(state: SchrodingerState, playerId: string, subset: Coord[]): number {
  const base = subsetSafetyScore(state, playerId, subset);
  if (subset.length === 0) return base;
  const player = getSchrodingerPlayer(state, playerId);
  if (player.stunSkipTurns > 0) return base;
  let offense = 0;
  for (const opponent of getSchrodingerAlivePlayers(state)) {
    if (opponent.id === playerId) continue;
    if (canKillSet(state, player, opponent.possible, opponent.hp, opponent.invincibleTurns, subset)) {
      offense += 1500 + threatWeight(state, opponent) * 400;
    }
  }
  return base + offense;
}

/** 当可能位置被迫缩成单格时，该坐标的安全分：避免被对手下回合必杀，并尽量远离对手可能位置。 */
function singletonSafetyScore(state: SchrodingerState, playerId: string, coord: Coord): number {
  let score = subsetSafetyScore(state, playerId, [coord]);
  let distance = 0;
  for (const opponent of getSchrodingerAlivePlayers(state)) {
    if (opponent.id === playerId) continue;
    let minDist = 8;
    for (const cell of opponent.possible) minDist = Math.min(minDist, manhattan(cell, coord));
    distance += minDist;
  }
  score += Math.min(distance, 12) * 2.2;
  return score;
}

function chooseBestSingletonCoord(state: SchrodingerState, playerId: string, coords: Coord[]): Coord {
  let best = coords[0];
  let bestScore = -Infinity;
  for (const coord of coords) {
    const score = singletonSafetyScore(state, playerId, coord);
    if (score > bestScore) {
      bestScore = score;
      best = coord;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 信息行动：目标 / 行列 / 手电 / 搜区
// ---------------------------------------------------------------------------

function lineBuckets(
  state: SchrodingerState,
  player: SchrodingerPlayer,
  lineType: LineType,
): Array<{ index: number; cells: Coord[] }> {
  void state;
  const map = new Map<number, Coord[]>();
  for (const cell of player.possible) {
    const index = lineType === 'row' ? cell.row : cell.col;
    map.set(index, [...(map.get(index) ?? []), cell]);
  }
  return [...map.entries()].map(([index, cells]) => ({ index, cells }));
}

function quadrantBuckets(
  state: SchrodingerState,
  player: SchrodingerPlayer,
): Array<{ quadrant: Quadrant; cells: Coord[] }> {
  const half = state.boardSize / 2;
  const buckets: Record<Quadrant, Coord[]> = { 左上: [], 右上: [], 左下: [], 右下: [] };
  for (const cell of player.possible) {
    const top = cell.row <= Math.ceil(half);
    const left = cell.col < half;
    const quadrant: Quadrant = top ? (left ? '左上' : '右上') : left ? '左下' : '右下';
    buckets[quadrant].push(cell);
  }
  return (['左上', '右上', '左下', '右下'] as Quadrant[]).map((quadrant) => ({
    quadrant,
    cells: buckets[quadrant],
  }));
}

/** 该玩家在被迫报告行列/分区时，会选择使自身最安全的答案（模拟对手行为时也使用同一规则）。 */
function bestBucketForPlayer(
  state: SchrodingerState,
  player: SchrodingerPlayer,
  buckets: Array<{ cells: Coord[] }>,
): Coord[] {
  let best: Coord[] = [];
  let bestScore = -Infinity;
  for (const bucket of buckets) {
    if (bucket.cells.length === 0) continue;
    const score = subsetChoiceScore(state, player.id, bucket.cells);
    if (score > bestScore || (score === bestScore && bucket.cells.length > best.length)) {
      bestScore = score;
      best = bucket.cells;
    }
  }
  return best;
}

function bestLineChoiceForPlayer(
  state: SchrodingerState,
  player: SchrodingerPlayer,
  lineType: LineType,
): { index: number; cells: Coord[] } {
  const buckets = lineBuckets(state, player, lineType);
  let best = buckets[0] ?? { index: lineType === 'row' ? 1 : 0, cells: player.possible };
  let bestScore = -Infinity;
  for (const bucket of buckets) {
    const score = subsetChoiceScore(state, player.id, bucket.cells);
    if (score > bestScore) {
      bestScore = score;
      best = bucket;
    }
  }
  return best;
}

function bucketsCanNarrow(buckets: Array<{ cells: Coord[] }>, before: number): boolean {
  return buckets.some((bucket) => bucket.cells.length > 0 && bucket.cells.length < before);
}

/** 该目标是否还能被搜区 / 查行列缩小可能位置；已经确切知道（或任何报告都无法缩小）则无意义。 */
function hasUsefulInfoTarget(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  target: SchrodingerPlayer,
  actionType: SchrodingerActionType,
): boolean {
  if (target.id === actor.id || !target.alive) return false;
  // 隐秘玩家不能被搜区 / 查行列指定（若所有对手都隐秘，引擎会拒绝发起该行动）。
  if (schrodingerPlayerHasSkill(target, 'stealth')) return false;
  const before = target.possible.length;
  if (before <= 1) return false;
  if (actionType === 'searchArea') {
    return bucketsCanNarrow(quadrantBuckets(state, target), before);
  }
  if (actionType === 'inspectLine') {
    return (
      bucketsCanNarrow(lineBuckets(state, target, 'row'), before) ||
      bucketsCanNarrow(lineBuckets(state, target, 'col'), before)
    );
  }
  return true;
}

function hasAnyUsefulInfoTarget(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  actionType: SchrodingerActionType,
): boolean {
  return getSchrodingerAlivePlayers(state).some((opponent) =>
    hasUsefulInfoTarget(state, actor, opponent, actionType),
  );
}

function isShoutThreat(player: SchrodingerPlayer): boolean {
  if (!player.alive) return false;
  const target = schrodingerRequiredVictoryPoints(player);
  return player.shoutStreak >= 1 || player.victoryPoints >= target - 1;
}

function hasOpponentShoutThreat(state: SchrodingerState, actorId: string): boolean {
  return getSchrodingerAlivePlayers(state).some(
    (opponent) => opponent.id !== actorId && isShoutThreat(opponent),
  );
}

function shoutWinsNow(actor: SchrodingerPlayer): boolean {
  if (actor.normalAttacksPerformed < SHOUT_NORMAL_ATTACKS_REQUIRED) return false;
  const target = schrodingerRequiredVictoryPoints(actor);
  const gain = actor.shoutStreak >= 1 ? 1 : 0;
  return actor.victoryPoints + gain >= target;
}

/**
 * AI 可选行动类型：
 * - 过滤掉已经无法获得任何新信息的搜区 / 查行列；
 * - 对手已开始连续呐喊或接近靠呐喊获胜时，不再与对手互相呐喊（除非自己立即获胜），
 *   改为通过攻击 / 压缩位置来制止对方。
 */
function aiActionTypes(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
): SchrodingerActionType[] {
  return SCHRODINGER_ACTION_TYPES.filter((type) => {
    if (type === 'normalAttack') {
      // 没有任何既合法又不会自伤/不会自爆位置的普通攻击目标时，不把一步浪费在必然落空的攻击上。
      // 大规模自对弈发现（8×8 残局）：双方可能位置都是对角两格 {4d,5e} 时，攻击 4d 会把行动者
      // 可能位置收窄为单人格 4d 并被迫报告在 4d（对手报告不在 → 自杀），而其他合法目标又打不到人；
      // 旧兜底会选一个必失目标，导致双方互相空挥普通攻击直到 120 回合强制呐喊。
      return bestTargetForAttack(state, actor, 'normalAttack') !== null;
    }
    if (type === 'searchArea' || type === 'inspectLine') {
      return hasAnyUsefulInfoTarget(state, actor, type);
    }
    if (type === 'shout') {
      return shoutWinsNow(actor) || !hasOpponentShoutThreat(state, actor.id);
    }
    return true;
  });
}

function inspectLineUtility(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  target: SchrodingerPlayer,
  lineType: LineType,
): number {
  const opposite: LineType = lineType === 'row' ? 'col' : 'row';
  const before = target.possible.length;
  if (before <= 1) return -1000;
  const targetBucket = bestLineChoiceForPlayer(state, target, lineType);
  const ownBucket = bestLineChoiceForPlayer(state, actor, opposite);
  const after = targetBucket.cells.length;
  if (after >= before) return -1000; // 无法缩小目标可能位置：无意义询问
  const weight = threatWeight(state, target);
  let utility = (before - after) * (3.2 + weight * 0.9);
  if (after <= 1) utility += 52 + weight * 18;
  else if (after <= 2) utility += 24 + weight * 8;
  // 询问者同时公开自己相反方向的一行/列
  utility -= Math.max(0, actor.possible.length - ownBucket.cells.length) * 1.5;
  if (ownBucket.cells.length <= 2 && actor.possible.length > 2) utility -= 12;
  if (countOpponentKills(state, actor.id, ownBucket.cells) > 0) utility -= 18;
  return utility;
}

function infoScoreForTarget(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  target: SchrodingerPlayer,
  actionType: SchrodingerActionType | undefined,
): number {
  const before = target.possible.length;
  if (before <= 1) return -1000; // 已知确切位置，不再浪费行动询问
  const weight = threatWeight(state, target);
  if (actionType === 'searchArea') {
    const buckets = quadrantBuckets(state, target);
    const afterCells = bestBucketForPlayer(state, target, buckets);
    const after = afterCells.length;
    if (after >= before) return -1000; // 分区报告无法缩小范围
    let utility = (before - after) * (3.0 + weight * 0.8);
    if (after <= 1) utility += 50 + weight * 16;
    else if (after <= 2) utility += 22 + weight * 8;
    return utility + weight * 10;
  }
  const row = inspectLineUtility(state, actor, target, 'row');
  const col = inspectLineUtility(state, actor, target, 'col');
  const best = Math.max(row, col);
  if (best <= -500) return -1000;
  return best + weight * 8;
}

function bestFlashlightLine(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
): { lineType: LineType; index: number } {
  let best: { lineType: LineType; index: number } = { lineType: 'row', index: 0 };
  let bestScore = -Infinity;
  const size = state.boardSize;
  const opponents = getSchrodingerAlivePlayers(state).filter((p) => p.id !== actor.id);

  for (let index = 0; index < size; index += 1) {
    for (const lineType of ['row', 'col'] as LineType[]) {
      const inLine = (cell: Coord): boolean =>
        lineType === 'row' ? cell.row === index + 1 : cell.col === index;
      let score = 0;
      for (const opponent of opponents) {
        const before = opponent.possible.length;
        const inside = opponent.possible.filter(inLine).length;
        if (inside === 0) continue;
        const outside = before - inside;
        const after = outside > 0 ? outside : 1;
        const weight = threatWeight(state, opponent);
        const gain = before - after;
        score += gain * (2.6 + weight * 1.3);
        if (outside === 0) score += 28 * weight; // 对手被迫公开确切坐标
        else if (after === 1) score += 12 * weight;
        if (after <= 2) score += 5 * weight;
      }
      const ownInside = actor.possible.filter(inLine).length;
      if (ownInside > 0) {
        const ownOutside = actor.possible.length - ownInside;
        if (ownOutside === 0) {
          score -= 105; // 自己会被迫公开确切坐标
        } else {
          score -= ownInside * 1.8;
          if (ownOutside <= 2) score -= (3 - ownOutside) * 9;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = { lineType, index };
      }
    }
  }
  return best;
}

function bestWalkTwoOrigin(state: SchrodingerState, actor: SchrodingerPlayer): Coord {
  const playable = playableSet(state);
  let best = actor.possible[0];
  let bestScore = -Infinity;
  for (const origin of actor.possible) {
    const destinations = getWalkTwoDestinations(origin, state.boardSize).filter((cell) =>
      playable.has(coordKey(cell)),
    );
    if (destinations.length === 0) continue;
    const safety = subsetChoiceScore(state, actor.id, destinations);
    const score = safety + destinations.length * 2;
    if (score > bestScore) {
      bestScore = score;
      best = origin;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 攻击评分
// ---------------------------------------------------------------------------

/**
 * 评估一次「范围覆盖」攻击（重击 / 尖刺 / 大压）：coverage 为被攻击格集合，
 * ownAfter 为行动者完成报告后剩余的可能位置集合。
 */
function scoreCoverageAttack(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  coverage: Set<string>,
  ownAfter: Coord[],
): number {
  let score = 0;
  const killedOpponents = new Set<string>();
  for (const opponent of getSchrodingerAlivePlayers(state)) {
    if (opponent.id === actor.id) continue;
    const inside = opponent.possible.filter((cell) => coverage.has(coordKey(cell))).length;
    if (inside === 0) continue;
    const weight = threatWeight(state, opponent);
    if (inside === opponent.possible.length) {
      if (opponent.invincibleTurns > 0) {
        // 对手处于无敌：覆盖其全部可能位置也不会造成任何伤害或缩小可能集合（已知位置），不构成收益。
        score += 0;
      } else {
        killedOpponents.add(opponent.id);
        score += 1180 * weight + (opponent.hp <= 0.5 ? 60 : 0);
      }
    } else {
      const remaining = opponent.possible.length - inside;
      const fraction = inside / opponent.possible.length;
      score += fraction * (62 + 46 * weight);
      if (remaining <= 1) score += 85 * weight;
      else if (remaining <= 2) score += 28 * weight;
    }
  }
  const threats = countOpponentKills(state, actor.id, ownAfter, killedOpponents);
  score -= threats * 195;
  score -= Math.max(0, actor.possible.length - ownAfter.length) * 7;
  return score;
}

function scoreRangeOrigin(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  kind: 'heavyStrike' | 'spikes',
  origin: Coord,
): number {
  const coverage = new Set(rangeTargets(state, kind, origin).map(coordKey));
  if (coverage.size === 0) return -1e6;
  return scoreCoverageAttack(state, actor, coverage, [origin]);
}

function bestRangeOrigin(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  kind: 'heavyStrike' | 'spikes',
): Coord {
  let best = actor.possible[0];
  let bestScore = -Infinity;
  for (const origin of actor.possible) {
    const score = scoreRangeOrigin(state, actor, kind, origin);
    if (score > bestScore) {
      bestScore = score;
      best = origin;
    }
  }
  return best;
}

function scoreTargetAttack(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  actionType: 'normalAttack' | 'finisherAttack' | 'goldenBlade' | 'bow' | 'curse',
  target: Coord,
): number {
  let ownBefore: Coord[];
  if (actionType === 'normalAttack' || actionType === 'finisherAttack') {
    ownBefore = normalOrigins(actor.possible, target);
    if (ownBefore.length === 0) return -1e7;
  } else if (actionType === 'goldenBlade') {
    ownBefore = diagonalOrigins(actor.possible, target);
    if (ownBefore.length === 0) return -1e7;
  } else {
    ownBefore = actor.possible;
  }

  const aliveOpponents = getSchrodingerAlivePlayers(state).filter(
    (opponent) => opponent.id !== actor.id,
  );
  // 可能位置被锁成目标单格的对手必定会报告“在目标格”，会成为目标格内的其他存活玩家
  const guaranteedOpponentsAtTarget = aliveOpponents.filter(
    (opponent) =>
      opponent.possible.length === 1 && coordsEqual(opponent.possible[0], target),
  );

  // 行动者在响应阶段也会被询问是否在目标格
  const ownAtTarget = ownBefore.some((cell) => coordsEqual(cell, target));
  let ownAfter = ownBefore;
  let selfDamaged = false;
  if (ownAtTarget) {
    if (ownBefore.length > 1) {
      ownAfter = ownBefore.filter((cell) => !coordsEqual(cell, target));
    } else {
      ownAfter = [target];
      if (actor.invincibleTurns <= 0) {
        if (guaranteedOpponentsAtTarget.length > 0) {
          // 目标格内已有其他存活玩家：格攻击只命中其他玩家、诅咒也只作用于其他玩家，行动者不会自伤
        } else if (actionType === 'curse') {
          if (actor.hp <= 0.5) return -1e7; // 诅咒自己致死
          selfDamaged = true;
        } else {
          return -1e7; // 攻击自己所在单格且格内无其他玩家会自杀
        }
      }
    }
  }

  const lethal = actionType !== 'curse';
  let score = 0;
  const killedOpponents = new Set<string>();
  for (const opponent of aliveOpponents) {
    if (opponent.id === actor.id) continue;
    const inside = opponent.possible.some((cell) => coordsEqual(cell, target));
    if (!inside) continue;
    const weight = threatWeight(state, opponent);
    if (opponent.possible.length === 1) {
      if (opponent.invincibleTurns > 0) {
        // 已知确切位置但处于无敌：攻击/诅咒不会造成伤害，也不会获得新信息 —— 纯属浪费一步，不得分并轻罚。
        score -= 25;
      } else if (lethal) {
        killedOpponents.add(opponent.id);
        score += 1250 * weight + (opponent.hp <= 0.5 ? 60 : 0);
      } else {
        // 诅咒：必定命中目标格内的对手
        if (opponent.hp <= 0.5) {
          killedOpponents.add(opponent.id);
          score += 1000 * weight;
        } else {
          score += 520 * weight;
        }
      }
    } else {
      // 对手可以回答“不在”，该格会从对手可能集合中移除
      const remaining = opponent.possible.length - 1;
      score += (45 * weight) / opponent.possible.length;
      if (remaining <= 1) score += 190 * weight;
      else if (remaining <= 2) score += 65 * weight;
      else if (remaining <= 4) score += 18 * weight;
    }
  }

  if (selfDamaged) score -= 520;
  const threats = countOpponentKills(state, actor.id, ownAfter, killedOpponents);
  score -= threats * (selfDamaged ? 220 : 175);
  score -= Math.max(0, actor.possible.length - ownAfter.length) * 8;
  if (lethal && ownAfter.length === 1 && actor.invincibleTurns <= 0) score -= 40;
  return score;
}

function bestTargetForAttack(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  actionType: 'normalAttack' | 'finisherAttack' | 'goldenBlade' | 'bow' | 'curse',
): { target: Coord; score: number } | null {
  const playable = gameplayCellsForAi(state);
  const opponents = getSchrodingerAlivePlayers(state).filter(
    (opponent) => opponent.id !== actor.id,
  );
  let best: { target: Coord; score: number } | null = null;
  for (const target of playable) {
    // 只考虑至少有一名对手可能位于的格子：对手不可能在的格子不构成攻击目标
    const opponentCanBeThere = opponents.some((opponent) =>
      opponent.possible.some((cell) => coordsEqual(cell, target)),
    );
    if (!opponentCanBeThere) continue;
    const score = scoreTargetAttack(state, actor, actionType, target);
    if (score <= -1e6) continue;
    if (!best || score > best.score) best = { target, score };
  }
  return best;
}

function bestCrush(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
): { cells: Coord[]; score: number } | null {
  let best: { cells: Coord[]; score: number } | null = null;
  const seen = new Set<string>();
  for (const origin of actor.possible) {
    for (const direction of DIRECTIONS) {
      const cells = crushPattern(state, origin, direction);
      if (cells.length === 0) continue;
      const key = sortedKeyList(cells);
      if (seen.has(key)) continue;
      seen.add(key);
      const originsAfter = crushOriginsOf(state, actor.possible, cells);
      if (originsAfter.length === 0) continue;
      const coverage = new Set(cells.map(coordKey));
      const score = scoreCoverageAttack(state, actor, coverage, originsAfter);
      if (!best || score > best.score) {
        best = { cells: cells.map((c) => ({ ...c })), score };
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 局面评估与模拟
// ---------------------------------------------------------------------------

function evaluateSchrodingerState(state: SchrodingerState, actorId: string): number {
  const actor = getSchrodingerPlayer(state, actorId);
  if (state.phase === 'gameOver') {
    if (state.result === 'winner') {
      return state.winnerIds.includes(actorId) ? 1_000_000 : -1_000_000;
    }
    return state.result === 'draw' ? (actor.alive ? -150_000 : -300_000) : 0;
  }
  if (!actor.alive) return -900_000;

  let score = 0;
  // 长局施加「进攻压力」：随着回合数增加，逐步降低纯避战/囤积不确定性的收益，
  // 提高压缩对手可能位置与造成伤害的权重，避免双方无限规避导致对局无法收束。
  const pressure = Math.min(1, Math.max(0, (state.turnNumber - 16) / 36));
  const opponents = state.players.filter((player) => player.id !== actorId);
  const deadOpponents = opponents.filter((player) => !player.alive).length;
  score += deadOpponents * 12_000;

  for (const opponent of opponents) {
    if (!opponent.alive) continue;
    score += (1 - opponent.hp) * 3_600 * (1 + 0.8 * pressure);
    score += (60 - Math.min(60, opponent.possible.length)) * (34 + 80 * pressure);
    if (opponent.invincibleTurns <= 0 && canKillSet(state, actor, opponent.possible, opponent.hp, 0)) {
      score += 2_600 + threatWeight(state, opponent) * 700;
    }
  }

  score -= (1 - actor.hp) * 4_200;
  const need = schrodingerRequiredVictoryPoints(actor);
  score += actor.victoryPoints * 6_500;
  if (actor.victoryPoints >= need - 1) score += 2_200;
  if (actor.shoutStreak >= 1) score += 650 + Math.min(actor.shoutStreak, 4) * 180;
  score += Math.min(actor.extraTurns, 2) * 1_300;
  score += Math.min(actor.invincibleTurns, 5) * 360;
  for (const opponent of opponents) {
    if (opponent.alive) score += Math.min(opponent.stunSkipTurns, 2) * 420;
  }

  // 自身可能集合越大越难被对手一次覆盖；但也要结合威胁与安全度
  score += Math.min(actor.possible.length, 60) * (15 - 7 * pressure);
  score += subsetSafetyScore(state, actorId, actor.possible) * (0.35 - 0.15 * pressure);
  if (actor.invincibleTurns <= 0) {
    score -= countOpponentKills(state, actorId, actor.possible) * (1_100 - 500 * pressure);
  }
  const actorCurseRisk = curseGuessRisk(state, actorId, actor.possible);
  if (actorCurseRisk > 0) score -= actorCurseRisk * (900 - 300 * pressure);
  if (actor.hp <= 0.5) score -= 300;

  // 为下回合保留资源
  for (const entry of actor.skills) {
    if (entry.usesLeft !== null) {
      const perUse = entry.skillId === 'bow' || entry.skillId === 'spikes' ? 45 : 22;
      score += entry.usesLeft * perUse;
    }
  }
  score += actor.searchUsesLeft * 12;
  return score;
}

/** 为模拟克隆状态（去掉体积较大的回放与日志）。 */
function cloneForSimulation(state: SchrodingerState): SchrodingerState {
  const base: SchrodingerState = {
    ...state,
    replay: [],
    publicLog: [],
    publicMarks: [],
  };
  return structuredClone(base);
}

function runActionPrompts(
  clone: SchrodingerState,
  actionType: SchrodingerActionType,
  rng: Rng,
): SchrodingerState | null {
  const started = startSchrodingerAction(clone, actionType);
  if (!started.ok) return null;
  let guard = 0;
  while (clone.pending && guard < 240) {
    guard += 1;
    const prompt = getSchrodingerPrompt(clone);
    if (!prompt) return null;
    const answer = chooseSchrodingerPromptAnswer(clone, prompt, rng);
    const submitted = submitSchrodingerAnswer(clone, answer);
    if (!submitted.ok) return null;
  }
  return clone;
}

/** 普通攻击未命中触发补刀时，在模拟中继续选择「追加攻击 / 放弃」，避免用虚假的待补刀加成高估空挥。 */
function resolveSimulatedPendingFinisher(
  state: SchrodingerState,
  rng: Rng,
): SchrodingerState {
  if (!state.pendingFinisher) return state;
  const actorId = state.pendingFinisher.playerId;
  let best = state;
  let bestScore = evaluateSchrodingerState(state, actorId);
  for (const option of ['finisherAttack', 'declineFinisher'] as const) {
    if (canStartSchrodingerAction(state, option)) continue;
    const simulated = runActionPrompts(cloneForSimulation(state), option, rng);
    if (!simulated) continue;
    if (simulated.pendingFinisher) continue; // 补刀不可连锁
    const score = evaluateSchrodingerState(simulated, actorId) + rng() * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = simulated;
    }
  }
  return best;
}

function simulateAction(
  state: SchrodingerState,
  actionType: SchrodingerActionType,
  rng: Rng,
): SchrodingerState | null {
  const clone = runActionPrompts(cloneForSimulation(state), actionType, rng);
  if (!clone) return null;
  return resolveSimulatedPendingFinisher(clone, rng);
}

// ---------------------------------------------------------------------------
// 报告回答
// ---------------------------------------------------------------------------

/** 为 AI 回答当前报告问题（任意提示类型）选择自洽且最有利的答案。 */
export function chooseSchrodingerPromptAnswer(
  state: SchrodingerState,
  prompt: SchrodingerPrompt,
  rng: Rng = Math.random,
): SchrodingerAnswer {
  void rng;
  const player = getSchrodingerPlayer(state, prompt.playerId);
  const playable = gameplayCellsForAi(state);

  switch (prompt.kind) {
    case 'targetPlayer': {
      const targets = getSchrodingerOrderedPlayers(state).filter(
        (p) =>
          p.alive &&
          p.id !== player.id &&
          !schrodingerPlayerHasSkill(p, 'stealth'),
      );
      if (targets.length === 0) return { kind: 'targetPlayer', targetId: '' };
      const actionType = state.pending?.actionType;
      let best = targets[0];
      let bestScore = -Infinity;
      for (const target of targets) {
        const score = infoScoreForTarget(state, player, target, actionType);
        if (score > bestScore) {
          bestScore = score;
          best = target;
        }
      }
      return { kind: 'targetPlayer', targetId: best.id };
    }
    case 'lineType': {
      const targetId = state.pending?.params.targetId;
      if (!targetId) {
        return { kind: 'lineType', lineType: playable.length > 0 ? 'row' : 'col' };
      }
      const target = getSchrodingerPlayer(state, targetId);
      const rowScore = inspectLineUtility(state, player, target, 'row');
      const colScore = inspectLineUtility(state, player, target, 'col');
      return { kind: 'lineType', lineType: colScore > rowScore ? 'col' : 'row' };
    }
    case 'lineChoice': {
      const best = bestFlashlightLine(state, player);
      return { kind: 'lineChoice', lineType: best.lineType, index: best.index };
    }
    case 'originCoord': {
      const best = bestWalkTwoOrigin(state, player);
      return { kind: 'coord', coord: { ...best } };
    }
    case 'coord': {
      const actionType = state.pending?.actionType;
      if (actionType === 'shout') {
        const best = chooseBestSingletonCoord(state, player.id, player.possible);
        return { kind: 'coord', coord: { ...best } };
      }
      // 重击 / 尖刺：选择能最大化覆盖收益的公开坐标
      const kind = actionType === 'spikes' ? 'spikes' : 'heavyStrike';
      const best = bestRangeOrigin(state, player, kind);
      return { kind: 'coord', coord: { ...best } };
    }
    case 'targetCoord': {
      const actionType = state.pending?.actionType ?? 'normalAttack';
      const normalized =
        actionType === 'goldenBlade' ||
        actionType === 'bow' ||
        actionType === 'curse' ||
        actionType === 'finisherAttack'
          ? actionType
          : 'normalAttack';
      const best = bestTargetForAttack(state, player, normalized);
      if (best) return { kind: 'targetCoord', coord: { ...best.target } };
      // 兜底：优先选择对手可能位于的合法目标格，其次才是任意合法目标格
      const opponents = getSchrodingerAlivePlayers(state).filter(
        (opponent) => opponent.id !== player.id,
      );
      // 兜底目标：优先选择不会自伤的目标格。行动者的可能位置只剩目标格时，它必须报告「在目标格」；
      // 若目标格内没有“锁定的对手”会一起报告在目标格，攻击会打到自己（半血诅咒会自杀）。
      // 旧兜底只找「有对手可能所在的合法目标」，可能选中自己的单格导致 finisherAttack/攻击自杀
      // （大规模自对弈在 8×8 残局发现）。
      let fallback: Coord | null = null;
      let safeFallback: Coord | null = null;
      for (const target of playable) {
        const legal =
          normalized === 'normalAttack' || normalized === 'finisherAttack'
            ? normalOrigins(player.possible, target).length > 0
            : normalized === 'goldenBlade'
              ? diagonalOrigins(player.possible, target).length > 0
              : true;
        if (!legal) continue;
        // 报告目标格后，普通攻击类会把行动者的可能集合收窄为「能攻击到目标格的起点」。
        // 若收窄后只剩目标格本身，行动者必须报告「在目标格」；格内没有确定在的对手时就会打到自己
        // （例如可能位置 {3d,4c} 选择目标 3d：4c 是斜邻不能普通攻击 3d，收窄后只剩 3d）。
        const originsAfter =
          normalized === 'normalAttack' || normalized === 'finisherAttack'
            ? normalOrigins(player.possible, target)
            : normalized === 'goldenBlade'
              ? diagonalOrigins(player.possible, target)
              : player.possible;
        const reportsInsideTarget =
          originsAfter.length > 0 && originsAfter.every((cell) => coordsEqual(cell, target));
        const guaranteedOpponentAtTarget = opponents.some(
          (opponent) => opponent.possible.length === 1 && coordsEqual(opponent.possible[0], target),
        );
        const selfHarm = reportsInsideTarget && !guaranteedOpponentAtTarget;
        if (!fallback) fallback = target;
        if (!selfHarm && !safeFallback) safeFallback = target;
        if (
          !selfHarm &&
          opponents.some((opponent) => opponent.possible.some((cell) => coordsEqual(cell, target)))
        ) {
          return { kind: 'targetCoord', coord: { ...target } };
        }
      }
      return { kind: 'targetCoord', coord: { ...(safeFallback ?? fallback ?? playable[0]) } };
    }
    case 'crushCells': {
      const best = bestCrush(state, player);
      if (best) return { kind: 'crushCells', cells: best.cells };
      for (const origin of player.possible) {
        for (const direction of DIRECTIONS) {
          const cells = crushPattern(state, origin, direction);
          if (cells.length > 0) return { kind: 'crushCells', cells };
        }
      }
      return { kind: 'crushCells', cells: [] };
    }
    case 'cellPresence': {
      const targets = prompt.targets ?? [];
      const targetKeys = new Set(targets.map(coordKey));
      const outside = player.possible.filter((cell) => !targetKeys.has(coordKey(cell)));
      if (outside.length > 0) return { kind: 'presence', inCells: false };
      const inside = player.possible.filter((cell) => targetKeys.has(coordKey(cell)));
      const coord = inside.length > 0 ? chooseBestSingletonCoord(state, player.id, inside) : targets[0];
      return { kind: 'presence', inCells: true, coord: coord ? { ...coord } : undefined };
    }
    case 'linePresence': {
      const lineType = prompt.lineType ?? 'row';
      const sample = prompt.targets?.[0];
      const inLine = (cell: Coord): boolean =>
        sample
          ? lineType === 'row'
            ? cell.row === sample.row
            : cell.col === sample.col
          : false;
      const outside = player.possible.filter((cell) => !inLine(cell));
      if (outside.length > 0) return { kind: 'linePresence', inLine: false };
      const inside = player.possible.filter(inLine);
      const coord = inside.length > 0 ? chooseBestSingletonCoord(state, player.id, inside) : undefined;
      return { kind: 'linePresence', inLine: true, coord: coord ? { ...coord } : undefined };
    }
    case 'lineAnswer': {
      const lineType = prompt.lineType ?? 'row';
      const best = bestLineChoiceForPlayer(state, player, lineType);
      return { kind: 'lineAnswer', index: best.index };
    }
    case 'quadrant': {
      const buckets = quadrantBuckets(state, player);
      let bestQuadrant: Quadrant = '左上';
      let bestScore = -Infinity;
      for (const bucket of buckets) {
        if (bucket.cells.length === 0) continue;
        const score = subsetChoiceScore(state, player.id, bucket.cells);
        if (score > bestScore) {
          bestScore = score;
          bestQuadrant = bucket.quadrant;
        }
      }
      return { kind: 'quadrant', quadrant: bestQuadrant };
    }
    case 'shrinkSafe': {
      const safe = safeCellsAfterNextBatch(state);
      const hasSafe = player.possible.some((cell) => safe.has(coordKey(cell)));
      return { kind: 'shrinkSafe', safe: hasSafe };
    }
  }
}

// ---------------------------------------------------------------------------
// 行动选择（模拟推演）
// ---------------------------------------------------------------------------

const SEARCH_ROOT_BEAM = 6;

type ActionSearchNode = {
  type: SchrodingerActionType;
  simulated: SchrodingerState;
  onePlyScore: number;
};

/** 在模拟状态上为下一行动者选择其最佳回应（使用与行动者相同规则与报告策略）。 */
function simulateBestOpponentReply(
  stateAfterActor: SchrodingerState,
  opponentId: string,
  rng: Rng,
): SchrodingerState {
  let best = stateAfterActor;
  let bestScore = -Infinity;
  const opponent = getSchrodingerPlayer(stateAfterActor, opponentId);
  for (const type of aiActionTypes(stateAfterActor, opponent)) {
    if (canStartSchrodingerAction(stateAfterActor, type)) continue;
    const simulated = simulateAction(stateAfterActor, type, rng);
    if (!simulated) continue;
    const score = evaluateSchrodingerState(simulated, opponentId) + rng() * 0.8;
    if (score > bestScore) {
      bestScore = score;
      best = simulated;
    }
  }
  return best;
}

/** 只在公开信息上评估当前局面，选择 AI 的行动类型（一步评分 + 对手最佳回应束搜索）。 */
export function chooseSchrodingerActionType(
  state: SchrodingerState,
  rng: Rng = Math.random,
): SchrodingerActionType | null {
  if (state.phase === 'gameOver' || state.pending || state.pendingTurnEnd) return null;
  const actor = getSchrodingerCurrentPlayer(state);
  if (!actor.alive || !actor.isAi) return null;

  const onePly = (types: SchrodingerActionType[], base: SchrodingerState): ActionSearchNode[] => {
    const nodes: ActionSearchNode[] = [];
    for (const type of types) {
      if (canStartSchrodingerAction(base, type)) continue;
      const simulated = simulateAction(base, type, rng);
      if (!simulated) continue;
      nodes.push({
        type,
        simulated,
        onePlyScore: evaluateSchrodingerState(simulated, actor.id),
      });
    }
    return nodes;
  };

  /** 根行动评分：自己一步收益 + 对手最佳回应后的局面（深度 2 极小极大束搜索）。 */
  const scoreWithLookahead = (node: ActionSearchNode): number => {
    const simulated = node.simulated;
    if (simulated.phase === 'gameOver') return node.onePlyScore;
    let nextActorId: string | null = null;
    try {
      nextActorId = getSchrodingerCurrentPlayer(simulated).id;
    } catch {
      nextActorId = null;
    }
    // 自己仍有额外行动回合 / 补刀待选择：对手暂时无法行动，使用一步评分即可。
    if (!nextActorId || nextActorId === actor.id) return node.onePlyScore;
    const replied = simulateBestOpponentReply(simulated, nextActorId, rng);
    const afterReply = evaluateSchrodingerState(replied, actor.id);
    // 极小极大：以对手最佳回应后的局面为主；一步分只作很小的方向性倾向（裁剪到 ±1,200 后 × 0.12，最多 ±144），
    // 避免一步评估里「立即击杀/扣血」的乐观收益盖过对手回应后的真实局面（与制杖 AI 的修正一致）。
    const tiebreak = Math.max(-1200, Math.min(1200, node.onePlyScore - afterReply)) * 0.12;
    return afterReply + tiebreak;
  };

  const chooseBest = (types: SchrodingerActionType[]): SchrodingerActionType | null => {
    const nodes = onePly(types, state);
    if (nodes.length === 0) return null;
    // 能立即获胜的行动直接选择，不再进入回应搜索。
    const winning = nodes.find(
      (node) =>
        node.simulated.phase === 'gameOver' &&
        node.simulated.result === 'winner' &&
        node.simulated.winnerIds.includes(actor.id),
    );
    if (winning) return winning.type;

    nodes.sort((a, b) => b.onePlyScore - a.onePlyScore);
    const beam = nodes.slice(0, Math.min(SEARCH_ROOT_BEAM, nodes.length));
    const valued = beam.map((node) => ({
      type: node.type,
      score: scoreWithLookahead(node) + rng() * 1.0,
    }));
    valued.sort((a, b) => b.score - a.score);
    return valued[0]?.type ?? null;
  };

  if (state.pendingFinisher) {
    if (state.pendingFinisher.playerId !== actor.id) return null;
    // 没有安全且可能命中的补刀目标时直接放弃，避免为消耗补刀次数而空挥甚至自伤。
    if (!bestTargetForAttack(state, actor, 'finisherAttack')) return 'declineFinisher';
    return chooseBest(['finisherAttack', 'declineFinisher']) ?? 'declineFinisher';
  }

  // 终局僵局破除（大规模自对弈发现）：缩圈全部结束后棋盘只剩中央 2×2，若双方都没有多格覆盖技能，
  // 「了」/查行列可以无限重置连续「了」并把可能位置重新扩散，而单格攻击又永远追不上扩散速度，
  // 双方也不愿先呐喊暴露坐标，导致对局可无限循环（实测 2/3 人局出现 1 万+ 回合不结束）。
  // 超过阈值回合后改为主动推进：先补一次普通攻击满足呐喊前置，之后每回合优先「呐喊」积累胜利点数，
  // 逼迫对手应对（或自己凑满点数直接获胜）。
  const ANTI_STALL_TURN = 120;
  if (state.turnNumber >= ANTI_STALL_TURN) {
    if (actor.normalAttacksPerformed < SHOUT_NORMAL_ATTACKS_REQUIRED) {
      if (canStartSchrodingerAction(state, 'normalAttack') === null) return 'normalAttack';
    } else if (canStartSchrodingerAction(state, 'shout') === null) {
      return 'shout';
    }
  }

  const availableTypes = aiActionTypes(state, actor);
  const best = chooseBest(availableTypes);
  if (best) return best;
  const legal = availableTypes.filter(
    (type) => canStartSchrodingerAction(state, type) === null,
  );
  if (legal.length === 0) return null;
  return pickRandom(legal, rng);
}

/** 处理一个 AI 报告提示并返回更新后的 state（若失败返回原 state）。 */
export function answerSchrodingerPromptForAi(
  state: SchrodingerState,
  rng: Rng = Math.random,
): SchrodingerState {
  const prompt = getSchrodingerPrompt(state);
  if (!prompt) return state;
  const player = getSchrodingerPlayer(state, prompt.playerId);
  if (!player.isAi) return state;
  const answer = chooseSchrodingerPromptAnswer(state, prompt, rng);
  const result = submitSchrodingerAnswer(state, answer);
  return result.ok ? result.state : state;
}

/** 测试/调试辅助：当前应自动作答的 AI 提示（没有则 null）。 */
export function currentAiPrompt(state: SchrodingerState): SchrodingerPrompt | null {
  const prompt = getSchrodingerPrompt(state);
  if (!prompt) return null;
  const player = getSchrodingerPlayer(state, prompt.playerId);
  return player.isAi ? prompt : null;
}

// 供测试或 UI 生成 AI 报告细节时使用
export const _schrodingerAiHelpers = {
  formatCoord,
  COL_LETTERS,
  orthogonalNeighbors,
  shuffle,
  getWalkTwoDestinations,
  nextShrinkCells,
  nextShrinkThreshold,
  evaluateSchrodingerState,
  countOpponentKills,
  canKillSet,
  curseGuessRisk,
  scoreTargetAttack,
  bestTargetForAttack,
  scoreCoverageAttack,
};

export type { SchrodingerAnswer };
export { chooseSchrodingerPromptAnswer as chooseSchrodingerAnswer };
export { submitSchrodingerAnswer };
export { getSchrodingerPrompt };
