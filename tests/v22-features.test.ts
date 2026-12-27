import { describe, expect, it } from 'vitest';
import {
  applyAction,
  confirmEndTurn,
  createGame,
  endDebugTurn,
  pickStartPosition,
} from '../src/engine/turnEngine';
import { renderBattleFxLayer, renderReplayBoard, sanitizeBattleFxForPublic } from '../src/ui/board';
import { buildReplayBattleFx } from '../src/ui/replayFx';
import type { BattleFx } from '../src/ui/types';
import { attempt, c, current, must, started, FIXED_RNG } from './helpers';

describe('v2.2 调试模式（公开裁判 / 连续行动 / 确认结束回合）', () => {
  it('默认关闭；开启后人类可连续行动多次，点击确认结束回合才切换玩家', () => {
    const normal = started([
      { name: '甲', skillId: 'flashlight', at: '1a' },
      { name: '乙', skillId: 'flashlight', at: '4d' },
    ]);
    expect(normal.debugMode).toBe(false);
    expect(normal.debugFootStrengthTriggered).toBe(false);
    expect(endDebugTurn(normal).ok).toBe(false);

    const state = started(
      [
        { name: '甲', skillId: 'flashlight', at: '1a' },
        { name: '乙', skillId: 'flashlight', at: '4d' },
      ],
      6,
      true,
    );
    expect(state.debugMode).toBe(true);
    must(state, { type: 'le', to: c('1b') });
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(1);
    must(state, { type: 'le', to: c('1c') });
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(1);

    const ended = endDebugTurn(state);
    expect(ended.ok).toBe(true);
    expect(current(state)).toBe('p2');
    expect(state.turnNumber).toBe(2);
  });

  it('调试模式下 AI 仍按正常单步行动并自动切换；不能手动替 AI 结束回合', () => {
    const state = started(
      [
        { name: '甲', skillId: 'flashlight', at: '1a' },
        { name: '乙', skillId: 'flashlight', at: '4d', controller: 'ai' },
      ],
      6,
      true,
    );
    must(state, { type: 'le', to: c('1b') });
    expect(current(state)).toBe('p1');
    expect(endDebugTurn(state).ok).toBe(true);
    expect(current(state)).toBe('p2');
    expect(endDebugTurn(state).ok).toBe(false); // AI 不能手动结束

    const turnBefore = state.turnNumber;
    const result = applyAction(state, { type: 'le', to: c('4c') });
    expect(result.ok).toBe(true);
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(turnBefore + 1);
  });

  it('连续行动期间不扣无敌回合与足力健标记；确认结束回合时统一结算', () => {
    const footState = started(
      [
        { name: '甲', skillId: 'footStrength', at: '1a' },
        { name: '乙', skillId: 'bow', at: '4d' },
      ],
      6,
      true,
    );
    must(footState, { type: 'le', to: c('1c'), footStrengthTwo: true });
    expect(current(footState)).toBe('p1');
    expect(footState.players[0].footStrengthUsedLastTurn).toBe(false);
    expect(footState.debugFootStrengthTriggered).toBe(true);
    expect(endDebugTurn(footState).ok).toBe(true);
    expect(current(footState)).toBe('p2');
    expect(footState.players[0].footStrengthUsedLastTurn).toBe(true);
    expect(footState.debugFootStrengthTriggered).toBe(false);

    const invState = started(
      [
        { name: '甲', skillId: 'invincible', at: '1a' },
        { name: '乙', skillId: 'bow', at: '4d' },
      ],
      6,
      true,
    );
    must(invState, { type: 'invincible' });
    expect(invState.players[0].invincibleTurns).toBe(5);
    expect(current(invState)).toBe('p1');
    must(invState, { type: 'le', to: c('1b') });
    expect(current(invState)).toBe('p1');
    expect(invState.players[0].invincibleTurns).toBe(5); // 回合未结束不递减
    expect(endDebugTurn(invState).ok).toBe(true);
    expect(current(invState)).toBe('p2');
    expect(invState.players[0].invincibleTurns).toBe(4);
  });

  it('补刀 / 击杀奖励未结算时不能结束回合；结算后可正常确认结束', () => {
    const state = started(
      [
        { name: '甲', skillId: 'finisher', at: '1a' },
        { name: '乙', skillId: 'flashlight', at: '4d' },
      ],
      6,
      true,
    );
    must(state, { type: 'normalAttack', target: c('1b') }); // 未命中触发补刀
    expect(state.pendingFinisher).not.toBeNull();
    const blocked = endDebugTurn(state);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain('补刀');
    expect(current(state)).toBe('p1');

    must(state, { type: 'declineFinisher' });
    expect(current(state)).toBe('p1');
    expect(endDebugTurn(state).ok).toBe(true);
    expect(current(state)).toBe('p2');
  });

  it('调试模式手动结束回合会放弃剩余额外回合并正常结算眩晕跳过回合', () => {
    const state = started(
      [
        { name: '甲', skillId: 'stun', at: '1a' },
        { name: '乙', skillId: 'bow', at: '4d' },
      ],
      6,
      true,
    );
    must(state, { type: 'stun' });
    expect(current(state)).toBe('p1');
    expect(state.players[0].extraTurns).toBe(2);
    expect(state.players[1].stunSkipTurns).toBe(2);

    expect(endDebugTurn(state).ok).toBe(true);
    expect(current(state)).toBe('p2');
    expect(state.players[0].extraTurns).toBe(0);
    expect(state.players[1].stunSkipTurns).toBe(0);
    expect(state.turnNumber).toBe(4); // 当前回合 + 对手 2 个跳过回合
  });

  it('死斗中人类同样可连续行动，确认结束回合后交给下一位死斗参与者', () => {
    const state = started(
      [
        { name: '甲', skillId: 'domain', at: '3c' },
        { name: '乙', skillId: 'bow', at: '3d' },
      ],
      6,
      true,
    );
    must(state, { type: 'domain' }, FIXED_RNG);
    expect(pickStartPosition(state, 'p1', c('1a')).ok).toBe(true);
    expect(pickStartPosition(state, 'p2', c('1b')).ok).toBe(true);
    expect(current(state)).toBe('p1');

    must(state, { type: 'le', to: c('2a') });
    expect(state.phase).toBe('duel');
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(1);
    expect(endDebugTurn(state).ok).toBe(true);
    expect(state.phase).toBe('duel');
    expect(current(state)).toBe('p2');
    expect(state.turnNumber).toBe(2);
  });

  it('只有在调试模式且当前为存活人类行动者时才允许结束回合', () => {
    const state = createGame(
      {
        debugMode: true,
        players: [
          { name: '甲', skillId: 'flashlight', controller: 'human' },
          { name: '乙', skillId: 'bow', controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    // 选位阶段不能结束回合
    expect(attempt(state, { type: 'le', to: c('1b') }).ok).toBe(false);
    expect(endDebugTurn(state).ok).toBe(false);
    expect(pickStartPosition(state, 'p1', c('1a')).ok).toBe(true);
    expect(pickStartPosition(state, 'p2', c('4d')).ok).toBe(true);
    expect(endDebugTurn(state).ok).toBe(true);
    expect(current(state)).toBe('p2');
  });
});

describe('v2.2 非调试模式：点击「确认结束回合」（confirmEndTurn）', () => {
  it('人类行动后进入待确认状态：不再允许继续行动、不扣回合末计数，确认后才切换玩家', () => {
    const state = started(
      [
        { name: '甲', skillId: 'invincible', at: '1a' },
        { name: '乙', skillId: 'bow', at: '4d' },
      ],
      6,
      false,
      true,
    );
    expect(state.confirmEndTurn).toBe(true);
    expect(state.pendingTurnEnd).toBe(false);
    expect(confirmEndTurn(state).ok).toBe(false);

    must(state, { type: 'invincible' });
    expect(current(state)).toBe('p1');
    expect(state.turnNumber).toBe(1);
    expect(state.pendingTurnEnd).toBe(true);
    expect(state.players[0].invincibleTurns).toBe(5); // 动画/确认前不递减
    const blocked = attempt(state, { type: 'le', to: c('1b') });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain('确认结束回合');

    const confirmed = confirmEndTurn(state);
    expect(confirmed.ok).toBe(true);
    expect(state.pendingTurnEnd).toBe(false);
    expect(current(state)).toBe('p2');
    expect(state.turnNumber).toBe(2);
    expect(state.players[0].invincibleTurns).toBe(4);
  });

  it('非调试模式下 AI 不等待确认；补刀/击杀奖励结算后的人类额外行动结束后才进入确认', () => {
    const aiState = started(
      [
        { name: '甲', skillId: 'flashlight', at: '1a' },
        { name: '乙', skillId: 'flashlight', at: '4d', controller: 'ai' },
      ],
      6,
      false,
      true,
    );
    must(aiState, { type: 'le', to: c('1b') });
    expect(aiState.pendingTurnEnd).toBe(true);
    expect(confirmEndTurn(aiState).ok).toBe(true);
    expect(current(aiState)).toBe('p2');
    const result = applyAction(aiState, { type: 'le', to: c('4c') });
    expect(result.ok).toBe(true);
    expect(current(aiState)).toBe('p1');
    expect(aiState.pendingTurnEnd).toBe(false);

    const finisherState = started(
      [
        { name: '甲', skillId: 'finisher', at: '1a' },
        { name: '乙', skillId: 'flashlight', at: '4d' },
      ],
      6,
      false,
      true,
    );
    must(finisherState, { type: 'normalAttack', target: c('1b') });
    expect(finisherState.pendingFinisher).not.toBeNull();
    expect(finisherState.pendingTurnEnd).toBe(false);
    must(finisherState, { type: 'declineFinisher' });
    expect(finisherState.pendingTurnEnd).toBe(true);
    expect(confirmEndTurn(finisherState).ok).toBe(true);
    expect(current(finisherState)).toBe('p2');

    const killState = started(
      [
        { name: '甲', skillId: 'goldenBlade', at: '1a' },
        { name: '乙', skillId: 'bow', at: '2b' },
        { name: '丙', skillId: 'flashlight', at: '6f' },
      ],
      6,
      false,
      true,
    );
    must(killState, { type: 'goldenBlade', target: c('2b') });
    expect(killState.pendingKillReward).not.toBeNull();
    expect(killState.pendingTurnEnd).toBe(false); // 先领取击杀奖励
    must(killState, { type: 'skipLearnSkill' });
    expect(current(killState)).toBe('p1'); // 额外行动
    expect(killState.pendingTurnEnd).toBe(false);
    must(killState, { type: 'le', to: c('1b') });
    expect(killState.pendingTurnEnd).toBe(true); // 额外行动结束后确认
    expect(confirmEndTurn(killState).ok).toBe(true);
    expect(current(killState)).toBe('p3'); // p2 已淘汰
  });

  it('眩晕/足力健的额外回合与计数在确认结束回合后按正常规则结算', () => {
    const stunState = started(
      [
        { name: '甲', skillId: 'stun', at: '1a' },
        { name: '乙', skillId: 'bow', at: '4d' },
      ],
      6,
      false,
      true,
    );
    must(stunState, { type: 'stun' });
    expect(stunState.pendingTurnEnd).toBe(true);
    expect(stunState.players[0].extraTurns).toBe(2);
    expect(stunState.players[1].stunSkipTurns).toBe(2);
    expect(confirmEndTurn(stunState).ok).toBe(true);
    // 消耗一个额外回合：仍是玩家1行动，但回合序号 +1
    expect(current(stunState)).toBe('p1');
    expect(stunState.players[0].extraTurns).toBe(1);
    expect(stunState.turnNumber).toBe(2);

    const footState = started(
      [
        { name: '甲', skillId: 'footStrength', at: '1a' },
        { name: '乙', skillId: 'bow', at: '4d' },
      ],
      6,
      false,
      true,
    );
    must(footState, { type: 'le', to: c('1c'), footStrengthTwo: true });
    expect(footState.pendingTurnEnd).toBe(true);
    expect(footState.players[0].footStrengthUsedLastTurn).toBe(false);
    expect(confirmEndTurn(footState).ok).toBe(true);
    expect(current(footState)).toBe('p2');
    expect(footState.players[0].footStrengthUsedLastTurn).toBe(true);
  });

  it('死斗中人类行动后同样等待确认，确认后交给下一位死斗参与者', () => {
    const state = started(
      [
        { name: '甲', skillId: 'domain', at: '3c' },
        { name: '乙', skillId: 'bow', at: '3d' },
      ],
      6,
      false,
      true,
    );
    must(state, { type: 'domain' }, FIXED_RNG);
    expect(pickStartPosition(state, 'p1', c('1a')).ok).toBe(true);
    expect(pickStartPosition(state, 'p2', c('1b')).ok).toBe(true);
    must(state, { type: 'le', to: c('2a') });
    expect(state.phase).toBe('duel');
    expect(current(state)).toBe('p1');
    expect(state.pendingTurnEnd).toBe(true);
    expect(state.turnNumber).toBe(1);
    expect(state.duel?.currentIndex).toBe(0);
    expect(attempt(state, { type: 'le', to: c('1a') }).ok).toBe(false);
    const confirmed = confirmEndTurn(state);
    expect(confirmed.ok).toBe(true);
    expect(current(state)).toBe('p2');
    expect(state.turnNumber).toBe(2);
  });
});

describe('v2.2 特化技能特效（局内 / 回放 / 演示共用视觉）', () => {
  const fx = (overrides: Partial<BattleFx>): BattleFx => ({
    actionType: 'normalAttack',
    actorId: 'p1',
    actorName: '甲',
    skillId: null,
    inDuel: false,
    boardSize: 6,
    from: null,
    to: null,
    target: null,
    cells: [],
    killedIds: [],
    ...overrides,
  });
  const renderFx = (overrides: Partial<BattleFx>): string =>
    renderBattleFxLayer(fx(overrides), overrides.boardSize ?? 6);

  it('尖刺生成多根刺、弓箭生成飞箭与命中、诅咒把目标格染成紫色', () => {
    const spikeCells = [c('1c'), c('2c'), c('3a'), c('3b'), c('3d'), c('3e'), c('4c'), c('5c')];
    const spikes = renderFx({
      actionType: 'spikes',
      from: c('3c'),
      cells: spikeCells,
    });
    expect((spikes.match(/fx-spike-patch/g) ?? []).length).toBe(8);
    expect((spikes.match(/<i><\/i>/g) ?? []).length).toBeGreaterThanOrEqual(32);

    const bow = renderFx({
      actionType: 'bow',
      from: c('3c'),
      target: c('1a'),
      cells: [c('1a')],
    });
    expect(bow).toContain('class="fx-arrow"');
    expect(bow).toContain('fx-arrow-head');
    expect(bow).toContain('fx-arrow-hit');

    const curse = renderFx({
      actionType: 'curse',
      from: c('3c'),
      target: c('4e'),
      cells: [c('4e')],
    });
    expect(curse).toContain('fx-curse-cell');
    // 被诅咒格仅保留紫色框/紫色底，不再渲染「咒」文字。
    expect(curse).not.toContain('fx-curse-mark');
    expect(curse).not.toContain('>咒<');
  });

  it('金刀/重击/大压/补刀/普通攻击/眩晕/无敌/领域/信息行动均有专属特效', () => {
    expect(
      renderFx({ actionType: 'goldenBlade', from: c('3c'), target: c('2d'), cells: [c('2d')] }),
    ).toContain('fx-gold-arc');
    const heavy = renderFx({
      actionType: 'heavyStrike',
      from: c('3c'),
      cells: [c('2b'), c('2c')],
    });
    expect(heavy).toContain('fx-shockwave');
    expect(heavy).toContain('fx-heavy-ray');
    expect(
      renderFx({
        actionType: 'crush',
        from: c('3c'),
        direction: 'right',
        cells: [c('3d'), c('3e'), c('3f')],
      }),
    ).toContain('fx-crush-wave');
    const finisher = renderFx({
      actionType: 'finisherAttack',
      from: c('3c'),
      target: c('3d'),
      cells: [c('3d')],
    });
    expect(finisher).toContain('fx-double-slash');
    expect(finisher).toContain('fx-hit-burst');
    expect(
      renderFx({ actionType: 'normalAttack', from: c('3c'), target: c('3d'), cells: [c('3d')] }),
    ).toContain('fx-hit-burst');
    expect(renderFx({ actionType: 'stun', from: c('3c'), cells: [c('3c')] })).toContain(
      'fx-stun-orbit',
    );
    const invincible = renderFx({ actionType: 'invincible', from: c('3c'), cells: [c('3c')] });
    expect(invincible).toContain('fx-shield');
    expect(invincible).toContain('无敌！');
    const domain = renderFx({ actionType: 'domain', from: c('3c'), cells: [c('3c')] });
    expect(domain).toContain('fx-domain-zone');
    expect(domain).toContain('领域展开！');
    const scan = renderFx({ actionType: 'inspectLine', from: c('3c'), cells: [c('3c')] });
    expect(scan).toContain('fx-scan');
    expect(scan).toContain('查行列！');
  });

  it('疾跑残影 / 足力健脚印 / 回马枪 / 隐秘 / 手电光晕等移动与被动特效可区分', () => {
    const sprint = renderFx({
      actionType: 'sprint',
      from: c('3c'),
      to: c('1e'),
      cells: [c('1e')],
    });
    expect((sprint.match(/fx-ghost/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(
      renderFx({
        actionType: 'le',
        from: c('3c'),
        to: c('3e'),
        cells: [c('3e')],
        tags: ['footStrength'],
      }),
    ).toContain('fx-footprint');
    expect(
      renderFx({
        actionType: 'walkTwo',
        from: c('3c'),
        to: c('3e'),
        cells: [c('3e')],
        tags: ['returnSpear'],
      }),
    ).toContain('fx-spear');
    expect(
      renderFx({
        actionType: 'le',
        from: c('3c'),
        to: c('3d'),
        cells: [c('3d')],
        tags: ['stealth'],
      }),
    ).toContain('fx-stealth-wisp');
    const beam = renderFx({
      actionType: 'flashlight',
      from: c('3c'),
      lineType: 'row',
      lineIndex: 2,
    });
    expect(beam).toContain('fx-beam');
    expect(beam).toContain('fx-beam-flare');
  });

  it('回放动态效果同步携带被动标签并渲染特化特效；公开版清空被动标签', () => {
    const state = started(
      [
        { name: '甲', skillId: 'footStrength', at: '1a' },
        { name: '乙', skillId: 'flashlight', at: '6f' },
      ],
      6,
      false,
    );
    must(state, { type: 'le', to: c('1c'), footStrengthTwo: true });
    const step = state.replay[state.replay.length - 1];
    const prev = state.replay[state.replay.length - 2].snapshot;
    const replayFx = buildReplayBattleFx(step, prev)!;
    expect(replayFx.tags).toContain('footStrength');
    const html = renderReplayBoard(step.snapshot, undefined, replayFx);
    expect(html).toContain('fx-footprint');
    expect(html).toContain('足力健 · 2 格');

    const publicFx = sanitizeBattleFxForPublic(
      fx({
        actionType: 'bow',
        from: c('1a'),
        target: c('1b'),
        cells: [c('1b')],
        tags: ['stealth', 'footStrength'],
      }),
    );
    expect(publicFx).not.toBeNull();
    expect(publicFx?.tags).toBeUndefined();
    expect(publicFx?.from).toBeNull();
  });
});
