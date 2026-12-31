import { describe, expect, it } from 'vitest';
import { chooseAction, emergencyActions } from '../src/ai/agent';
import { buildObservation } from '../src/ai/observation';
import { parseCoord, SEARCH_AREA_LIMIT } from '../src/engine/state';
import {
  createGame,
  getActiveBoardMarks,
  pickStartPosition,
  validateGameConfig,
} from '../src/engine/turnEngine';
import { renderReplayBoard, replayMarksForSnapshot } from '../src/ui/board';
import { attempt, c, current, must, p, started } from './helpers';

const twoPlayers = [
  { skillId: 'bow' as const, at: '1a' },
  { skillId: 'goldenBlade' as const, at: '8h' },
];

describe('v1.3 · 可定制棋盘大小', () => {
  it('默认棋盘为 6×6，可在 4~10 的偶数（4/6/8/10）中定制', () => {
    const defaultState = createGame({
      players: [
        { name: '甲', skillId: 'bow' },
        { name: '乙', skillId: 'goldenBlade' },
      ],
    });
    expect(defaultState.boardSize).toBe(6);
    expect(defaultState.players.every((player) => player.boardSize === 6)).toBe(true);

    const custom = createGame({
      boardSize: 8,
      players: [
        { name: '甲', skillId: 'bow' },
        { name: '乙', skillId: 'goldenBlade' },
      ],
    });
    expect(custom.boardSize).toBe(8);
    expect(custom.players.every((player) => player.boardSize === 8)).toBe(true);
  });

  it('非法棋盘大小会被配置校验拒绝：仅接受 4~10 的偶数（4/6/8/10）', () => {
    const basePlayers = [
      { name: '甲', skillId: 'bow' as const },
      { name: '乙', skillId: 'goldenBlade' as const },
    ];
    for (const size of [4, 6, 8, 10]) {
      expect(validateGameConfig({ players: basePlayers, boardSize: size })).toBeNull();
    }
    for (const size of [3, 5, 7, 9, 11, 6.5, Number.NaN]) {
      const error = validateGameConfig({ players: basePlayers, boardSize: size });
      expect(error).toContain('4~10');
      expect(error).toContain('偶数');
    }
  });

  it('8×8 棋盘可正常选位、移动、攻击与限制边界', () => {
    const state = started(twoPlayers, 8);
    expect(state.boardSize).toBe(8);
    expect(p(state, 'p1').position).toEqual(c('1a'));
    expect(p(state, 'p2').position).toEqual(c('8h'));

    // 8×8 的合法相邻移动；9a 超出棋盘。
    expect(attempt(state, { type: 'le', to: c('9a') }).ok).toBe(false);
    must(state, { type: 'le', to: c('1b') });
    expect(p(state, 'p1').position).toEqual(c('1b'));
  });

  it('8×8 棋盘上弓箭可以攻击 8h 并命中目标', () => {
    const state = started(twoPlayers, 8);
    const result = attempt(state, { type: 'bow', target: c('8h') });
    expect(result.ok).toBe(true);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p1']);
    expect(p(state, 'p2').alive).toBe(false);
  });

  it('坐标解析支持扩展后的 10×10 范围并拒绝越界坐标', () => {
    expect(parseCoord('10j')).toEqual({ row: 10, col: 9 });
    const state = started(
      [
        { skillId: 'bow', at: '1a' },
        { skillId: 'goldenBlade', at: '10j' },
      ],
      10,
    );
    expect(p(state, 'p2').position).toEqual(c('10j'));
    expect(attempt(state, { type: 'bow', target: c('10j') }).ok).toBe(true);
    expect(state.winnerIds).toEqual(['p1']);
  });
});

describe('v1.3 · 攻击「×」标记与阵亡位置公开（显示一轮）', () => {
  it('攻击后在目标格记录「×」标记，并在下一轮结束后过期', () => {
    const state = started([
      { skillId: 'goldenBlade', at: '3c' },
      { skillId: 'goldenBlade', at: '1a' },
      { skillId: 'goldenBlade', at: '1b' },
    ]);
    expect(current(state)).toBe('p1');

    // 普通攻击相邻空格 3d（未命中任何玩家）。
    must(state, { type: 'normalAttack', target: c('3d') });
    expect(current(state)).toBe('p2');
    expect(getActiveBoardMarks(state)).toContainEqual({
      kind: 'attack',
      scope: 'main',
      coord: c('3d'),
      expiresAtTurn: 5,
    });

    // 完整显示一轮：p2、p3 与攻击者 p1 的下一次行动都能看到。
    must(state, { type: 'le', to: c('1b') });
    expect(getActiveBoardMarks(state).some((mark) => mark.kind === 'attack')).toBe(true);
    must(state, { type: 'le', to: c('1c') });
    expect(getActiveBoardMarks(state).some((mark) => mark.kind === 'attack')).toBe(true);
    expect(current(state)).toBe('p1');

    // p1 下一次行动结束（新一轮开始）后，标记过期。
    must(state, { type: 'le', to: c('3b') });
    expect(getActiveBoardMarks(state)).toHaveLength(0);
    expect(state.boardMarks).toHaveLength(0);
  });

  it('有玩家在攻击中阵亡时，公开其位置并显示一轮', () => {
    const state = started([
      { skillId: 'goldenBlade', at: '3c' },
      { skillId: 'goldenBlade', at: '3d' },
      { skillId: 'goldenBlade', at: '1a' },
    ]);

    must(state, { type: 'normalAttack', target: c('3d') });
    expect(p(state, 'p2').alive).toBe(false);
    const active = getActiveBoardMarks(state);
    expect(active).toContainEqual({
      kind: 'attack',
      scope: 'main',
      coord: c('3d'),
      expiresAtTurn: 4,
    });
    expect(active).toContainEqual({
      kind: 'death',
      scope: 'main',
      coord: c('3d'),
      playerId: 'p2',
      expiresAtTurn: 4,
    });

    // v2.0 击杀奖励：p1 放弃学习并用额外行动离开 3c；此时标记仍在显示期内（完整一轮）。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'le', to: c('3b') });
    expect(current(state)).toBe('p3');
    expect(getActiveBoardMarks(state).some((mark) => mark.kind === 'death')).toBe(true);
    // p3 行动结束后进入新一轮，标记过期。
    must(state, { type: 'le', to: c('1b') });
    expect(getActiveBoardMarks(state)).toHaveLength(0);
    expect(current(state)).toBe('p1');
  });

  it('范围技能攻击的每个覆盖格都会记录「×」标记，并随一轮结束过期', () => {
    const state = started([
      { skillId: 'heavyStrike', at: '3c' },
      { skillId: 'goldenBlade', at: '1a' },
    ]);
    // 重击覆盖 3c 周围 8 格（不含自己格）。
    must(state, { type: 'heavyStrike' });
    const attacks = getActiveBoardMarks(state).filter((mark) => mark.kind === 'attack');
    expect(attacks).toHaveLength(8);
    expect(attacks.every((mark) => mark.scope === 'main' && mark.expiresAtTurn === 4)).toBe(true);

    // p2 的回合与 p1 的下一次行动仍可见；p1 行动后标记过期。
    must(state, { type: 'le', to: c('1b') });
    expect(getActiveBoardMarks(state).some((mark) => mark.kind === 'attack')).toBe(true);
    must(state, { type: 'le', to: c('3b') });
    expect(getActiveBoardMarks(state)).toHaveLength(0);
  });

  it('死斗 2×2 中的攻击标记使用死斗棋盘范围，不与主棋盘混淆', () => {
    const state = started(
      [
        { skillId: 'domain', at: '3c' },
        { skillId: 'goldenBlade', at: '3d' },
      ],
      6,
    );
    // p1 发动领域进入死斗。
    must(state, { type: 'domain' });
    expect(state.phase).toBe('duel');
    expect(state.duel?.stage).toBe('picking');
    // 2×2 秘密选位：p1 1a，p2 2b。
    expect(pickStartPosition(state, 'p1', c('1a')).ok).toBe(true);
    expect(pickStartPosition(state, 'p2', c('2b')).ok).toBe(true);
    expect(state.duel?.stage).toBe('active');

    // p1 普通攻击自己所在的空格 1a（p2 在 2b，不受影响）：p1 阵亡，p2 获胜。
    must(state, { type: 'normalAttack', target: c('1a') });
    expect(state.phase).toBe('gameOver');
    expect(p(state, 'p1').alive).toBe(false);
    const marks = getActiveBoardMarks(state);
    expect(marks).toContainEqual({
      kind: 'attack',
      scope: 'duel',
      coord: c('1a'),
      expiresAtTurn: 3,
    });
    expect(marks).toContainEqual({
      kind: 'death',
      scope: 'duel',
      coord: c('1a'),
      playerId: 'p1',
      expiresAtTurn: 3,
    });
    expect(marks.every((mark) => mark.scope === 'duel')).toBe(true);
  });

  it('回放快照保留与局内一致的公开标记，回放棋盘显示攻击「×」与阵亡玩家位置', () => {
    const state = started([
      { skillId: 'goldenBlade', at: '3c' },
      { skillId: 'goldenBlade', at: '3d' },
      { skillId: 'goldenBlade', at: '1a' },
    ]);

    // p1 击杀 p2：该步回放快照包含攻击「×」与阵亡位置标记。
    must(state, { type: 'normalAttack', target: c('3d') });
    const killStep = state.replay[state.replay.length - 1];
    expect(killStep.snapshot.boardMarks).toContainEqual({
      kind: 'attack',
      scope: 'main',
      coord: c('3d'),
      expiresAtTurn: 4,
    });
    expect(killStep.snapshot.boardMarks).toContainEqual({
      kind: 'death',
      scope: 'main',
      coord: c('3d'),
      playerId: 'p2',
      expiresAtTurn: 4,
    });

    const killMarks = replayMarksForSnapshot(killStep.snapshot, false);
    expect(killMarks?.attacks.has('3d')).toBe(true);
    expect(killMarks?.deaths.get('3d')?.map((item) => item.name)).toEqual(['玩家2']);
    const replayHtml = renderReplayBoard(killStep.snapshot, killMarks);
    expect(replayHtml).toContain('cell-attack-mark');
    expect(replayHtml).toContain('token--fallen');
    expect(replayHtml).toContain('has-death-mark');

    // 击杀奖励的额外行动（p1 放弃学习并「了」到 3b）后的快照仍保留标记（完整显示一轮）。
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'le', to: c('3b') });
    const nextStep = state.replay[state.replay.length - 1];
    expect(nextStep.snapshot.boardMarks.length).toBeGreaterThan(0);
    expect(replayMarksForSnapshot(nextStep.snapshot, false)?.attacks.has('3d')).toBe(true);
    expect(nextStep.snapshot.players.find((player) => player.id === 'p3')?.alive).toBe(true);

    // 下一位存活玩家 p3 行动结束后快照中的标记过期，回放棋盘不再显示「×」。
    must(state, { type: 'le', to: c('1b') });
    const expiredStep = state.replay[state.replay.length - 1];
    expect(expiredStep.snapshot.boardMarks).toHaveLength(0);
    expect(replayMarksForSnapshot(expiredStep.snapshot, false)).toBeUndefined();
    expect(renderReplayBoard(expiredStep.snapshot, undefined)).not.toContain('cell-attack-mark');
  });
});

describe('v1.3 · 搜区次数限制（每位玩家一局最多 5 次）', () => {
  it('每位玩家初始 5 次搜区；成功搜区扣 1 次，非法目标不扣次数', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    expect(SEARCH_AREA_LIMIT).toBe(5);
    expect(p(state, 'p1').searchUsesLeft).toBe(5);
    expect(p(state, 'p2').searchUsesLeft).toBe(5);
    expect(buildObservation(state, 'p1').self.searchUsesLeft).toBe(5);

    // 非法目标（自己）不消耗次数，也不推进回合。
    const bad = attempt(state, { type: 'searchArea', targetId: 'p1' });
    expect(bad.ok).toBe(false);
    expect(p(state, 'p1').searchUsesLeft).toBe(5);
    expect(current(state)).toBe('p1');

    must(state, { type: 'searchArea', targetId: 'p2' });
    expect(p(state, 'p1').searchUsesLeft).toBe(4);
    expect(p(state, 'p2').searchUsesLeft).toBe(5);
    expect(buildObservation(state, 'p1').self.searchUsesLeft).toBe(4);
    expect(buildObservation(state, 'p2').self.searchUsesLeft).toBe(5);
  });

  it('每局第 6 次搜区被拒绝且不消耗回合/日志/回放，新对局重置为 5 次', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'goldenBlade', at: '6f' },
    ]);
    for (let i = 0; i < 5; i += 1) {
      expect(current(state)).toBe('p1');
      must(state, { type: 'searchArea', targetId: 'p2' });
      expect(p(state, 'p1').searchUsesLeft).toBe(4 - i);
      expect(current(state)).toBe('p2');
      must(state, { type: 'searchArea', targetId: 'p1' });
      expect(p(state, 'p2').searchUsesLeft).toBe(4 - i);
    }
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').searchUsesLeft).toBe(0);
    expect(p(state, 'p2').searchUsesLeft).toBe(0);

    const logsBefore = state.publicLog.length;
    const replayBefore = state.replay.length;
    const nextLogIdBefore = state.nextLogId;
    const fail = attempt(state, { type: 'searchArea', targetId: 'p2' });
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.error).toContain('每位玩家一局最多使用 5 次');
    expect(current(state)).toBe('p1');
    expect(p(state, 'p1').searchUsesLeft).toBe(0);
    expect(state.publicLog.length).toBe(logsBefore);
    expect(state.replay.length).toBe(replayBefore);
    expect(state.nextLogId).toBe(nextLogIdBefore);

    const fresh = createGame({
      players: [
        { name: '甲', skillId: 'bow' },
        { name: '乙', skillId: 'goldenBlade' },
      ],
    });
    expect(fresh.players.every((player) => player.searchUsesLeft === 5)).toBe(true);
  });

  it('AI 搜区次数用完后不再选择搜区，紧急回退也不包含搜区', () => {
    const state = started([
      { name: 'AI', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    const obs = buildObservation(state, 'p1');
    expect(obs.self.searchUsesLeft).toBe(5);
    obs.self.searchUsesLeft = 0;

    for (const value of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      for (const difficulty of ['normal', 'hard'] as const) {
        const action = chooseAction(obs, () => value, difficulty);
        expect(action.type).not.toBe('searchArea');
      }
    }
    expect(emergencyActions(obs).some((action) => action.type === 'searchArea')).toBe(false);

    // 还有次数时，位置未知的普通难度仍会优先搜区。
    const freshObs = buildObservation(state, 'p1');
    expect(chooseAction(freshObs, () => 0.5, 'normal')).toEqual({
      type: 'searchArea',
      targetId: 'p2',
    });
  });
});
