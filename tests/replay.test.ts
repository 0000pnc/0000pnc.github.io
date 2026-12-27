import { describe, expect, it } from 'vitest';
import {
  GameState,
  SkillId,
  getCurrentPicker,
  getCurrentPlayer,
  parseCoord,
} from '../src/engine/state';
import {
  applyAction,
  createGame,
  pickStartPosition,
  type GameConfig,
} from '../src/engine/turnEngine';
import { buildObservation } from '../src/ai/observation';
import { chooseAction, chooseDuelStartPosition, chooseStartPosition } from '../src/ai/agent';
import { renderReplayBoard, renderTurnBoard } from '../src/ui/board';
import { buildReplayBattleFx, isReplayDuelSnapshot } from '../src/ui/replayFx';
import {
  isClassicAiOnly,
  renderClassicSpectateView,
  renderReplayModal,
} from '../src/ui/views';
import type { UiState } from '../src/ui/types';
import { FIXED_RNG, attempt, c, current, must, started } from './helpers';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('v3.1 回放时间线与 AI 观战（经典模式）', () => {
  it('回放“操作时间线”显示每一步的操作结果，并支持单独弹窗查看详情与玩家类型', () => {
    const state = started([
      { name: '甲', skillId: 'bow', at: '1a', controller: 'human' },
      { name: '乙', skillId: 'sprint', at: '3c', controller: 'ai', aiDifficulty: 'hard' },
    ]);
    must(state, { type: 'normalAttack', target: c('2a') });
    const view = {
      replay: state.replay,
      result: state.result,
      winnerIds: state.winnerIds,
      players: state.players.map((player) => ({
        id: player.id,
        name: player.name,
        isAi: player.isAi,
        aiDifficulty: player.aiDifficulty,
      })),
    };
    const html = renderReplayModal(view, {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayDetailStep: null,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState);
    expect(html).toContain('replay-step-result');
    expect(html).toContain('秘密选位 → 1a');
    expect(html).toContain('甲 攻击 2a：未命中任何玩家。');
    // 玩家类型（人类 / AI 难度）与时间线详情按钮
    expect(html).toContain('人类');
    expect(html).toContain('AI · 困难');
    expect(html).toContain('replay-player-type');
    expect(html.match(/data-action="replay-step-detail"/g)?.length).toBe(state.replay.length);

    const detailHtml = renderReplayModal(view, {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayDetailStep: state.replay.length - 1,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState);
    expect(detailHtml).toContain('replay-detail-modal');
    expect(detailHtml).toContain('操作详情');
    expect(detailHtml).toContain('完整操作结果');
    expect(detailHtml).toContain('甲 攻击 2a：未命中任何玩家。');
    expect(detailHtml).toContain('AI · 困难');
  });

  it('回放布局：进度条与控制区位于棋盘下方（左侧主列内），右侧信息栏保留玩家状态与时间线', () => {
    const state = started([
      { name: '甲', skillId: 'bow', at: '1a', controller: 'human' },
      { name: '乙', skillId: 'sprint', at: '3c', controller: 'ai', aiDifficulty: 'hard' },
    ]);
    must(state, { type: 'normalAttack', target: c('2a') });
    const html = renderReplayModal(
      {
        replay: state.replay,
        result: state.result,
        winnerIds: state.winnerIds,
        players: state.players.map((player) => ({
          id: player.id,
          name: player.name,
          isAi: player.isAi,
          aiDifficulty: player.aiDifficulty,
        })),
      },
      {
        replayOpen: true,
        replayStep: state.replay.length - 1,
        replayDetailStep: null,
        replayPlaying: false,
        sharedReplay: null,
      } as unknown as UiState,
    );
    const boardIdx = html.indexOf('replay-board-panel');
    const controlsIdx = html.indexOf('panel replay-controls');
    const sideIdx = html.indexOf('class="replay-side"');
    const playersIdx = html.indexOf('class="panel replay-players"');
    expect(boardIdx).toBeGreaterThan(-1);
    expect(controlsIdx).toBeGreaterThan(boardIdx);
    // 控制区在右侧信息栏之前（位于棋盘所在的主列内）
    expect(sideIdx).toBeGreaterThan(controlsIdx);
    expect(playersIdx).toBeGreaterThan(sideIdx);
    // 玩家表包含血量列，并压缩为 5 列且不再使用固定最小宽度（避免横向滚动把血量挤出视野）
    expect(html).toContain('<th>血量</th>');
    expect(html).toContain('hp-badge');
    expect(html).not.toContain('<th>类型</th>');
    expect(html).toContain('classic-replay-table');
  });

  it('仅剩 AI 玩家时显示不遮挡的观战棋盘、全部 AI 位置与回放式操作动画', () => {
    const state = started([
      { name: 'AI-甲', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: 'AI-乙', skillId: 'sprint', at: '3c', controller: 'ai' },
    ]);
    expect(isClassicAiOnly(state)).toBe(true);
    const html = renderClassicSpectateView(state, { screen: 'ai' } as unknown as UiState);
    expect(html).toContain('AI 观战');
    expect(html).toContain('ai-spectate');
    expect(html).not.toContain('ai-screen');
    expect(html).toContain('AI-甲：1a');
    expect(html).toContain('AI-乙：3c');
    // 观战右侧显示与回放一致的完整信息：类型、技能、血量、普攻、无敌、胜点
    expect(html).toContain('AI · 普通');
    expect(html).toContain('弓箭');
    expect(html).toContain('胜点');
    expect(html).toContain('无敌');
    expect(html).toContain('普攻');
    // 最新选位步骤播放与回放一致的选位动画
    expect(html).toContain('board-fx-layer');
    expect(html).toContain('data-fx="pick"');

    const result = applyAction(state, { type: 'le', to: c('1b') }, FIXED_RNG);
    expect(result.ok).toBe(true);
    const nextHtml = renderClassicSpectateView(state, { screen: 'ai' } as unknown as UiState);
    expect(nextHtml).toContain('AI-甲：1b');
    expect(nextHtml).toContain('data-fx="le"');
    expect(nextHtml).toContain('了 → 1b');

    // 仍有人类存活时不进入 AI 观战
    const mixed = started([
      { name: '人类', skillId: 'bow', at: '1a', controller: 'human' },
      { name: 'AI-乙', skillId: 'sprint', at: '3c', controller: 'ai' },
    ]);
    expect(isClassicAiOnly(mixed)).toBe(false);
  });
});

describe('v3.1 回放/观战信息标注（搜区与查行列）', () => {
  it('搜区高亮目标所在分区并标注目标；查行列同时标注双方对应的行/列', () => {
    const state = started([
      { name: '甲', skillId: 'bow', at: '2b' },
      { name: '乙', skillId: 'sprint', at: '5e' },
    ]);
    const ui = (step: number) =>
      ({
        replayOpen: true,
        replayStep: step,
        replayPlaying: false,
        sharedReplay: null,
      }) as unknown as UiState;
    const view = {
      replay: state.replay,
      result: state.result,
      winnerIds: state.winnerIds,
      players: state.players.map((player) => ({ id: player.id, name: player.name })),
    };

    must(state, { type: 'searchArea', targetId: 'p2' });
    const searchStep = state.replay.length - 1;
    const searchReplayHtml = renderReplayModal(view, ui(searchStep));
    expect(searchReplayHtml).toContain('info-highlight--quadrant');
    expect(searchReplayHtml).toContain('乙 · 右下');
    const searchSpectateHtml = renderClassicSpectateView(
      state,
      { screen: 'ai' } as unknown as UiState,
    );
    expect(searchSpectateHtml).toContain('info-highlight--quadrant');
    expect(searchSpectateHtml).toContain('乙 · 右下');

    must(state, { type: 'searchArea', targetId: 'p1' });
    must(state, { type: 'inspectLine', targetId: 'p2', lineType: 'row' });
    const inspectStep = state.replay.length - 1;
    const inspectReplayHtml = renderReplayModal(view, ui(inspectStep));
    expect(inspectReplayHtml).toContain('info-highlight--line');
    expect(inspectReplayHtml).toContain('info-highlight--target');
    expect(inspectReplayHtml).toContain('info-highlight--actor');
    expect(inspectReplayHtml).toContain('乙 · 第 5 行');
    expect(inspectReplayHtml).toContain('甲 · b 列');
    // 两个不同行/列的高亮层都渲染出来
    expect(inspectReplayHtml.match(/info-highlight info-highlight--line/g)?.length).toBe(2);

    const inspectSpectateHtml = renderClassicSpectateView(
      state,
      { screen: 'ai' } as unknown as UiState,
    );
    expect(inspectSpectateHtml).toContain('info-highlight--line');
    expect(inspectSpectateHtml).toContain('乙 · 第 5 行');
    expect(inspectSpectateHtml).toContain('甲 · b 列');
  });
});

describe('v3.1 被诅咒格子的紫色显示', () => {
  it('经典局内与回放中诅咒格使用紫色标记而不是攻击“×”', () => {
    const state = started([
      { name: '甲', skillId: 'curse', at: '1a', controller: 'human' },
      { name: '乙', skillId: 'sprint', at: '4d', controller: 'human' },
    ]);
    must(state, { type: 'curse', target: c('2b') });
    const step = state.replay[state.replay.length - 1];
    expect(
      step.snapshot.boardMarks.some(
        (mark) => mark.kind === 'curse' && mark.coord.row === 2 && mark.coord.col === 1,
      ),
    ).toBe(true);
    expect(
      step.snapshot.boardMarks.some(
        (mark) => mark.kind === 'attack' && mark.coord.row === 2 && mark.coord.col === 1,
      ),
    ).toBe(false);
    const replayHtml = renderReplayBoard(step.snapshot);
    expect(replayHtml).toContain('has-curse-mark');
    expect(replayHtml).not.toContain('cell-curse-mark');
    expect(replayHtml).toMatch(/has-curse-mark[^"]*"[^>]*data-coord="2b"|data-coord="2b"[^>]*class="[^"]*has-curse-mark/);

    // 局内棋盘同样以紫色诅咒标记显示
    const actor = state.players[1];
    const liveHtml = renderTurnBoard(actor, 1, new Map(), undefined, state.boardSize, {
      attacks: new Set(),
      curses: new Set(['2b']),
      deaths: new Map(),
    });
    expect(liveHtml).toContain('has-curse-mark');
    expect(liveHtml).not.toContain('cell-curse-mark');
    expect(liveHtml).not.toContain('cell-attack-mark');
  });
});

describe('对局回放动态效果', () => {
  it('选位与移动/技能步骤会生成与战斗一致的动态效果数据', () => {
    const state = started([
      { name: '甲', skillId: 'sprint', at: '1a' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    // 选位步骤：在落点播放一次扩散涟漪。
    const pickFx = buildReplayBattleFx(state.replay[0], null)!;
    expect(pickFx.actionType).toBe('pick');
    expect(pickFx.from).toEqual(c('1a'));
    expect(pickFx.cells).toEqual([c('1a')]);
    expect(pickFx.boardSize).toBe(6);
    expect(pickFx.inDuel).toBe(false);
    // 选位特效不能误用领域：「秘密选位」而非「领域展开！」。
    const pickHtml = renderReplayBoard(state.replay[0].snapshot, undefined, pickFx);
    expect(pickHtml).toContain('秘密选位');
    expect(pickHtml).toContain('fx-pick-ring');
    expect(pickHtml).not.toContain('领域展开');
    expect(pickHtml).not.toContain('fx-domain-zone');
    expect(pickHtml).not.toContain('fx-domain-ripple');

    // 行动步骤保存真实 action 并据此还原起点与落点。
    const beforeSprint = state.replay.length;
    must(state, { type: 'sprint', to: c('3c') });
    const sprintStep = state.replay[beforeSprint];
    expect(sprintStep.action).toEqual({ type: 'sprint', to: c('3c') });
    const sprintFx = buildReplayBattleFx(sprintStep, state.replay[beforeSprint - 1].snapshot)!;
    expect(sprintFx.actionType).toBe('sprint');
    expect(sprintFx.from).toEqual(c('1a'));
    expect(sprintFx.to).toEqual(c('3c'));
    expect(sprintFx.cells).toEqual([c('3c')]);

    const beamState = started([
      { name: '甲', skillId: 'flashlight', at: '3c' },
      { name: '乙', skillId: 'bow', at: '4d' },
    ]);
    must(beamState, { type: 'flashlight', lineType: 'row', index: 2 });
    const beamStep = beamState.replay[beamState.replay.length - 1];
    const beamFx = buildReplayBattleFx(beamStep, beamState.replay[beamState.replay.length - 2].snapshot)!;
    expect(beamFx.actionType).toBe('flashlight');
    expect(beamFx.from).toEqual(c('3c'));
    expect(beamFx.lineType).toBe('row');
    expect(beamFx.lineIndex).toBe(2);
  });

  it('击杀、重击与死斗步骤的动态效果覆盖目标格、阵亡者与 2×2 棋盘', () => {
    const state = started([
      { name: '甲', skillId: 'goldenBlade', at: '1a' },
      { name: '乙', skillId: 'bow', at: '2b' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);
    const beforeKill = state.replay.length;
    must(state, { type: 'goldenBlade', target: c('2b') });
    const killStep = state.replay[beforeKill];
    const killFx = buildReplayBattleFx(killStep, state.replay[beforeKill - 1].snapshot)!;
    expect(killFx.actionType).toBe('goldenBlade');
    expect(killFx.from).toEqual(c('1a'));
    expect(killFx.target).toEqual(c('2b'));
    expect(killFx.killedIds).toEqual(['p2']);

    const strikeState = started([
      { name: '甲', skillId: 'heavyStrike', at: '3c' },
      { name: '乙', skillId: 'bow', at: '6f' },
    ]);
    const beforeStrike = strikeState.replay.length;
    must(strikeState, { type: 'heavyStrike' });
    const strikeStep = strikeState.replay[beforeStrike];
    const strikeFx = buildReplayBattleFx(strikeStep, strikeState.replay[beforeStrike - 1].snapshot)!;
    expect(strikeFx.actionType).toBe('heavyStrike');
    expect(strikeFx.cells).toHaveLength(8);
    expect(strikeFx.cells).not.toContainEqual(c('3c')); // 重击不含自己格

    const duelState = started([
      { name: '甲', skillId: 'domain', at: '3c' },
      { name: '乙', skillId: 'bow', at: '3d' },
      { name: '丙', skillId: 'flashlight', at: '3b' },
      { name: '丁', skillId: 'flashlight', at: '6f' },
    ]);
    must(duelState, { type: 'domain' }, FIXED_RNG);
    expect(isReplayDuelSnapshot(duelState.replay[duelState.replay.length - 1].snapshot)).toBe(false);
    expect(pickStartPosition(duelState, 'p1', c('1a')).ok).toBe(true);
    expect(pickStartPosition(duelState, 'p2', c('1b')).ok).toBe(true);
    expect(pickStartPosition(duelState, 'p3', c('2a')).ok).toBe(true);
    const beforeDuelAction = duelState.replay.length;
    must(duelState, { type: 'normalAttack', target: c('1b') });
    const duelKillStep = duelState.replay[beforeDuelAction];
    const duelFx = buildReplayBattleFx(
      duelKillStep,
      duelState.replay[beforeDuelAction - 1].snapshot,
    )!;
    expect(isReplayDuelSnapshot(duelKillStep.snapshot)).toBe(true);
    expect(duelFx.inDuel).toBe(true);
    expect(duelFx.boardSize).toBe(2);
    expect(duelFx.from).toEqual(c('1a'));
    expect(duelFx.target).toEqual(c('1b'));
    expect(duelFx.killedIds).toEqual(['p2']);
  });
});

describe('对局回放记录（引擎）', () => {
  it('每次秘密选位都会生成回放步骤，并保存执行后的真实状态快照', () => {
    const state = started([
      { name: '甲', skillId: 'bow', at: '1a' },
      { name: '乙', skillId: 'flashlight', at: '4d' },
    ]);
    expect(state.replay).toHaveLength(2);

    const first = state.replay[0];
    expect(first).toMatchObject({
      index: 0,
      kind: 'pick',
      actorId: 'p1',
      actorName: '甲',
      label: '秘密选位 → 1a',
    });
    expect(first.detail).toContain('甲 秘密选择初始位置：1a');
    expect(first.snapshot.phase).toBe('picking');
    expect(first.snapshot.players.find((player) => player.id === 'p1')?.position).toEqual(c('1a'));
    expect(first.snapshot.players.find((player) => player.id === 'p2')?.position).toBeNull();

    const second = state.replay[1];
    expect(second).toMatchObject({
      index: 1,
      kind: 'pick',
      actorId: 'p2',
      actorName: '乙',
      label: '秘密选位 → 4d',
    });
    expect(second.snapshot.phase).toBe('normal');
    expect(second.snapshot.turnNumber).toBe(1);
    expect(second.snapshot.players.map((player) => player.position)).toEqual([c('1a'), c('4d')]);
  });

  it('行动回放包含真实技能名、真实起止点与详细结果；非法行动不写入回放', () => {
    const bladeState = started([
      { name: '甲', skillId: 'goldenBlade', at: '2b' },
      { name: '乙', skillId: 'bow', at: '2c' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);
    const beforeBlade = bladeState.replay.length;
    must(bladeState, { type: 'goldenBlade', target: c('3c') });
    expect(bladeState.replay).toHaveLength(beforeBlade + 1);
    const bladeStep = bladeState.replay[bladeState.replay.length - 1];
    expect(bladeStep).toMatchObject({
      kind: 'action',
      actorId: 'p1',
      label: '使用金刀攻击 3c',
    });
    expect(bladeStep.detail).toContain('金刀');
    expect(bladeStep.detail).toContain('未命中');
    expect(bladeStep.snapshot.players.find((player) => player.id === 'p1')?.skillUsesLeft).toBe(5);

    const sprintState = started([
      { name: '甲', skillId: 'sprint', at: '1a' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    must(sprintState, { type: 'sprint', to: c('3c') });
    const sprintStep = sprintState.replay[sprintState.replay.length - 1];
    expect(sprintStep.label).toBe('疾跑 → 3c');
    expect(sprintStep.detail).toContain('从 1a 移动至 3c');
    expect(sprintStep.snapshot.players.find((player) => player.id === 'p1')?.position).toEqual(
      c('3c'),
    );

    const countBeforeInvalid = sprintState.replay.length;
    expect(attempt(sprintState, { type: 'le', to: c('6f') }).ok).toBe(false);
    expect(attempt(sprintState, { type: 'domain' }).ok).toBe(false);
    expect(sprintState.replay).toHaveLength(countBeforeInvalid);
  });

  it('历史快照不会被后续行动修改：每一步都保留当时的位置与状态', () => {
    const state = started([
      { name: '甲', skillId: 'bow', at: '1a' },
      { name: '乙', skillId: 'flashlight', at: '4d' },
    ]);
    // 初始选位快照（第一人刚选完：甲在 1a、乙尚未选位）
    expect(state.replay[0].snapshot.players.find((player) => player.id === 'p1')?.position).toEqual(
      c('1a'),
    );
    must(state, { type: 'le', to: c('1b') });
    must(state, { type: 'le', to: c('4e') });
    // 后续行动不应改变更早的快照
    expect(state.replay[0].snapshot.players.find((player) => player.id === 'p1')?.position).toEqual(
      c('1a'),
    );
    expect(state.replay[1].snapshot.players.find((player) => player.id === 'p1')?.position).toEqual(
      c('1a'),
    );
    const afterLe = state.replay[state.replay.length - 1];
    expect(afterLe.label).toBe('了 → 4e');
    expect(afterLe.snapshot.players.find((player) => player.id === 'p2')?.position).toEqual(
      c('4e'),
    );
  });

  it('死斗全过程逐条记录：领域发动、死斗秘密选位、死斗回合与死斗结束回原位', () => {
    const state = started([
      { name: '甲', skillId: 'domain', at: '3c' },
      { name: '乙', skillId: 'bow', at: '3d' },
      { name: '丙', skillId: 'stealth', at: '3b' },
      { name: '丁', skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    const domainStep = state.replay[state.replay.length - 1];
    expect(domainStep).toMatchObject({ kind: 'action', actorId: 'p1', label: '领域' });
    expect(domainStep.snapshot.phase).toBe('duel');
    expect(domainStep.snapshot.duel?.stage).toBe('picking');
    expect(domainStep.snapshot.duel?.order).toEqual(['p1', 'p2', 'p3']);

    expect(pickStartPosition(state, 'p1', c('1a')).ok).toBe(true);
    expect(pickStartPosition(state, 'p2', c('1b')).ok).toBe(true);
    expect(pickStartPosition(state, 'p3', c('2a')).ok).toBe(true);

    const duelPickSteps = state.replay.filter((step) => step.kind === 'duelPick');
    expect(duelPickSteps).toHaveLength(3);
    expect(duelPickSteps.map((step) => step.label)).toEqual([
      '死斗选位 → 1a',
      '死斗选位 → 1b',
      '死斗选位 → 2a',
    ]);
    const activeSnapshot = duelPickSteps[2].snapshot;
    expect(activeSnapshot.phase).toBe('duel');
    expect(activeSnapshot.duel?.stage).toBe('active');
    expect(activeSnapshot.players.find((player) => player.id === 'p1')?.duelPosition).toEqual(
      c('1a'),
    );

    must(state, { type: 'normalAttack', target: c('1b') });
    const killStep = state.replay[state.replay.length - 1];
    expect(killStep).toMatchObject({ kind: 'duelAction', actorId: 'p1', label: '普通攻击 → 1b' });
    expect(killStep.detail).toContain('命中');
    expect(killStep.detail).toContain('乙 死亡');
    expect(killStep.snapshot.phase).toBe('duel');
    expect(killStep.snapshot.players.find((player) => player.id === 'p2')?.alive).toBe(false);
    expect(killStep.snapshot.players.find((player) => player.id === 'p1')?.duelPosition).toEqual(
      c('1a'),
    );

    // 击杀奖励：p1 先秘密学习/放弃并额外行动一次（攻击空格 1b 未命中），随后才轮到 p3。
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'normalAttack', target: c('1b') });
    expect(current(state)).toBe('p3');

    must(state, { type: 'normalAttack', target: c('1a') });
    const endStep = state.replay[state.replay.length - 1];
    expect(endStep).toMatchObject({ kind: 'duelAction', actorId: 'p3' });

    const finalSnapshot = endStep.snapshot;
    expect(finalSnapshot.phase).toBe('normal');
    expect(finalSnapshot.duel).toBeNull();
    const survivor = finalSnapshot.players.find((player) => player.id === 'p3');
    expect(survivor).toMatchObject({ alive: true, inDuel: false, position: c('3b') });
    expect(survivor?.duelPosition).toBeUndefined();
    expect(finalSnapshot.players.find((player) => player.id === 'p4')).toMatchObject({
      alive: true,
      position: c('6f'),
      inDuel: false,
    });
  });

  it('全 AI 自对弈（含补刀、技能、死斗）的每个合法步骤都按序进入回放，最终快照为对局结束', () => {
    const configs: Array<{ skills: SkillId[]; seed: number }> = [
      { skills: ['bow', 'domain'], seed: 1 },
      { skills: ['finisher', 'spikes'], seed: 3 },
      { skills: ['domain', 'domain', 'domain'], seed: 2 },
    ];
    for (const { skills, seed } of configs) {
      const rng = mulberry32(seed);
      const config: GameConfig = {
        players: skills.map((skillId, index) => ({
          name: `AI-${index + 1}`,
          skillId,
          controller: 'ai',
          aiDifficulty: index % 2 === 0 ? 'hard' : 'normal',
        })),
      };
      const state: GameState = createGame(config, rng);
      let applied = 0;
      let steps = 0;
      while (state.phase !== 'gameOver' && steps < 800) {
        const inDuelPicking = state.phase === 'duel' && state.duel?.stage === 'picking';
        if (state.phase === 'picking' || inDuelPicking) {
          const picker = getCurrentPicker(state)!;
          const obs = buildObservation(state, picker.id);
          const coord =
            obs.phase === 'duelPicking'
              ? chooseDuelStartPosition(obs, rng)
              : chooseStartPosition(obs, rng);
          const result = pickStartPosition(state, picker.id, coord);
          expect(result.ok).toBe(true);
          applied += 1;
        } else {
          const actor = getCurrentPlayer(state);
          const obs = buildObservation(state, actor.id);
          const action = chooseAction(obs, rng);
          const result = applyAction(state, action, rng);
          expect(result.ok).toBe(true);
          applied += 1;
        }
        steps += 1;
        expect(state.replay).toHaveLength(applied);
      }
      expect(state.phase).toBe('gameOver');
      expect(state.replay).toHaveLength(applied);
      expect(state.replay.every((step, index) => step.index === index)).toBe(true);
      expect(state.replay.every((step) => step.label.length > 0 && step.detail.length > 0)).toBe(
        true,
      );
      expect(state.replay.every((step) => step.snapshot.players.length === skills.length)).toBe(
        true,
      );
      expect(state.replay[state.replay.length - 1].snapshot.phase).toBe('gameOver');
      // 每个选位/行动步骤的 actor 都是合法玩家
      for (const step of state.replay) {
        expect(state.players.some((player) => player.id === step.actorId)).toBe(true);
        expect(['pick', 'duelPick', 'action', 'duelAction']).toContain(step.kind);
      }
      // 还原坐标解析：确保快照里的坐标都是合法对象
      for (const step of state.replay) {
        for (const player of step.snapshot.players) {
          if (player.position) expect(parseCoord(`${player.position.row}${String.fromCharCode(97 + player.position.col)}`)).not.toBeNull();
        }
      }
    }
  });
});
