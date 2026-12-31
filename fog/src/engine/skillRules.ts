/**
 * skillRules.ts — 全部 15 个技能的元数据、次数与主动技能使用校验。
 *
 * 技能：手电、重击、金刀、弓箭、诅咒、足力健、疾跑、眩晕、尖刺、大压、
 *       补刀、无敌、领域、回马枪、隐秘。
 *
 * 每个玩家开局选择并公开一个技能（允许重复）。位置默认私密；
 * 金刀、足力健、疾跑位置、补刀、回马枪、隐秘等「裁判记录」内容只进入裁判侧记录。
 * 死斗中所有技能（含被动与触发技能）不可用，已生效的无敌仍可挡伤害。
 */

import {
  GameState,
  PlayerState,
  PlayerSkill,
  STUN_VICTORY_POINTS_TO_WIN,
  SkillId,
  VICTORY_POINTS_TO_WIN,
  addPrivateLog,
} from './state';

export type SkillKind = 'active' | 'passive' | 'trigger';

export type SkillDef = {
  id: SkillId;
  name: string;
  kind: SkillKind;
  /** null 表示无限制 */
  uses: number | null;
  tagline: string;
  description: string;
  /** 仅 2 人局可用（眩晕） */
  requiresTwoPlayers?: boolean;
};

export const SKILL_ORDER: SkillId[] = [
  'flashlight',
  'heavyStrike',
  'goldenBlade',
  'bow',
  'curse',
  'footStrength',
  'sprint',
  'stun',
  'spikes',
  'crush',
  'finisher',
  'invincible',
  'domain',
  'returnSpear',
  'stealth',
];

export const SKILLS: Record<SkillId, SkillDef> = {
  flashlight: {
    id: 'flashlight',
    name: '手电',
    kind: 'active',
    uses: null,
    tagline: '无限制 · 主动',
    description: '选择一行或一列，公开该行/列上所有存活玩家的真实位置，包括自己。',
  },
  heavyStrike: {
    id: 'heavyStrike',
    name: '重击',
    kind: 'active',
    uses: 1,
    tagline: '1 次 · 主动',
    description: '攻击周围一圈 8 格（不含自己所在格）；需公开自己的位置，并公开结果。',
  },
  goldenBlade: {
    id: 'goldenBlade',
    name: '金刀',
    kind: 'active',
    uses: 6,
    tagline: '6 次 · 主动',
    description: '攻击斜对角相邻的 1 格。裁判内部扣除次数；公开日志显示「使用金刀攻击目标格」与结果。',
  },
  bow: {
    id: 'bow',
    name: '弓箭',
    kind: 'active',
    uses: 1,
    tagline: '1 次 · 主动',
    description: '攻击棋盘上任意一格。攻击自己所在格时按普通攻击规则结算。',
  },
  curse: {
    id: 'curse',
    name: '诅咒',
    kind: 'active',
    uses: 4,
    tagline: '4 次 · 主动',
    description:
      '对任意一格施放诅咒：格内有其他存活玩家时，他们各扣 0.5 点血量；诅咒自己所在格且格内无其他玩家时，自己扣 0.5 点血量；无敌可挡。公开目标格与结果。',
  },
  footStrength: {
    id: 'footStrength',
    name: '足力健',
    kind: 'passive',
    uses: null,
    tagline: '无限制 · 被动',
    description:
      '使用「了」时可选择走 2 格，但不能连续两个自己的回合都触发；仍然计入连续「了」，不公开位置。死斗中无效。',
  },
  sprint: {
    id: 'sprint',
    name: '疾跑',
    kind: 'active',
    uses: 2,
    tagline: '2 次 · 主动',
    description:
      '本回合移动至多 6 格，可拐弯、可不走满、可穿过或与其他玩家重叠；不公开出发位置与落点，并清空连续「了」计数。',
  },
  stun: {
    id: 'stun',
    name: '眩晕',
    kind: 'active',
    uses: 2,
    tagline: '2 次 · 主动 · 仅双人',
    description:
      '仅双人模式可用。对方接下来的 2 个回合被跳过，你立即获得 2 个额外行动回合；然后轮到对方正常行动。',
    requiresTwoPlayers: true,
  },
  spikes: {
    id: 'spikes',
    name: '尖刺',
    kind: 'active',
    uses: 1,
    tagline: '1 次 · 主动',
    description:
      '同时攻击上下左右距离 1 和 2 的十字 8 格（不含自己所在格）；需公开自己的位置，并公开结果。',
  },
  crush: {
    id: 'crush',
    name: '大压',
    kind: 'active',
    uses: 2,
    tagline: '2 次 · 主动',
    description:
      '选择上下左右一个方向，攻击该方向距离 1~3 的格子（不含自己所在格）；公开被攻击的格子与结果。',
  },
  finisher: {
    id: 'finisher',
    name: '补刀',
    kind: 'trigger',
    uses: 4,
    tagline: '4 次 · 触发',
    description:
      '普通攻击未命中任何其他玩家时，可立即再普通攻击一次；不可连锁，不占用额外回合。死斗中无效。',
  },
  invincible: {
    id: 'invincible',
    name: '无敌',
    kind: 'active',
    uses: 1,
    tagline: '1 次 · 主动',
    description:
      '使用当回合立即免疫所有伤害，并连续免疫 5 个自己的回合（含当前回合），第 6 个自己的回合开始前失效；可挡死斗伤害与诅咒/领域扣半。',
  },
  domain: {
    id: 'domain',
    name: '领域',
    kind: 'active',
    uses: null,
    tagline: '无限制 · 主动',
    description:
      '以自己为中心的 3×3 范围内所有存活玩家被拉入 2×2 死斗，自己固定先手；若范围内只有自己，则自己扣 0.5 点血量（无敌可挡）。死斗中只能使用「了」「走 2 步」或普通攻击（搜区和查行列不可用）。',
  },
  returnSpear: {
    id: 'returnSpear',
    name: '回马枪',
    kind: 'passive',
    uses: null,
    tagline: '无限制 · 被动',
    description:
      '进行普通操作 2「走 2 步」时，同时攻击出发点格内的其他玩家；不对足力健的「了」或疾跑生效，死斗中无效。触发只记入裁判侧。',
  },
  stealth: {
    id: 'stealth',
    name: '隐秘',
    kind: 'passive',
    uses: null,
    tagline: '常驻 · 被动',
    description: '不能被「搜区」和「查行列」指定为目标；不免疫「手电」。死斗中无效。',
  },
  craftStaff: {
    id: 'craftStaff',
    name: '制杖',
    kind: 'active',
    uses: null,
    tagline: '无限制 · 主动',
    description:
      '在自己脚下或周围 8 格中的一格制 1 根属于自己的杖（该格高度 +1）。若目标格原本是空地且有其他玩家站立，他们公开坐标并立刻暗中「了」一次；没有合法落点则死亡。',
  },
  dismantleStaff: {
    id: 'dismantleStaff',
    name: '拆杖',
    kind: 'active',
    uses: null,
    tagline: '无限制 · 主动',
    description:
      '选择任意一格高度至少为 2 的格子，清除该格全部杖，并杀死站在该格上的所有玩家（包括自己）。高度不足 2 的格子不能选择。',
  },
};

/** 制杖模式固定拥有的 3 个技能（不计入经典/薛定谔模式的技能池 SKILL_ORDER）。 */
export const STAFF_SKILL_IDS: readonly SkillId[] = ['curse', 'craftStaff', 'dismantleStaff'];

export function isSkillId(value: string): value is SkillId {
  return (SKILL_ORDER as string[]).includes(value);
}

export function getSkillDef(skillId: SkillId): SkillDef {
  return SKILLS[skillId];
}

export function skillName(skillId: SkillId): string {
  return SKILLS[skillId].name;
}

export function initialSkillUses(skillId: SkillId): number | null {
  return SKILLS[skillId].uses;
}

/** 该技能是否为需要玩家主动选择的技能操作。 */
export function isActiveSkill(skillId: SkillId): boolean {
  return SKILLS[skillId].kind === 'active';
}

/** 该技能是否为被动技能（足力健、回马枪、隐秘）。击杀奖励中被动技能不能重复学习。 */
export function isPassiveSkill(skillId: SkillId): boolean {
  return SKILLS[skillId].kind === 'passive';
}

// ---------------------------------------------------------------------------
// v2.0 多技能与次数叠加（技能库存）
// ---------------------------------------------------------------------------

/** 玩家是否拥有指定技能（不论剩余次数是否为 0）。 */
export function playerHasSkill(player: PlayerState, skillId: SkillId): boolean {
  return player.skills.some((entry) => entry.skillId === skillId);
}

/** 指定技能的剩余次数；undefined 表示未拥有，null 表示无限制。 */
export function getPlayerSkillUses(player: PlayerState, skillId: SkillId): number | null | undefined {
  const entry = player.skills.find((item) => item.skillId === skillId);
  return entry ? entry.usesLeft : undefined;
}

/** 把开局/主技能的剩余次数同步到兼容字段 skillUsesLeft。 */
export function syncPrimarySkillUses(player: PlayerState): void {
  const primary = player.skills.find((entry) => entry.skillId === player.skillId);
  if (primary) player.skillUsesLeft = primary.usesLeft;
}

/**
 * 向技能库存增加技能次数（击杀奖励学习）：
 * - 尚未拥有：新增该技能，次数为初始次数（无限制技能为 null）；
 * - 已拥有且两方都有限：次数累加（例如金刀 5 + 6 = 11）；
 * - 任一方为无限制：保持无限制。
 */
export function addPlayerSkillUses(
  player: PlayerState,
  skillId: SkillId,
  addedUses: number | null,
): PlayerSkill {
  const existing = player.skills.find((entry) => entry.skillId === skillId);
  if (existing) {
    if (existing.usesLeft === null || addedUses === null) {
      existing.usesLeft = null;
    } else {
      existing.usesLeft += addedUses;
    }
    syncPrimarySkillUses(player);
    return existing;
  }
  const entry: PlayerSkill = { skillId, usesLeft: addedUses };
  player.skills.push(entry);
  syncPrimarySkillUses(player);
  return entry;
}

/** 扣除指定技能一次次数（不写日志）；返回扣除后的次数。无限制技能保持 null。 */
export function deductPlayerSkillUse(player: PlayerState, skillId: SkillId): number | null {
  const entry = player.skills.find((item) => item.skillId === skillId);
  if (!entry) return null;
  if (entry.usesLeft !== null) {
    entry.usesLeft = Math.max(0, entry.usesLeft - 1);
  }
  syncPrimarySkillUses(player);
  return entry.usesLeft;
}

/** 是否拥有任意被动技能（用于“被动技能不能重复学习”）。 */
export function hasPassiveSkill(player: PlayerState): boolean {
  return player.skills.some((entry) => isPassiveSkill(entry.skillId));
}

/**
 * 玩家直接获胜所需的胜利点数：
 * - 普通玩家 3 点；
 * - 拥有「眩晕」的玩家需要 4 点。
 */
export function requiredVictoryPointsFor(player: PlayerState): number {
  return playerHasSkill(player, 'stun') ? STUN_VICTORY_POINTS_TO_WIN : VICTORY_POINTS_TO_WIN;
}

/**
 * 校验击杀奖励中秘密学习技能的合法性（不检查是否处于待领取状态）。
 * - 只支持游戏内已有的技能；
 * - 「眩晕」仍仅双人模式可用；
 * - 主动/触发技能可重复学习以叠加次数；被动技能每名玩家整局最多拥有/学习一个。
 */
export function validateLearnedSkill(
  state: GameState,
  player: PlayerState,
  skillId: SkillId,
): string | null {
  if (!isSkillId(skillId)) return '选择了不支持的技能。';
  if (SKILLS[skillId].requiresTwoPlayers && state.players.length !== 2) {
    return `「${skillName(skillId)}」仅在双人模式可用，不能学习。`;
  }
  if (isPassiveSkill(skillId) && (player.passiveLearned || hasPassiveSkill(player))) {
    return '被动技能不能重复学习：每名玩家整局最多拥有一个被动技能。';
  }
  return null;
}

/** 剩余次数展示（界面用）。 */
export function formatUsesLeft(player: PlayerState): string {
  return formatSkillUses(player.skillUsesLeft);
}

export function formatSkillUses(usesLeft: number | null): string {
  return usesLeft === null ? '∞' : `${usesLeft} 次`;
}

/**
 * 校验玩家能否使用自己拥有的某个主动技能（不包含目标合法性）。
 * 被动/触发技能不能作为主动技能使用；死斗中所有技能不可用。
 */
export function validateActiveSkill(
  state: GameState,
  player: PlayerState,
  skillId: SkillId,
): string | null {
  if (!player.alive) return '已死亡的玩家不能行动。';
  if (state.phase === 'duel' || player.inDuel) {
    return '死斗中所有技能不可用（包括被动与触发技能），只能使用「了」「走 2 步」或普通攻击。';
  }
  if (state.phase !== 'normal') return '当前阶段不能使用技能。';
  const uses = getPlayerSkillUses(player, skillId);
  if (uses === undefined) {
    return `你没有「${skillName(skillId)}」技能，不能使用。`;
  }
  if (!isActiveSkill(skillId)) {
    return `「${skillName(skillId)}」不是主动技能，不能单独作为技能操作使用。`;
  }
  if (SKILLS[skillId].requiresTwoPlayers && state.players.length !== 2) {
    return `「${skillName(skillId)}」仅在双人模式可用。`;
  }
  if (uses !== null && uses <= 0) {
    return `「${skillName(skillId)}」的使用次数已用完。`;
  }
  return null;
}

/**
 * 扣除指定主动技能一次次数；无限制技能不扣。
 * 调用前必须通过 validateActiveSkill。
 */
export function consumeSkillUse(
  state: GameState,
  player: PlayerState,
  skillId: SkillId,
): number | null {
  const uses = getPlayerSkillUses(player, skillId);
  if (uses === undefined) return null;
  if (uses !== null) {
    const remaining = deductPlayerSkillUse(player, skillId);
    addPrivateLog(
      state,
      player.id,
      'skill',
      `裁判记录：扣除「${skillName(skillId)}」1 次，剩余 ${remaining} 次。`,
    );
    return remaining;
  }
  return null;
}
