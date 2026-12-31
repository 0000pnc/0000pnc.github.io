import { describe, expect, it } from 'vitest';
import { formatCoord } from '../src/engine/state';
import {
  getCrushTargets,
  getHeavyStrikeTargets,
  getSpikeTargets,
} from '../src/engine/attackRules';
import {
  allPrivateText,
  allPublicText,
  attempt,
  c,
  current,
  finishKillRewardTurn,
  flashPass,
  lastPublic,
  must,
  p,
  pos,
  started,
} from './helpers';

function keys(coords: Array<{ row: number; col: number }>): string[] {
  return coords.map(formatCoord);
}

// ---------------------------------------------------------------------------
// 重击
// ---------------------------------------------------------------------------

describe('技能「重击」', () => {
  it('攻击周围一圈 8 格、不含自己格，公开自己位置与结果', () => {
    const state = started([
      { skillId: 'heavyStrike', at: '3c' },
      { skillId: 'bow', at: '3c' }, // 与发动者同格：不在重击范围内
      { skillId: 'flashlight', at: '3d' }, // 正交相邻
      { skillId: 'flashlight', at: '2b' }, // 斜角相邻
      { skillId: 'flashlight', at: '6f' }, // 远处
    ]);

    must(state, { type: 'heavyStrike' });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(p(state, 'p2').alive).toBe(true); // 自己所在格不被重击
    expect(p(state, 'p3').alive).toBe(false);
    expect(p(state, 'p4').alive).toBe(false);
    expect(p(state, 'p5').alive).toBe(true);

    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.kind).toBe('death');
    expect(entry.text).toBe(
      '玩家1 使用「重击」，公开自己的位置：3c；结果：命中：玩家3、玩家4 死亡。',
    );
    expect(allPublicText(state)).toContain('3c');

    // v2.0 击杀奖励：即使一次击杀多名玩家也只发放一次奖励；完成秘密学习/放弃与额外行动后才轮到 p2。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    finishKillRewardTurn(state);
    expect(current(state)).toBe('p2'); // p2 与 p1 同格且存活，故轮到 p2
  });

  it('范围由当前位置决定：角落只有 3 格、中心有 8 格，都不含自己格', () => {
    const corner = started([
      { skillId: 'heavyStrike', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    expect(keys(getHeavyStrikeTargets(p(corner, 'p1')))).toEqual(['1b', '2a', '2b']);

    const center = started([
      { skillId: 'heavyStrike', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const targets = keys(getHeavyStrikeTargets(p(center, 'p1')));
    expect(targets).toHaveLength(8);
    expect(targets).not.toContain('3c');
    expect(new Set(targets)).toEqual(new Set(['2b', '2c', '2d', '3b', '3d', '4b', '4c', '4d']));
  });

  it('未命中时公开位置并报未命中；次数用完后不能再使用', () => {
    const state = started([
      { skillId: 'heavyStrike', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'heavyStrike' });
    expect(lastPublic(state)).toBe(
      '玩家1 使用「重击」，公开自己的位置：1a；结果：未命中任何玩家。',
    );
    expect(current(state)).toBe('p2');
    flashPass(state);

    const again = attempt(state, { type: 'heavyStrike' });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toContain('次数已用完');
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
  });

  it('无敌可以挡下范围攻击', () => {
    const state = started([
      { skillId: 'flashlight', at: '6f' }, // p1 空过
      { skillId: 'invincible', at: '3c' }, // p2 开启无敌
      { skillId: 'heavyStrike', at: '3d' }, // p3 重击覆盖 3c
    ]);

    flashPass(state);
    must(state, { type: 'invincible' });
    must(state, { type: 'heavyStrike' });

    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p2').hp).toBe(1);
    expect(p(state, 'p3').alive).toBe(true);
    expect(p(state, 'p3').skillUsesLeft).toBe(0);
    expect(current(state)).toBe('p1');
    expect(lastPublic(state)).toBe(
      '玩家3 使用「重击」，公开自己的位置：3d；结果：命中，但 玩家2 处于无敌，未受伤。',
    );
  });
});

// ---------------------------------------------------------------------------
// 尖刺
// ---------------------------------------------------------------------------

describe('技能「尖刺」', () => {
  it('同时攻击上下左右距离 1 和 2 的十字 8 格，不命中斜角，公开位置与结果', () => {
    const state = started([
      { skillId: 'spikes', at: '3c' },
      { skillId: 'flashlight', at: '3e' }, // 右 2
      { skillId: 'flashlight', at: '1c' }, // 上 2
      { skillId: 'flashlight', at: '2b' }, // 斜角：不命中
      { skillId: 'flashlight', at: '6f' }, // 远处
    ]);

    must(state, { type: 'spikes' });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(p(state, 'p4').alive).toBe(true);
    expect(p(state, 'p5').alive).toBe(true);

    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.text).toBe(
      '玩家1 使用「尖刺」，公开自己的位置：3c；结果：命中：玩家2、玩家3 死亡。',
    );
    expect(entry.kind).toBe('death');

    // 击杀奖励只发放一次；完成额外行动后轮到 p4。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    finishKillRewardTurn(state);
    expect(current(state)).toBe('p4');
  });

  it('尖刺目标形状：中心十字 8 格、角落 4 格，均不含自己格', () => {
    const center = started([
      { skillId: 'spikes', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const targets = keys(getSpikeTargets(p(center, 'p1')));
    expect(targets).toHaveLength(8);
    expect(new Set(targets)).toEqual(
      new Set(['2c', '1c', '3d', '3e', '4c', '5c', '3b', '3a']),
    );
    expect(targets).not.toContain('3c');

    const corner = started([
      { skillId: 'spikes', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    expect(keys(getSpikeTargets(p(corner, 'p1')))).toEqual(['1b', '1c', '2a', '3a']);
  });

  it('只能使用 1 次', () => {
    const state = started([
      { skillId: 'spikes', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'spikes' });
    flashPass(state);
    const again = attempt(state, { type: 'spikes' });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toContain('次数已用完');
    expect(current(state)).toBe('p1');
  });
});

// ---------------------------------------------------------------------------
// 大压
// ---------------------------------------------------------------------------

describe('技能「大压」', () => {
  it('选择一个方向攻击距离 1~3 的格子，公开攻击格与结果，不出现发动者位置', () => {
    const state = started([
      { skillId: 'crush', at: '3c' },
      { skillId: 'flashlight', at: '3e' }, // 右 2：命中
      { skillId: 'flashlight', at: '3a' }, // 左 2：不在方向内
      { skillId: 'flashlight', at: '4d' }, // 斜角：不命中
    ]);

    must(state, { type: 'crush', direction: 'right' });

    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').skillUsesLeft).toBe(1);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(true);
    expect(p(state, 'p4').alive).toBe(true);

    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.text).toBe('玩家1 使用「大压」，攻击 3d、3e、3f：命中：玩家2 死亡。');
    expect(entry.kind).toBe('death');
    // 公开攻击格与结果，不直接写出 3c。
    expect(entry.text).not.toContain('3c');

    // 击杀奖励：p1 放弃学习后用不公开位置的「了」完成额外行动，之后轮到 p3（p2 已死亡被跳过）。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'le', to: c('3b') });
    expect(current(state)).toBe('p3');
    expect(allPublicText(state)).not.toContain('3c');
  });

  it('四个方向的攻击格与边界（最多 3 格，不含自己格）', () => {
    const state = started([
      { skillId: 'crush', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const actor = p(state, 'p1');
    expect(keys(getCrushTargets(actor, 'up'))).toEqual(['2c', '1c']);
    expect(keys(getCrushTargets(actor, 'right'))).toEqual(['3d', '3e', '3f']);
    expect(keys(getCrushTargets(actor, 'down'))).toEqual(['4c', '5c', '6c']);
    expect(keys(getCrushTargets(actor, 'left'))).toEqual(['3b', '3a']);

    const edge = started([
      { skillId: 'crush', at: '5f' },
      { skillId: 'flashlight', at: '6a' },
    ]);
    const edgeActor = p(edge, 'p1');
    expect(keys(getCrushTargets(edgeActor, 'right'))).toEqual([]);
    expect(keys(getCrushTargets(edgeActor, 'down'))).toEqual(['6f']);
    expect(keys(getCrushTargets(edgeActor, 'up'))).toEqual(['4f', '3f', '2f']);
    expect(keys(getCrushTargets(edgeActor, 'left'))).toEqual(['5e', '5d', '5c']);
  });

  it('朝棋盘外的大压合法但无事发生；共 2 次，用尽后不可再用', () => {
    const state = started([
      { skillId: 'crush', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'crush', direction: 'up' });
    expect(lastPublic(state)).toBe('玩家1 使用「大压」，该方向没有可攻击的格子：未命中任何玩家。');
    expect(p(state, 'p1').skillUsesLeft).toBe(1);
    expect(current(state)).toBe('p2');

    flashPass(state);
    must(state, { type: 'crush', direction: 'left' });
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(current(state)).toBe('p2');

    flashPass(state);
    const third = attempt(state, { type: 'crush', direction: 'right' });
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error).toContain('次数已用完');
    expect(current(state)).toBe('p1');
  });
});

// ---------------------------------------------------------------------------
// 诅咒
// ---------------------------------------------------------------------------

describe('技能「诅咒」', () => {
  it('目标格内其他玩家各扣 0.5 并公开结果；扣半两次死亡', () => {
    const state = started([
      { skillId: 'curse', at: '1a' },
      { skillId: 'bow', at: '6f' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'curse', target: c('6f') });
    expect(p(state, 'p1').hp).toBe(1);
    expect(p(state, 'p2').hp).toBe(0.5);
    expect(p(state, 'p3').hp).toBe(0.5);
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p3').alive).toBe(true);
    expect(p(state, 'p1').skillUsesLeft).toBe(3);
    expect(current(state)).toBe('p2');
    const first = state.publicLog[state.publicLog.length - 1];
    expect(first.text).toBe('玩家1 使用「诅咒」诅咒 6f：命中：玩家2、玩家3 各扣 0.5 点血量。');
    expect(first.kind).toBe('combat');
    expect(first.text).not.toContain('1a');

    // p2 用弓箭射空格空过，p3 用手电空过，回到 p1。
    must(state, { type: 'bow', target: c('5f') });
    flashPass(state);
    expect(current(state)).toBe('p1');

    must(state, { type: 'curse', target: c('6f') });
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').skillUsesLeft).toBe(2);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winnerIds).toEqual(['p1']);

    const second = state.publicLog.find(
      (log) => log.text.includes('使用「诅咒」诅咒 6f') && log.id !== first.id,
    );
    expect(second?.text).toBe(
      '玩家1 使用「诅咒」诅咒 6f：命中：玩家2、玩家3 各扣 0.5 点血量；玩家2、玩家3 死亡。',
    );
    expect(second?.kind).toBe('death');
  });

  it('自己与其他玩家同格时诅咒该格：其他玩家扣 0.5，自己不受影响', () => {
    const state = started([
      { skillId: 'curse', at: '3c' },
      { skillId: 'bow', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'curse', target: c('3c') });

    expect(p(state, 'p1').hp).toBe(1);
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').hp).toBe(0.5);
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p3').hp).toBe(1);
    expect(current(state)).toBe('p2');
    expect(lastPublic(state)).toBe('玩家1 使用「诅咒」诅咒 3c：命中：玩家2 扣除 0.5 点血量。');
  });

  it('诅咒自己所在格且格内无其他玩家：自己扣 0.5；再次即死亡', () => {
    const state = started([
      { skillId: 'curse', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'curse', target: c('3c') });
    expect(p(state, 'p1').hp).toBe(0.5);
    expect(p(state, 'p1').alive).toBe(true);
    expect(current(state)).toBe('p2');
    expect(lastPublic(state)).toBe('玩家1 使用「诅咒」诅咒 3c：未命中其他玩家；玩家1 扣除 0.5 点血量。');

    flashPass(state);
    must(state, { type: 'curse', target: c('3c') });
    expect(p(state, 'p1').hp).toBe(0);
    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p2').alive).toBe(true);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p2']);
    expect(
      state.publicLog.some(
        (log) =>
          log.text === '玩家1 使用「诅咒」诅咒 3c：未命中其他玩家；玩家1 扣除 0.5 点血量后死亡。',
      ),
    ).toBe(true);
    expect(lastPublic(state)).toContain('对局结束');
  });

  it('诅咒其他空格无事发生；棋盘外目标非法', () => {
    const state = started([
      { skillId: 'curse', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const invalid = attempt(state, { type: 'curse', target: { row: 7, col: 0 } });
    expect(invalid.ok).toBe(false);
    expect(current(state)).toBe('p1');

    must(state, { type: 'curse', target: c('1a') });
    expect(lastPublic(state)).toBe('玩家1 使用「诅咒」诅咒 1a：未命中任何玩家。');
    expect(p(state, 'p1').hp).toBe(1);
    expect(p(state, 'p1').skillUsesLeft).toBe(3);
    expect(current(state)).toBe('p2');
  });

  it('无敌可以挡下诅咒扣半', () => {
    const state = started([
      { skillId: 'flashlight', at: '6a' }, // p1 空过
      { skillId: 'invincible', at: '3c' }, // p2 开启无敌
      { skillId: 'curse', at: '3d' }, // p3 诅咒 p2 所在格
    ]);
    flashPass(state);
    must(state, { type: 'invincible' });
    must(state, { type: 'curse', target: c('3c') });

    expect(p(state, 'p2').hp).toBe(1);
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p2').invincibleTurns).toBe(4);
    expect(p(state, 'p3').hp).toBe(1);
    expect(p(state, 'p3').skillUsesLeft).toBe(3);
    expect(current(state)).toBe('p1');
    expect(lastPublic(state)).toBe('玩家3 使用「诅咒」诅咒 3c：命中：玩家2 处于无敌，未扣血。');
  });

  it('诅咒共 4 次，用尽后不能再用', () => {
    const state = started([
      { skillId: 'curse', at: '3c' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    for (let use = 1; use <= 4; use += 1) {
      expect(current(state)).toBe('p1');
      must(state, { type: 'curse', target: c('1a') });
      expect(p(state, 'p1').skillUsesLeft).toBe(4 - use);
      flashPass(state);
    }
    expect(current(state)).toBe('p1');
    const fifth = attempt(state, { type: 'curse', target: c('1a') });
    expect(fifth.ok).toBe(false);
    if (!fifth.ok) expect(fifth.error).toContain('次数已用完');
    expect(current(state)).toBe('p1');
  });
});

// ---------------------------------------------------------------------------
// 疾跑
// ---------------------------------------------------------------------------

describe('技能「疾跑」', () => {
  it('至多 6 格、可拐弯、可穿过并重叠；不公开出发位置与落点', () => {
    const state = started([
      { skillId: 'sprint', at: '1a' },
      { skillId: 'flashlight', at: '6a' }, // 位于落点：可重叠
      { skillId: 'flashlight', at: '6f' },
    ]);

    // 1a → 6f 曼哈顿距离 10，超过 6 格，非法。
    const tooFar = attempt(state, { type: 'sprint', to: c('6f') });
    expect(tooFar.ok).toBe(false);
    if (!tooFar.ok) expect(tooFar.error).toContain('6 格');
    const outside = attempt(state, { type: 'sprint', to: { row: 7, col: 0 } });
    expect(outside.ok).toBe(false);
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').skillUsesLeft).toBe(2);

    // 1a → 6a：曼哈顿距离 5，合法；落在 p2 所在格。
    must(state, { type: 'sprint', to: c('6a') });
    expect(pos(state, 'p1')).toBe('6a');
    expect(pos(state, 'p2')).toBe('6a');
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').skillUsesLeft).toBe(1);
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    expect(current(state)).toBe('p2');

    expect(lastPublic(state)).toBe('玩家1 使用「疾跑」。');
    expect(lastPublic(state)).not.toContain('1a');
    expect(lastPublic(state)).not.toContain('6a');
    expect(allPublicText(state)).not.toContain('1a');
    expect(allPublicText(state)).not.toContain('6a');
    // 裁判侧记录保留完整出发位置与落点。
    expect(allPrivateText(state, 'p1')).toContain('从 1a 移动至 6a');
  });

  it('清空连续「了」计数；共 2 次，用尽后不可再用（原地折返也计为一次）', () => {
    const state = started([
      { skillId: 'sprint', at: '1a' },
      { skillId: 'flashlight', at: '6a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'le', to: c('1b') });
    flashPass(state);
    flashPass(state);
    must(state, { type: 'le', to: c('1c') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);
    flashPass(state);
    flashPass(state);
    expect(current(state)).toBe('p1');

    must(state, { type: 'sprint', to: c('2c') }); // 1c → 2c（相邻，1 步，不要求走满）
    expect(pos(state, 'p1')).toBe('2c');
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    expect(p(state, 'p1').skillUsesLeft).toBe(1);
    flashPass(state);
    flashPass(state);
    expect(current(state)).toBe('p1');

    // 第二次疾跑：原地折返（最短路 0，可通过走出再折返在 ≤6 步内实现）。
    must(state, { type: 'sprint', to: c('2c') });
    expect(pos(state, 'p1')).toBe('2c');
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    flashPass(state);
    flashPass(state);
    expect(current(state)).toBe('p1');

    const third = attempt(state, { type: 'sprint', to: c('3c') });
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error).toContain('次数已用完');
    expect(current(state)).toBe('p1');

    // 疾跑后连续「了」重新从 0 开始计数。
    must(state, { type: 'le', to: c('3c') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 回马枪
// ---------------------------------------------------------------------------

describe('被动技能「回马枪」', () => {
  it('普通操作 2 走 2 步时攻击出发点上的其他玩家；公开日志不出现技能名', () => {
    const state = started([
      { skillId: 'returnSpear', at: '1a' },
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    // 1a → 1b → 1c：离开出发点 1a，回马枪攻击 1a 上的 p2、p3。
    must(state, { type: 'walkTwo', to: c('1c') });

    expect(pos(state, 'p1')).toBe('1c');
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(false);
    expect(p(state, 'p4').alive).toBe(true);
    expect(state.phase).toBe('normal');

    const recent = state.publicLog.slice(-2);
    expect(recent[0].text).toBe('玩家1 执行了普通操作「走 2 步」，出发位置为 1a。');
    expect(recent[1].text).toBe('玩家1 攻击 1a：命中：玩家2、玩家3 死亡。');
    expect(recent[1].kind).toBe('death');
    expect(allPublicText(state)).not.toContain('回马枪');
    expect(allPrivateText(state, 'p1')).toContain('回马枪');
    expect(allPrivateText(state, 'p1')).toContain('攻击出发点 1a');

    // 回马枪击杀同样只触发一次击杀奖励；额外行动结束后轮到 p4。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    finishKillRewardTurn(state);
    expect(current(state)).toBe('p4');
  });

  it('出发点上的无敌玩家免伤；结果公开但不出现技能名', () => {
    const state = started([
      { skillId: 'flashlight', at: '6f' }, // p1 空过
      { skillId: 'invincible', at: '1a' }, // p2 开启无敌
      { skillId: 'returnSpear', at: '1a' }, // p3 走 2 步离开 1a
    ]);

    flashPass(state);
    must(state, { type: 'invincible' });
    must(state, { type: 'walkTwo', to: c('1c') });

    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p2').hp).toBe(1);
    expect(p(state, 'p2').invincibleTurns).toBe(4);
    expect(p(state, 'p3').alive).toBe(true);
    expect(current(state)).toBe('p1');
    const attackLog = state.publicLog[state.publicLog.length - 1];
    expect(attackLog.text).toBe('玩家3 攻击 1a：命中，但 玩家2 处于无敌，未受伤。');
    expect(allPublicText(state)).not.toContain('回马枪');
    expect(allPrivateText(state, 'p3')).toContain('回马枪');
  });

  it('走 2 步不能回到出发格；无人可打时不产生公开攻击日志', () => {
    const state = started([
      { skillId: 'returnSpear', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const logCount = state.publicLog.length;

    // v2.0：普通操作「走 2 步」禁止回到出发格（因此不会因原地折返触发回马枪）。
    const back = attempt(state, { type: 'walkTwo', to: c('1a') });
    expect(back.ok).toBe(false);
    if (!back.ok) expect(back.error).toContain('不能停在出发格');
    expect(current(state)).toBe('p1');

    must(state, { type: 'walkTwo', to: c('1c') });

    expect(pos(state, 'p1')).toBe('1c');
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').hp).toBe(1);
    expect(current(state)).toBe('p2');
    expect(state.publicLog.length).toBe(logCount + 1); // 只有走 2 步日志
    expect(lastPublic(state)).toBe('玩家1 执行了普通操作「走 2 步」，出发位置为 1a。');
    expect(allPrivateText(state, 'p1')).toContain('回马枪');
    expect(allPrivateText(state, 'p1')).toContain('未命中任何玩家');
  });
});

// ---------------------------------------------------------------------------
// 眩晕（仅双人）
// ---------------------------------------------------------------------------

describe('技能「眩晕」', () => {
  it('使用后自己立即获得两个额外行动回合，随后对方两个回合被跳过，再轮到对方正常行动', () => {
    const state = started([
      { skillId: 'stun', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'stun' });
    expect(p(state, 'p1').skillUsesLeft).toBe(1);
    expect(p(state, 'p1').extraTurns).toBe(1); // 当前回合结束已消耗 1 个，剩余 1 个额外回合
    expect(p(state, 'p2').stunSkipTurns).toBe(2);
    expect(current(state)).toBe('p1'); // 立即轮到自己的额外行动回合
    expect(state.turnNumber).toBe(2);
    expect(state.publicLog.some((log) => log.text.includes('使用「眩晕」'))).toBe(true);

    // 额外行动回合 1
    must(state, { type: 'le', to: c('1b') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    expect(p(state, 'p1').extraTurns).toBe(0);
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(3);

    // 额外行动回合 2：结束后对方连续跳过 2 个回合，然后轮到对方正常行动。
    must(state, { type: 'le', to: c('1a') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);
    expect(p(state, 'p2').stunSkipTurns).toBe(0);
    expect(current(state)).toBe('p2');
    expect(state.turnNumber).toBe(6); // 额外回合 2 后两次跳过各推进一个回合序号
    expect(pos(state, 'p2')).toBe('6f'); // 跳过期间不执行行动，位置不变
    expect(p(state, 'p2').consecutiveLeCount).toBe(0);
    const skipped = state.publicLog.filter((log) => log.text.includes('回合被跳过'));
    expect(skipped).toHaveLength(2);
    expect(skipped.every((log) => log.text.includes('玩家2'))).toBe(true);
    expect(skipped[0].text).toContain('剩余 1 个跳过回合');
    expect(skipped[1].text).toContain('剩余 0 个跳过回合');

    // 被跳过的回合不改变连续「了」计数，也不消耗足力健状态；对方现在正常行动。
    must(state, { type: 'le', to: c('6e') });
    expect(p(state, 'p2').consecutiveLeCount).toBe(1);
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(7);

    // 两个额外行动回合都是「自己的回合」，因此 p1 已连续 2 次「了」，第三次非法。
    const thirdLe = attempt(state, { type: 'le', to: c('2a') });
    expect(thirdLe.ok).toBe(false);
    if (!thirdLe.ok) expect(thirdLe.error).toContain('连续三个');
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);
    expect(current(state)).toBe('p1');
  });

  it('被跳过的回合不会减少无敌剩余回合数', () => {
    const state = started([
      { skillId: 'stun', at: '1a' },
      { skillId: 'invincible', at: '6f' },
    ]);

    must(state, { type: 'inspectLine', targetId: 'p2', lineType: 'col' }); // p1 空过
    must(state, { type: 'invincible' }); // p2 无敌生效，回合结束剩 4
    expect(p(state, 'p2').invincibleTurns).toBe(4);

    must(state, { type: 'stun' }); // p1 获得 2 额外回合
    must(state, { type: 'inspectLine', targetId: 'p2', lineType: 'row' }); // 额外回合 1
    must(state, { type: 'inspectLine', targetId: 'p2', lineType: 'row' }); // 额外回合 2
    expect(current(state)).toBe('p2');
    expect(state.publicLog.filter((log) => log.text.includes('回合被跳过'))).toHaveLength(2);
    // p2 的两个回合被跳过，但无敌按实际执行的自己的回合计数：仍为 4。
    expect(p(state, 'p2').invincibleTurns).toBe(4);
    expect(p(state, 'p2').stunSkipTurns).toBe(0);

    // p2 正常行动后，回合结束才扣 1。
    must(state, { type: 'searchArea', targetId: 'p1' });
    expect(p(state, 'p2').invincibleTurns).toBe(3);
    expect(current(state)).toBe('p1');
  });

  it('眩晕回合数刷新而非叠加：“晕晕动动动”不合法，“晕动晕动动”可等效三连动；第三次非法', () => {
    const state = started([
      { skillId: 'stun', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'stun' }); // 第 1 次：剩 1 次，额外 1（已消耗当前回合），跳过 2
    expect(p(state, 'p1').skillUsesLeft).toBe(1);
    expect(p(state, 'p2').stunSkipTurns).toBe(2);

    must(state, { type: 'stun' }); // 立即再次眩晕：刷新而不是延长
    expect(p(state, 'p1').skillUsesLeft).toBe(0);
    expect(p(state, 'p1').extraTurns).toBe(1); // 刷新为 2 后当前回合结束扣 1
    expect(p(state, 'p2').stunSkipTurns).toBe(2); // 仍为 2，不是 4
    expect(current(state)).toBe('p1');

    const third = attempt(state, { type: 'stun' });
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error).toContain('次数已用完');
    expect(current(state)).toBe('p1');
    expect(p(state, 'p2').stunSkipTurns).toBe(2);

    // “晕晕”之后最多只能接 2 个行动（晕晕动动）；第 3 个行动已经轮到对方。
    must(state, { type: 'inspectLine', targetId: 'p2', lineType: 'col' });
    expect(current(state)).toBe('p1');
    must(state, { type: 'inspectLine', targetId: 'p2', lineType: 'col' });
    expect(current(state)).toBe('p2');
    expect(p(state, 'p2').stunSkipTurns).toBe(0);
    expect(state.publicLog.filter((log) => log.text.includes('回合被跳过'))).toHaveLength(2);

    // 等效三连动只能“晕动晕动动”：中间穿插行动让第一次眩晕先消耗额外回合，再刷新。
    const combo = started([
      { skillId: 'stun', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(combo, { type: 'stun' }); // 晕
    must(combo, { type: 'le', to: c('1b') }); // 动：用掉第 1 个额外回合
    expect(current(combo)).toBe('p1');
    expect(p(combo, 'p1').extraTurns).toBe(0);

    must(combo, { type: 'stun' }); // 晕（刷新为 2）
    expect(p(combo, 'p1').extraTurns).toBe(1);
    expect(p(combo, 'p2').stunSkipTurns).toBe(2);
    must(combo, { type: 'inspectLine', targetId: 'p2', lineType: 'col' }); // 动
    expect(current(combo)).toBe('p1');
    must(combo, { type: 'inspectLine', targetId: 'p2', lineType: 'col' }); // 动（第 3 个非眩晕行动）
    expect(current(combo)).toBe('p2');
    expect(p(combo, 'p2').stunSkipTurns).toBe(0);
    expect(combo.publicLog.filter((log) => log.text.includes('回合被跳过'))).toHaveLength(2);
  });
});
