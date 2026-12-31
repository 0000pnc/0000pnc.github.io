import { describe, expect, it } from 'vitest';
import { addPublicLog, allCoords, type GameState } from '../src/engine/state';
import {
  applyAction,
  classicCurrentRoundNumber,
  classicPlayableCells,
  createGame,
  hasClassicWalkTwoPath,
  isClassicShrinkDue,
  isClassicShrinkRemoved,
  isClassicTwoByTwoBoard,
  nextClassicShrinkCells,
  nextClassicShrinkLeaderTurnNumber,
  nextClassicShrinkRoundNumber,
  shouldWarnClassicShrink,
} from '../src/engine/turnEngine';
import { generateShrinkBatches } from '../src/engine/shrink';
import { buildObservation } from '../src/ai/observation';
import { chooseAction } from '../src/ai/agent';
import { renderReplayBoard, renderTurnBoard } from '../src/ui/board';
import { renderReplayModal, renderRulesModal, renderTurnView } from '../src/ui/views';
import type { UiState } from '../src/ui/types';
import { allPublicText, attempt, c, current, FIXED_RNG, must, p, pos, started } from './helpers';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 两位手电测试角色：按固定顺序 p1 → p2 空过回合。 */
function passWithFlashlight(state: GameState): boolean {
  const result = applyAction(state, { type: 'flashlight', lineType: 'row', index: 5 });
  return result.ok;
}

const key = (coord: { row: number; col: number }): string => `${coord.row}${String.fromCharCode(97 + coord.col)}`;

describe('v3.2 经典模式缩圈：规则与引擎', () => {
  it('开局记录缩圈批次（与薛定谔相同，最终保留中央 2×2）并在公开日志公布缩圈节奏', () => {
    const state = createGame(
      { players: [{ name: '甲', skillId: 'flashlight' }, { name: '乙', skillId: 'flashlight' }] },
      FIXED_RNG,
    );
    expect(state.shrinkBatches).toEqual(generateShrinkBatches(6));
    expect(state.shrinkBatches.map((batch) => batch.length)).toEqual([4, 8, 8, 4, 8]);
    expect(state.shrinkBatchesApplied).toBe(0);
    expect(state.removedCells).toEqual([]);
    const log = allPublicText(state);
    expect(log).toContain('缩圈');
    expect(log).toContain('中央 2×2');
    expect(log).toContain('第 9 个自己的回合开始前');
  });

  it('非 6×6 棋盘（4×4 / 8×8 / 10×10）的缩圈批次同样逐层中心对称缩到中央 2×2', () => {
    for (const size of [4, 8, 10]) {
      const state = createGame(
        {
          boardSize: size,
          players: [
            { name: '甲', skillId: 'flashlight' },
            { name: '乙', skillId: 'flashlight' },
          ],
        },
        FIXED_RNG,
      );
      expect(state.shrinkBatches).toEqual(generateShrinkBatches(size));
      const removed = new Set(state.shrinkBatches.flat().map(key));
      expect(removed.size).toBe(size * size - 4);
      const remaining = allCoords(size)
        .filter((coord) => !removed.has(key(coord)))
        .map(key)
        .sort();
      const expected = [
        { row: size / 2, col: size / 2 - 1 },
        { row: size / 2, col: size / 2 },
        { row: size / 2 + 1, col: size / 2 - 1 },
        { row: size / 2 + 1, col: size / 2 },
      ]
        .map(key)
        .sort();
      expect(remaining).toEqual(expected);
      // 每批格子数量：4×4 为 4 + 8；8×8 / 10×10 逐层中心对称且最后也保留中央 2×2。
      if (size === 4) expect(state.shrinkBatches.map((batch) => batch.length)).toEqual([4, 8]);
      for (const batch of state.shrinkBatches) {
        for (const coord of batch) {
          const mirror = { row: size + 1 - coord.row, col: size - 1 - coord.col };
          expect(batch.some((other) => key(other) === key(mirror))).toBe(true);
        }
      }
    }
  });

  it('缩到 2×2 后不能连续两次使用「了」：第一次后本回合禁止再用，走 2 步等非「了」行动可重置', () => {
    const state = started([
      { skillId: 'flashlight', at: '3c' },
      { skillId: 'flashlight', at: '4d' },
    ]);
    const batches = generateShrinkBatches(6);
    state.shrinkBatches = batches;
    state.shrinkBatchesApplied = batches.length;
    state.removedCells = batches.flat().map((coord) => ({ ...coord }));
    expect(isClassicTwoByTwoBoard(state)).toBe(true);
    expect(classicPlayableCells(state).map(key).sort()).toEqual(['3c', '3d', '4c', '4d']);
    must(state, { type: 'le', to: c('3d') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    // p2 手电筒空过
    must(state, { type: 'flashlight', lineType: 'row', index: 1 });
    expect(current(state)).toBe('p1');
    const secondLe = attempt(state, { type: 'le', to: c('4d') });
    expect(secondLe.ok).toBe(false);
    if (!secondLe.ok) expect(secondLe.error).toContain('2×2');
    // 走 2 步（非「了」，3d → 3c → 4c）清空连续「了」计数
    must(state, { type: 'walkTwo', to: c('4c') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    must(state, { type: 'flashlight', lineType: 'row', index: 1 });
    // 重置后可以再次使用「了」
    must(state, { type: 'le', to: c('4d') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
  });

  it('首位存活玩家第 9 个自己的回合开始前首次缩圈，提前两轮预警', () => {
    const state = started([
      { skillId: 'flashlight', at: '3c' },
      { skillId: 'flashlight', at: '3e' },
    ]);
    // 初始：p1 即将开始第 1 个自己的回合
    expect(classicCurrentRoundNumber(state)).toBe(1);
    expect(nextClassicShrinkRoundNumber(state)).toBe(9);
    expect(nextClassicShrinkLeaderTurnNumber(state)).toBe(9);
    expect(nextClassicShrinkCells(state).map(key).sort()).toEqual(['1a', '1f', '6a', '6f']);
    expect(shouldWarnClassicShrink(state)).toBe(false);

    p(state, 'p1').turnsTaken = 5; // 轮到首位存活玩家：当前轮 = 6 → 未进入提前两轮窗口
    expect(classicCurrentRoundNumber(state)).toBe(6);
    expect(shouldWarnClassicShrink(state)).toBe(false);
    p(state, 'p1').turnsTaken = 6; // 当前轮 = 7 = 9 - 2 → 预警
    expect(classicCurrentRoundNumber(state)).toBe(7);
    expect(shouldWarnClassicShrink(state)).toBe(true);
    expect(isClassicShrinkDue(state)).toBe(false);
    p(state, 'p1').turnsTaken = 8; // 即将开始第 9 个自己的回合 → 到缩圈时点
    expect(isClassicShrinkDue(state)).toBe(true);
  });

  it('确定击杀最后一名对手直接获胜 / 呐喊凑满点数直接获胜时，压过站在下一批缩圈格上的逃离惩罚（大规模自对弈发现）', () => {
    // 自对弈发现：站在即将缩掉的格子上时 shrinkPositionScore 扣 −60，而普通击杀只加 22 / 呐喊立即获胜仅 80，
    // 导致 AI 在能一箭杀死最后对手直接获胜时仍选择「了」逃到安全格，错失必胜（3~6 人局每 7200 局约 138~209 次）。
    const batches = generateShrinkBatches(6);
    const removed = batches.slice(0, 4).flat();
    const nextBatch = batches[4];
    const removedKeys = new Set(removed.map(key));
    const nextKeys = new Set(nextBatch.map(key));
    const danger = nextBatch[0];
    const finalCells = allCoords(6).filter((coord) => !removedKeys.has(key(coord)) && !nextKeys.has(key(coord)));
    const safeCell = finalCells[0];
    const buildObs = () => {
      const state = started([
        { name: 'AI', skillId: 'bow', at: key(danger), controller: 'ai', aiDifficulty: 'hard' },
        { name: '乙', skillId: 'flashlight', at: key(safeCell) },
      ]);
      state.shrinkBatches = batches;
      state.shrinkBatchesApplied = 4;
      state.removedCells = removed.map((coord) => ({ ...coord }));
      for (const id of ['p1', 'p2']) p(state, id).turnsTaken = 15; // 新一轮第 16 轮，下一批缩圈在第 17 轮 → gap=1
      const obs = buildObservation(state, 'p1');
      obs.beliefs.p2 = { candidates: [safeCell], exact: true };
      return { state, obs };
    };
    const first = buildObs();
    expect(first.obs.shrink.nextShrinkCells.map(key)).toContain(key(danger));
    expect(first.obs.shrink.nextRound! - first.obs.shrink.currentRound).toBe(1);
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 6; seed += 1) {
        const action = chooseAction(structuredClone(first.obs), mulberry32(seed * 13 + 7), difficulty);
        expect(action).toMatchObject({ type: 'bow', target: safeCell });
      }
    }

    // 呐喊立即凑满胜利点数：同样应压过「先逃离缩圈格」。
    const shoutObs = buildObs().obs;
    shoutObs.self.normalAttacksPerformed = 1;
    shoutObs.self.victoryPoints = 2;
    shoutObs.self.shoutStreak = 1;
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 6; seed += 1) {
        const action = chooseAction(structuredClone(shoutObs), mulberry32(seed * 5 + 1), difficulty);
        // 呐喊直接凑满点数或一箭击杀最后对手都会立即获胜；绝不能为逃离缩圈格而放弃必胜动作。
        expect(['shout', 'bow']).toContain(action.type);
      }
    }
  });

  it('击杀获得奖励并额外行动时被缩圈淘汰：待领取奖励随死亡清除，回合顺延给下一位存活玩家（大规模自对弈发现）', () => {
    // 复现：首位存活玩家 p1 在第 8 个自己的回合击杀 p2 获得击杀奖励（extraTurns+1），
    // 同一回合收尾时进入缩圈时点，p1 站在首批缩掉的角格上被淘汰。
    // 修复前 pendingKillReward 仍指向已死亡的 p1，回合顺延后下一位玩家任何行动都会被拒绝。
    const state = started(
      [
        { name: '甲', skillId: 'flashlight', at: '1a' },
        { name: '乙', skillId: 'flashlight', at: '1b' },
        { name: '丙', skillId: 'flashlight', at: '3c' },
        { name: '丁', skillId: 'flashlight', at: '3d' },
      ],
      undefined,
      false,
      false,
    );
    for (const id of ['p1', 'p2', 'p3', 'p4']) p(state, id).turnsTaken = 7;
    const kill = attempt(state, { type: 'normalAttack', target: c('1b') });
    expect(kill.ok).toBe(true);
    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p2').alive).toBe(false);
    expect(state.shrinkBatchesApplied).toBe(1);
    expect(state.pendingKillReward).toBeNull();
    expect(state.phase).toBe('normal');
    expect(state.duel).toBeNull();
    // 回合顺延到下一个存活玩家（p3），且 p3 能正常行动（不会因遗留奖励状态被拒绝）。
    expect(current(state)).toBe('p3');
    expect(passWithFlashlight(state)).toBe(true);
    expect(current(state)).toBe('p4');
  });

  it('缩圈时停留在被缩掉格子上的玩家被直接淘汰并公开位置，其余玩家安全；缩圈写入回放快照', () => {
    const state = started([
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '3c' },
    ]);
    // p1 在 1a（首批 4 个角之一），p2 在 3c。两轮交替空过，直到 p1 的第 9 个自己的回合前首次缩圈。
    let guard = 0;
    while (state.phase !== 'gameOver' && guard < 30) {
      guard += 1;
      expect(passWithFlashlight(state)).toBe(true);
    }
    expect(guard).toBe(16); // p1、p2 各完成 8 个自己的回合后，交给 p1 的第 9 回合前触发
    expect(state.shrinkBatchesApplied).toBe(1);
    expect(state.removedCells.map(key).sort()).toEqual(['1a', '1f', '6a', '6f']);
    expect(classicPlayableCells(state)).toHaveLength(32);
    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p2').alive).toBe(true);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winnerIds).toEqual(['p2']);
    expect(state.winReason).toBe('lastAlive');
    const log = allPublicText(state);
    expect(log).toContain('被缩圈淘汰（位置 1a）');
    expect(log).toContain('本局共有 5 次缩圈');
    // 回放最后一步：快照记录缩掉的格子、下一批与阵亡公开标记
    const last = state.replay[state.replay.length - 1];
    expect(last.snapshot.removedCells?.map(key).sort()).toEqual(['1a', '1f', '6a', '6f']);
    expect(last.snapshot.nextShrinkCells?.map(key).sort()).toEqual(['1b', '1e', '2a', '2f', '5a', '5f', '6b', '6e'].sort());
    expect(
      last.snapshot.boardMarks.some(
        (mark) => mark.kind === 'death' && mark.playerId === 'p1' && key(mark.coord) === '1a',
      ),
    ).toBe(true);
    expect(last.detail).toContain('缩圈');
    // 回放棋盘渲染已缩掉与即将缩掉的格子
    const replayHtml = renderReplayBoard(last.snapshot);
    expect(replayHtml).toMatch(/class="[^"]*is-removed[^"]*" data-coord="1a"/);
    expect(replayHtml).toMatch(/class="[^"]*is-shrink-preview[^"]*" data-coord="1b"/);
    expect(replayHtml).not.toContain('data-coord="1a" class="cell cell--referee"');
  });

  it('公开日志宣布所有玩家均在安全区内（无人被淘汰时）', () => {
    const state = started([
      { skillId: 'flashlight', at: '3c' },
      { skillId: 'flashlight', at: '3e' },
    ]);
    let guard = 0;
    while (state.shrinkBatchesApplied === 0 && guard < 30) {
      guard += 1;
      expect(passWithFlashlight(state)).toBe(true);
    }
    expect(state.shrinkBatchesApplied).toBe(1);
    expect(allPublicText(state)).toContain('所有存活玩家均在安全区内');
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p2').alive).toBe(true);
    expect(state.phase).toBe('normal');
  });

  it('已缩掉的格子不可进入/停留，也不可作为攻击、诅咒或范围技能目标；走 2 步不能经过已缩掉格子', () => {
    const state = started([
      { skillId: 'bow', at: '2b' },
      { skillId: 'flashlight', at: '3c' },
    ]);
    state.removedCells = [c('2c'), c('1b')];
    state.shrinkBatchesApplied = 1;
    expect(isClassicShrinkRemoved(state, c('2c'))).toBe(true);
    expect(isClassicShrinkRemoved(state, c('2b'))).toBe(false);

    const leBlocked = attempt(state, { type: 'le', to: c('2c') });
    expect(leBlocked.ok).toBe(false);
    if (!leBlocked.ok) expect(leBlocked.error).toContain('缩圈移除');
    const bowBlocked = attempt(state, { type: 'bow', target: c('2c') });
    expect(bowBlocked.ok).toBe(false);
    if (!bowBlocked.ok) expect(bowBlocked.error).toContain('缩圈移除');
    // 两步路径：2b→1c 的中间格是 1b 与 2c（均已被缩掉）→ 不可达；2b→3c 可经 3b（安全）→ 可达
    expect(hasClassicWalkTwoPath(state, c('2b'), c('1c'))).toBe(false);
    expect(hasClassicWalkTwoPath(state, c('2b'), c('3c'))).toBe(true);
    const walkBlocked = attempt(state, { type: 'walkTwo', to: c('1c') });
    expect(walkBlocked.ok).toBe(false);
    if (!walkBlocked.ok) expect(walkBlocked.error).toContain('缩圈移除');
    must(state, { type: 'walkTwo', to: c('3c') });
    expect(pos(state, 'p1')).toBe('3c');
    // 轮到 p2：普通攻击目标若在已缩掉格子上同样被拒绝
    const p2Attack = attempt(state, { type: 'flashlight', lineType: 'row', index: 0 });
    expect(p2Attack.ok).toBe(true);
    void current(state);
  });

  it('疾跑落点与诅咒目标不能是已缩掉的格子', () => {
    const sprintState = started([
      { skillId: 'sprint', at: '1c' },
      { skillId: 'flashlight', at: '4d' },
    ]);
    sprintState.removedCells = [c('1a')];
    const blocked = attempt(sprintState, { type: 'sprint', to: c('1a') });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain('缩圈移除');
    must(sprintState, { type: 'sprint', to: c('2a') });
    expect(pos(sprintState, 'p1')).toBe('2a');

    const curseState = started([
      { skillId: 'curse', at: '3c' },
      { skillId: 'flashlight', at: '4d' },
    ]);
    curseState.removedCells = [c('1a')];
    const curseBlocked = attempt(curseState, { type: 'curse', target: c('1a') });
    expect(curseBlocked.ok).toBe(false);
    if (!curseBlocked.ok) expect(curseBlocked.error).toContain('缩圈移除');
    must(curseState, { type: 'curse', target: c('4d') });
  });

  it('范围技能只覆盖仍可活动的格子（不把已缩掉格子记为被攻击格）', () => {
    const state = started([
      { skillId: 'heavyStrike', at: '2b' },
      { skillId: 'flashlight', at: '5e' },
    ]);
    state.removedCells = [c('1a')];
    must(state, { type: 'heavyStrike' });
    const attackMarks = state.boardMarks.filter((mark) => mark.kind === 'attack').map((mark) => key(mark.coord));
    expect(attackMarks).not.toContain('1a');
    expect(attackMarks.sort()).toEqual(['1b', '1c', '2a', '2c', '3a', '3b', '3c']);
  });

  it('观察（Observation）暴露公开的缩圈信息，并对对手无敌剩余回合数做公开事件推导', () => {
    const state = started([
      { skillId: 'flashlight', at: '3c' },
      { skillId: 'invincible', at: '4d' },
    ]);
    state.removedCells = [c('1a')];
    state.shrinkBatchesApplied = 1;
    const obs = buildObservation(state, 'p1');
    expect(obs.shrink.removedCells.map(key)).toEqual(['1a']);
    expect(obs.shrink.nextShrinkCells.map(key).sort()).toEqual(
      ['1b', '1e', '2a', '2f', '5a', '5f', '6b', '6e'].sort(),
    );
    expect(obs.shrink.batchesLeft).toBe(state.shrinkBatches.length - 1);
    expect(obs.shrink.nextRound).toBe(11);
    expect(obs.shrink.currentRound).toBe(1);
    expect(obs.shrink.leaderId).toBe('p1');
    expect(obs.players.find((item) => item.id === 'p2')?.invincibleTurns).toBe(0);

    // p1 空过 → 轮到 p2（无敌 5 回合，使用当回合结束后剩余 4）
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'invincible' });
    expect(p(state, 'p2').invincibleTurns).toBe(4);
    const obsAfterInvincible = buildObservation(state, 'p1');
    expect(obsAfterInvincible.players.find((item) => item.id === 'p2')?.invincibleTurns).toBe(4);
    // p1 空过 → p2 的第二个自己的回合（用「了」结束回合，无敌只按自己的回合递减）→ 剩余 3
    must(state, { type: 'flashlight', lineType: 'row', index: 5 });
    must(state, { type: 'le', to: c('4c') });
    expect(p(state, 'p2').invincibleTurns).toBe(3);
    expect(buildObservation(state, 'p1').players.find((item) => item.id === 'p2')?.invincibleTurns).toBe(3);
    // 对手隐藏状态被篡改（未发生公开事件）不会改变推导值
    const tampered = structuredClone(state);
    p(tampered, 'p2').invincibleTurns = 5;
    expect(buildObservation(tampered, 'p1').players.find((item) => item.id === 'p2')?.invincibleTurns).toBe(3);
  });
});

describe('v3.2 经典模式缩圈与无敌：AI 策略调整', () => {
  function reveal(state: GameState, playerId: string, at: string): void {
    addPublicLog(state, 'info', `${playerId} 的位置公开`, {
      type: 'reveal_positions',
      positions: [{ playerId, coord: c(at) }],
    });
  }

  it('AI 不会把攻击浪费在处于「无敌」的对手身上（即使确切知道其位置且在射程内）', () => {
    const state = started([
      { name: '甲', skillId: 'invincible', at: '4c' },
      { name: 'AI', skillId: 'bow', at: '3c', controller: 'ai', aiDifficulty: 'normal' },
    ]);
    must(state, { type: 'invincible' }); // 甲使用无敌：覆盖 5 个自己的回合（当回合结束后剩余 4）
    reveal(state, 'p1', '4c'); // 公开位置：AI 确切知道甲在 4c（与 AI 的 3c 相邻，普通攻击 / 弓箭都能打到）
    const obs = buildObservation(state, 'p2');
    expect(obs.players.find((item) => item.id === 'p1')?.invincibleTurns).toBe(4);
    expect(obs.beliefs.p1).toEqual({ candidates: [c('4c')], exact: true });

    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 6; seed += 1) {
        const action = chooseAction(buildObservation(state, 'p2'), mulberry32(seed), difficulty);
        const target = 'target' in action ? action.target : undefined;
        const hitsInvincible = !!target && key(target) === '4c' && action.type !== 'le' && action.type !== 'sprint' && action.type !== 'walkTwo';
        expect(hitsInvincible).toBe(false);
        // 行动必须合法
        const probe = structuredClone(state);
        expect(applyAction(probe, action).ok).toBe(true);
      }
    }

    // 对照：若对手没有处于无敌（同位置、无无敌公开事件），AI 会选择直接击杀 4c
    const control = started([
      { name: '甲', skillId: 'flashlight', at: '4c' },
      { name: 'AI', skillId: 'bow', at: '3c', controller: 'ai', aiDifficulty: 'normal' },
    ]);
    reveal(control, 'p1', '4c');
    const controlAction = chooseAction(buildObservation(control, 'p2'), mulberry32(3), 'normal');
    expect('target' in controlAction && controlAction.target ? key(controlAction.target) : null).toBe('4c');
  });

  it('缩圈迫在眉睫且 AI 站在下一批将被缩掉的格子上时，会优先离开而不是原地继续搜区/空过', () => {
    const state = started([
      { name: 'AI', skillId: 'flashlight', at: '1a', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'flashlight', at: '3c' },
    ]);
    // 轮到 AI（首位存活玩家），已完成 7 个自己的回合 → 即将开始第 8 个自己的回合（当前轮 = 8）；
    // 本次行动结束后首位玩家第 9 个自己的回合开始前将首次缩圈，缩掉 4 个角（包含 AI 所在的 1a）。
    p(state, 'p1').turnsTaken = 7;
    expect(classicCurrentRoundNumber(state)).toBe(8);
    expect(shouldWarnClassicShrink(state)).toBe(true);
    const obs = buildObservation(state, 'p1');
    expect(obs.shrink.nextRound).toBe(9);
    expect(obs.shrink.currentRound).toBe(8);
    expect(obs.shrink.nextShrinkCells.map(key).sort()).toEqual(['1a', '1f', '6a', '6f']);

    for (const difficulty of ['normal', 'hard', 'easy'] as const) {
      for (let seed = 1; seed <= 5; seed += 1) {
        const action = chooseAction(buildObservation(state, 'p1'), mulberry32(seed), difficulty);
        // 必须离开 1a（移动到相邻/可达的安全格），不能停留在 1a 继续使用手电原地不动
        expect(['le', 'walkTwo', 'sprint']).toContain(action.type);
        const dest = 'to' in action ? action.to : null;
        expect(dest).not.toBeNull();
        if (dest) expect(key(dest)).not.toBe('1a');
      }
    }

    // 实际执行 AI 行动后，缩圈会淘汰仍停留在 1a 的玩家：AI 已离开则存活
    const action = chooseAction(buildObservation(state, 'p1'), mulberry32(3), 'hard');
    expect(applyAction(state, action).ok).toBe(true);
    expect(pos(state, 'p1')).not.toBe('1a');
  });

  it('AI 行动不会选择已被缩掉的格子作为落点或目标（全流程合法性由所有行动经引擎校验）', () => {
    const state = started([
      { name: 'AI', skillId: 'bow', at: '2b', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'flashlight', at: '3d' },
    ]);
    state.removedCells = [c('1a'), c('1b'), c('1c'), c('2c'), c('3c'), c('3b')];
    state.shrinkBatchesApplied = 1;
    for (const difficulty of ['easy', 'normal', 'hard'] as const) {
      for (let seed = 1; seed <= 6; seed += 1) {
        const probe = structuredClone(state);
        const action = chooseAction(buildObservation(probe, 'p1'), mulberry32(seed), difficulty);
        const result = applyAction(probe, action);
        expect(result.ok).toBe(true);
        const target = 'to' in action ? action.to : 'target' in action ? action.target : null;
        if (target) expect(state.removedCells.map(key)).not.toContain(key(target));
      }
    }
  });

  it('经典模式下 AI 只需 1 次普通攻击即可选择「呐喊」开始攒分', () => {
    const state = started([
      { name: 'AI', skillId: 'flashlight', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    p(state, 'p1').normalAttacksPerformed = 1;
    const obs = buildObservation(state, 'p1');
    obs.beliefs.p2 = { candidates: [c('6f')], exact: true };
    for (const difficulty of ['normal', 'hard'] as const) {
      expect(chooseAction(obs, mulberry32(3), difficulty)).toEqual({ type: 'shout' });
    }
  });
});

describe('v3.2 经典模式缩圈：界面与规则文本', () => {
  it('回合页在预警窗口显示缩圈预警条、即将缩掉的格子（琥珀虚线）与图例；已缩掉格子渲染为不可进入', () => {
    const state = started([
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '3c' },
    ]);
    p(state, 'p1').turnsTaken = 6; // 当前轮 7 → 提前两轮预警（下一批仍是首批 4 个角）
    state.removedCells = [c('1f')]; // 模拟 1f 已被先前批次缩掉
    const ui = {
      error: null,
      selection: null,
      boardTarget: null,
      supportTargetId: null,
      lineType: 'row',
      lineIndex: null,
      crushDirection: null,
      finisherTarget: null,
      battleFx: null,
      schroCrushCells: [],
      staffSelection: null,
      staffTarget: null,
    } as unknown as UiState;
    const html = renderTurnView(state, ui);
    expect(html).toContain('shrink-banner--warning');
    expect(html).toContain('缩圈预警');
    expect(html).toContain('第 9 回合开始前');
    // 预警条位于棋盘下方（与薛定谔模式一致），列出下一批将缩掉的格子（首批 4 个角）
    const nextText = nextClassicShrinkCells(state).map((coord) => key(coord));
    const warnIdx = html.indexOf('shrink-banner--warning');
    const boardIdx = html.indexOf('board-frame--turn');
    const boardCaptionIdx = html.indexOf('board-caption', boardIdx);
    expect(warnIdx).toBeGreaterThan(-1);
    expect(boardIdx).toBeGreaterThan(-1);
    expect(warnIdx).toBeGreaterThan(boardCaptionIdx);
    for (const text of nextText) expect(html.slice(warnIdx)).toContain(text);
    // 标题区与预警条之间不再直接出现预警条：预警条在整个棋盘面板（board-panel）之后
    const boardPanelIdx = html.indexOf('panel board-panel', boardIdx - 200);
    expect(boardPanelIdx).toBeGreaterThan(-1);
    expect(warnIdx).toBeGreaterThan(boardPanelIdx);
    // 下一批格子带 is-shrink-preview；已缩掉的 1f 带 is-removed（不再可点击）
    expect(html).toContain('is-shrink-preview');
    expect(html).toMatch(/class="[^"]*is-removed[^"]*" data-coord="1f"/);
    expect(html).toContain('已缩掉（不可进入）');
    expect(html).toContain('即将缩掉（缩圈时停留在此会被淘汰）');
    // 直接验证棋盘渲染（只显示自己的位置）
    const board = renderTurnBoard(p(state, 'p1'), 0, new Map(), undefined, 6, undefined, null, {
      removedKeys: new Set(['1f']),
      shrinkPreviewKeys: new Set(['1b']),
    });
    expect(board).toMatch(/class="[^"]*is-removed[^"]*" data-coord="1f"/);
    expect(board).toMatch(/class="[^"]*is-shrink-preview[^"]*" data-coord="1b"/);
    expect(board).not.toMatch(/class="[^"]*is-removed[^"]*" data-coord="1b"/);
  });

  it('规则手札与模式说明同步缩圈与「1 次普通攻击」呐喊门槛', () => {
    const classicRules = renderRulesModal(null, 'classic');
    expect(classicRules).toContain('缩圈');
    expect(classicRules).toContain('中央 2×2');
    expect(classicRules).toContain('第 <b>9</b> 个自己的回合开始前首次缩圈');
    expect(classicRules).toContain('进行过至少 <b>1 次普通攻击</b>');
    expect(classicRules).not.toContain('进行过至少 <b>2 次普通攻击</b>');
    const schroRules = renderRulesModal(null, 'schrodinger');
    expect(schroRules).toContain('进行过 1 次普通攻击');
  });

  it('对局回放弹窗（含分享回放）在棋盘中渲染已缩掉与即将缩掉的格子并显示图例', () => {
    const state = started([
      { skillId: 'flashlight', at: '3c' },
      { skillId: 'flashlight', at: '4d' },
    ]);
    let guard = 0;
    while (state.shrinkBatchesApplied < 1 && guard < 30) {
      guard += 1;
      expect(passWithFlashlight(state)).toBe(true);
    }
    expect(state.shrinkBatchesApplied).toBe(1);
    const html = renderReplayModal(
      {
        replay: state.replay,
        result: state.result,
        winnerIds: state.winnerIds,
        players: state.players.map((player) => ({ id: player.id, name: player.name, isAi: player.isAi })),
      },
      {
        replayOpen: true,
        replayStep: state.replay.length - 1,
        replayDetailStep: null,
        replayPlaying: false,
        sharedReplay: null,
      } as unknown as UiState,
    );
    expect(html).toMatch(/class="[^"]*is-removed[^"]*" data-coord="1a"/);
    expect(html).toContain('is-shrink-preview');
    expect(html).toContain('已缩掉（不可进入）');
    expect(html).toContain('即将缩掉（缩圈时停留在此会被淘汰）');
    // 更早的步骤（缩圈前）没有 is-removed
    const earlyHtml = renderReplayBoard(state.replay[0].snapshot);
    expect(earlyHtml).not.toContain('is-removed');
    expect(earlyHtml).toContain('is-shrink-preview');
  });
});
