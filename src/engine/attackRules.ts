/**
 * attackRules.ts — 攻击与扣血结算：
 * - 普通攻击、金刀、弓箭、补刀、回马枪的统一「格攻击」结算；
 * - 重击、尖刺、大压的范围攻击结算；
 * - 诅咒的 0.5 扣血结算；
 * - 补刀触发资格校验。
 *
 * 统一的「格攻击」结算：
 * - 目标格内有其他存活玩家：其中未处于无敌的玩家全部死亡，无敌玩家免伤；
 * - 目标格是攻击者自己所在格且没有其他存活玩家：默认攻击者自己受到致死伤害，
 *   处于无敌时免伤；回马枪等「只打别人、不自伤」的攻击传入 selfHarm:false；
 * - 多玩家同格时逐个结算，因此范围/格攻击会让格内所有其他玩家同时死亡；
 * - 死斗中只结算同一死斗地图内的参与者，场外玩家不会受到影响。
 *
 * 公开日志只写「攻击者、目标格/攻击格、结果」，不写攻击者是从哪一格发起的，
 * 但重击/尖刺按规则必须公开使用者自己的位置。
 */

import {
  BOARD_SIZE,
  Coord,
  DIRECTIONS,
  Direction,
  GameState,
  PlayerState,
  activePosition,
  allCoords,
  boardSizeFor,
  coordsEqual,
  coordKey,
  diagonalNeighbors,
  formatCoord,
  getPlayer,
  isInsideBoard,
  isInvincible,
  orthogonalNeighbors,
  stepCoord,
} from './state';
import { getPlayerSkillUses, playerHasSkill } from './skillRules';

export type AttackOutcome = {
  target: Coord;
  targetWasOwnCell: boolean;
  /** 目标格内是否存在至少一名其他存活玩家（无论是否被无敌挡下）。 */
  hit: boolean;
  /** 被本次攻击杀死的其他玩家 id。 */
  killedIds: string[];
  /** 因无敌而免伤的其他玩家 id。 */
  blockedIds: string[];
  /** 目标格无其他玩家时，攻击者是否被自己的攻击杀死（仅 selfHarm 开启时可能）。 */
  selfKilled: boolean;
  /** 目标格无其他玩家时，攻击者是否因无敌而免伤。 */
  selfBlocked: boolean;
};

/** 格攻击的公开日志分类（供引擎使用）。 */
export function attackOutcomeLogKind(outcome: AttackOutcome): 'death' | 'combat' | 'action' {
  if (outcome.killedIds.length > 0 || outcome.selfKilled) return 'death';
  if (outcome.hit || outcome.selfBlocked) return 'combat';
  return 'action';
}

export type AreaAttackOutcome = {
  /** 本次攻击覆盖的格子（已按技能形状筛选到棋盘内）。 */
  targets: Coord[];
  killedIds: string[];
  blockedIds: string[];
};

export type CurseOutcome = {
  target: Coord;
  targetWasOwnCell: boolean;
  /** 目标格内是否存在至少一名其他存活玩家。 */
  hit: boolean;
  /** 被诅咒扣血的玩家（无论是否因此死亡）。 */
  affectedIds: string[];
  /** 因无敌而未扣血的玩家。 */
  blockedIds: string[];
  /** 因本次诅咒而死亡的玩家。 */
  diedIds: string[];
  /** 目标格只有自己时，自己是否被扣血。 */
  selfAffected: boolean;
  selfBlocked: boolean;
  selfDied: boolean;
};

export type FinisherEligibility = {
  eligible: boolean;
  reason?: string;
};

function killPlayer(player: PlayerState): void {
  player.hp = 0;
  player.alive = false;
}

function namesOf(state: GameState, ids: string[]): string {
  return ids
    .map((id) => getPlayer(state, id)?.name)
    .filter((name): name is string => !!name)
    .join('、');
}

/** 汇总「击杀 / 无敌免伤」类结果。 */
export function formatHitSummary(
  state: GameState,
  killedIds: string[],
  blockedIds: string[],
  emptyText = '未命中任何玩家。',
): string {
  const killed = namesOf(state, killedIds);
  const blocked = namesOf(state, blockedIds);
  if (killed && blocked) {
    return `命中：${killed} 死亡；${blocked} 处于无敌，未受伤。`;
  }
  if (killed) {
    return `命中：${killed} 死亡。`;
  }
  if (blocked) {
    return `命中，但 ${blocked} 处于无敌，未受伤。`;
  }
  return emptyText;
}

/**
 * 结算一次「格攻击」并直接修改 state 中的死亡状态。
 * 调用方必须先完成行动合法性校验。
 * @param options.selfHarm 默认 true；回马枪等只攻击他人的效果传 false
 */
export function resolveCellAttack(
  state: GameState,
  actor: PlayerState,
  target: Coord,
  options: { selfHarm?: boolean } = {},
): AttackOutcome {
  const actorPos = activePosition(actor);
  if (!actorPos) throw new Error('攻击者尚未选择初始位置。');

  const targetWasOwnCell = coordsEqual(actorPos, target);
  const occupants = state.players.filter(
    (player) =>
      player.alive &&
      player.id !== actor.id &&
      player.inDuel === actor.inDuel &&
      coordsEqual(activePosition(player), target),
  );

  const killedIds: string[] = [];
  const blockedIds: string[] = [];

  for (const occupant of occupants) {
    if (isInvincible(occupant)) {
      blockedIds.push(occupant.id);
    } else {
      killPlayer(occupant);
      killedIds.push(occupant.id);
    }
  }

  let selfKilled = false;
  let selfBlocked = false;

  // 只有「攻击自己所在格且格内没有其他存活玩家」才会伤到自己。
  // 格内有其他玩家时（即使对方全部处于无敌），攻击者自己也不会受伤。
  const allowSelfHarm = options.selfHarm !== false;
  if (allowSelfHarm && targetWasOwnCell && occupants.length === 0) {
    if (isInvincible(actor)) {
      selfBlocked = true;
    } else {
      killPlayer(actor);
      selfKilled = true;
    }
  }

  return {
    target,
    targetWasOwnCell,
    hit: occupants.length > 0,
    killedIds,
    blockedIds,
    selfKilled,
    selfBlocked,
  };
}

/**
 * 生成格攻击的公开结果描述（必须等 resolveCellAttack 修改完 state 后再调用）。
 * 文案只包含目标与结果，不包含攻击者出发位置。
 */
export function describeAttackOutcome(
  state: GameState,
  outcome: AttackOutcome,
  actorName: string,
): string {
  if (outcome.hit) {
    return formatHitSummary(state, outcome.killedIds, outcome.blockedIds);
  }
  if (outcome.selfKilled) {
    return `未命中其他玩家；${actorName} 死亡。`;
  }
  if (outcome.selfBlocked) {
    return `未命中其他玩家；无敌生效，${actorName} 未受伤。`;
  }
  return '未命中任何玩家。';
}

// ---------------------------------------------------------------------------
// 普通目标与合法性
// ---------------------------------------------------------------------------

/** 普通攻击 / 补刀：自己所在格 + 上下左右相邻格（受当前棋盘尺寸约束）。 */
export function getNormalAttackTargets(
  player: PlayerState,
  size: number = boardSizeFor(player),
): Coord[] {
  const pos = activePosition(player);
  if (!pos) return [];
  return [pos, ...orthogonalNeighbors(pos, size)];
}

export function validateNormalAttackTarget(
  player: PlayerState,
  target: Coord,
  size: number = boardSizeFor(player),
): string | null {
  const pos = activePosition(player);
  if (!pos) return '尚未选择初始位置，无法攻击。';
  if (!isInsideBoard(target, size)) return '目标格不在棋盘内。';
  const allowed = getNormalAttackTargets(player, size).some((coord) => coordsEqual(coord, target));
  if (!allowed) return '普通攻击只能攻击自己所在格或上下左右相邻格。';
  return null;
}

/** 金刀：斜对角相邻 1 格（不含自己所在格）。 */
export function getGoldenBladeTargets(
  player: PlayerState,
  size: number = boardSizeFor(player),
): Coord[] {
  const pos = activePosition(player);
  if (!pos) return [];
  return diagonalNeighbors(pos, size);
}

export function validateGoldenBladeTarget(
  player: PlayerState,
  target: Coord,
  size: number = boardSizeFor(player),
): string | null {
  const pos = activePosition(player);
  if (!pos) return '尚未选择初始位置，无法攻击。';
  if (!isInsideBoard(target, size)) return '目标格不在棋盘内。';
  const allowed = getGoldenBladeTargets(player, size).some((coord) => coordsEqual(coord, target));
  if (!allowed) return '「金刀」只能攻击斜对角相邻的 1 格。';
  return null;
}

/** 弓箭：棋盘上任意一格（包括自己所在格）。 */
export function getBowTargets(size: number = BOARD_SIZE): Coord[] {
  return allCoords(size);
}

export function validateBowTarget(target: Coord, size: number = BOARD_SIZE): string | null {
  if (!isInsideBoard(target, size)) return '目标格不在棋盘内。';
  return null;
}

/** 诅咒：主棋盘上任意一格。 */
export function validateCurseTarget(target: Coord, size: number = BOARD_SIZE): string | null {
  if (!isInsideBoard(target, size)) return '目标格不在棋盘内。';
  return null;
}

// ---------------------------------------------------------------------------
// 范围攻击：重击、尖刺、大压
// ---------------------------------------------------------------------------

/** 重击：周围一圈 8 格（正交 + 斜角），不含自己格。 */
export function getHeavyStrikeTargets(
  player: PlayerState,
  size: number = boardSizeFor(player),
): Coord[] {
  const pos = activePosition(player);
  if (!pos) return [];
  const targets: Coord[] = [];
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      if (dr === 0 && dc === 0) continue;
      const coord = { row: pos.row + dr, col: pos.col + dc };
      if (isInsideBoard(coord, size)) targets.push(coord);
    }
  }
  return targets;
}

/** 尖刺：上下左右距离 1 和 2 的十字 8 格，不含自己格。 */
export function getSpikeTargets(
  player: PlayerState,
  size: number = boardSizeFor(player),
): Coord[] {
  const pos = activePosition(player);
  if (!pos) return [];
  const targets: Coord[] = [];
  for (const direction of DIRECTIONS) {
    for (const distance of [1, 2]) {
      const coord = stepCoord(pos, direction, distance);
      if (isInsideBoard(coord, size)) targets.push(coord);
    }
  }
  return targets;
}

/** 大压：选定上下左右一个方向，该方向距离 1~3 的棋盘内格子，不含自己格。 */
export function getCrushTargets(
  player: PlayerState,
  direction: Direction,
  size: number = boardSizeFor(player),
): Coord[] {
  const pos = activePosition(player);
  if (!pos) return [];
  const targets: Coord[] = [];
  for (let distance = 1; distance <= 3; distance += 1) {
    const coord = stepCoord(pos, direction, distance);
    if (isInsideBoard(coord, size)) targets.push(coord);
  }
  return targets;
}

/**
 * 结算范围攻击：攻击 targets 中所有格子上的其他存活玩家（同一棋盘内）。
 * 范围攻击不会伤害攻击者自己。调用方必须先完成技能校验。
 */
export function resolveAreaAttack(
  state: GameState,
  actor: PlayerState,
  targets: Coord[],
): AreaAttackOutcome {
  const targetKeys = new Set(targets.map(coordKey));
  const occupants = state.players.filter(
    (player) =>
      player.alive &&
      player.id !== actor.id &&
      player.inDuel === actor.inDuel &&
      targetKeys.has(coordKeyOf(activePosition(player))),
  );

  const killedIds: string[] = [];
  const blockedIds: string[] = [];
  for (const occupant of occupants) {
    if (isInvincible(occupant)) {
      blockedIds.push(occupant.id);
    } else {
      killPlayer(occupant);
      killedIds.push(occupant.id);
    }
  }

  return {
    targets: targets.map((coord) => ({ ...coord })),
    killedIds,
    blockedIds,
  };
}

function coordKeyOf(coord: Coord | null): string {
  return coord ? coordKey(coord) : '';
}

export function describeAreaAttackOutcome(state: GameState, outcome: AreaAttackOutcome): string {
  return formatHitSummary(state, outcome.killedIds, outcome.blockedIds);
}

// ---------------------------------------------------------------------------
// 0.5 扣血与诅咒
// ---------------------------------------------------------------------------

/** 对单个玩家扣 0.5 血；无敌免伤；血量 ≤0 即死亡。 */
export function applyHalfDamage(target: PlayerState, amount = 0.5): { blocked: boolean; died: boolean } {
  if (isInvincible(target)) {
    return { blocked: true, died: false };
  }
  const nextHp = Math.round((target.hp - amount) * 10) / 10;
  if (nextHp <= 0) {
    target.hp = 0;
    target.alive = false;
    return { blocked: false, died: true };
  }
  target.hp = nextHp;
  return { blocked: false, died: false };
}

/**
 * 结算「诅咒」：
 * - 目标格内有其他存活玩家：所有其他玩家各扣 0.5，自己不受影响（即使同格）；
 * - 诅咒自己所在格且格内没有其他玩家：自己扣 0.5；
 * - 诅咒其他空格：无事发生；
 * - 无敌玩家不扣血。
 */
export function resolveCurse(state: GameState, actor: PlayerState, target: Coord): CurseOutcome {
  const actorPos = activePosition(actor);
  if (!actorPos) throw new Error('施放者尚未选择初始位置。');

  const targetWasOwnCell = coordsEqual(actorPos, target);
  const occupants = state.players.filter(
    (player) =>
      player.alive &&
      player.id !== actor.id &&
      player.inDuel === actor.inDuel &&
      coordsEqual(activePosition(player), target),
  );

  const affectedIds: string[] = [];
  const blockedIds: string[] = [];
  const diedIds: string[] = [];

  for (const occupant of occupants) {
    const result = applyHalfDamage(occupant, 0.5);
    if (result.blocked) {
      blockedIds.push(occupant.id);
    } else {
      affectedIds.push(occupant.id);
      if (result.died) diedIds.push(occupant.id);
    }
  }

  let selfAffected = false;
  let selfBlocked = false;
  let selfDied = false;

  if (occupants.length === 0 && targetWasOwnCell) {
    const result = applyHalfDamage(actor, 0.5);
    if (result.blocked) {
      selfBlocked = true;
    } else {
      selfAffected = true;
      if (result.died) selfDied = true;
    }
  }

  return {
    target,
    targetWasOwnCell,
    hit: occupants.length > 0,
    affectedIds,
    blockedIds,
    diedIds,
    selfAffected,
    selfBlocked,
    selfDied,
  };
}

/** 生成诅咒的公开结果描述（在 resolveCurse 修改完 state 后调用）。 */
export function describeCurseOutcome(
  state: GameState,
  outcome: CurseOutcome,
  actorName: string,
): string {
  if (outcome.hit) {
    const affected = namesOf(state, outcome.affectedIds);
    const blocked = namesOf(state, outcome.blockedIds);
    const died = namesOf(state, outcome.diedIds);
    const parts: string[] = [];

    if (affected) {
      parts.push(
        outcome.affectedIds.length > 1
          ? `${affected} 各扣 0.5 点血量`
          : `${affected} 扣除 0.5 点血量`,
      );
    }
    if (blocked) parts.push(`${blocked} 处于无敌，未扣血`);
    if (died) parts.push(`${died} 死亡`);
    return `命中：${parts.join('；')}。`;
  }

  if (outcome.selfBlocked) {
    return `未命中其他玩家；无敌生效，${actorName} 未扣血。`;
  }
  if (outcome.selfDied) {
    return `未命中其他玩家；${actorName} 扣除 0.5 点血量后死亡。`;
  }
  if (outcome.selfAffected) {
    return `未命中其他玩家；${actorName} 扣除 0.5 点血量。`;
  }
  return '未命中任何玩家。';
}

// ---------------------------------------------------------------------------
// 补刀资格
// ---------------------------------------------------------------------------

/**
 * 补刀是否可触发：拥有补刀、仍有次数、普通攻击未命中任何其他玩家、
 * 且攻击者没有因攻击自己空置所在格而死亡。
 * 死斗中被动/触发技能失效，因此死斗普通攻击不会调用此函数。
 */
export function checkFinisherEligibility(
  actor: PlayerState,
  outcome: AttackOutcome,
): FinisherEligibility {
  if (actor.inDuel) {
    return { eligible: false, reason: '死斗中技能（包括被动与触发技能）不可用。' };
  }
  if (!playerHasSkill(actor, 'finisher')) {
    return { eligible: false, reason: '未拥有「补刀」。' };
  }
  const finisherUses = getPlayerSkillUses(actor, 'finisher');
  if (finisherUses === undefined || (finisherUses !== null && finisherUses <= 0)) {
    return { eligible: false, reason: '「补刀」次数已用完。' };
  }
  if (!actor.alive) {
    return { eligible: false, reason: '自己已死亡，不能补刀。' };
  }
  if (outcome.hit) {
    return {
      eligible: false,
      reason: `普通攻击已命中 ${formatCoord(outcome.target)} 内的玩家（即使被无敌挡下），不触发补刀。`,
    };
  }
  if (outcome.selfKilled) {
    return { eligible: false, reason: '自己已死亡，不能补刀。' };
  }
  return { eligible: true };
}
