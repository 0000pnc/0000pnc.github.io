import { describe, expect, it } from 'vitest';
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
  started,
} from './helpers';

describe('技能「无敌」', () => {
  it('使用当回合立即生效，并连续覆盖 5 个自己的回合；第 6 个自己的回合前失效', () => {
    const state = started([
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'invincible', at: '1b' },
    ]);

    flashPass(state); // p1 空过
    must(state, { type: 'invincible' }); // p2 的自己的回合 #1
    expect(p(state, 'p2').skillUsesLeft).toBe(0);
    expect(p(state, 'p2').invincibleTurns).toBe(4); // 使用当回合结束时已消耗 1 个回合
    expect(lastPublic(state)).toContain('使用「无敌」');
    expect(allPublicText(state)).not.toContain('1b'); // 不公开位置
    expect(current(state)).toBe('p1');

    // 第 1~4 次对方攻击：全部被无敌挡下；随后 p2 的自己的回合 #2~#5 空过。
    for (let round = 1; round <= 4; round += 1) {
      expect(current(state)).toBe('p1');
      expect(p(state, 'p2').alive).toBe(true);

      must(state, { type: 'normalAttack', target: c('1b') });
      expect(p(state, 'p2').alive).toBe(true);
      expect(p(state, 'p2').invincibleTurns).toBe(5 - round);
      expect(lastPublic(state)).toBe('玩家1 攻击 1b：命中，但 玩家2 处于无敌，未受伤。');
      expect(current(state)).toBe('p2');

      if (round === 1) {
        // 无敌只有 1 次，不能再次使用。
        const again = attempt(state, { type: 'invincible' });
        expect(again.ok).toBe(false);
        if (!again.ok) expect(again.error).toContain('次数已用完');
        expect(current(state)).toBe('p2');
      }

      // p2 的自己的回合 #2~#5：用查行列空过，不造成伤害。
      must(state, { type: 'inspectLine', targetId: 'p1', lineType: 'row' });
      expect(current(state)).toBe('p1');
      expect(p(state, 'p2').invincibleTurns).toBe(4 - round);
    }

    // 连续 5 个自己的回合（使用回合 + 之后 4 个回合）已结束，第 6 个开始前失效。
    expect(p(state, 'p2').invincibleTurns).toBe(0);
    expect(p(state, 'p2').alive).toBe(true);
    const blockedLogs = state.publicLog.filter((log) => log.text.includes('处于无敌，未受伤'));
    expect(blockedLogs).toHaveLength(4);

    // 第 5 次攻击不再被挡下。
    must(state, { type: 'normalAttack', target: c('1b') });
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p2').hp).toBe(0);
    expect(state.publicLog.some((log) => log.text === '玩家1 攻击 1b：命中：玩家2 死亡。')).toBe(true);
    expect(lastPublic(state)).toContain('对局结束');
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p1']);
  });

  it('只有拥有无敌的玩家才能使用；非法使用不扣次数、不切换回合', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const logCount = state.publicLog.length;
    const result = attempt(state, { type: 'invincible' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('无敌');
    expect(state.publicLog.length).toBe(logCount);
    expect(p(state, 'p1').invincibleTurns).toBe(0);
    expect(current(state)).toBe('p1');
  });
});

describe('回合清理与日志隐私', () => {
  it('普通攻击和其他非「了」操作同样清空连续「了」计数', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'le', to: c('1b') });
    flashPass(state);
    must(state, { type: 'le', to: c('1a') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);
    flashPass(state);

    must(state, { type: 'normalAttack', target: c('2a') }); // 未命中空格
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    expect(current(state)).toBe('p2');
    flashPass(state);

    must(state, { type: 'le', to: c('1b') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
  });

  it('普通「了」、走 2 步与无敌的公开日志按规则分别隐藏/公开位置', () => {
    const state = started([
      { skillId: 'invincible', at: '3c' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6b' },
    ]);

    must(state, { type: 'invincible' });
    expect(lastPublic(state)).not.toContain('3c');
    flashPass(state);
    flashPass(state);

    must(state, { type: 'le', to: c('4c') });
    const leLog = lastPublic(state);
    expect(leLog).toBe('玩家1 执行了普通操作「了」。');
    expect(leLog).not.toContain('3c');
    expect(leLog).not.toContain('4c');
    flashPass(state);
    flashPass(state);

    must(state, { type: 'walkTwo', to: c('4e') });
    const walkLog = lastPublic(state);
    // 走 2 步公开出发位置 4c，落点 4e 不进入公开日志。
    expect(walkLog).toBe('玩家1 执行了普通操作「走 2 步」，出发位置为 4c。');
    expect(walkLog).toContain('4c');
    expect(walkLog).not.toContain('4e');
  });

  it('金刀公开显示技能名；补刀/足力健/隐秘相关文案不会泄露到公开日志', () => {
    const state = started([
      { skillId: 'footStrength', at: '1a' },
      { skillId: 'goldenBlade', at: '6a' },
      { skillId: 'stealth', at: '6b' },
      { skillId: 'finisher', at: '6c' },
    ]);

    must(state, { type: 'le', to: c('2b'), footStrengthTwo: true }); // 玩家1 足力健
    expect(allPublicText(state)).not.toContain('足力健');

    must(state, { type: 'goldenBlade', target: c('5b') }); // 玩家2 金刀，未命中
    expect(allPublicText(state)).toContain('玩家2 使用「金刀」攻击 5b');

    must(state, { type: 'inspectLine', targetId: 'p4', lineType: 'row' }); // 玩家3 隐秘，正常行动
    expect(allPublicText(state)).not.toContain('隐秘');

    must(state, { type: 'normalAttack', target: c('5c') }); // 玩家4 补刀，相邻空格未命中
    expect(state.pendingFinisher).toEqual({ playerId: 'p4' });
    expect(allPublicText(state)).not.toContain('补刀');
    must(state, { type: 'finisherAttack', target: c('5c') });
    expect(allPublicText(state)).not.toContain('补刀');

    // 裁判侧记录保留完整技能名。
    expect(allPrivateText(state, 'p1')).toContain('足力健');
    expect(allPrivateText(state, 'p2')).toContain('金刀');
    expect(allPrivateText(state, 'p4')).toContain('补刀');
    // 金刀改为公开显示；足力健与补刀仍不会出现在公开日志中。
    const publicText = allPublicText(state);
    expect(publicText).not.toContain('足力健');
    expect(publicText).toContain('使用「金刀」攻击 5b');
    expect(publicText).not.toContain('补刀');
  });

  it('技能次数扣减、连续「了」计数与足力健标记按自己的回合结算', () => {
    const state = started([
      { skillId: 'footStrength', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'le', to: c('2b'), footStrengthTwo: true });
    expect(p(state, 'p1').footStrengthUsedLastTurn).toBe(true);
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    flashPass(state);
    expect(p(state, 'p1').footStrengthUsedLastTurn).toBe(true); // 他人回合不改变该标记

    must(state, { type: 'walkTwo', to: c('4b') });
    expect(p(state, 'p1').footStrengthUsedLastTurn).toBe(false);
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
  });
});
