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
function informationGain(
  obs: Observation,
  opponent: PublicPlayerView,
  kind: 'search' | 'row' | 'col',
): number {
  const belief = beliefOf(obs, opponent.id);
  if (belief.exact) return 0;
  const current = belief.candidates ?? allCells(obs.boardSize);
  const total = current.length;
  if (total <= 1) return 0;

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
  return Math.max(0, 1 - expectedRemaining / total);
}

function isTargetable(obs: Observation, opponent: PublicPlayerView): boolean {
  if (!opponent.alive || opponent.id === obs.selfId) return false;
  if (opponent.inDuel !== isDuelPhase(obs)) return false;
  // 隐秘只在主棋盘生效；死斗中被动失效。
  if (!isDuelPhase(obs) && opponent.skillId === 'stealth') return false;
  return true;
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
    approach -= 0.3 * (totalDistance / belief.candidates.length);
  }

  if (sameCoord(destination, pos)) {
    // 原地/折返：基础分较低；同样要计入与已知/推测敌人的距离，否则会原地绕圈。
    return base * 0.55 + center * 0.12 - samePresence * 1.4 + approach;
  }

  // 走到敌人可能所在的格子（重叠）有风险：对方可能反手攻击自己所在格；
  // 走到敌人相邻格则有利于下回合普通攻击。
  return (
    base +
    adjacencyPresence * 2.0 +
    adjacencyExact * 1.2 -
    samePresence * 1.8 +
    center * 0.2 +
    approach
  );
}

function addCandidate(
  candidates: ScoredAction[],
  action: GameAction,
  score: number,
): void {
  if (Number.isFinite(score)) candidates.push({ action, score });
}

function candidatesForLe(obs: Observation, opponents: PublicPlayerView[]): ScoredAction[] {
  const pos = obs.self.activePosition;
  if (!pos) return [];
  const candidates: ScoredAction[] = [];
  const self = obs.self;

  // 连续「了」达到 2 次后不能再用「了」（所有模式都禁用）。
  if (self.consecutiveLeCount >= 2) return candidates;

  for (const destination of orthNeighbors(pos, obs.boardSize)) {
    addCandidate(
      candidates,
      { type: 'le', to: destination },
      movementScore(obs, destination, 1.0, opponents),
    );
  }

  // 足力健：非死斗、本回合可触发时可用「了」走 2 格（不公开位置，仍计入连续「了」）。
  if (
    obs.phase === 'main' &&
    self.skillId === 'footStrength' &&
    !self.footStrengthUsedLastTurn
  ) {
    for (const destination of twoStepDestinations(pos, obs.boardSize)) {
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
  const isReturnSpear = obs.phase === 'main' && obs.self.skillId === 'returnSpear';
  const ownCellPresence = expectedOpponentsIn(obs, [pos], opponents);
  const ownCellExact = exactOpponentsIn(obs, [pos], opponents);

  for (const destination of twoStepDestinations(pos, obs.boardSize)) {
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
  if (self.skillId !== 'sprint') return [];
  if (self.skillUsesLeft !== null && self.skillUsesLeft <= 0) return [];
  const pos = self.activePosition;
  if (!pos) return [];

  const candidates: ScoredAction[] = [];
  const base = self.consecutiveLeCount >= 2 ? 0.7 : 0.42;
  for (const destination of allCells(obs.boardSize)) {
    if (manhattan(pos, destination) > 6) continue;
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

  for (const target of targets) {
    const isOwnCell = sameCoord(target, pos);
    const presence = expectedOpponentsIn(obs, [target], opponents);
    const exact = exactOpponentsIn(obs, [target], opponents);

    if (isOwnCell) {
      // 攻击自己所在格：格内有其他玩家时击杀对方且自己存活；无其他玩家时自杀（无敌可挡）。
      // 只有在有较确定把握时才这么做。
      if (presence >= 0.45 || exact > 0) {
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

  const bowThreat = opponents.some((other) => other.alive && other.skillId === 'bow');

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

    const searchGain = informationGain(obs, opponent, 'search');
    if (obs.self.searchUsesLeft > 0 && searchGain > 0.04) {
      const score = (1.2 + 3.4 * Math.pow(searchGain, 1.25)) * closeQuartersFactor;
      addCandidate(candidates, { type: 'searchArea', targetId: opponent.id }, score);
    }

    for (const lineType of ['row', 'col'] as const) {
      const gain = informationGain(obs, opponent, lineType);
      if (gain <= 0.04) continue;
      const base = 1.2 + 3.2 * Math.pow(gain, 1.25);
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
  if (obs.phase !== 'main' || obs.self.skillId !== 'flashlight') return [];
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
  if (obs.self.skillId !== skillId) return false;
  return obs.self.skillUsesLeft === null || obs.self.skillUsesLeft > 0;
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

  // 金刀：斜对角相邻 1 格
  if (canUseOwnedSkill(obs, 'goldenBlade')) {
    for (const target of diagonalNeighbors(pos, size)) {
      const presence = expectedOpponentsIn(obs, [target], opponents);
      const exact = exactOpponentsIn(obs, [target], opponents);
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
      const isOwnCell = sameCoord(target, pos);
      const presence = expectedOpponentsIn(obs, [target], opponents);
      const exact = exactOpponentsIn(obs, [target], opponents);
      if (exact > 0) {
        addCandidate(candidates, { type: 'bow', target }, 5.0 + 7 * presence + exact * 3);
      } else if (presence >= 0.3) {
        if (isOwnCell && presence < 0.6) continue; // 自己格无把握时不赌自伤
        addCandidate(candidates, { type: 'bow', target }, 4.2 + 6 * presence - (isOwnCell ? 1.2 : 0));
      }
    }
  }

  // 重击：周围 8 格（不含自己格）
  if (canUseOwnedSkill(obs, 'heavyStrike')) {
    const cells: Coord[] = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        if (dr === 0 && dc === 0) continue;
        const coord = { row: pos.row + dr, col: pos.col + dc };
        if (inside(coord, size)) cells.push(coord);
      }
    }
    const presence = expectedOpponentsIn(obs, cells, opponents);
    const exact = exactOpponentsIn(obs, cells, opponents);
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
        if (inside(coord, size)) cells.push(coord);
      }
    }
    const presence = expectedOpponentsIn(obs, cells, opponents);
    const exact = exactOpponentsIn(obs, cells, opponents);
    if (presence >= 0.5 || exact > 0) {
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
        if (inside(coord, size)) cells.push(coord);
      }
      if (cells.length === 0) continue;
      const presence = expectedOpponentsIn(obs, cells, opponents);
      const exact = exactOpponentsIn(obs, cells, opponents);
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
  if (canUseOwnedSkill(obs, 'curse')) {
    for (const target of allCells(size)) {
      const isOwnCell = sameCoord(target, pos);
      let value = 0;
      let exactHere = 0;
      for (const opponent of opponents) {
        if (!opponent.alive) continue;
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
        // 诅咒自己格且无其他玩家时自己扣 0.5；只有在有较大把握格内有敌人时才冒险/出手。
        const enemyPresence = expectedOpponentsIn(obs, [target], opponents);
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
    const presence = expectedOpponentsIn(obs, nearby, opponents);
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
  let skillThreat = 0;
  switch (opponent.skillId) {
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
      skillThreat = obs.self.hp <= 0.5 ? 0.5 : 0;
      break;
    default:
      break;
  }
  return clamp01(1 - (1 - direct) * (1 - skillThreat));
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
  const perOpponent = opponents.map((opponent) => probabilityAt(obs, opponent.id, target));
  const selfDeathProb = sameCoord(target, pos)
    ? clamp01(1 - perOpponent.reduce((sum, p) => sum + p, 0))
    : 0;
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
    killed: opponents.map((opponent) => probabilityInCells(obs, opponent.id, cells)),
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
    opponent.hp <= 0.5 ? perOpponent[index] : 0,
  );
  const damaged = opponents.map((opponent, index) =>
    opponent.hp <= 0.5 ? 0 : perOpponent[index],
  );
  let selfDamageProb = 0;
  if (sameCoord(target, pos)) {
    const othersAt = clamp01(perOpponent.reduce((sum, p) => sum + p, 0));
    selfDamageProb = 1 - othersAt; // 自己格没有其他玩家时，施术者自己扣 0.5
  }
  return {
    killed,
    damaged,
    selfDeathProb: 0,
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
          if (obs.self.skillId === 'footStrength' && obs.phase === 'main') {
            for (const coord of twoStepDestinations(from, size)) next.add(coordKey(coord));
          }
        }
      }
      if (next.size >= boardCells) return 1 / boardCells;
      return next.has(coordKey(ourPosAfter)) ? 1 / next.size : 0;
    }
    case 'walkTwo': {
      const origin = obs.self.activePosition;
      if (!origin) return 1 / boardCells;
      const cells = twoStepDestinations(origin, size);
      return cells.some((c) => sameCoord(c, ourPosAfter)) ? 1 / cells.length : 0;
    }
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
    case 'heavyStrike':
    case 'spikes':
      // 规则要求公开使用者的确切位置
      return 1;
    default:
      return probFromSet(currentSet, ourPosAfter);
  }
}

const HARD_ACTION_COST: Partial<Record<GameAction['type'], number>> = {
  sprint: 0.5,
  goldenBlade: 0.3,
  bow: 0.75,
  heavyStrike: 0.85,
  spikes: 0.85,
  crush: 0.75,
  curse: 0.45,
  invincible: 0.75,
  domain: 0,
  flashlight: 0,
  searchArea: 0,
  inspectLine: 0,
  stun: 0,
};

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
    if (damageProb > 0) score += damageProb * 1.5;
  }

  // 2. 自己的即时风险（攻击自己所在空格自杀 / 诅咒自己格扣血）
  const selfDeathProb = clamp01(effects.selfDeathProb);
  const selfDamageProb = clamp01(effects.selfDamageProb);
  if (invincibleAfter) {
    // 无敌期间不死也不扣血
  } else {
    if (selfDeathProb > 0) score -= selfDeathProb * 15;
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
    const riskFactor = Math.min(1, exposure + 0.28);
    const patience = Math.max(0.15, 1 - Math.max(0, obs.turnNumber - 36) * 0.012);
    score -= riskFactor * threatIfLocated * 4.2 * patience;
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

  // 5. 向已知/推测对手靠近 + 轻微中心偏好
  let approach = 0;
  for (const opponent of opponents) {
    const belief = beliefOf(obs, opponent.id);
    if (!belief.candidates || belief.candidates.length === 0) continue;
    let total = 0;
    for (const candidate of belief.candidates) total += manhattan(ourPosAfter, candidate);
    approach -= 0.3 * (total / belief.candidates.length);
  }
  score += approach + 0.16 * centrality(ourPosAfter, size);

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
    } else if (self.skillId === 'returnSpear') {
      const originPresence = expectedOpponentsIn(obs, [pos], opponents);
      score += originPresence * 1.6;
    }
  }
  if (action.type === 'sprint') {
    score -= 0.1;
    if (self.consecutiveLeCount >= 1) score += 0.1;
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
      return opponents.map((opponent) => probabilityAt(obs, opponent.id, action.target));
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
        opponent.hp <= 0.5 ? probabilityAt(obs, opponent.id, action.target) : 0,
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
function immediateKillChance(
  obs: Observation,
  skillId: SkillId | null,
  from: Coord,
  target: Coord,
  inDuel: boolean,
  targetHp: number,
): number {
  const size = obs.boardSize;
  // 普通攻击覆盖自己所在格与上下左右相邻格。
  if (sameCoord(from, target) || orthNeighbors(target, size).some((cell) => sameCoord(cell, from))) {
    return 1;
  }
  if (inDuel || !skillId) return 0;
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
  return clamp01(chance);
}

/**
 * 简单浅层搜索（深度 2~3）：
 * 1. 先按当前启发式评估自己的候选行动；
 * 2. 对每个候选，采样每个存活对手的可能位置，搜索其下一回合对我们最佳的直接击杀机会；
 * 3. 同时估计我们下一回合对该对手的反击机会（先手收益）；
 * 4. 把对手反击风险按「对手定位到我们的概率」加权扣除，作为最终评分。
 */
function simpleSearchAdjustment(ctx: HardContext, action: GameAction): number {
  if (action.type === 'domain' || action.type === 'stun') return 0;
  const { obs, opponents, inDuel } = ctx;
  const ourPos = actionResultPosition(ctx, action);
  const invincibleAfter = ctx.invincibleActive || action.type === 'invincible';
  const killed = actionKilledProbabilities(ctx, action);
  const exposure = exposureAfterAction(obs, action, ourPos);
  const riskFactor = Math.min(1, exposure + 0.28);
  const ourSkill: SkillId | null =
    canUseOwnedSkill(obs, obs.self.skillId) ? obs.self.skillId : null;
  const maxSamples = 8;

  let survive = 1;
  let followUp = 0;
  for (let i = 0; i < opponents.length; i += 1) {
    const opponent = opponents[i];
    const aliveProb = 1 - clamp01(killed[i] ?? 0);
    if (aliveProb <= 0.02) continue;
    const samples = sampleBeliefCells(obs, opponent.id, maxSamples);
    if (samples.length === 0) continue;
    let opponentKill = 0;
    let ourKill = 0;
    for (const sample of samples) {
      if (!invincibleAfter) {
        opponentKill += immediateKillChance(
          obs,
          opponent.skillId,
          sample,
          ourPos,
          inDuel,
          obs.self.hp,
        );
      }
      ourKill += immediateKillChance(obs, ourSkill, ourPos, sample, inDuel, opponent.hp);
    }
    opponentKill /= samples.length;
    ourKill /= samples.length;
    survive *= 1 - aliveProb * opponentKill;
    followUp += aliveProb * ourKill;
  }

  const retaliation = 1 - survive;
  const patience = Math.max(0.15, 1 - Math.max(0, obs.turnNumber - 36) * 0.012);
  // 线性项按「对手定位到我们的概率」折算；二次项在对手几乎确定能击杀时显著加权，
  // 避免为了一点靠近收益停在对手的必杀范围内（例如已知金刀/普通攻击的相邻格）。
  const dangerPenalty =
    retaliation * riskFactor * 4.0 + retaliation * retaliation * 5.0;
  return -dangerPenalty * patience + followUp * 0.45;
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
      let anyNearby = 0;
      for (const opponent of opponents) {
        anyNearby += probabilityInCells(obs, opponent.id, cells);
      }
      anyNearby = clamp01(anyNearby);
      // 3×3 内没有其他玩家时会扣自己 0.5；有对手时进入自己先手的死斗。
      effects.selfDamageProb = 1 - anyNearby;
      return hardScoreAction(ctx, action, effects, -(1.3 + 1.8 * anyNearby));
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
      effects.infoValue = infoValue * 0.55 * hardCloseQuartersFactor(ctx);
      break;
    case 'inspectLine':
      // 问行/问列还会公开自己的一条线；额外风险由下文按公开暴露度计入
      effects.infoValue = infoValue * 0.55 * hardCloseQuartersFactor(ctx) - 0.15;
      break;
    case 'flashlight':
      effects.infoValue = infoValue * 0.5 * hardCloseQuartersFactor(ctx);
      break;
    default:
      break;
  }

  if (invincibleActive) {
    effects.selfDeathProb = 0;
    effects.selfDamageProb = 0;
  }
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
    killValue: count <= 1 ? 13 : count === 2 ? 9 : 7.5,
  };
}

type HardCandidate = {
  action: GameAction;
  infoValue?: number;
};

function hardMainCandidates(
  obs: Observation,
  opponents: PublicPlayerView[],
  ctx: HardContext,
): HardCandidate[] {
  const { pos, size, invincibleActive } = ctx;
  const self = obs.self;
  const candidates: HardCandidate[] = [];

  // 普通攻击：自己所在格与上下左右相邻格（有命中可能就纳入评估）
  for (const target of [pos, ...orthNeighbors(pos, size)]) {
    const presence = expectedOpponentsIn(obs, [target], opponents);
    if (presence > 0.02) candidates.push({ action: { type: 'normalAttack', target } });
  }

  // 了 / 足力健
  if (self.consecutiveLeCount < 2) {
    for (const destination of orthNeighbors(pos, size)) {
      candidates.push({ action: { type: 'le', to: destination } });
    }
    if (self.skillId === 'footStrength' && !self.footStrengthUsedLastTurn) {
      for (const destination of twoStepDestinations(pos, size)) {
        candidates.push({ action: { type: 'le', to: destination, footStrengthTwo: true } });
      }
    }
  }

  // 走 2 步
  for (const destination of twoStepDestinations(pos, size)) {
    candidates.push({ action: { type: 'walkTwo', to: destination } });
  }

  // 疾跑
  if (self.skillId === 'sprint' && (self.skillUsesLeft === null || self.skillUsesLeft > 0)) {
    for (const destination of allCells(size)) {
      if (manhattan(pos, destination) <= 6) {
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

  // 金刀：斜对角相邻格
  if (canUseOwnedSkill(obs, 'goldenBlade')) {
    for (const target of diagonalNeighbors(pos, size)) {
      if (expectedOpponentsIn(obs, [target], opponents) > 0.02) {
        candidates.push({ action: { type: 'goldenBlade', target } });
      }
    }
  }

  // 弓箭：任意有命中可能的格子
  if (canUseOwnedSkill(obs, 'bow')) {
    for (const target of allCells(size)) {
      if (expectedOpponentsIn(obs, [target], opponents) > 0.02) {
        candidates.push({ action: { type: 'bow', target } });
      }
    }
  }

  // 重击 / 尖刺 / 大压：纳入全部合法形状，由评估决定是否值得消耗次数
  if (canUseOwnedSkill(obs, 'heavyStrike')) {
    candidates.push({ action: { type: 'heavyStrike' } });
  }
  if (canUseOwnedSkill(obs, 'spikes')) {
    candidates.push({ action: { type: 'spikes' } });
  }
  if (canUseOwnedSkill(obs, 'crush')) {
    for (const direction of DIRECTIONS) {
      candidates.push({ action: { type: 'crush', direction } });
    }
  }

  // 诅咒：只评估自己所在格与有对手可能性的格子
  if (canUseOwnedSkill(obs, 'curse')) {
    for (const target of allCells(size)) {
      if (sameCoord(target, pos) || expectedOpponentsIn(obs, [target], opponents) > 0.02) {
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

  // 领域：只有 3×3 范围内有较大可能存在对手时才考虑，避免白白扣自己 0.5
  if (canUseOwnedSkill(obs, 'domain') && opponents.length > 0) {
    const cells: Coord[] = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        const coord = { row: pos.row + dr, col: pos.col + dc };
        if (inside(coord, size)) cells.push(coord);
      }
    }
    let anyNearby = 0;
    for (const opponent of opponents) {
      anyNearby += probabilityInCells(obs, opponent.id, cells);
    }
    if (anyNearby >= 0.5 || exactOpponentsIn(obs, cells, opponents) > 0) {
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

function chooseHardMainAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const ctx = buildHardContext(obs, opponents, false);
  if (!ctx) {
    return { type: 'le', to: { ...(obs.self.activePosition ?? { row: 1, col: 0 }) } };
  }
  const scored: ScoredAction[] = [];
  for (const candidate of hardMainCandidates(obs, opponents, ctx)) {
    const baseScore = hardEffectsForAction(ctx, candidate.action, candidate.infoValue ?? 0);
    if (Number.isFinite(baseScore)) {
      // 简单搜索：在启发式分数上叠加对手采样反击与我方下一回合机会的浅层搜索结果。
      const score = baseScore + simpleSearchAdjustment(ctx, candidate.action);
      scored.push({ action: candidate.action, score });
    }
  }
  if (scored.length === 0) {
    return chooseMainAction(obs, rng);
  }
  return pickWithNoise(scored, rng, 0.06);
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

  for (const target of [pos, ...orthNeighbors(pos, size)]) {
    const presence = expectedOpponentsIn(obs, [target], opponents);
    if (presence > 0.02 || (sameCoord(target, pos) && invincibleActive)) {
      candidates.push({ type: 'normalAttack', target });
    }
  }
  if (self.consecutiveLeCount < 2) {
    for (const destination of orthNeighbors(pos, size)) {
      candidates.push({ type: 'le', to: destination });
    }
  }
  for (const destination of twoStepDestinations(pos, size)) {
    candidates.push({ type: 'walkTwo', to: destination });
  }

  const scored: ScoredAction[] = [];
  for (const action of candidates) {
    const baseScore = hardEffectsForAction(ctx, action, 0);
    if (Number.isFinite(baseScore)) {
      const score = baseScore + simpleSearchAdjustment(ctx, action);
      scored.push({ action, score });
    }
  }
  if (scored.length === 0) return chooseDuelAction(obs, rng);
  return pickWithNoise(scored, rng, 0.05);
}

function chooseHardFinisherAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const ctx = buildHardContext(obs, opponents, false);
  if (!ctx) return { type: 'declineFinisher' };
  const { pos, size } = ctx;

  const declineScore = hardEffectsForAction(ctx, { type: 'declineFinisher' }, 0, 0);
  const scored: ScoredAction[] = [];
  for (const target of [pos, ...orthNeighbors(pos, size)]) {
    const presence = expectedOpponentsIn(obs, [target], opponents);
    if (presence <= 0.02) continue;
    const action: GameAction = { type: 'finisherAttack', target };
    const score = hardEffectsForAction(ctx, action, 0, 0.6);
    if (Number.isFinite(score)) scored.push({ action, score });
  }
  if (scored.length === 0) return { type: 'declineFinisher' };
  const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
  // 与「放弃补刀」相比收益足够高才消耗一次补刀次数
  if (best.score - declineScore < 1.2) return { type: 'declineFinisher' };
  // 用引入噪声的方式在相近候选中随机选择
  let chosen = scored[0];
  let bestNoisy = -Infinity;
  for (const candidate of scored) {
    if (candidate.score - declineScore < 1.2) continue;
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
  const basicCandidates: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
  ];
  const candidates = basicCandidates
    .filter(
      (candidate) =>
        (candidate.action.type === 'le' &&
          !(candidate.action.type === 'le' && candidate.action.footStrengthTwo)) ||
        candidate.action.type === 'walkTwo' ||
        candidate.action.type === 'normalAttack',
    )
    .map((candidate) => ({
      action: candidate.action,
      score:
        candidate.action.type === 'normalAttack'
          ? candidate.score
          : candidate.score * (candidate.action.type === 'le' ? 0.28 : 0.14),
    }));
  if (candidates.length === 0) return chooseMainAction(obs, rng);
  if (rand(rng) < 0.12) {
    return candidates[Math.floor(rand(rng) * candidates.length)].action;
  }
  return pickWithNoise(candidates, rng, 1.4);
}

function chooseEasyDuelAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const candidates: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
  ].map((candidate) => ({
    action: candidate.action,
    score:
      candidate.action.type === 'normalAttack'
        ? candidate.score
        : candidate.score * 0.45,
  }));
  if (rand(rng) < 0.12) {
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

  const targets = [pos, ...orthNeighbors(pos, obs.boardSize)];
  for (const target of targets) {
    const isOwnCell = sameCoord(target, pos);
    const presence = expectedOpponentsIn(obs, [target], opponents);
    const exact = exactOpponentsIn(obs, [target], opponents);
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
  const candidates: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
    ...candidatesForSprint(obs, opponents),
    ...candidatesForInfo(obs, opponents),
    ...candidatesForFlashlight(obs, opponents),
    ...candidatesForSkills(obs, opponents),
  ];
  return pickBest(candidates, rng);
}

/** 死斗中只能使用普通操作 1「了」、2「走 2 步」、4「普通攻击」；不能进行搜区和查行列。 */
function chooseDuelAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const candidates: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
  ];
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
  if (obs.phase === 'duel') {
    const pos = obs.self.activePosition;
    if (pos) {
      if (obs.self.consecutiveLeCount < 2) {
        for (const destination of orthNeighbors(pos, DUEL_SIZE)) {
          fallback.push({ type: 'le', to: destination });
        }
      }
      for (const destination of twoStepDestinations(pos, DUEL_SIZE)) {
        fallback.push({ type: 'walkTwo', to: destination });
      }
    }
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
    if (obs.self.consecutiveLeCount < 2) {
      for (const destination of orthNeighbors(pos, size)) {
        fallback.push({ type: 'le', to: destination });
      }
    }
    for (const destination of twoStepDestinations(pos, size)) {
      fallback.push({ type: 'walkTwo', to: destination });
    }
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
