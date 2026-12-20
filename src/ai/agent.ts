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

import type { Coord, Direction, GameAction, LineType, SkillId } from '../engine/state';
import type { Observation, PositionBelief, PublicPlayerView } from './observation';

type Rng = () => number;

const MAIN_SIZE = 6;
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
  for (const destination of allCells(MAIN_SIZE)) {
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

function candidatesForInfo(
  obs: Observation,
  opponents: PublicPlayerView[],
  inDuel: boolean,
): ScoredAction[] {
  const candidates: ScoredAction[] = [];

  const bowThreat = opponents.some((other) => other.alive && other.skillId === 'bow');

  for (const opponent of opponents) {
    if (!isTargetable(obs, opponent)) continue;
    if (uncertaintyOf(obs, opponent) <= 0.001) continue; // 已确切知道位置，不再浪费行动

    const searchGain = informationGain(obs, opponent, 'search');
    if (searchGain > 0.04) {
      // 2×2 中四分区与格子一一对应，搜区能直接确定位置，权重更高。
      const score = inDuel
        ? 1.8 + 5.2 * Math.pow(searchGain, 1.2)
        : 1.2 + 3.4 * Math.pow(searchGain, 1.25);
      addCandidate(candidates, { type: 'searchArea', targetId: opponent.id }, score);
    }

    for (const lineType of ['row', 'col'] as const) {
      const gain = informationGain(obs, opponent, lineType);
      if (gain <= 0.04) continue;
      const base = inDuel
        ? 1.0 + 2.9 * Math.pow(gain, 1.2)
        : 1.2 + 3.2 * Math.pow(gain, 1.25);
      // 规则更新后的自我暴露成本：问目标所在行会公开自己所在列，问列会公开自己所在行，搜区不暴露自己。
      // 用乘法折扣（而不是固定减分）：信息量相当时优先搜区；残血或被弓箭手狙击时风险更高；
      // 同时保证信息行动仍优先于盲目攻击与移动，让 AI 能持续缩小范围直至锁定目标。
      const exposure = Math.min(
        0.35,
        (inDuel ? 0.2 : 0.15) + (obs.self.hp <= 0.5 ? 0.05 : 0) + (bowThreat ? 0.05 : 0),
      );
      const score = base * (1 - exposure);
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
// 决策入口
// ---------------------------------------------------------------------------

/** 主棋盘初始选位：没有对手位置信息，在全部 36 格中随机选择（由 rng 决定）。 */
export function chooseStartPosition(_obs: Observation, rng: Rng = Math.random): Coord {
  const cells = allCells(MAIN_SIZE);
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
    ...candidatesForInfo(obs, opponents, false),
    ...candidatesForFlashlight(obs, opponents),
    ...candidatesForSkills(obs, opponents),
  ];
  return pickBest(candidates, rng);
}

function chooseDuelAction(obs: Observation, rng: Rng): GameAction {
  const opponents = aliveOpponents(obs);
  const candidates: ScoredAction[] = [
    ...candidatesForNormalAttack(obs, opponents),
    ...candidatesForLe(obs, opponents),
    ...candidatesForWalkTwo(obs, opponents),
    ...candidatesForInfo(obs, opponents, true),
  ];
  return pickBest(candidates, rng);
}

/**
 * AI 的主决策入口：返回一个基于 Observation 的合法行动。
 * 不要求 AI 一定在正确回合被调用；调用方应只在 currentActorId===selfId 且未结束时调用。
 */
export function chooseAction(obs: Observation, rng: Rng = Math.random): GameAction {
  if (!obs.self.alive) throw new Error('AI 玩家已死亡，不能行动。');
  if (obs.phase === 'duelPicking' || obs.phase === 'picking' || obs.phase === 'gameOver') {
    throw new Error('当前不是 AI 可执行行动的阶段。');
  }
  if (obs.phase === 'duel') return chooseDuelAction(obs, rng);
  if (obs.pendingFinisher) return chooseFinisherAction(obs, rng);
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
  if (pos) {
    if (obs.self.consecutiveLeCount < 2) {
      for (const destination of orthNeighbors(pos, MAIN_SIZE)) {
        fallback.push({ type: 'le', to: destination });
      }
    }
    for (const destination of twoStepDestinations(pos, MAIN_SIZE)) {
      fallback.push({ type: 'walkTwo', to: destination });
    }
  }
  for (const opponent of aliveOpponents(obs)) {
    if (isTargetable(obs, opponent)) {
      fallback.push({ type: 'searchArea', targetId: opponent.id });
    }
  }
  return fallback;
}
