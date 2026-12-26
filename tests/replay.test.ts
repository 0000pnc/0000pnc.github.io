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
import { renderReplayBoard } from '../src/ui/board';
import { buildReplayBattleFx, isReplayDuelSnapshot } from '../src/ui/replayFx';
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
