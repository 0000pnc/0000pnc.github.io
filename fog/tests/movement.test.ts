import { describe, expect, it } from 'vitest';
import { attempt, c, current, flashPass, lastPublic, must, p, pos, started } from './helpers';

describe('普通操作 1「了」', () => {
  it('只能走到上下左右相邻的 1 格，且不公开位置', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const logCountBefore = state.publicLog.length;

    const diagonal = attempt(state, { type: 'le', to: c('4d') });
    expect(diagonal.ok).toBe(false);
    const stay = attempt(state, { type: 'le', to: c('3c') });
    expect(stay.ok).toBe(false);
    const twoSteps = attempt(state, { type: 'le', to: c('3e') });
    expect(twoSteps.ok).toBe(false);
    const outside = attempt(state, { type: 'le', to: { row: 0, col: 2 } });
    expect(outside.ok).toBe(false);

    // 非法行动不产生日志、不改变计数、不切换回合。
    expect(state.publicLog.length).toBe(logCountBefore);
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    expect(p(state, 'p1').position).toEqual(c('3c'));
    expect(current(state)).toBe('p1');

    must(state, { type: 'le', to: c('3b') });
    expect(pos(state, 'p1')).toBe('3b');
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    expect(current(state)).toBe('p2');

    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.kind).toBe('action');
    expect(entry.text).toContain('「了」');
    // 公开日志只记录行动，不出现出发位置或落点。
    expect(entry.text).not.toContain('3c');
    expect(entry.text).not.toContain('3b');
  });

  it('不能连续三个自己的回合使用「了」；期间使用走 2 步会清空计数', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6b' },
    ]);

    must(state, { type: 'le', to: c('1b') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    const firstLeLog = lastPublic(state);
    expect(firstLeLog).not.toContain('1b');

    flashPass(state); // p2
    flashPass(state); // p3
    expect(current(state)).toBe('p1');

    must(state, { type: 'le', to: c('1c') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);

    flashPass(state); // p2
    flashPass(state); // p3
    expect(current(state)).toBe('p1');

    const logCountBefore = state.publicLog.length;
    const thirdLe = attempt(state, { type: 'le', to: c('2c') });
    expect(thirdLe.ok).toBe(false);
    if (!thirdLe.ok) expect(thirdLe.error).toContain('不能连续三个');
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);
    expect(pos(state, 'p1')).toBe('1c');
    expect(current(state)).toBe('p1');
    expect(state.publicLog.length).toBe(logCountBefore);

    // 普通操作 2 不是「了」：清空计数，并公开出发位置（不公开落点）。
    must(state, { type: 'walkTwo', to: c('1e') });
    expect(pos(state, 'p1')).toBe('1e');
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    const walkLog = lastPublic(state);
    expect(walkLog).toContain('走 2 步');
    expect(walkLog).toBe('玩家1 执行了普通操作「走 2 步」，出发位置为 1c。');
    expect(walkLog).toContain('1c');
    expect(walkLog).not.toContain('1e');

    flashPass(state); // p2
    flashPass(state); // p3
    expect(current(state)).toBe('p1');

    // 计数清零后可以重新使用「了」。
    must(state, { type: 'le', to: c('2e') });
    expect(pos(state, 'p1')).toBe('2e');
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
  });

  it('连续「了」按自己的回合统计，不因其他玩家的回合而重置', () => {
    const state = started([
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6a' },
    ]);
    must(state, { type: 'le', to: c('3d') });
    flashPass(state);
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    must(state, { type: 'le', to: c('3e') });
    flashPass(state);
    const third = attempt(state, { type: 'le', to: c('3f') });
    expect(third.ok).toBe(false);
  });
});

describe('普通操作 2「走 2 步」', () => {
  it('必须恰好走 2 步；不能只走 1 步或走 3 步', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    expect(attempt(state, { type: 'walkTwo', to: c('1b') }).ok).toBe(false);
    expect(attempt(state, { type: 'walkTwo', to: c('2a') }).ok).toBe(false);
    expect(attempt(state, { type: 'walkTwo', to: c('1a') }).ok).toBe(false); // 不能回到出发格
    expect(attempt(state, { type: 'walkTwo', to: c('2c') }).ok).toBe(false);
    expect(attempt(state, { type: 'walkTwo', to: c('3b') }).ok).toBe(false);
    expect(attempt(state, { type: 'walkTwo', to: c('1d') }).ok).toBe(false);
    expect(attempt(state, { type: 'walkTwo', to: { row: 7, col: 0 } }).ok).toBe(false);
    expect(current(state)).toBe('p1');
    expect(pos(state, 'p1')).toBe('1a');
  });

  it('可以拐弯、穿过其他玩家并与其重叠；执行后公开出发位置、不公开落点', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '1b' }, // 位于必经之路上
      { skillId: 'flashlight', at: '2b' }, // 与落点重叠
    ]);

    // 1a → 1b → 2b：拐弯、穿过 p2、落在 p3 所在格。
    must(state, { type: 'walkTwo', to: c('2b') });

    expect(pos(state, 'p1')).toBe('2b');
    expect(pos(state, 'p2')).toBe('1b');
    expect(pos(state, 'p3')).toBe('2b');
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p3').alive).toBe(true);
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    expect(current(state)).toBe('p2');

    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.text).toBe('玩家1 执行了普通操作「走 2 步」，出发位置为 1a。');
    expect(entry.text).toContain('1a');
    // 落点 2b 保持私密，不进入公开日志。
    expect(entry.text).not.toContain('2b');
  });

  it('禁止第二步折返回出发点；合法的 2 步对角/直线落点仍可到达', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const back = attempt(state, { type: 'walkTwo', to: c('1a') });
    expect(back.ok).toBe(false);
    if (!back.ok) expect(back.error).toContain('不能停在出发格');
    expect(pos(state, 'p1')).toBe('1a');
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(1);

    // 斜向 2 步（1a → 1b → 2b）仍然合法。
    must(state, { type: 'walkTwo', to: c('2b') });
    expect(pos(state, 'p1')).toBe('2b');
    expect(current(state)).toBe('p2');
    expect(lastPublic(state)).toBe('玩家1 执行了普通操作「走 2 步」，出发位置为 1a。');
  });
});

describe('被动技能「足力健」', () => {
  it('「了」可走 2 格，不公开位置，触发只记入裁判记录', () => {
    const state = started([
      { skillId: 'footStrength', at: '1a' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6b' },
    ]);

    // 只能走恰好 2 步。
    const oneStep = attempt(state, { type: 'le', to: c('1b'), footStrengthTwo: true });
    expect(oneStep.ok).toBe(false);
    const threeSteps = attempt(state, { type: 'le', to: c('1d'), footStrengthTwo: true });
    expect(threeSteps.ok).toBe(false);
    // 非足力健玩家不能借这个标记走 2 格（由另一名玩家验证）。
    const logBefore = state.publicLog.length;

    // 1a → 2b：先下后右（或先右后下），合法。
    must(state, { type: 'le', to: c('2b'), footStrengthTwo: true });
    expect(pos(state, 'p1')).toBe('2b');
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    expect(p(state, 'p1').footStrengthUsedLastTurn).toBe(true);
    expect(current(state)).toBe('p2');
    expect(state.publicLog.length).toBe(logBefore + 1);

    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.text).toContain('「了」');
    expect(entry.text).not.toContain('足力健');
    expect(entry.text).not.toContain('2b');
    expect(entry.text).not.toContain('1a');
    // 裁判记录保留技能名与落点。
    const privateText = (state.privateLogs.p1 ?? []).map((log) => log.text).join('\n');
    expect(privateText).toContain('足力健');
    expect(privateText).toContain('2b');

    // 没有「足力健」的玩家不能使用「了」走 2 格。
    const cheat = attempt(state, { type: 'le', to: c('6c'), footStrengthTwo: true });
    expect(cheat.ok).toBe(false);
    if (!cheat.ok) expect(cheat.error).toContain('足力健');
    expect(current(state)).toBe('p2');
  });

  it('不能连续两个自己的回合都触发走 2 格；非触发回合后恢复', () => {
    const state = started([
      { skillId: 'footStrength', at: '1a' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6b' },
    ]);

    must(state, { type: 'le', to: c('2b'), footStrengthTwo: true });
    flashPass(state); // p2
    flashPass(state); // p3

    const logCountBefore = state.publicLog.length;
    const secondTrigger = attempt(state, { type: 'le', to: c('3c'), footStrengthTwo: true });
    expect(secondTrigger.ok).toBe(false);
    if (!secondTrigger.ok) expect(secondTrigger.error).toContain('不能连续两个');
    expect(pos(state, 'p1')).toBe('2b');
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    expect(state.publicLog.length).toBe(logCountBefore);

    // 本回合改用非触发行动（走 2 步）后，标记被清除。
    must(state, { type: 'walkTwo', to: c('2d') });
    expect(p(state, 'p1').footStrengthUsedLastTurn).toBe(false);
    flashPass(state); // p2
    flashPass(state); // p3
    expect(current(state)).toBe('p1');

    // 间隔了一个非触发回合后，再次触发走 2 格合法。
    must(state, { type: 'le', to: c('3e'), footStrengthTwo: true });
    expect(pos(state, 'p1')).toBe('3e');
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    expect(p(state, 'p1').footStrengthUsedLastTurn).toBe(true);
  });

  it('足力健的「了」仍计入连续「了」，连续三次同样非法', () => {
    const state = started([
      { skillId: 'footStrength', at: '1a' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6b' },
    ]);

    must(state, { type: 'le', to: c('2b'), footStrengthTwo: true });
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    flashPass(state); // p2
    flashPass(state); // p3

    // 第二回合只用普通 1 步「了」：仍计为连续「了」，同时清除足力健触发标记。
    must(state, { type: 'le', to: c('2c') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);
    expect(p(state, 'p1').footStrengthUsedLastTurn).toBe(false);
    flashPass(state); // p2
    flashPass(state); // p3

    const third = attempt(state, { type: 'le', to: c('3d'), footStrengthTwo: true });
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error).toContain('不能连续三个');
    expect(pos(state, 'p1')).toBe('2c');
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);
    expect(current(state)).toBe('p1');
  });
});
