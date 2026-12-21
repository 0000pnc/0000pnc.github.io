import { describe, expect, it } from 'vitest';
import {
  GameAction,
  SkillId,
  VICTORY_POINTS_TO_WIN,
  formatCoord,
  getCurrentPicker,
  getCurrentPlayer,
} from '../src/engine/state';
import {
  applyAction,
  createGame,
  pickStartPosition,
} from '../src/engine/turnEngine';
import { getMoveDestinations, getWalkTwoDestinations } from '../src/engine/moveRules';
import { buildObservation } from '../src/ai/observation';
import { chooseAction } from '../src/ai/agent';
import {
  FIXED_RNG,
  allPrivateText,
  allPublicText,
  attempt,
  c,
  current,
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

describe('v2.0 · 普通操作「走 2 步」禁止回到出发格', () => {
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
    expect(destinations.map(formatCoord)).toContain('4d'); // 斜向 2 步
    expect(destinations.map(formatCoord)).toContain('3e'); // 直线 2 步
    expect(getMoveDestinations(p(state, 'p1'), 'walkTwo').map(formatCoord)).not.toContain('3c');

    // 足力健的「了」走 2 格不属于普通操作「走 2 步」，仍允许折返回出发格。
    const footState = started([
      { skillId: 'footStrength', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(footState, { type: 'le', to: c('1a'), footStrengthTwo: true });
    expect(pos(footState, 'p1')).toBe('1a');
  });
});

describe('v2.0 · 普通操作「呐喊」与胜利点数', () => {
  it('呐喊公开真实坐标；连续第 2 次起每次 +1 点；其他行动打断连续计数但保留已有点数', () => {
    const state = started([
      { skillId: 'flashlight', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'shout' });
    expect(p(state, 'p1').victoryPoints).toBe(0);
    expect(p(state, 'p1').shoutStreak).toBe(1);
    expect(state.publicLog[state.publicLog.length - 1].text).toContain('公开自己的位置：3c');
    // 观察者（p2）通过公开事件得知 p1 的确切坐标。
    expect(buildObservation(state, 'p2').beliefs.p1).toEqual({
      candidates: [{ row: 3, col: 2 }],
      exact: true,
    });

    must(state, { type: 'flashlight', lineType: 'row', index: 5 }); // p2 空过
    must(state, { type: 'shout' }); // p1 连续第 2 次
    expect(p(state, 'p1').victoryPoints).toBe(1);
    expect(p(state, 'p1').shoutStreak).toBe(2);
    expect(allPublicText(state)).toContain('获得 1 个胜利点数（0 → 1/3）');

    // 打断连续：p2 空过，p1 使用其他行动，再重新呐喊时从第 1 次开始、不得分。
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'le', to: c('3b') }); // p1 用「了」打断连续呐喊
    expect(p(state, 'p1').shoutStreak).toBe(0);
    expect(p(state, 'p1').victoryPoints).toBe(1);
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'shout' });
    expect(p(state, 'p1').shoutStreak).toBe(1);
    expect(p(state, 'p1').victoryPoints).toBe(1); // 第 1 次不得分，已有点数保留
  });

  it('连续呐喊累计 3 个胜利点数时立即直接获胜（即使场上仍有多名存活者）', () => {
    const state = started([
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
      { skillId: 'flashlight', at: '6a' },
    ]);

    // p1 连续呐喊 4 次：0 → 1 → 2 → 3 点直接获胜；中间其他玩家用手电空过。
    must(state, { type: 'shout' });
    must(state, { type: 'flashlight', lineType: 'row', index: 5 }); // p2
    must(state, { type: 'flashlight', lineType: 'row', index: 0 }); // p3
    must(state, { type: 'shout' }); // p1 第 2 次 +1
    expect(p(state, 'p1').victoryPoints).toBe(1);
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'flashlight', lineType: 'row', index: 0 });
    must(state, { type: 'shout' }); // p1 第 3 次 +1
    expect(p(state, 'p1').victoryPoints).toBe(2);
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'flashlight', lineType: 'row', index: 0 });

    must(state, { type: 'shout' }); // p1 第 4 次：3 点直接获胜
    expect(p(state, 'p1').victoryPoints).toBe(VICTORY_POINTS_TO_WIN);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winReason).toBe('victoryPoints');
    expect(state.winnerIds).toEqual(['p1']);
    // 其他两名玩家仍然存活，并非“最后存活者”获胜。
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p3').alive).toBe(true);
    expect(state.publicLog[state.publicLog.length - 1].text).toContain('3 个胜利点数，直接获胜');
  });

  it('眩晕的额外行动回合中继续呐喊仍算连续；被跳过的回合不打断连续', () => {
    const state = started([
      { skillId: 'stun', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'stun' });
    must(state, { type: 'shout' }); // 额外回合 1：连续第 1 次
    expect(p(state, 'p1').victoryPoints).toBe(0);
    must(state, { type: 'shout' }); // 额外回合 2：连续第 2 次 +1
    expect(p(state, 'p1').shoutStreak).toBe(2);
    expect(p(state, 'p1').victoryPoints).toBe(1);
    // 之后轮到 p2（其眩晕跳过回合已结算完）；p2 行动后轮到 p1，连续呐喊未被重置。
    expect(current(state)).toBe('p2');
    expect(p(state, 'p2').stunSkipTurns).toBe(0);
    must(state, { type: 'le', to: c('6e') });
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').shoutStreak).toBe(2);
    must(state, { type: 'shout' });
    expect(p(state, 'p1').shoutStreak).toBe(3);
    expect(p(state, 'p1').victoryPoints).toBe(2);
  });

  it('死斗中不能呐喊；AI 在可直接凑满 3 点时会选择呐喊', () => {
    const state = started([
      { skillId: 'domain', at: '3c' },
      { skillId: 'bow', at: '3d' },
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    pickStartPosition(state, 'p1', c('1a'));
    pickStartPosition(state, 'p2', c('2b'));
    const shout = attempt(state, { type: 'shout' });
    expect(shout.ok).toBe(false);
    if (!shout.ok) expect(shout.error).toContain('呐喊');

    // 构造一个所有难度都“再喊一次就获胜”的局面：即使对手有攻击性技能也必须立即呐喊。
    const aiState = started([
      { name: 'AI', skillId: 'flashlight', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '2b' },
    ]);
    p(aiState, 'p1').victoryPoints = 2;
    p(aiState, 'p1').shoutStreak = 1;
    const obs = buildObservation(aiState, 'p1');
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      expect(chooseAction(obs, mulberry32(3), difficulty)).toEqual({ type: 'shout' });
    }
  });

  it('AI 在安全局面（无攻击性技能且距离 ≥4）会开始连续呐喊', () => {
    const state = started([
      { name: 'AI', skillId: 'flashlight', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.beliefs.p2 = { candidates: [c('6f')], exact: true };
    for (const difficulty of ['normal', 'hard'] as const) {
      expect(chooseAction(obs, mulberry32(3), difficulty)).toEqual({ type: 'shout' });
    }
  });
});

describe('v2.0 · 击杀奖励：秘密学习技能并再行动一次', () => {
  it('击杀后必须先秘密学习技能或放弃，然后立刻再行动一次；公开日志不泄露具体技能', () => {
    const state = started([
      { skillId: 'heavyStrike', at: '3c' },
      { skillId: 'flashlight', at: '3d' },
      { skillId: 'flashlight', at: '6f' },
      { skillId: 'flashlight', at: '6a' },
    ]);
    must(state, { type: 'heavyStrike' }); // 击杀 p2，剩 p1/p3/p4

    expect(p(state, 'p2').alive).toBe(false);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').extraTurns).toBe(0); // 已在击杀回合末消耗，当前就是额外行动回合
    expect(p(state, 'p1').skillUsesLeft).toBe(0);

    // 未领取奖励前不能执行其他行动。
    const before = attempt(state, { type: 'le', to: c('3b') });
    expect(before.ok).toBe(false);
    if (!before.ok) expect(before.error).toContain('击杀奖励');
    expect(current(state)).toBe('p1');

    learnReward(state, 'bow');
    expect(state.pendingKillReward).toBeNull();
    expect(p(state, 'p1').skillId).toBe('bow');
    expect(p(state, 'p1').skillUsesLeft).toBe(1);
    expect(p(state, 'p1').publicSkillId).toBeNull(); // 对手不知道具体技能
    expect(current(state)).toBe('p1'); // 仍由 p1 立刻再行动一次

    const publicText = allPublicText(state);
    expect(publicText).toContain('秘密学习了新技能（具体技能不对外公开）');
    expect(publicText).not.toContain('使用「弓箭」');
    expect(publicText).not.toContain('学习新技能「弓箭」');
    expect(allPrivateText(state, 'p1')).toContain('学习新技能「弓箭」');
    expect(allPrivateText(state, 'p1')).toContain('原技能「重击」');

    // 额外行动：用新学的弓箭击杀远处的 p3；这是新的击杀，可再次获得奖励。
    must(state, { type: 'bow', target: c('6f') });
    expect(p(state, 'p3').alive).toBe(false);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    expect(current(state)).toBe('p1');
    learnReward(state, 'bow'); // 可以重复学习主动技能并刷新次数
    must(state, { type: 'bow', target: c('6a') });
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
    must(state, { type: 'heavyStrike' }); // 同时击杀 p2、p3

    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').extraTurns).toBe(0);

    skipReward(state);
    must(state, { type: 'shout' }); // 唯一的额外行动
    expect(current(state)).toBe('p4'); // 之后直接轮到下一位存活者，没有第二次额外行动
    expect(p(state, 'p1').extraTurns).toBe(0);
  });

  it('放弃学习保留当前技能与剩余次数，但同样获得一次额外行动', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '2a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'bow', target: c('2a') });
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });

    skipReward(state);
    expect(state.pendingKillReward).toBeNull();
    expect(p(state, 'p1').skillId).toBe('bow');
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(p(state, 'p1').publicSkillId).toBe('bow');
    expect(allPublicText(state)).toContain('放弃学习击杀奖励技能');
    expect(current(state)).toBe('p1');

    must(state, { type: 'shout' });
    expect(current(state)).toBe('p3');
  });

  it('被动技能不能重复学习：已拥有/学过被动时只能学习主动或触发技能', () => {
    // 初始被动（隐秘）：击杀后不能学习任何被动。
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
    expect(passiveState.pendingKillReward).toEqual({ playerId: 'p1' });
    learnReward(passiveState, 'bow'); // 主动技能可以学习
    expect(p(passiveState, 'p1').skillId).toBe('bow');

    // 初始主动：第一次击杀可以学习一个被动；之后再击杀（即使已换回主动）也不能再学被动。
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '1b' },
      { skillId: 'flashlight', at: '6f' },
      { skillId: 'flashlight', at: '6e' },
    ]);
    must(state, { type: 'bow', target: c('1b') });
    learnReward(state, 'stealth'); // 第一次学习被动：允许
    expect(p(state, 'p1').skillId).toBe('stealth');
    expect(p(state, 'p1').passiveLearned).toBe(true);

    // 用额外行动普通攻击击杀 p3（p1 在 1a，p3 在 6f 不行，先验证学习规则即可通过状态构造）。
    p(state, 'p1').skillId = 'bow';
    p(state, 'p1').skillUsesLeft = 1;
    p(state, 'p1').position = c('6e');
    must(state, { type: 'normalAttack', target: c('6f') });
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    const passiveAgain = attempt(state, { type: 'learnSkill', skillId: 'footStrength' });
    expect(passiveAgain.ok).toBe(false);
    if (!passiveAgain.ok) expect(passiveAgain.error).toContain('被动技能不能重复学习');
    learnReward(state, 'bow');
    expect(p(state, 'p1').skillId).toBe('bow');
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

    // 双人局：构造 p1 拥有补刀并击杀 p2 前先私下修改为可击杀？直接验证独立待领取状态。
    const two = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '2a' },
    ]);
    // 双人局击杀即结束，没有奖励；直接用引擎内部规则验证：只有待领取奖励时才能学习。
    const noReward = attempt(two, { type: 'learnSkill', skillId: 'stun' });
    expect(noReward.ok).toBe(false);
    if (!noReward.ok) expect(noReward.error).toContain('没有待领取的击杀奖励');
  });

  it('对手只看到「技能未知」，秘密学习的真实技能不会进入其他玩家的 Observation', () => {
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
    expect(obsHeavy.players.find((player) => player.id === 'p1')?.skillId).toBeNull();
    expect(obsLight.players.find((player) => player.id === 'p1')?.skillId).toBeNull();
    expect(obsHeavy).toEqual(obsLight);
    expect(JSON.stringify(obsHeavy)).not.toContain('heavyStrike');

    // 自己知道自己的新技能，并能据此决策。
    expect(buildObservation(heavy, 'p1').self.skillId).toBe('heavyStrike');
    expect(buildObservation(light, 'p1').self.skillId).toBe('flashlight');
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
      if (action.type === 'learnSkill') {
        // 初始为主动技能，允许学习一次被动；无论如何选择都必须是合法技能。
        expect(SKILL_ALL).toContain(action.skillId);
      }
      const result = applyAction(state, action);
      expect(result.ok).toBe(true);
    }

    // 已经拥有被动时，AI 不会选择被动技能。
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
      if (action.type === 'learnSkill') {
        expect(PASSIVE_SKILLS).not.toContain(action.skillId);
      }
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
      while (state.phase !== 'gameOver' && steps < 600) {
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

function indexToCoord(index: number): string {
  const cells = ['1a', '1b', '2a', '2b', '3c', '3d', '4c', '4d', '5e', '5f', '6e', '6f'];
  return cells[index % cells.length];
}
