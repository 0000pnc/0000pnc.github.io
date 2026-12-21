import { describe, expect, it } from 'vitest';
import { evaluateGameOver } from '../src/engine/turnEngine';
import {
  allPrivateText,
  allPublicText,
  attempt,
  c,
  current,
  flashPass,
  lastPublic,
  must,
  p,
  pos,
  started,
} from './helpers';

function findLog(state: ReturnType<typeof started>, fragment: string) {
  const entry = state.publicLog.find((log) => log.text.includes(fragment));
  if (!entry) throw new Error(`未找到包含「${fragment}」的公开日志`);
  return entry;
}

describe('普通攻击', () => {
  it('只能攻击自己所在格或上下左右相邻格；未命中不公开攻击者位置', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    expect(attempt(state, { type: 'normalAttack', target: c('4d') }).ok).toBe(false);
    expect(attempt(state, { type: 'normalAttack', target: c('3e') }).ok).toBe(false);
    expect(attempt(state, { type: 'normalAttack', target: { row: 0, col: 2 } }).ok).toBe(false);
    expect(current(state)).toBe('p1');
    expect(pos(state, 'p1')).toBe('3c');

    must(state, { type: 'normalAttack', target: c('2c') }); // 上方相邻空格
    expect(p(state, 'p1').alive).toBe(true);
    expect(current(state)).toBe('p2');
    const entry = lastPublic(state);
    expect(entry).toContain('攻击 2c');
    expect(entry).toContain('未命中任何玩家');
    expect(entry).not.toContain('3c');
  });

  it('攻击自己所在格且格内无其他玩家：自己死亡；双人模式下对方立即获胜', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '5e' },
    ]);

    must(state, { type: 'normalAttack', target: c('3c') });

    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p1').hp).toBe(0);
    expect(p(state, 'p2').alive).toBe(true);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winnerIds).toEqual(['p2']);

    const entry = findLog(state, '攻击 3c');
    expect(entry.kind).toBe('death');
    expect(entry.text).toBe('玩家1 攻击 3c：未命中其他玩家；玩家1 死亡。');
    expect(allPublicText(state)).not.toContain('自己所在格');
    expect(lastPublic(state)).toContain('对局结束');
    expect(attempt(state, { type: 'invincible' }).ok).toBe(false);
  });

  it('攻击自己所在格且格内有其他玩家：其他玩家全死，自己存活', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'normalAttack', target: c('3c') });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').hp).toBe(1);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(true);
    expect(state.phase).toBe('normal');
    // v2.0 击杀奖励：击杀者先秘密学习技能（或放弃）并再行动一次；完成额外行动后才轮到 p3。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    expect(state.turnNumber).toBe(2);

    const entry = findLog(state, '攻击 3c');
    expect(entry.text).toBe('玩家1 攻击 3c：命中：玩家2 死亡。');
    expect(entry.text).not.toContain('玩家1 死亡');
    expect(entry.text).not.toContain('自己所在格');

    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'shout' });
    // 跳过已死亡的 p2，轮到 p3。
    expect(current(state)).toBe('p3');
    expect(state.turnNumber).toBe(3);
  });

  it('攻击相邻格且格内有多名玩家：全部死亡，最后存活者获胜', () => {
    const state = started([
      { skillId: 'bow', at: '2a' },
      { skillId: 'flashlight', at: '2b' },
      { skillId: 'flashlight', at: '2b' },
    ]);

    must(state, { type: 'normalAttack', target: c('2b') });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winnerIds).toEqual(['p1']);

    const entry = findLog(state, '攻击 2b');
    expect(entry.text).toBe('玩家1 攻击 2b：命中：玩家2、玩家3 死亡。');
  });

  it('同格多人中有人无敌：普通玩家死亡，无敌玩家免伤', () => {
    const state = started([
      { skillId: 'flashlight', at: '2a' },
      { skillId: 'invincible', at: '2b' },
      { skillId: 'flashlight', at: '2b' },
    ]);

    flashPass(state); // p1 空过
    must(state, { type: 'invincible' }); // p2 使用无敌
    expect(p(state, 'p2').invincibleTurns).toBe(4); // 已消耗使用当回合
    flashPass(state); // p3 空过

    must(state, { type: 'normalAttack', target: c('2b') });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p3').alive).toBe(false);
    expect(state.phase).toBe('normal');
    const entry = findLog(state, '攻击 2b');
    expect(entry.text).toBe('玩家1 攻击 2b：命中：玩家3 死亡；玩家2 处于无敌，未受伤。');
    // 击杀 p3 触发奖励：p1 先秘密学习/放弃并额外行动一次，之后轮到 p2。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'shout' });
    expect(current(state)).toBe('p2');
  });

  it('自伤也会被无敌挡下：攻击自己所在空格不会死亡', () => {
    const state = started([
      { skillId: 'invincible', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'invincible' });
    flashPass(state); // p2 空过
    must(state, { type: 'normalAttack', target: c('1a') });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').hp).toBe(1);
    expect(p(state, 'p1').invincibleTurns).toBe(3);
    expect(state.phase).toBe('normal');
    expect(current(state)).toBe('p2');
    expect(lastPublic(state)).toBe('玩家1 攻击 1a：未命中其他玩家；无敌生效，玩家1 未受伤。');
  });
});

describe('技能「金刀」', () => {
  it('只能攻击斜对角相邻 1 格；未命中时公开日志不出现技能名，裁判内部扣次数', () => {
    const state = started([
      { skillId: 'goldenBlade', at: '3c' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6b' },
    ]);

    expect(attempt(state, { type: 'goldenBlade', target: c('4c') }).ok).toBe(false); // 正交相邻
    expect(attempt(state, { type: 'goldenBlade', target: c('3c') }).ok).toBe(false); // 自己所在格
    expect(attempt(state, { type: 'goldenBlade', target: c('5e') }).ok).toBe(false); // 距离 2
    expect(attempt(state, { type: 'goldenBlade', target: { row: 0, col: 0 } }).ok).toBe(false);
    expect(p(state, 'p1').skillUsesLeft).toBe(6);
    expect(current(state)).toBe('p1');

    must(state, { type: 'goldenBlade', target: c('4d') });

    expect(p(state, 'p1').skillUsesLeft).toBe(5);
    expect(pos(state, 'p1')).toBe('3c');
    expect(state.pendingFinisher).toBeNull();
    expect(current(state)).toBe('p2');

    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.text).toBe('玩家1 攻击 4d：未命中任何玩家。');
    expect(entry.kind).toBe('action');
    expect(allPublicText(state)).not.toContain('金刀');
    expect(allPrivateText(state, 'p1')).toContain('金刀');
    expect(allPrivateText(state, 'p1')).toContain('4d');
  });

  it('斜对角相邻格内多名玩家全部死亡；公开日志仍不出现「金刀」', () => {
    const state = started([
      { skillId: 'goldenBlade', at: '1a' },
      { skillId: 'flashlight', at: '2b' },
      { skillId: 'flashlight', at: '2b' },
      { skillId: 'flashlight', at: '2b' },
    ]);

    must(state, { type: 'goldenBlade', target: c('2b') });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(p(state, 'p4').alive).toBe(false);
    expect(p(state, 'p1').skillUsesLeft).toBe(5);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winnerIds).toEqual(['p1']);

    const entry = findLog(state, '攻击 2b');
    expect(entry.text).toBe('玩家1 攻击 2b：命中：玩家2、玩家3、玩家4 死亡。');
    expect(allPublicText(state)).not.toContain('金刀');
    expect(allPrivateText(state, 'p1')).toContain('使用「金刀」攻击 2b');
  });

  it('金刀共 6 次，用尽后不能再使用', () => {
    const state = started([
      { skillId: 'goldenBlade', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    for (let use = 1; use <= 6; use += 1) {
      expect(current(state)).toBe('p1');
      must(state, { type: 'goldenBlade', target: c('4d') });
      expect(p(state, 'p1').skillUsesLeft).toBe(6 - use);
      flashPass(state); // p2 空过
    }

    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    const logCount = state.publicLog.length;
    const seventh = attempt(state, { type: 'goldenBlade', target: c('4d') });
    expect(seventh.ok).toBe(false);
    if (!seventh.ok) expect(seventh.error).toContain('次数已用完');
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(state.publicLog.length).toBe(logCount);
    expect(allPublicText(state)).not.toContain('金刀');
  });

  it('只有拥有金刀的玩家才能使用该技能', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const result = attempt(state, { type: 'goldenBlade', target: c('4d') });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('金刀');
    expect(current(state)).toBe('p1');
  });
});

describe('技能「弓箭」', () => {
  it('可以攻击场上任意一格，共 1 次，用完后不能再使用', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6b' },
    ]);

    must(state, { type: 'bow', target: c('1a') }); // 远距离空格
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(current(state)).toBe('p2');
    expect(lastPublic(state)).toBe('玩家1 使用「弓箭」攻击 1a：未命中任何玩家。');

    flashPass(state); // p2
    flashPass(state); // p3
    expect(current(state)).toBe('p1');

    const logCount = state.publicLog.length;
    const second = attempt(state, { type: 'bow', target: c('1a') });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toContain('次数已用完');
    expect(state.publicLog.length).toBe(logCount);
    expect(current(state)).toBe('p1');
  });

  it('攻击自己所在格且无其他玩家：自己死亡', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'bow', target: c('3c') });

    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p1').hp).toBe(0);
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(p(state, 'p2').alive).toBe(true);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p2']);
    const entry = findLog(state, '使用「弓箭」攻击 3c');
    expect(entry.text).toBe('玩家1 使用「弓箭」攻击 3c：未命中其他玩家；玩家1 死亡。');
  });

  it('攻击自己所在格且格内有其他玩家：其他玩家死亡，自己不死', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'bow', target: c('3c') });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(true);
    expect(state.phase).toBe('normal');
    const entry = findLog(state, '使用「弓箭」攻击 3c');
    expect(entry.text).toBe('玩家1 使用「弓箭」攻击 3c：命中：玩家2 死亡。');
    // 击杀奖励后 p1 额外行动一次，然后轮到 p3。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'shout' });
    expect(current(state)).toBe('p3');
  });

  it('可以攻击远处的多名同格玩家并全部击杀', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'bow', target: c('6f') });
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p1']);
    expect(findLog(state, '使用「弓箭」攻击 6f').text).toBe(
      '玩家1 使用「弓箭」攻击 6f：命中：玩家2、玩家3 死亡。',
    );
  });
});

describe('触发技能「补刀」', () => {
  it('未命中触发补刀；补刀不连锁、不占额外回合，待结算时不能做其他行动', () => {
    const state = started([
      { skillId: 'finisher', at: '1a' },
      { skillId: 'flashlight', at: '5a' },
      { skillId: 'flashlight', at: '5f' },
    ]);

    must(state, { type: 'normalAttack', target: c('1b') }); // 相邻空格：未命中
    expect(state.pendingFinisher).toEqual({ playerId: 'p1' });
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(1);
    expect(p(state, 'p1').skillUsesLeft).toBe(4); // 仅触发，尚未消耗
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    expect(lastPublic(state)).toBe('玩家1 攻击 1b：未命中任何玩家。');
    expect(lastPublic(state)).not.toContain('补刀');

    const logCount = state.publicLog.length;
    const le = attempt(state, { type: 'le', to: c('2a') });
    expect(le.ok).toBe(false);
    if (!le.ok) expect(le.error).toContain('补刀');
    expect(current(state)).toBe('p1');
    expect(pos(state, 'p1')).toBe('1a');
    expect(state.publicLog.length).toBe(logCount);

    const invalidFollowUp = attempt(state, { type: 'finisherAttack', target: c('3c') });
    expect(invalidFollowUp.ok).toBe(false);
    expect(state.pendingFinisher).toEqual({ playerId: 'p1' });
    expect(p(state, 'p1').skillUsesLeft).toBe(4);

    // 补刀仍须攻击自己格或相邻格；再次未命中也不会连锁。
    must(state, { type: 'finisherAttack', target: c('1b') });
    expect(state.pendingFinisher).toBeNull();
    expect(p(state, 'p1').skillUsesLeft).toBe(3);
    expect(current(state)).toBe('p2'); // 只切换到下一位，没有额外回合
    expect(state.turnNumber).toBe(2);
    expect(lastPublic(state)).toBe('玩家1 再次攻击 1b：未命中任何玩家。');
    expect(allPublicText(state)).not.toContain('补刀');
    expect(allPrivateText(state, 'p1')).toContain('补刀');

    // 其他玩家正常行动后，才再次轮到 p1：补刀没有占用额外回合。
    flashPass(state); // p2
    flashPass(state); // p3
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(4);
    expect(attempt(state, { type: 'finisherAttack', target: c('1b') }).ok).toBe(false);
  });

  it('补刀命中可以击杀相邻格玩家，并正常获得击杀奖励', () => {
    const state = started([
      { skillId: 'finisher', at: '1a' },
      { skillId: 'flashlight', at: '1b' },
      { skillId: 'flashlight', at: '5f' },
    ]);

    must(state, { type: 'normalAttack', target: c('2a') }); // 未命中
    expect(state.pendingFinisher).toEqual({ playerId: 'p1' });

    must(state, { type: 'finisherAttack', target: c('1b') });

    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p3').alive).toBe(true);
    expect(state.pendingFinisher).toBeNull();
    expect(p(state, 'p1').skillUsesLeft).toBe(3);
    expect(lastPublic(state)).toBe('玩家1 再次攻击 1b：命中：玩家2 死亡。');
    expect(allPublicText(state)).not.toContain('补刀');
    // v2.0：击杀 p2 后 p1 获得秘密学习技能与额外行动奖励，完成奖励行动后才跳过死者轮到 p3。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    expect(state.turnNumber).toBe(2);
    expect(state.phase).toBe('normal');
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'shout' });
    expect(current(state)).toBe('p3');
    expect(state.turnNumber).toBe(3);
  });

  it('可以放弃补刀：不扣次数、不产生额外公开日志、正常切换回合', () => {
    const state = started([
      { skillId: 'finisher', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'normalAttack', target: c('2a') });
    expect(state.pendingFinisher).toEqual({ playerId: 'p1' });
    const logCount = state.publicLog.length;

    must(state, { type: 'declineFinisher' });

    expect(state.pendingFinisher).toBeNull();
    expect(p(state, 'p1').skillUsesLeft).toBe(4);
    expect(state.publicLog.length).toBe(logCount);
    expect(allPrivateText(state, 'p1')).toContain('放弃发动「补刀」');
    expect(current(state)).toBe('p2');
    expect(state.turnNumber).toBe(2);
  });

  it('攻击自己所在空格而死亡时不能补刀', () => {
    const state = started([
      { skillId: 'finisher', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'normalAttack', target: c('1a') });

    expect(p(state, 'p1').alive).toBe(false);
    expect(state.pendingFinisher).toBeNull();
    expect(p(state, 'p1').skillUsesLeft).toBe(4);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p2']);
    expect(allPublicText(state)).not.toContain('补刀');
  });

  it('补刀共 4 次；用尽后普通攻击未命中会直接结束回合', () => {
    const state = started([
      { skillId: 'finisher', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    for (let use = 1; use <= 4; use += 1) {
      expect(current(state)).toBe('p1');
      must(state, { type: 'normalAttack', target: c('2a') });
      expect(state.pendingFinisher).toEqual({ playerId: 'p1' });
      expect(p(state, 'p1').skillUsesLeft).toBe(5 - use);
      must(state, { type: 'finisherAttack', target: c('2a') });
      expect(p(state, 'p1').skillUsesLeft).toBe(4 - use);
      expect(current(state)).toBe('p2');
      flashPass(state); // p2 空过，回到 p1
    }

    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').skillUsesLeft).toBe(0);

    must(state, { type: 'normalAttack', target: c('2a') });
    expect(state.pendingFinisher).toBeNull();
    expect(current(state)).toBe('p2');
    expect(allPublicText(state)).not.toContain('补刀');
  });

  it('普通攻击命中但被无敌挡下：视为命中，不触发补刀', () => {
    const state = started([
      { skillId: 'finisher', at: '1a' },
      { skillId: 'invincible', at: '1b' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'normalAttack', target: c('2a') }); // 未命中，触发补刀
    must(state, { type: 'declineFinisher' }); // 放弃，轮到 p2
    must(state, { type: 'invincible' }); // p2 无敌
    flashPass(state); // p3 空过
    expect(current(state)).toBe('p1');

    must(state, { type: 'normalAttack', target: c('1b') }); // 命中 p2，但被无敌挡下
    expect(state.pendingFinisher).toBeNull();
    expect(p(state, 'p1').skillUsesLeft).toBe(4);
    expect(current(state)).toBe('p2');
    expect(lastPublic(state)).toBe('玩家1 攻击 1b：命中，但 玩家2 处于无敌，未受伤。');
  });
});

describe('平局与胜负', () => {
  it('一次结算导致无存活者时判平局', () => {
    const state = started([
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    for (const player of state.players) {
      player.alive = false;
      player.hp = 0;
    }
    expect(evaluateGameOver(state)).toBe(true);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('draw');
    expect(state.winnerIds).toEqual([]);
    expect(lastPublic(state)).toContain('平局');
  });
});
