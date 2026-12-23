import { expect } from 'vitest';
import {
  AiDifficulty,
  Coord,
  GameAction,
  GameState,
  PlayerState,
  SkillId,
  activePosition,
  allCoords,
  formatCoord,
  getCurrentPlayer,
  orthogonalNeighbors,
  parseCoord,
  requirePlayer,
} from '../src/engine/state';
import { getWalkTwoDestinations } from '../src/engine/moveRules';
import {
  EngineResult,
  Rng,
  applyAction,
  createGame,
  pickStartPosition,
} from '../src/engine/turnEngine';

/** 常数 rng=0.999999999 时 Fisher-Yates 不交换任何元素，顺序恒为 p1..pN。 */
export const FIXED_RNG = () => 0.999999999;

export type PlayerSpec = {
  skillId: SkillId;
  at: string;
  name?: string;
  controller?: 'human' | 'ai';
  aiDifficulty?: AiDifficulty;
};

/** 创建并完成选位的对局；固定行动顺序为 p1 → p2 → …，当前行动者为 p1。 */
export function started(
  specs: PlayerSpec[],
  boardSize?: number,
  debugMode = false,
  confirmEndTurn = false,
): GameState {
  const state = createGame(
    {
      ...(boardSize !== undefined ? { boardSize } : {}),
      ...(debugMode ? { debugMode: true } : {}),
      ...(confirmEndTurn ? { confirmEndTurn: true } : {}),
      players: specs.map((spec, index) => ({
        name: spec.name ?? `玩家${index + 1}`,
        skillId: spec.skillId,
        controller: spec.controller,
        aiDifficulty: spec.aiDifficulty,
      })),
    },
    FIXED_RNG,
  );
  expect(state.turnOrder).toEqual(specs.map((_, index) => `p${index + 1}`));

  for (const id of state.turnOrder) {
    const index = Number(id.slice(1)) - 1;
    const coord = parseCoord(specs[index].at);
    if (!coord) throw new Error(`测试坐标无效：${specs[index].at}`);
    const result = pickStartPosition(state, id, coord);
    if (!result.ok) throw new Error(`选位失败：${result.error}`);
  }
  return state;
}

/** 断言行动合法并返回原 state。 */
export function must(state: GameState, action: GameAction, rng?: Rng): GameState {
  const result = applyAction(state, action, rng);
  if (!result.ok) throw new Error(`预期行动合法，但被拒绝：${result.error}`);
  return result.state;
}

/** 跳过击杀奖励学习（保留当前技能并等待额外行动）。 */
export function skipReward(state: GameState): GameState {
  return must(state, { type: 'skipLearnSkill' });
}

/** 领取击杀奖励并秘密学习指定技能。 */
export function learnReward(state: GameState, skillId: SkillId): GameState {
  return must(state, { type: 'learnSkill', skillId });
}

/**
 * 结束击杀奖励带来的额外行动：先放弃学习，再用一个合法且通常无副作用的移动
 * （优先「了」，连续「了」已满时改用「走 2 步」空过）。用于只关心击杀奖励后回合归属的测试。
 */
export function finishKillRewardTurn(state: GameState): GameState {
  if (state.pendingKillReward) skipReward(state);
  const actor = getCurrentPlayer(state);
  if (!actor.alive) return state;
  const from = activePosition(actor);
  if (!from) return state;
  const size = actor.inDuel ? 2 : state.boardSize;
  const actions: GameAction[] = [];
  if (actor.consecutiveLeCount < 2) {
    for (const to of orthogonalNeighbors(from, size)) actions.push({ type: 'le', to });
  }
  for (const to of getWalkTwoDestinations(from, size)) actions.push({ type: 'walkTwo', to });
  // 兜底：其他玩家已死或无法移动时，用任意合法普通攻击空过（极少见）。
  for (const to of allCoords(size)) actions.push({ type: 'normalAttack', target: to });
  for (const action of actions) {
    if (applyAction(state, action).ok) return state;
  }
  return state;
}

export function attempt(state: GameState, action: GameAction, rng?: Rng): EngineResult {
  return applyAction(state, action, rng);
}

export function c(text: string): Coord {
  const coord = parseCoord(text);
  if (!coord) throw new Error(`测试坐标无效：${text}`);
  return coord;
}

export function p(state: GameState, id: string): PlayerState {
  return requirePlayer(state, id);
}

export function pos(state: GameState, id: string): string {
  const player = p(state, id);
  if (!player.position) throw new Error(`${id} 尚未选位`);
  return formatCoord(player.position);
}

/** 当前实际行动者：正常阶段为主行动顺序当前玩家；死斗进行中为死斗当前玩家。 */
export function current(state: GameState): string {
  return getCurrentPlayer(state).id;
}

export function lastPublic(state: GameState): string {
  return state.publicLog[state.publicLog.length - 1]?.text ?? '';
}

export function allPublicText(state: GameState): string {
  return state.publicLog.map((entry) => entry.text).join('\n');
}

export function allPrivateText(state: GameState, id: string): string {
  return (state.privateLogs[id] ?? []).map((entry) => entry.text).join('\n');
}

/**
 * 用「手电」照射第 6 行来空过当前回合。
 * 仅用于当前玩家技能为手电的测试角色。
 */
export function flashPass(state: GameState): GameState {
  return must(state, { type: 'flashlight', lineType: 'row', index: 5 });
}
