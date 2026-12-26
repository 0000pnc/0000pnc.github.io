/**
 * schrodingerAi.ts — 薛定谔模式的困难 AI（v3.0）。
 *
 * 信息集与所有玩家相同：只使用公开报告约束下的可能位置集合。
 * AI 在回答任何报告问题时总是选择自洽且对自己有利的合法答案：
 * - 被问是否在攻击格/手电线上时，只要可能位置集合允许就回答“不在”；
 * - 被查行列/搜区时选择保留最多可能位置的答案；
 * - 行动时优先直接获胜的呐喊、可确定命中的攻击、信息行动与安全移动。
 */

import {
  COL_LETTERS,
  Coord,
  Direction,
  LineType,
  Quadrant,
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
  submitSchrodingerAnswer,
} from '../engine/schrodinger';
import { getWalkTwoDestinations } from '../engine/moveRules';

export type Rng = () => number;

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

function rangeTargets(state: SchrodingerState, actionType: 'heavyStrike' | 'spikes' | 'crush', origin: Coord, cells?: Coord[]): Coord[] {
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

function worstCaseTargetScore(
  state: SchrodingerState,
  target: Coord,
  targetKeys?: Set<string>,
): number {
  let score = 0;
  for (const opponent of getSchrodingerAlivePlayers(state)) {
    if (!opponent.possible.some((cell) => coordsEqual(cell, target))) continue;
    if (targetKeys && !targetKeys.has(coordKey(target))) continue;
    // 对手若能选择不在该格，则不会命中；只有可能集合全部落在被攻击格内才确定命中。
    const remaining = opponent.possible.filter((cell) => !coordsEqual(cell, target));
    if (remaining.length === 0) score += 100;
    else if (opponent.possible.length <= 2) score += 18 / opponent.possible.length;
    else score += 2 / opponent.possible.length;
  }
  return score;
}

function bestTargetForAttack(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  actionType: 'normalAttack' | 'finisherAttack' | 'goldenBlade' | 'bow' | 'curse',
): { target: Coord; score: number } | null {
  const playable = gameplayCellsForAi(state);
  let best: { target: Coord; score: number } | null = null;
  for (const target of playable) {
    let nextOwn = actor.possible;
    if (actionType === 'normalAttack' || actionType === 'finisherAttack') {
      nextOwn = normalOrigins(actor.possible, target);
      if (nextOwn.length === 0) continue;
    } else if (actionType === 'goldenBlade') {
      nextOwn = diagonalOrigins(actor.possible, target);
      if (nextOwn.length === 0) continue;
    }
    let score = worstCaseTargetScore(state, target);
    // 若只能由自己单格命中自己且没有确定命中对手，避免自杀。
    const ownSingleton = actor.possible.length === 1 && coordsEqual(actor.possible[0], target);
    if (ownSingleton && score < 100) {
      if (actionType === 'normalAttack' || actionType === 'finisherAttack') continue;
      score -= 20;
    }
    // 攻击后自己的可能集合越小越容易被针对，略作惩罚。
    score -= Math.max(0, 4 - nextOwn.length) * 0.4;
    if (actionType === 'curse') {
      // 诅咒只有其他人在目标格时自己才安全；无人格时可能自伤。
      score -= 0.3;
    }
    if (!best || score > best.score) best = { target, score };
  }
  return best;
}

function bestCrush(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
): { cells: Coord[]; score: number } | null {
  let best: { cells: Coord[]; score: number } | null = null;
  for (const origin of actor.possible) {
    for (const dir of ['up', 'right', 'down', 'left'] as Direction[]) {
      const cells = crushPattern(state, origin, dir);
      if (cells.length === 0) continue;
      const keys = new Set(cells.map(coordKey));
      let score = 0;
      for (const opponent of getSchrodingerAlivePlayers(state)) {
        if (opponent.id === actor.id) continue;
        const inside = opponent.possible.filter((cell) => keys.has(coordKey(cell)));
        if (inside.length === 0) continue;
        if (inside.length === opponent.possible.length) score += 100;
        else score += 8 * (inside.length / opponent.possible.length);
      }
      // 尽量保留更多自身可能位置（约束更宽松）。
      score += actor.possible.length > 0 ? 0.1 : 0;
      if (!best || score > best.score) best = { cells: cells.map((c) => ({ ...c })), score };
    }
  }
  return best;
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

/** 为 AI 回答当前报告问题（任意提示类型）选择自洽且有利的答案。 */
export function chooseSchrodingerPromptAnswer(
  state: SchrodingerState,
  prompt: SchrodingerPrompt,
  rng: Rng = Math.random,
): SchrodingerAnswer {
  void rng;
  const player = getSchrodingerPlayer(state, prompt.playerId);
  const playable = gameplayCellsForAi(state);
  const playableKeys = new Set(playable.map(coordKey));

  switch (prompt.kind) {
    case 'leMode':
      return { kind: 'leMode', twoSteps: !player.footStrengthUsedLastTurn && usableSkill(player, 'footStrength') };
    case 'targetPlayer': {
      const targets = getSchrodingerOrderedPlayers(state).filter(
        (p) =>
          p.alive &&
          p.id !== player.id &&
          !schrodingerPlayerHasSkill(p, 'stealth'),
      );
      const sorted = [...targets].sort((a, b) => b.possible.length - a.possible.length);
      return { kind: 'targetPlayer', targetId: (sorted[0] ?? targets[0])?.id ?? '' };
    }
    case 'lineType': {
      const targetId = state.pending?.params.targetId;
      if (!targetId) {
        return { kind: 'lineType', lineType: playable.length > 0 ? 'row' : 'col' };
      }
      const target = getSchrodingerPlayer(state, targetId);
      const scoreFor = (lineType: LineType): number => {
        const counts = new Map<number, number>();
        for (const cell of target.possible) {
          const key = lineType === 'row' ? cell.row : cell.col;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const targetWorst = Math.max(0, ...counts.values());
        const ownCounts = new Map<number, number>();
        for (const cell of player.possible) {
          const key = lineType === 'row' ? cell.col : cell.row; // 自己公开相反方向
          ownCounts.set(key, (ownCounts.get(key) ?? 0) + 1);
        }
        const ownWorst = Math.max(0, ...ownCounts.values());
        // 优先压缩对手信息，同时尽量少暴露自己。
        return ownWorst * 0.5 - targetWorst * 4;
      };
      const rowScore = scoreFor('row');
      const colScore = scoreFor('col');
      return { kind: 'lineType', lineType: colScore > rowScore ? 'col' : 'row' };
    }
    case 'lineChoice': {
      const lines: Array<{ lineType: LineType; index: number }> = [];
      for (let i = 0; i < state.boardSize; i += 1) {
        lines.push({ lineType: 'row', index: i });
        lines.push({ lineType: 'col', index: i });
      }
      let best = lines[0];
      let bestScore = -Infinity;
      for (const line of lines) {
        const inLine = (cell: Coord): boolean =>
          line.lineType === 'row' ? cell.row === line.index + 1 : cell.col === line.index;
        let score = 0;
        for (const opponent of getSchrodingerAlivePlayers(state)) {
          if (opponent.id === player.id) continue;
          const inside = opponent.possible.filter(inLine).length;
          const outside = opponent.possible.length - inside;
          if (outside === 0 && inside > 0) score += 30; // 对手被迫公开
          else score += inside * 0.2;
        }
        const ownInside = player.possible.filter(inLine).length;
        const ownOutside = player.possible.length - ownInside;
        if (ownOutside === 0 && ownInside > 0) score -= 8; // 自己会被迫公开
        else score -= ownInside * 0.05;
        if (score > bestScore) {
          bestScore = score;
          best = line;
        }
      }
      return { kind: 'lineChoice', lineType: best.lineType, index: best.index };
    }
    case 'originCoord': {
      const candidates = player.possible;
      let best = candidates[0];
      let bestScore = -Infinity;
      for (const coord of candidates) {
        const dest = getWalkTwoDestinations(coord, state.boardSize).filter((cell) =>
          playableKeys.has(coordKey(cell)),
        );
        // 优先落点集合大、且靠近棋盘中心/对手的位置。
        const score = dest.length + (coord.row === 1 || coord.row === state.boardSize ? 0 : 0.2);
        if (score > bestScore) {
          bestScore = score;
          best = coord;
        }
      }
      return { kind: 'coord', coord: { ...best } };
    }
    case 'coord': {
      const actionType = state.pending?.actionType;
      if (actionType === 'shout') {
        // 尽量公开一个离对手可能位置最远的合法坐标。
        let best = player.possible[0];
        let bestScore = -Infinity;
        for (const coord of player.possible) {
          let score = 0;
          for (const opponent of getSchrodingerAlivePlayers(state)) {
            if (opponent.id === player.id) continue;
            score += Math.min(
              ...opponent.possible.map((cell) => manhattan(cell, coord)),
              99,
            );
          }
          if (score > bestScore) {
            bestScore = score;
            best = coord;
          }
        }
        return { kind: 'coord', coord: { ...best } };
      }
      // 重击 / 尖刺：选择能覆盖最多对手可能位置的自身坐标。
      let best = player.possible[0];
      let bestScore = -Infinity;
      for (const coord of player.possible) {
        const targets = new Set(
          rangeTargets(state, actionType === 'spikes' ? 'spikes' : 'heavyStrike', coord).map(coordKey),
        );
        let score = 0;
        for (const opponent of getSchrodingerAlivePlayers(state)) {
          if (opponent.id === player.id) continue;
          const inside = opponent.possible.filter((cell) => targets.has(coordKey(cell))).length;
          if (inside === opponent.possible.length && inside > 0) score += 100;
          else score += inside / Math.max(1, opponent.possible.length);
        }
        if (score > bestScore) {
          bestScore = score;
          best = coord;
        }
      }
      return { kind: 'coord', coord: { ...best } };
    }
    case 'targetCoord': {
      const actionType = state.pending?.actionType ?? 'normalAttack';
      const best = bestTargetForAttack(
        state,
        player,
        actionType === 'goldenBlade' ||
          actionType === 'bow' ||
          actionType === 'curse' ||
          actionType === 'finisherAttack'
          ? actionType
          : 'normalAttack',
      );
      if (best) return { kind: 'targetCoord', coord: { ...best.target } };
      // 兜底：选择第一个合法目标格
      for (const target of playable) {
        if (
          actionType === 'normalAttack' ||
          actionType === 'finisherAttack'
            ? normalOrigins(player.possible, target).length > 0
            : actionType === 'goldenBlade'
              ? diagonalOrigins(player.possible, target).length > 0
              : true
        ) {
          return { kind: 'targetCoord', coord: { ...target } };
        }
      }
      return { kind: 'targetCoord', coord: { ...playable[0] } };
    }
    case 'crushCells': {
      const best = bestCrush(state, player);
      if (best) return { kind: 'crushCells', cells: best.cells };
      // 兜底：找一个合法起点/方向
      for (const origin of player.possible) {
        for (const dir of ['up', 'right', 'down', 'left'] as Direction[]) {
          const cells = crushPattern(state, origin, dir);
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
      const coord = inside[0] ?? targets[0];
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
      return {
        kind: 'linePresence',
        inLine: true,
        coord: inside[0] ? { ...inside[0] } : undefined,
      };
    }
    case 'lineAnswer': {
      const lineType = prompt.lineType ?? 'row';
      const counts = new Map<number, number>();
      for (const cell of player.possible) {
        const key = lineType === 'row' ? cell.row : cell.col;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
      const fallback = lineType === 'row' ? 1 : 0;
      return { kind: 'lineAnswer', index: entries[0]?.[0] ?? fallback };
    }
    case 'quadrant': {
      const half = state.boardSize / 2;
      const quadrants: Quadrant[] = ['左上', '右上', '左下', '右下'];
      const counts = quadrants.map((quadrant) => {
        const count = player.possible.filter((cell) => {
          const top = cell.row <= Math.ceil(half);
          const left = cell.col < half;
          const q: Quadrant = top ? (left ? '左上' : '右上') : left ? '左下' : '右下';
          return q === quadrant;
        }).length;
        return { quadrant, count };
      });
      counts.sort((a, b) => b.count - a.count);
      return { kind: 'quadrant', quadrant: (counts[0]?.count ?? 0) > 0 ? counts[0].quadrant : '左上' };
    }
    case 'shrinkSafe': {
      const safe = safeCellsAfterNextBatch(state);
      const hasSafe = player.possible.some((cell) => safe.has(coordKey(cell)));
      return { kind: 'shrinkSafe', safe: hasSafe };
    }
  }
}

/** 如果 AI 要使用 targetPlayer 并需要选择目标，辅助生成参数答案。 */
function chooseActionTargetForInfo(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
): string | null {
  const candidates = getSchrodingerOrderedPlayers(state).filter(
    (p) => p.alive && p.id !== actor.id && !schrodingerPlayerHasSkill(p, 'stealth'),
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.possible.length - a.possible.length);
  return candidates[0].id;
}

/** 只在公开信息上评估当前局面，选择 AI 的行动类型。 */
export function chooseSchrodingerActionType(
  state: SchrodingerState,
  rng: Rng = Math.random,
): SchrodingerActionType | null {
  if (state.phase === 'gameOver' || state.pending || state.pendingTurnEnd) return null;
  const actor = getSchrodingerCurrentPlayer(state);
  if (!actor.alive || !actor.isAi) return null;

  if (state.pendingFinisher) {
    if (state.pendingFinisher.playerId !== actor.id) return null;
    return usableSkill(actor, 'finisher') ? 'finisherAttack' : 'declineFinisher';
  }

  const can = (type: SchrodingerActionType): boolean =>
    canStartSchrodingerAction(state, type) === null;

  // 1. 呐喊可直接获胜（或再喊一次即可获胜）
  if (can('shout')) {
    const nextStreak = actor.shoutStreak + 1;
    const nextPoints = actor.victoryPoints + (nextStreak >= 2 ? 1 : 0);
    if (nextPoints >= schrodingerRequiredVictoryPoints(actor)) return 'shout';
  }

  // 2. 能确定命中（对手可能集合已收敛到单格/很小的集合）时优先攻击
  const opponents = getSchrodingerAlivePlayers(state).filter((p) => p.id !== actor.id);
  const hasSmallTarget = opponents.some((p) => p.possible.length <= 2);
  const attackCandidates: Array<'bow' | 'goldenBlade' | 'curse' | 'normalAttack'> = [
    'bow',
    'goldenBlade',
    'curse',
    'normalAttack',
  ];
  if (hasSmallTarget) {
    let bestType: SchrodingerActionType | null = null;
    let bestScore = -Infinity;
    for (const type of attackCandidates) {
      if (!can(type)) continue;
      const targetBest = bestTargetForAttack(
        state,
        actor,
        type === 'normalAttack' ? 'normalAttack' : type,
      );
      if (targetBest && targetBest.score > bestScore) {
        bestScore = targetBest.score;
        bestType = type;
      }
    }
    if (bestType && bestScore >= 8) return bestType;
  }

  // 3. 血量较低且无敌可用时先开无敌
  if (can('invincible') && actor.hp <= 0.5) return 'invincible';

  // 4. 信息行动：优先搜区（次数有限），其次查行列
  if (can('searchArea') && actor.searchUsesLeft > 0 && chooseActionTargetForInfo(state, actor)) {
    return 'searchArea';
  }
  if (can('inspectLine') && chooseActionTargetForInfo(state, actor)) {
    return 'inspectLine';
  }
  if (can('flashlight')) return 'flashlight';

  // 5. 能直接命中或压制的攻击/范围技能（评分较高时使用）
  const attackChoices: Array<{ type: SchrodingerActionType; score: number }> = [];
  for (const type of attackCandidates) {
    if (!can(type)) continue;
    const targetBest = bestTargetForAttack(
      state,
      actor,
      type === 'normalAttack' ? 'normalAttack' : type,
    );
    if (targetBest) attackChoices.push({ type, score: targetBest.score });
  }
  for (const type of ['heavyStrike', 'spikes'] as SchrodingerActionType[]) {
    if (!can(type)) continue;
    let bestScore = -Infinity;
    for (const coord of actor.possible) {
      const targets = new Set(
        rangeTargets(state, type === 'heavyStrike' ? 'heavyStrike' : 'spikes', coord).map(coordKey),
      );
      let score = 0;
      for (const opponent of opponents) {
        const inside = opponent.possible.filter((cell) => targets.has(coordKey(cell))).length;
        if (inside === opponent.possible.length && inside > 0) score += 100;
        else score += inside / Math.max(1, opponent.possible.length);
      }
      if (score > bestScore) bestScore = score;
    }
    attackChoices.push({ type, score: bestScore });
  }
  if (can('crush')) {
    const best = bestCrush(state, actor);
    if (best) attackChoices.push({ type: 'crush', score: best.score });
  }
  attackChoices.sort((a, b) => b.score - a.score);
  if (attackChoices.length > 0 && attackChoices[0].score > 1.5) {
    return attackChoices[0].type;
  }

  // 6. 移动/扩展可能位置：优先疾跑/足力健/走2步/了
  if (can('sprint')) return 'sprint';
  if (can('walkTwo')) return 'walkTwo';
  if (can('le')) return 'le';
  if (can('shout')) return 'shout';
  if (attackChoices.length > 0) return attackChoices[0].type;

  // 兜底：尝试所有可用行动
  const all = SCHRODINGER_ACTION_TYPES.filter((type) => can(type));
  if (all.length === 0) return null;
  return pickRandom(all, rng);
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
};

export type { SchrodingerAnswer };
export { chooseSchrodingerPromptAnswer as chooseSchrodingerAnswer };
export { submitSchrodingerAnswer };
export { getSchrodingerPrompt };
