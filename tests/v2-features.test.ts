import { describe, expect, it } from 'vitest';
import {
  GameAction,
  SkillId,
  formatCoord,
  getCurrentPicker,
  getCurrentPlayer,
} from '../src/engine/state';
import {
  applyAction,
  createGame,
  pickStartPosition,
} from '../src/engine/turnEngine';
import {
  getMoveDestinations,
  getWalkTwoDestinations,
} from '../src/engine/moveRules';
import { getPlayerSkillUses, playerHasSkill } from '../src/engine/skillRules';
import { buildObservation } from '../src/ai/observation';
import { chooseAction } from '../src/ai/agent';
import { sanitizeBattleFxForPublic } from '../src/ui/board';
import type { BattleFx } from '../src/ui/types';
import {
  FIXED_RNG,
  allPrivateText,
  allPublicText,
  attempt,
  c,
  current,
  finishKillRewardTurn,
  learnReward,
  must,
  p,
  pos,
  skipReward,
  started,
} from './helpers';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PASSIVE_SKILLS: SkillId[] = ['footStrength', 'returnSpear', 'stealth'];
const SKILL_ALL: SkillId[] = [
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

describe('v2.0 · 「走 2 步」与足力健禁止回到出发格', () => {
  it('主棋盘与死斗均拒绝停在出发格；合法落点列表不包含出发格', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const back = attempt(state, { type: 'walkTwo', to: c('3c') });
    expect(back.ok).toBe(false);
    if (!back.ok) expect(back.error).toContain('不能停在出发格');
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(1);

    const destinations = getWalkTwoDestinations(c('3c'), 6);
    expect(destinations.map(formatCoord)).not.toContain('3c');
    expect(destinations.map(formatCoord)).toContain('4d');
    expect(destinations.map(formatCoord)).toContain('3e');
    expect(getMoveDestinations(p(state, 'p1'), 'walkTwo').map(formatCoord)).not.toContain('3c');

    // 死斗 2×2：走 2 步只能到对角格，不能折返回原地。
    const duel = started([
      { skillId: 'domain', at: '3c' },
      { skillId: 'bow', at: '3d' },
    ]);
    must(duel, { type: 'domain' }, FIXED_RNG);
    pickStartPosition(duel, 'p1', c('1a'));
    pickStartPosition(duel, 'p2', c('2b'));
    const duelBack = attempt(duel, { type: 'walkTwo', to: c('1a') });
    expect(duelBack.ok).toBe(false);
    if (!duelBack.ok) expect(duelBack.error).toContain('不能停在出发格');
    must(duel, { type: 'walkTwo', to: c('2b') });
    expect(p(duel, 'p1').duelPosition).toEqual(c('2b'));
  });

  it('足力健的「了」走 2 格同样不能回到出发格，但合法 2 格落点仍可用', () => {
    const state = started([
      { skillId: 'footStrength', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const back = attempt(state, { type: 'le', to: c('1a'), footStrengthTwo: true });
    expect(back.ok).toBe(false);
    if (!back.ok) expect(back.error).toContain('不能停在出发格');
    expect(pos(state, 'p1')).toBe('1a');
    expect(current(state)).toBe('p1');

    must(state, { type: 'le', to: c('2b'), footStrengthTwo: true });
    expect(pos(state, 'p1')).toBe('2b');
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    expect(current(state)).toBe('p2');
  });
});

describe('v2.0 · 普通操作「呐喊」与胜利点数', () => {
  it('必须先进行至少 2 次普通攻击；普通攻击 + 补刀合计只算 1 次', () => {
    const state = started([
      { skillId: 'finisher', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
      { skillId: 'flashlight', at: '6a' },
    ]);
    const passOthers = () => {
      must(state, { type: 'flashlight', lineType: 'row', index: 5 });
      must(state, { type: 'flashlight', lineType: 'row', index: 0 });
    };

    // 一次普通攻击未命中触发补刀；补刀只算一次普通攻击序列，不额外计数。
    must(state, { type: 'normalAttack', target: c('2a') });
    expect(p(state, 'p1').normalAttacksPerformed).toBe(1);
    must(state, { type: 'finisherAttack', target: c('1b') });
    expect(p(state, 'p1').normalAttacksPerformed).toBe(1);
    passOthers();

    const tooEarly = attempt(state, { type: 'shout' });
    expect(tooEarly.ok).toBe(false);
    if (!tooEarly.ok) expect(tooEarly.error).toContain('必须先进行至少 2 次普通攻击');
    expect(p(state, 'p1').shoutStreak).toBe(0);

    // 第二次普通攻击（以及补刀）后达到 2 次，此时可以呐喊。
    must(state, { type: 'normalAttack', target: c('2a') });
    must(state, { type: 'finisherAttack', target: c('1b') });
    expect(p(state, 'p1').normalAttacksPerformed).toBe(2);
    passOthers();

    must(state, { type: 'shout' });
    expect(p(state, 'p1').shoutStreak).toBe(1);
    expect(p(state, 'p1').victoryPoints).toBe(0);
  });

  it('呐喊公开真实坐标；连续第 2 次起每次 +1 点；其他行动打断连续计数但保留已有点数', () => {
    const state = started([
      { skillId: 'flashlight', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    p(state, 'p1').normalAttacksPerformed = 2;

    must(state, { type: 'shout' });
    expect(p(state, 'p1').victoryPoints).toBe(0);
    expect(p(state, 'p1').shoutStreak).toBe(1);
    expect(state.publicLog[state.publicLog.length - 1].text).toContain('公开自己的位置：3c');
    expect(buildObservation(state, 'p2').beliefs.p1).toEqual({
      candidates: [{ row: 3, col: 2 }],
      exact: true,
    });

    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'shout' });
    expect(p(state, 'p1').victoryPoints).toBe(1);
    expect(p(state, 'p1').shoutStreak).toBe(2);
    expect(allPublicText(state)).toContain('获得 1 个胜利点数（0 → 1/3）');

    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'le', to: c('3b') }); // p1 用「了」打断连续呐喊
    expect(p(state, 'p1').shoutStreak).toBe(0);
    expect(p(state, 'p1').victoryPoints).toBe(1);
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'shout' });
    expect(p(state, 'p1').shoutStreak).toBe(1);
    expect(p(state, 'p1').victoryPoints).toBe(1);
  });

  it('连续呐喊累计 3 个胜利点数时立即直接获胜（即使场上仍有多名存活者）', () => {
    const state = started([
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
      { skillId: 'flashlight', at: '6a' },
    ]);
    p(state, 'p1').normalAttacksPerformed = 2;

    must(state, { type: 'shout' });
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'flashlight', lineType: 'row', index: 0 });
    must(state, { type: 'shout' });
    expect(p(state, 'p1').victoryPoints).toBe(1);
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'flashlight', lineType: 'row', index: 0 });
    must(state, { type: 'shout' });
    expect(p(state, 'p1').victoryPoints).toBe(2);
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'flashlight', lineType: 'row', index: 0 });

    must(state, { type: 'shout' });
    expect(p(state, 'p1').victoryPoints).toBe(3);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winReason).toBe('victoryPoints');
    expect(state.winnerIds).toEqual(['p1']);
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p3').alive).toBe(true);
    expect(state.publicLog[state.publicLog.length - 1].text).toContain('3 个胜利点数，直接获胜');
  });

  it('拥有「眩晕」的玩家需要 4 个胜利点数才能直接获胜', () => {
    const state = started([
      { skillId: 'stun', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    p(state, 'p1').normalAttacksPerformed = 2;
    const passP2 = () => must(state, { type: 'flashlight', lineType: 'row', index: 5 });

    must(state, { type: 'shout' });
    passP2();
    must(state, { type: 'shout' }); // 1 点
    passP2();
    must(state, { type: 'shout' }); // 2 点
    passP2();
    must(state, { type: 'shout' }); // 3 点：眩晕玩家还不能获胜
    expect(p(state, 'p1').victoryPoints).toBe(3);
    expect(state.phase).toBe('normal');
    expect(state.result).toBeNull();
    expect(state.publicLog[state.publicLog.length - 1].text).toContain('连续呐喊');
    passP2();

    must(state, { type: 'shout' }); // 4 点直接获胜
    expect(p(state, 'p1').victoryPoints).toBe(4);
    expect(state.phase).toBe('gameOver');
    expect(state.winReason).toBe('victoryPoints');
    expect(state.winnerIds).toEqual(['p1']);
    expect(state.publicLog[state.publicLog.length - 1].text).toContain('4 个胜利点数，直接获胜');
  });

  it('眩晕的额外行动回合中继续呐喊仍算连续；被跳过的回合不打断连续', () => {
    const state = started([
      { skillId: 'stun', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    p(state, 'p1').normalAttacksPerformed = 2;
    must(state, { type: 'stun' });
    must(state, { type: 'shout' });
    expect(p(state, 'p1').victoryPoints).toBe(0);
    must(state, { type: 'shout' });
    expect(p(state, 'p1').shoutStreak).toBe(2);
    expect(p(state, 'p1').victoryPoints).toBe(1);
    expect(current(state)).toBe('p2');
    expect(p(state, 'p2').stunSkipTurns).toBe(0);
    must(state, { type: 'le', to: c('6e') });
    expect(current(state)).toBe('p1');
    must(state, { type: 'shout' });
    expect(p(state, 'p1').shoutStreak).toBe(3);
    expect(p(state, 'p1').victoryPoints).toBe(2);
  });

  it('死斗中不能呐喊；AI 满足前置条件且可凑满点数时必定选择呐喊；未满足前置条件时不选', () => {
    const state = started([
      { skillId: 'domain', at: '3c' },
      { skillId: 'bow', at: '3d' },
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    pickStartPosition(state, 'p1', c('1a'));
    pickStartPosition(state, 'p2', c('2b'));
    p(state, 'p1').normalAttacksPerformed = 2;
    const shout = attempt(state, { type: 'shout' });
    expect(shout.ok).toBe(false);
    if (!shout.ok) expect(shout.error).toContain('呐喊');

    const aiState = started([
      { name: 'AI', skillId: 'flashlight', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '2b' },
    ]);
    p(aiState, 'p1').victoryPoints = 2;
    p(aiState, 'p1').shoutStreak = 1;
    p(aiState, 'p1').normalAttacksPerformed = 2;
    const obs = buildObservation(aiState, 'p1');
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      expect(chooseAction(obs, mulberry32(3), difficulty)).toEqual({ type: 'shout' });
    }

    // 少一次普通攻击时，即使分数已满也不能选择呐喊。
    p(aiState, 'p1').normalAttacksPerformed = 1;
    const blockedObs = buildObservation(aiState, 'p1');
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      expect(chooseAction(blockedObs, mulberry32(3), difficulty).type).not.toBe('shout');
    }
  });

  it('AI 在安全局面（无攻击性技能且距离 ≥4）会开始连续呐喊', () => {
    const state = started([
      { name: 'AI', skillId: 'flashlight', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    p(state, 'p1').normalAttacksPerformed = 2;
    const obs = buildObservation(state, 'p1');
    obs.beliefs.p2 = { candidates: [c('6f')], exact: true };
    for (const difficulty of ['normal', 'hard'] as const) {
      expect(chooseAction(obs, mulberry32(3), difficulty)).toEqual({ type: 'shout' });
    }
  });
});

describe('v2.0 · 击杀奖励：新增/叠加技能并再行动一次', () => {
  it('金刀击杀后仍保留剩余次数；再学弓箭与金刀会新增技能并叠加次数（5+6=11）', () => {
    const state = started([
      { skillId: 'goldenBlade', at: '3c' },
      { skillId: 'flashlight', at: '4d' },
      { skillId: 'flashlight', at: '6f' },
      { skillId: 'flashlight', at: '6a' },
    ]);
    must(state, { type: 'goldenBlade', target: c('4d') }); // 金刀 6 → 5，击杀 p2
    expect(p(state, 'p2').alive).toBe(false);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    expect(current(state)).toBe('p1');
    expect(getPlayerSkillUses(p(state, 'p1'), 'goldenBlade')).toBe(5);

    // 学习弓箭：不是替换，金刀 5 次全部保留，并新增 1 次弓箭。
    learnReward(state, 'bow');
    expect(playerHasSkill(p(state, 'p1'), 'goldenBlade')).toBe(true);
    expect(playerHasSkill(p(state, 'p1'), 'bow')).toBe(true);
    expect(getPlayerSkillUses(p(state, 'p1'), 'goldenBlade')).toBe(5);
    expect(getPlayerSkillUses(p(state, 'p1'), 'bow')).toBe(1);
    expect(p(state, 'p1').publicSkills).toEqual(['goldenBlade']); // 新学的弓箭是秘密
    expect(p(state, 'p1').secretLearnCount).toBe(1);
    expect(state.pendingKillReward).toBeNull();
    expect(current(state)).toBe('p1');

    const publicText = allPublicText(state);
    expect(publicText).toContain('秘密学习了新技能（具体技能不对外公开）');
    expect(publicText).not.toContain('学习新技能「弓箭」');
    expect(allPrivateText(state, 'p1')).toContain('学习「弓箭」');
    expect(allPrivateText(state, 'p1')).toContain('原有技能全部保留');

    // 额外行动：用刚学的弓箭击杀 p3（金刀仍为 5 次）。
    must(state, { type: 'bow', target: c('6f') });
    expect(p(state, 'p3').alive).toBe(false);
    expect(getPlayerSkillUses(p(state, 'p1'), 'goldenBlade')).toBe(5);
    expect(getPlayerSkillUses(p(state, 'p1'), 'bow')).toBe(0);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });

    // 再学金刀：5 + 6 = 11 次；弓箭保留 0 次。
    learnReward(state, 'goldenBlade');
    expect(getPlayerSkillUses(p(state, 'p1'), 'goldenBlade')).toBe(11);
    expect(getPlayerSkillUses(p(state, 'p1'), 'bow')).toBe(0);
    expect(p(state, 'p1').skills.map((entry) => entry.skillId)).toEqual(['goldenBlade', 'bow']);
    expect(current(state)).toBe('p1');
  });

  it('击杀后可连续射箭：弓箭用完后学习弓箭补充 1 发并继续行动', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
      { skillId: 'flashlight', at: '6e' },
      { skillId: 'flashlight', at: '6a' },
    ]);
    must(state, { type: 'bow', target: c('6f') });
    expect(getPlayerSkillUses(p(state, 'p1'), 'bow')).toBe(0);
    learnReward(state, 'bow');
    expect(getPlayerSkillUses(p(state, 'p1'), 'bow')).toBe(1);
    must(state, { type: 'bow', target: c('6e') });
    learnReward(state, 'bow');
    must(state, { type: 'bow', target: c('6a') });
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(p(state, 'p4').alive).toBe(false);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p1']);
    expect(state.winReason).toBe('lastAlive');
    expect(state.pendingKillReward).toBeNull();
  });

  it('一次行动击杀多名玩家只发放一次奖励（不会获得两次额外行动）', () => {
    const state = started([
      { skillId: 'heavyStrike', at: '3c' },
      { skillId: 'flashlight', at: '3d' },
      { skillId: 'flashlight', at: '2b' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'heavyStrike' });
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').extraTurns).toBe(0);

    finishKillRewardTurn(state);
    expect(current(state)).toBe('p4');
    expect(p(state, 'p1').extraTurns).toBe(0);
  });

  it('放弃学习保留当前全部技能与剩余次数，但同样获得一次额外行动', () => {
    const state = started([
      { skillId: 'goldenBlade', at: '1a' },
      { skillId: 'flashlight', at: '2b' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'goldenBlade', target: c('2b') });
    expect(getPlayerSkillUses(p(state, 'p1'), 'goldenBlade')).toBe(5);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });

    skipReward(state);
    expect(state.pendingKillReward).toBeNull();
    expect(p(state, 'p1').skills).toEqual([{ skillId: 'goldenBlade', usesLeft: 5 }]);
    expect(p(state, 'p1').publicSkills).toEqual(['goldenBlade']);
    expect(allPublicText(state)).toContain('放弃学习击杀奖励技能');
    expect(current(state)).toBe('p1');

    finishKillRewardTurn(state);
    expect(current(state)).toBe('p3');
  });

  it('被动技能不能重复学习：已有/学过被动时只能学习主动或触发技能，且原有技能保留', () => {
    const passiveState = started([
      { skillId: 'stealth', at: '1a' },
      { skillId: 'flashlight', at: '1b' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(passiveState, { type: 'normalAttack', target: c('1b') });
    for (const skillId of PASSIVE_SKILLS) {
      const rejected = attempt(passiveState, { type: 'learnSkill', skillId });
      expect(rejected.ok).toBe(false);
      if (!rejected.ok) expect(rejected.error).toContain('被动技能不能重复学习');
    }
    learnReward(passiveState, 'bow');
    expect(playerHasSkill(p(passiveState, 'p1'), 'stealth')).toBe(true);
    expect(playerHasSkill(p(passiveState, 'p1'), 'bow')).toBe(true);

    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '1b' },
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'bow', target: c('1b') }); // 击杀 p2，弓箭 1 → 0
    learnReward(state, 'stealth'); // 第一次学习被动：允许（弓箭仍保留）
    expect(playerHasSkill(p(state, 'p1'), 'bow')).toBe(true);
    expect(playerHasSkill(p(state, 'p1'), 'stealth')).toBe(true);
    expect(p(state, 'p1').passiveLearned).toBe(true);

    // 额外行动普通攻击自己所在格 1a：击杀同格的 p3，再次获得奖励。
    must(state, { type: 'normalAttack', target: c('1a') });
    expect(p(state, 'p3').alive).toBe(false);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    const passiveAgain = attempt(state, { type: 'learnSkill', skillId: 'footStrength' });
    expect(passiveAgain.ok).toBe(false);
    if (!passiveAgain.ok) expect(passiveAgain.error).toContain('被动技能不能重复学习');
    learnReward(state, 'bow');
    expect(getPlayerSkillUses(p(state, 'p1'), 'bow')).toBe(1);
    expect(p(state, 'p1').skills.map((entry) => entry.skillId)).toEqual(['bow', 'stealth']);
  });

  it('三 ~ 六人局不能学习「眩晕」；没有待领取奖励时不能学习', () => {
    const three = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '1b' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(three, { type: 'bow', target: c('1b') });
    const rejected = attempt(three, { type: 'learnSkill', skillId: 'stun' });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error).toContain('仅在双人模式可用');

    const two = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '2a' },
    ]);
    const noReward = attempt(two, { type: 'learnSkill', skillId: 'stun' });
    expect(noReward.ok).toBe(false);
    if (!noReward.ok) expect(noReward.error).toContain('没有待领取的击杀奖励');
  });

  it('秘密学习的新技能不进入其他玩家的 Observation；公开技能列表保持已知部分', () => {
    const make = (hiddenSkill: SkillId) => {
      const state = started([
        { skillId: 'bow', at: '1a' },
        { skillId: 'flashlight', at: '1b' },
        { skillId: 'flashlight', at: '6f' },
      ]);
      must(state, { type: 'bow', target: c('1b') });
      learnReward(state, hiddenSkill);
      return state;
    };
    const heavy = make('heavyStrike');
    const light = make('flashlight');

    const obsHeavy = buildObservation(heavy, 'p3');
    const obsLight = buildObservation(light, 'p3');
    const p1Heavy = obsHeavy.players.find((player) => player.id === 'p1')!;
    const p1Light = obsLight.players.find((player) => player.id === 'p1')!;
    expect(p1Heavy.skillId).toBe('bow');
    expect(p1Heavy.publicSkills).toEqual(['bow']);
    expect(p1Heavy.hasUnknownSkills).toBe(true);
    expect(p1Light).toEqual(p1Heavy);
    expect(obsHeavy).toEqual(obsLight);
    expect(JSON.stringify(obsHeavy)).not.toContain('heavyStrike');

    // 自己知道完整库存与秘密学习的真实技能。
    expect(buildObservation(heavy, 'p1').self.skills).toEqual([
      { skillId: 'bow', usesLeft: 0 },
      { skillId: 'heavyStrike', usesLeft: 1 },
    ]);
    expect(buildObservation(light, 'p1').self.skills).toEqual([
      { skillId: 'bow', usesLeft: 0 },
      { skillId: 'flashlight', usesLeft: null },
    ]);
  });

  it('AI 领取击杀奖励时会避开不可重复学习的被动技能；三档都会完成奖励流程', () => {
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      const state = started([
        { name: 'AI', skillId: 'bow', at: '1a', controller: 'ai', aiDifficulty: difficulty },
        { name: '乙', skillId: 'flashlight', at: '1b' },
        { name: '丙', skillId: 'flashlight', at: '6f' },
      ]);
      must(state, { type: 'bow', target: c('1b') });
      const obs = buildObservation(state, 'p1');
      expect(obs.pendingKillReward).toBe(true);
      const action = chooseAction(obs, mulberry32(11), difficulty);
      expect(['learnSkill', 'skipLearnSkill']).toContain(action.type);
      if (action.type === 'learnSkill') expect(SKILL_ALL).toContain(action.skillId);
      const result = applyAction(state, action);
      expect(result.ok).toBe(true);
    }

    const passiveState = started([
      { name: 'AI', skillId: 'stealth', at: '1a', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'flashlight', at: '1b' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);
    must(passiveState, { type: 'normalAttack', target: c('1b') });
    const obs = buildObservation(passiveState, 'p1');
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      const action = chooseAction(obs, mulberry32(7), difficulty);
      expect(action.type).toBe('learnSkill');
      if (action.type === 'learnSkill') expect(PASSIVE_SKILLS).not.toContain(action.skillId);
    }
  });

  it('自伤死亡 / 攻击空格不会触发击杀奖励', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'normalAttack', target: c('3c') });
    expect(p(state, 'p1').alive).toBe(false);
    expect(state.pendingKillReward).toBeNull();
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winnerIds).toEqual(['p2']);
    expect(state.winReason).toBe('lastAlive');
  });

  it('AI 在击杀奖励待领取状态下先学习/放弃技能，再执行额外行动并合法结束对局', () => {
    const configs: Array<{ skills: SkillId[]; seed: number }> = [
      { skills: ['bow', 'flashlight', 'flashlight'], seed: 4 },
      { skills: ['heavyStrike', 'flashlight', 'flashlight', 'flashlight'], seed: 8 },
      { skills: ['domain', 'bow', 'stealth'], seed: 5 },
      { skills: ['goldenBlade', 'heavyStrike', 'bow', 'flashlight'], seed: 9 },
    ];
    for (const { skills, seed } of configs) {
      const rng = mulberry32(seed);
      const state = createGame(
        {
          players: skills.map((skillId, index) => ({
            name: `AI-${index + 1}`,
            skillId,
            controller: 'ai' as const,
            aiDifficulty: index % 2 === 0 ? ('hard' as const) : ('normal' as const),
          })),
        },
        rng,
      );
      let steps = 0;
      while (state.phase !== 'gameOver' && steps < 800) {
        const inDuelPick = state.phase === 'duel' && state.duel?.stage === 'picking';
        if (state.phase === 'picking' || inDuelPick) {
          const picker = getCurrentPicker(state)!;
          const result = pickStartPosition(state, picker.id, c(indexToCoord(steps + seed)));
          expect(result.ok).toBe(true);
        } else {
          const actor = getCurrentPlayer(state);
          const obs = buildObservation(state, actor.id);
          const action: GameAction = chooseAction(obs, rng);
          if (state.pendingKillReward) {
            expect(['learnSkill', 'skipLearnSkill']).toContain(action.type);
          }
          const result = applyAction(state, action, rng);
          if (!result.ok) throw new Error(`AI 行动被拒绝：${JSON.stringify(action)} → ${result.error}`);
        }
        steps += 1;
      }
      expect(state.phase).toBe('gameOver');
      expect(state.pendingKillReward).toBeNull();
    }
  });
});

describe('v2.0 · 战斗动态效果不会泄露对手隐藏信息', () => {
  const baseFx = (overrides: Partial<BattleFx>): BattleFx => ({
    actionType: 'normalAttack',
    actorId: 'p2',
    actorName: 'AI',
    skillId: null,
    inDuel: false,
    boardSize: 6,
    from: c('1a'),
    to: null,
    target: null,
    cells: [],
    killedIds: [],
    ...overrides,
  });

  it('隐藏移动/秘密学习/无敌/眩晕/领域不向对手显示起点、落点或轨迹', () => {
    expect(
      sanitizeBattleFxForPublic(
        baseFx({ actionType: 'le', from: c('2a'), to: c('2b'), cells: [c('2b')] }),
      ),
    ).toBeNull();
    expect(
      sanitizeBattleFxForPublic(
        baseFx({ actionType: 'walkTwo', from: c('1a'), to: c('2b'), cells: [c('2b')] }),
      ),
    ).toBeNull();
    expect(
      sanitizeBattleFxForPublic(
        baseFx({ actionType: 'sprint', from: c('1a'), to: c('6f'), cells: [c('6f')] }),
      ),
    ).toBeNull();
    expect(
      sanitizeBattleFxForPublic(
        baseFx({ actionType: 'learnSkill', from: c('2a'), cells: [c('2a')] }),
      ),
    ).toBeNull();
    expect(
      sanitizeBattleFxForPublic(baseFx({ actionType: 'invincible', cells: [c('2a')] })),
    ).toBeNull();
    expect(sanitizeBattleFxForPublic(baseFx({ actionType: 'stun' }))).toBeNull();
    expect(sanitizeBattleFxForPublic(baseFx({ actionType: 'domain' }))).toBeNull();
  });

  it('攻击类只保留公开目标格并去掉隐藏起点；金刀/补刀匿名化；公开信息效果可保留', () => {
    const attack = sanitizeBattleFxForPublic(
      baseFx({
        actionType: 'normalAttack',
        from: c('2a'),
        target: c('1b'),
        cells: [c('1b')],
      }),
    )!;
    expect(attack.from).toBeNull();
    expect(attack.to).toBeNull();
    expect(attack.target).toEqual(c('1b'));
    expect(attack.cells).toEqual([c('1b')]);

    const blade = sanitizeBattleFxForPublic(
      baseFx({
        actionType: 'goldenBlade',
        skillId: 'goldenBlade',
        from: c('2a'),
        target: c('1b'),
        cells: [c('1b')],
      }),
    )!;
    expect(blade.actionType).toBe('normalAttack'); // 公开日志不出现「金刀」
    expect(blade.skillId).toBeNull();
    expect(blade.from).toBeNull();
    expect(blade.cells).toEqual([c('1b')]);

    const finisher = sanitizeBattleFxForPublic(
      baseFx({
        actionType: 'finisherAttack',
        skillId: 'finisher',
        from: c('2a'),
        target: c('1b'),
        cells: [c('1b')],
      }),
    )!;
    expect(finisher.actionType).toBe('normalAttack');
    expect(finisher.from).toBeNull();

    const beam = sanitizeBattleFxForPublic(
      baseFx({
        actionType: 'flashlight',
        skillId: 'flashlight',
        from: c('2a'),
        lineType: 'row',
        lineIndex: 1,
      }),
    )!;
    expect(beam.from).toBeNull();
    expect(beam.lineType).toBe('row');
    expect(beam.lineIndex).toBe(1);

    const shout = sanitizeBattleFxForPublic(
      baseFx({
        actionType: 'shout',
        from: c('3c'),
        target: c('3c'),
        cells: [c('3c')],
      }),
    )!;
    expect(shout.from).toEqual(c('3c')); // 呐喊公开广播坐标

    const heavy = sanitizeBattleFxForPublic(
      baseFx({
        actionType: 'heavyStrike',
        skillId: 'heavyStrike',
        from: c('3c'),
        cells: [c('2b'), c('2c')],
      }),
    )!;
    expect(heavy.from).toEqual(c('3c')); // 重击按规则公开使用者位置
    expect(heavy.cells).toEqual([c('2b'), c('2c')]);
  });
});

function indexToCoord(index: number): string {
  const cells = ['1a', '1b', '2a', '2b', '3c', '3d', '4c', '4d', '5e', '5f', '6e', '6f'];
  return cells[index % cells.length];
}
