import { describe, expect, it } from 'vitest';
import { allCoords, coordKey } from '../src/engine/state';
import {
  SCHRODINGER_MAX_PLAYERS,
  SCHRODINGER_SKILL_POOL,
  type SchrodingerConfig,
  canStartSchrodingerAction,
  confirmSchrodingerTurn,
  createSchrodingerGame,
  generateShrinkBatches,
  getSchrodingerCurrentPlayer,
  getSchrodingerPrompt,
  isSchrodingerAiOnly,
  nextShrinkCells,
  nextShrinkLeaderTurnNumber,
  playableCells,
  safeCellCount,
  schrodingerLeLimit,
  shouldWarnShrink,
  startSchrodingerAction,
  startShrinkPending,
  submitSchrodingerAnswer,
  validateSchrodingerConfig,
  type SchrodingerState,
} from '../src/engine/schrodinger';
import {
  _schrodingerAiHelpers,
  chooseSchrodingerActionType,
  chooseSchrodingerPromptAnswer,
} from '../src/ai/schrodingerAi';
import {
  buildSchrodingerReplayViewFromState,
  renderPublicBoard,
  renderSchrodingerFinalView,
  renderSchrodingerReplayModal,
  renderSchrodingerTurnView,
} from '../src/ui/schrodingerViews';
import { renderBattleFxLayer } from '../src/ui/board';
import { buildSchroReplayBattleFx } from '../src/ui/modeFx';
import type { SchrodingerReplaySnapshot } from '../src/engine/schrodinger';
import type { UiState } from '../src/ui/types';
import { renderRulesModal } from '../src/ui/views';
import { c } from './helpers';

const FIXED_RNG = () => 0.999999999;

function answer(state: SchrodingerState, result: ReturnType<typeof chooseSchrodingerPromptAnswer>): void {
  const res = submitSchrodingerAnswer(state, result);
  if (!res.ok) throw new Error(`提交回答失败：${res.error}`);
}

function start(state: SchrodingerState, action: ReturnType<typeof chooseSchrodingerActionType>): void {
  if (!action) throw new Error('AI 未选择行动');
  const res = startSchrodingerAction(state, action);
  if (!res.ok) throw new Error(`开始行动失败：${res.error}`);
}

describe('v3.0 薛定谔模式：规则手札', () => {
  it('选择薛定谔模式时规则描述完全切换为该模式规则，并包含开篇提示', () => {
    const schroRules = renderRulesModal(null, 'schrodinger');
    expect(schroRules).toContain('建议先游玩普通模式后游玩该模式');
    expect(schroRules).toContain('薛定谔模式');
    expect(schroRules).toContain('可能位置集合');
    expect(schroRules).toContain('报告信息框');
    expect(schroRules).toContain('缩圈');
    expect(schroRules).toContain('3 个不同技能');
    expect(schroRules).toContain('2~8 人');
    expect(schroRules).toContain('没有「领域」与 2×2 死斗');
    expect(schroRules).toContain('没有击杀奖励');
    expect(schroRules).toContain('大压');
    expect(schroRules).not.toContain('footStrength');
    expect(schroRules).not.toContain('足力健');
    expect(schroRules).not.toContain('data-action="open-skill-detail"');
    expect(schroRules).not.toContain('隐藏位置');
    expect(schroRules).not.toContain('秘密选位');

    const classicRules = renderRulesModal(null, 'classic');
    expect(classicRules).toContain('足力健');
    expect(classicRules).toContain('秘密选位');
    expect(classicRules).not.toContain('建议先游玩普通模式后游玩该模式');
  });
});

describe('v3.0 薛定谔模式：配置与缩圈批次', () => {
  it('配置校验：2~8 人、每人 3 个不同技能、无领域、眩晕仅双人', () => {
    const base: SchrodingerConfig = {
      boardSize: 6,
      players: [
        { name: '甲', skillIds: ['bow', 'flashlight', 'curse'] },
        { name: '乙', skillIds: ['goldenBlade', 'sprint', 'spikes'] },
      ],
    };
    expect(validateSchrodingerConfig(base)).toBeNull();

    // 薛定谔模式技能池删除「足力健」与「领域」
    expect(SCHRODINGER_SKILL_POOL).not.toContain('footStrength');
    expect(SCHRODINGER_SKILL_POOL).not.toContain('domain');
    expect(SCHRODINGER_SKILL_POOL).toHaveLength(13);

    const badDomain = {
      ...base,
      players: [
        { name: '甲', skillIds: ['domain', 'flashlight', 'curse'] },
        { name: '乙', skillIds: ['goldenBlade', 'sprint', 'spikes'] },
      ],
    } as unknown as SchrodingerConfig;
    expect(validateSchrodingerConfig(badDomain)).toContain('领域');

    const badFoot = {
      ...base,
      players: [
        { name: '甲', skillIds: ['footStrength', 'flashlight', 'curse'] },
        { name: '乙', skillIds: ['goldenBlade', 'sprint', 'spikes'] },
      ],
    } as unknown as SchrodingerConfig;
    expect(validateSchrodingerConfig(badFoot)).toContain('足力健');

    const dup = {
      ...base,
      players: [
        { name: '甲', skillIds: ['bow', 'bow', 'curse'] },
        { name: '乙', skillIds: ['goldenBlade', 'sprint', 'spikes'] },
      ],
    } as SchrodingerConfig;
    expect(validateSchrodingerConfig(dup)).toContain('重复');

    const three = {
      ...base,
      players: [
        { name: '甲', skillIds: ['stun', 'flashlight', 'curse'] },
        { name: '乙', skillIds: ['goldenBlade', 'sprint', 'spikes'] },
        { name: '丙', skillIds: ['bow', 'flashlight', 'sprint'] },
      ],
    } as SchrodingerConfig;
    expect(validateSchrodingerConfig(three)).not.toBeNull();

    const eight: SchrodingerConfig = {
      boardSize: 6,
      players: Array.from({ length: SCHRODINGER_MAX_PLAYERS }, (_, i) => ({
        name: `玩家${i + 1}`,
        skillIds: ['bow', 'flashlight', 'curse'],
      })),
    };
    expect(validateSchrodingerConfig(eight)).toBeNull();

    const nine: SchrodingerConfig = {
      ...eight,
      players: [...eight.players, { name: '玩家9', skillIds: ['bow', 'flashlight', 'curse'] }],
    };
    expect(validateSchrodingerConfig(nine)).toContain('2~8');
  });

  it('缩圈批次：所有尺寸逐层缩到中央 2x2（6x6 为 4+8+8+4+8；4x4 为 4+8）', () => {
    const b6 = generateShrinkBatches(6);
    expect(b6.map((batch) => batch.length)).toEqual([4, 8, 8, 4, 8]);
    expect(b6[0].map((x) => `${x.row}${String.fromCharCode(97 + x.col)}`).sort()).toEqual(
      ['1a', '1f', '6a', '6f'].sort(),
    );
    expect(new Set(b6.flat().map((x) => `${x.row},${x.col}`)).size).toBe(32);

    const b4 = generateShrinkBatches(4);
    expect(b4.map((batch) => batch.length)).toEqual([4, 8]);
    expect(new Set(b4.flat().map((x) => `${x.row},${x.col}`)).size).toBe(12);
    for (const size of [6, 8, 10]) {
      const batches = generateShrinkBatches(size);
      const removed = new Set(batches.flat().map((x) => `${x.row},${x.col}`));
      expect(size * size - removed.size).toBe(4);
      // 最后剩下的一定是中央 2x2
      const remaining = allCoords(size).filter((x) => !removed.has(`${x.row},${x.col}`));
      expect(
        remaining.every(
          (x) =>
            x.row >= size / 2 &&
            x.row <= size / 2 + 1 &&
            x.col >= size / 2 - 1 &&
            x.col <= size / 2,
        ),
      ).toBe(true);
    }
  });
});

describe('v3.0 薛定谔模式：报告自洽、可能位置集合与错误惩罚', () => {
  it('大压报告 2a/3a/4a → 行动者可能位置只剩 1a、5a；其他人未命中', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['crush', 'flashlight', 'bow'], controller: 'human' },
          { name: '乙', skillIds: ['sprint', 'flashlight', 'bow'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p1');
    start(state, 'crush');
    let prompt = getSchrodingerPrompt(state)!;
    expect(prompt.kind).toBe('crushCells');
    answer(state, { kind: 'crushCells', cells: [c('2a'), c('3a'), c('4a')] });
    const p1 = state.players[0];
    const p2 = state.players[1];
    expect(p1.possible.map((x) => `${x.row}${String.fromCharCode(97 + x.col)}`).sort()).toEqual(['1a', '5a']);

    // 依次询问所有玩家是否在被攻击格（p1、p2 均报不在）
    prompt = getSchrodingerPrompt(state)!;
    expect(prompt.kind).toBe('cellPresence');
    answer(state, { kind: 'presence', inCells: false });
    prompt = getSchrodingerPrompt(state)!;
    expect(prompt.kind).toBe('cellPresence');
    answer(state, { kind: 'presence', inCells: false });
    expect(state.pending).toBeNull();
    expect(state.pendingTurnEnd).toBe(true);
    expect(p1.possible.map((x) => `${x.row}${String.fromCharCode(97 + x.col)}`).sort()).toEqual(['1a', '5a']);
    // p2 报告不在全部被攻击格 → 这些格子从 p2 可能集合中移除
    expect(p2.possible.some((x) => ['2a', '3a', '4a'].includes(`${x.row}${String.fromCharCode(97 + x.col)}`))).toBe(false);

    expect(confirmSchrodingerTurn(state).ok).toBe(true);
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p2');
  });

  it('查行列矛盾：可能位置 {1a,5a} 却报第 6 行 → 扣 0.5 血并重报；重报成功', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['crush', 'flashlight', 'bow'], controller: 'human' },
          { name: '乙', skillIds: ['sprint', 'flashlight', 'bow'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    // 先让 p1 用大压报出 {1a,5a}
    start(state, 'crush');
    answer(state, { kind: 'crushCells', cells: [c('2a'), c('3a'), c('4a')] });
    answer(state, { kind: 'presence', inCells: false });
    answer(state, { kind: 'presence', inCells: false });
    confirmSchrodingerTurn(state);

    // p2 对 p1 查行列（问行）
    start(state, 'inspectLine');
    answer(state, { kind: 'targetPlayer', targetId: 'p1' });
    answer(state, { kind: 'lineType', lineType: 'row' });
    // 目标 p1 先报第 6 行（不自洽）
    answer(state, { kind: 'lineAnswer', index: 6 });
    // 询问者 p2 报自己的列 a
    answer(state, { kind: 'lineAnswer', index: 0 });
    // 校验后 p1 扣 0.5 并重报
    expect(state.players[0].hp).toBe(0.5);
    expect(state.players[0].alive).toBe(true);
    const rePrompt = getSchrodingerPrompt(state)!;
    expect(rePrompt.playerId).toBe('p1');
    expect(rePrompt.kind).toBe('lineAnswer');
    // p1 重报第 1 行
    answer(state, { kind: 'lineAnswer', index: 1 });
    expect(state.pending).toBeNull();
    expect(state.players[0].possible.map((x) => `${x.row}${String.fromCharCode(97 + x.col)}`)).toEqual(['1a']);
    // p2 自己报列 a 后可能位置也在 a 列
    expect(state.players[1].possible.every((x) => x.col === 0)).toBe(true);
    // 日志公开记录了报错
    expect(state.publicLog.some((entry) => entry.text.includes('不自洽') && entry.text.includes('0.5'))).toBe(true);
  });

  it('报错导致行动者死亡：行动取消、不扣技能次数并直接进入下一位玩家', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['crush', 'flashlight', 'bow'], controller: 'human' },
          { name: '乙', skillIds: ['sprint', 'flashlight', 'bow'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].hp = 0.5;
    state.players[0].possible = [c('6f')];
    start(state, 'crush');
    // 从 6f 不可能用「大压」攻击到 1a → 报告不自洽、扣 0.5 致死
    answer(state, { kind: 'crushCells', cells: [c('1a')] });
    expect(state.players[0].alive).toBe(false);
    expect(state.pending).toBeNull();
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p2');
    expect(state.publicLog.some((entry) => entry.text.includes('行动取消'))).toBe(true);
  });

  it('游戏内不显示“已公开坐标”标记；回放里以玩家编号与对应颜色显示', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['heavyStrike', 'flashlight', 'bow'], controller: 'human' },
          { name: '乙', skillIds: ['sprint', 'flashlight', 'bow'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    start(state, 'heavyStrike');
    answer(state, { kind: 'coord', coord: c('3c') });
    answer(state, { kind: 'presence', inCells: false });
    answer(state, { kind: 'presence', inCells: false });
    expect(
      state.publicMarks.some(
        (mark) =>
          mark.kind === 'reveal' &&
          mark.playerId === 'p1' &&
          mark.coord.row === 3 &&
          mark.coord.col === 2,
      ),
    ).toBe(true);
    // 游戏内公开棋盘不渲染公开坐标标记
    const liveBoard = renderPublicBoard(state, null);
    expect(liveBoard).not.toContain('schro-reveal-tag');
    // 回放里显示玩家编号（p1 → 1）与玩家对应颜色变量
    const replayHtml = renderSchrodingerReplayModal(buildSchrodingerReplayViewFromState(state), {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState);
    expect(replayHtml).toContain('schro-reveal-tag');
    expect(replayHtml).toContain('>1<');
    expect(replayHtml).toContain('--pc');
    expect(replayHtml).toContain('公开位于 3c');
  });

  it('手电在全部人报完信息后才显示光束与被照玩家，并只显示一回合后消失', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['flashlight', 'bow', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['flashlight', 'bow', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    start(state, 'flashlight');
    expect(renderPublicBoard(state, null)).not.toContain('schro-cell--flashlight');
    answer(state, { kind: 'lineChoice', lineType: 'row', index: 2 }); // 第 3 行
    // 报告过程中（每个人逐一报坐标）不高亮、不闪烁
    expect(renderPublicBoard(state, null)).not.toContain('schro-cell--flashlight');
    let guard = 0;
    while (state.pending && guard < 10) {
      guard += 1;
      const prompt = getSchrodingerPrompt(state)!;
      if (prompt.kind !== 'linePresence') break;
      // 第一次渲染同一个人报告前后，棋盘都不应提前出现手电高亮
      expect(renderPublicBoard(state, null)).not.toContain('schro-cell--flashlight');
      answer(state, {
        kind: 'linePresence',
        inLine: true,
        coord: prompt.playerId === 'p1' ? c('3a') : c('3c'),
      });
    }
    expect(state.pending).toBeNull();
    const html = renderPublicBoard(state, null);
    const highlightedKeys = Array.from(
      html.matchAll(/class="[^"]*schro-cell--flashlight[^"]*"\s+data-coord="([^"]+)"/g),
      (match) => match[1],
    ).sort();
    expect(highlightedKeys).toEqual(['3a', '3b', '3c', '3d', '3e', '3f']);
    expect(html).toContain('schro-beam');
    expect(html).toContain('schro-reveal-tag');
    expect(html).toContain('甲 公开位于 3a');
    expect(html).toContain('乙 公开位于 3c');

    // 显示一回合后消失
    const expires = state.lastFlashlightDisplay!.expiresAtTurn;
    expect(state.turnNumber).toBeLessThan(expires);
    const expired = structuredClone(state);
    expired.turnNumber = expires;
    const expiredHtml = renderPublicBoard(expired, null);
    expect(expiredHtml).not.toContain('schro-cell--flashlight');
    expect(expiredHtml).not.toContain('schro-reveal-tag');
  });

  it('8x8/10x10 缩圈：每一批都中心对称，且预告格子与实际缩掉格子完全一致', () => {
    for (const size of [8, 10]) {
      const state = createSchrodingerGame(
        {
          boardSize: size,
          players: [
            { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
            { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          ],
        },
        FIXED_RNG,
      );
      const batchCount = state.shrinkBatches.length;
      expect(batchCount).toBeGreaterThan(3);
      for (let b = 0; b < batchCount; b += 1) {
        const preview = nextShrinkCells(state);
        expect(preview.length).toBeGreaterThan(0);
        // 中心对称：每个格子的 180° 旋转对应格也在同一批中
        for (const cell of preview) {
          const opposite = { row: size + 1 - cell.row, col: size - 1 - cell.col };
          expect(preview.some((item) => item.row === opposite.row && item.col === opposite.col)).toBe(true);
        }
        const before = new Set(state.removedCells.map(coordKey));
        startShrinkPending(state);
        expect(state.pending?.kind).toBe('shrink');
        expect(state.pending?.params.shrinkBatchIndex).toBe(b);
        let guard = 0;
        while (state.pending && guard < 20) {
          guard += 1;
          getSchrodingerPrompt(state);
          answer(state, { kind: 'shrinkSafe', safe: true });
        }
        expect(state.pending).toBeNull();
        const removedNow = state.removedCells
          .filter((cell) => !before.has(coordKey(cell)))
          .map(coordKey)
          .sort();
        expect(removedNow).toEqual(preview.map(coordKey).sort());
      }
      expect(state.removedCells.length).toBe(size * size - 4);
    }
  });

  it('缩圈按首位存活玩家的回合数推进：即使其他玩家被淘汰，第 9 个自己的回合前仍会缩圈', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 8,
        players: Array.from({ length: 8 }, (_, i) => ({
          name: `玩家${i + 1}`,
          skillIds: ['bow', 'flashlight', 'curse'] as ['bow', 'flashlight', 'curse'],
          controller: 'human' as const,
        })),
      },
      FIXED_RNG,
    );
    // 复现 8 人局淘汰至 2 人：初始行动顺序首位为玩家5，玩家5 与玩家1 存活
    state.turnOrder = ['p5', 'p6', 'p8', 'p2', 'p4', 'p7', 'p3', 'p1'];
    for (const deadId of ['p6', 'p8', 'p2', 'p4', 'p7', 'p3']) {
      const dead = state.players.find((p) => p.id === deadId)!;
      dead.alive = false;
      dead.hp = 0;
    }
    state.players.find((p) => p.id === 'p5')!.turnsTaken = 8; // 首位存活玩家已行动 8 次
    state.players.find((p) => p.id === 'p1')!.turnsTaken = 7;
    state.currentPlayerIndex = 7; // 玩家1 即将结束自己的第 8 回合
    state.completedTurns = 23; // 总回合数远小于旧的 8×8 阈值
    state.pendingTurnEnd = true;
    expect(confirmSchrodingerTurn(state).ok).toBe(true);
    // 轮到玩家5 的第 9 回合前：立即进入首次缩圈，而不是继续拖延到 64 个回合
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p5');
    expect(state.pending?.kind).toBe('shrink');
    expect(state.shrinkBatchesApplied).toBe(0);
    expect(state.players.find((p) => p.id === 'p1')!.turnsTaken).toBe(8);
    // 两名存活玩家都确认在安全区 → 应用第一批缩圈（8×8 四角）
    answer(state, { kind: 'shrinkSafe', safe: true });
    answer(state, { kind: 'shrinkSafe', safe: true });
    expect(state.pending).toBeNull();
    expect(state.shrinkBatchesApplied).toBe(1);
    expect(state.removedCells).toHaveLength(4);
    expect(shouldWarnShrink(state)).toBe(true);
    expect(nextShrinkLeaderTurnNumber(state)).toBe(11);
  });

  it('眩晕的额外回合与跳过回合都会计入对应玩家的回合数', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['stun', 'flashlight', 'curse'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    expect(state.turnOrder).toEqual(['p1', 'p2']);
    // 眩晕：甲立即获得 2 个额外行动回合，乙接下来 2 个回合被跳过
    expect(startSchrodingerAction(state, 'stun').ok).toBe(true);
    expect(state.players[0].turnsTaken).toBe(1);
    expect(state.currentPlayerIndex).toBe(0);
    expect(state.players[0].extraTurns).toBe(1);
    expect(state.players[1].stunSkipTurns).toBe(2);
    // 甲用掉第 1 个额外行动回合后仍有第 2 个额外行动回合
    expect(startSchrodingerAction(state, 'le').ok).toBe(true);
    expect(state.players[0].turnsTaken).toBe(2);
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p1');
    expect(state.players[1].turnsTaken).toBe(0);
    // 甲的额外回合结束后轮到乙：乙的 2 个跳过回合计入乙的回合数
    expect(startSchrodingerAction(state, 'le').ok).toBe(true);
    expect(state.players[0].turnsTaken).toBe(3);
    expect(state.players[1].turnsTaken).toBe(2);
    expect(state.players[1].stunSkipTurns).toBe(0);
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p2');
  });

  it('缩圈：玩家自报不在安全区/无安全可能位置则直接死亡；安全区收缩并记入回放', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'curse'], controller: 'human' },
          { name: '乙', skillIds: ['goldenBlade', 'sprint', 'spikes'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    // 首位存活玩家（甲）已完成 8 个自己的回合；乙即将结束其第 8 回合，随后轮到甲的第 9 回合前 → 首次缩圈
    state.players[0].turnsTaken = 8;
    state.players[1].turnsTaken = 7;
    state.currentPlayerIndex = 1;
    state.players[0].possible = [c('1a')]; // 本批缩掉四角，甲只有 1a
    state.players[1].possible = [c('1a'), c('2b')]; // 乙有安全位置 2b
    state.pendingTurnEnd = true;
    expect(confirmSchrodingerTurn(state).ok).toBe(true);
    expect(state.pending?.kind).toBe('shrink');
    // 甲选择在安全区（但实际无安全可能位置）→ 直接死亡；全部玩家报完后统一结算
    answer(state, { kind: 'shrinkSafe', safe: true });
    // 乙在安全区 → 保留交集 2b，游戏结束（只剩乙）
    answer(state, { kind: 'shrinkSafe', safe: true });
    expect(state.players[0].alive).toBe(false);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p2']);
    expect(state.players[1].possible.map((x) => `${x.row}${String.fromCharCode(97 + x.col)}`)).toEqual(['2b']);
    expect(state.removedCells).toHaveLength(4);
    expect(state.shrinkBatchesApplied).toBe(1);
    expect(safeCellCount(state)).toBe(32);
    expect(playableCells(state).some((x) => x.row === 1 && x.col === 0)).toBe(false);
    expect(state.replay[state.replay.length - 1].kind).toBe('shrink');
    expect(state.replay[state.replay.length - 1].label).toContain('1a');
  });
});

describe('v3.0 薛定谔模式：强化后的困难 AI', () => {
  it('对手可能位置收敛到单格且在射程内时，优先用弓箭确定击杀', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['bow', 'flashlight', 'curse'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].possible = [c('3c')];
    state.players[1].possible = [c('1a')];
    expect(chooseSchrodingerActionType(state, FIXED_RNG)).toBe('bow');
  });

  it('双人局拥有眩晕时会主动使用眩晕建立额外回合与跳过回合优势', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['stun', 'flashlight', 'curse'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    expect(chooseSchrodingerActionType(state, FIXED_RNG)).toBe('stun');
  });

  it('回放复现：2a 已暴露且对手可能位置含 3a 时，不依赖搜区/查行列，而是先行动解除必杀威胁', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '玩家1', skillIds: ['flashlight', 'heavyStrike', 'goldenBlade'], controller: 'ai' },
          { name: '玩家2', skillIds: ['heavyStrike', 'goldenBlade', 'bow'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.currentPlayerIndex = 1;
    state.turnNumber = 8;
    state.completedTurns = 7;
    state.players[0].hp = 0.5;
    state.players[0].possible = [c('3a'), c('3c'), c('4b'), c('4d'), c('5a'), c('5c')];
    state.players[1].possible = [c('2a')];
    // 行动前：玩家2 在 2a 被锁定，玩家1 的 3a 可用普通攻击保证击杀 2a
    expect(_schrodingerAiHelpers.countOpponentKills(state, 'p2', state.players[1].possible)).toBe(1);

    const action = chooseSchrodingerActionType(state, FIXED_RNG);
    expect(action).not.toBeNull();
    expect(['searchArea', 'inspectLine', 'flashlight']).not.toContain(action);
    start(state, action);
    let guard = 0;
    while (state.pending && guard < 40) {
      guard += 1;
      answer(state, chooseSchrodingerPromptAnswer(state, getSchrodingerPrompt(state)!, FIXED_RNG));
    }
    if (!(state.phase === 'gameOver' && state.winnerIds.includes('p2'))) {
      expect(
        _schrodingerAiHelpers.countOpponentKills(state, 'p2', state.players[1].possible),
      ).toBe(0);
    }
  });

  it('对手在搜区/查行列报告时会保留能反杀的行动选择（不会配合性放弃击杀机会）', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '玩家1', skillIds: ['flashlight', 'heavyStrike', 'goldenBlade'], controller: 'ai' },
          { name: '玩家2', skillIds: ['heavyStrike', 'goldenBlade', 'bow'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.currentPlayerIndex = 1;
    state.players[0].possible = [c('3a'), c('3c'), c('4b'), c('4d'), c('5a'), c('5c')];
    state.players[1].possible = [c('2a')];
    const quadrantAnswer = chooseSchrodingerPromptAnswer(state, {
      id: 'q-test-quadrant',
      playerId: 'p1',
      kind: 'quadrant',
      question: '请报告所在分区',
    });
    // 左上分区 {3a, 3c} 虽更小，但保留 3a 相邻击杀 2a 的威胁
    expect(quadrantAnswer).toEqual({ kind: 'quadrant', quadrant: '左上' });
  });

  it('对手仅剩单格且双方可能位置重叠在同一格时，直接普通攻击击杀而不是选择呐喊', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['flashlight', 'sprint', 'stun'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].possible = [c('2b')];
    state.players[1].possible = [c('2b')];
    const action = chooseSchrodingerActionType(state, FIXED_RNG);
    expect(action).toBe('normalAttack');
    start(state, action);
    let guard = 0;
    while (state.pending && guard < 20) {
      guard += 1;
      answer(state, chooseSchrodingerPromptAnswer(state, getSchrodingerPrompt(state)!, FIXED_RNG));
    }
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p1']);
  });

  it('对手仅剩单格、我方只能从与其重叠的可能位置攻击该格时，仍然直接攻击击杀而不是呐喊', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['flashlight', 'sprint', 'stun'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].possible = [c('2b'), c('6f')]; // 能攻击 2b 的可能起点只有 2b 自身
    state.players[1].possible = [c('2b')];
    const action = chooseSchrodingerActionType(state, FIXED_RNG);
    expect(action).not.toBe('shout');
    expect(action).toBe('normalAttack');
    start(state, action);
    let guard = 0;
    while (state.pending && guard < 20) {
      guard += 1;
      answer(state, chooseSchrodingerPromptAnswer(state, getSchrodingerPrompt(state)!, FIXED_RNG));
    }
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p1']);
  });

  it('拥有补刀时不会故意普通攻击对手不可能在的格子来空挥触发补刀', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['finisher', 'flashlight', 'sprint'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].possible = [c('6c')];
    state.players[1].possible = [c('1a'), c('1b')]; // 普通攻击完全够不到
    const action = chooseSchrodingerActionType(state, FIXED_RNG);
    expect(action).not.toBe('normalAttack');
    expect(action).not.toBe('finisherAttack');
  });

  it('报告回答：有其他可能位置时不承认在攻击格/手电线上，并保持自洽', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'curse'], controller: 'human' },
          { name: '乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].possible = [c('1a'), c('2b')];
    state.players[1].possible = [c('1a'), c('2b')];
    const cellAnswer = chooseSchrodingerPromptAnswer(state, {
      id: 'q-test-1',
      playerId: 'p1',
      kind: 'cellPresence',
      question: '是否在 1a？',
      targets: [c('1a')],
    });
    expect(cellAnswer).toEqual({ kind: 'presence', inCells: false });
    const lineAnswer = chooseSchrodingerPromptAnswer(state, {
      id: 'q-test-2',
      playerId: 'p1',
      kind: 'linePresence',
      question: '是否在 a 列？',
      lineType: 'col',
      targets: [c('1a')],
    });
    expect(lineAnswer).toEqual({ kind: 'linePresence', inLine: false });
  });
});

describe('v3.1 薛定谔模式：回放手电/淘汰灰色与 AI 观战', () => {
  it('回放显示手电光束与被照到的玩家；已淘汰玩家使用灰色样式', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['flashlight', 'bow', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['flashlight', 'bow', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    start(state, 'flashlight');
    answer(state, { kind: 'lineChoice', lineType: 'row', index: 2 }); // 第 3 行
    let guard = 0;
    while (state.pending && guard < 10) {
      guard += 1;
      const prompt = getSchrodingerPrompt(state)!;
      if (prompt.kind !== 'linePresence') break;
      answer(state, {
        kind: 'linePresence',
        inLine: true,
        coord: prompt.playerId === 'p1' ? c('3a') : c('3c'),
      });
    }
    expect(state.pending).toBeNull();
    const step = state.replay[state.replay.length - 1];
    expect(step.snapshot.flashlightLine).toMatchObject({
      lineType: 'row',
      index: 2,
      actorId: 'p1',
    });
    expect(
      step.snapshot.publicMarks.some(
        (mark) => mark.kind === 'reveal' && mark.playerId === 'p1' && mark.coord.row === 3 && mark.coord.col === 0,
      ),
    ).toBe(true);
    expect(
      step.snapshot.publicMarks.some(
        (mark) => mark.kind === 'reveal' && mark.playerId === 'p2' && mark.coord.row === 3 && mark.coord.col === 2,
      ),
    ).toBe(true);

    const ui = {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState;
    const view = buildSchrodingerReplayViewFromState(state);
    const replayHtml = renderSchrodingerReplayModal(view, ui);
    expect(replayHtml).toContain('schro-beam');
    expect(replayHtml).toContain('schro-beam--row');
    expect(replayHtml).toContain('schro-cell-flashlight');
    expect(replayHtml).toContain('schro-reveal-tag');
    expect(replayHtml).toContain('甲 公开位于 3a');
    expect(replayHtml).toContain('乙 公开位于 3c');
    expect(replayHtml).toContain('replay-step-result');
    // 回放右侧完整信息：玩家类型、技能、血量等，并提供时间线详情查看按钮
    expect(replayHtml).toContain('replay-player-type');
    expect(replayHtml).toContain('人类');
    expect(replayHtml).toContain('手电');
    expect(replayHtml).toContain('data-action="replay-step-detail"');
    const detailHtml = renderSchrodingerReplayModal(view, {
      ...ui,
      replayDetailStep: state.replay.length - 1,
    } as UiState);
    expect(detailHtml).toContain('replay-detail-modal');
    expect(detailHtml).toContain('完整操作结果');
    expect(detailHtml).toContain('replay-detail-text');

    // 已淘汰玩家在回放中使用灰色样式（表格行与公开坐标标记）
    const deadView = structuredClone(view);
    const deadSnapshot = deadView.replay[deadView.replay.length - 1].snapshot;
    deadSnapshot.players[1].alive = false;
    const deadHtml = renderSchrodingerReplayModal(deadView, ui);
    expect(deadHtml).toContain('tr class="is-dead"');
    expect(deadHtml).toContain('schro-reveal-tag--dead');
  });

  it('薛定谔模式取消 AI 观战：仅剩 AI 玩家时仍使用正常回合视图', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['goldenBlade', 'sprint', 'spikes'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    expect(isSchrodingerAiOnly(state)).toBe(true);
    const action = chooseSchrodingerActionType(state, FIXED_RNG);
    start(state, action);
    let guard = 0;
    while (state.pending && guard < 30) {
      guard += 1;
      const prompt = getSchrodingerPrompt(state)!;
      answer(state, chooseSchrodingerPromptAnswer(state, prompt, FIXED_RNG));
    }
    const ui = {
      error: null,
      schroCrushCells: [],
      pendingTurnEnd: false,
    } as unknown as UiState;
    const html = renderSchrodingerTurnView(state, ui);
    expect(html).not.toContain('ai-spectate');
    expect(html).not.toContain('AI 观战');
    expect(html).toContain('schro-action-column');
    expect(html).toContain('AI-甲');
    expect(html).toContain('AI-乙');

    // 对局结束的最后一击动画帧仍可用于播放最后一步动画，但不使用“观战”模式
    const finalHtml = renderSchrodingerFinalView(state, ui);
    expect(finalHtml).toContain('最后一击');
    expect(finalHtml).not.toContain('AI 观战');
  });
});

describe('v3.1 薛定谔模式：回放/局内搜区与查行列标注', () => {
  const config: SchrodingerConfig = {
    boardSize: 6,
    players: [
      { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
      { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
    ],
  };
  const specUi = { error: null, schroCrushCells: [] } as unknown as UiState;

  it('搜区回放与观战高亮被搜玩家所在分区并标注目标', () => {
    const state = createSchrodingerGame(config, FIXED_RNG);
    start(state, 'searchArea');
    answer(state, { kind: 'targetPlayer', targetId: 'p2' });
    // 目标尚未报完分区前，不显示本次信息标注
    expect(renderSchrodingerTurnView(state, specUi)).not.toContain('info-highlight');
    answer(state, { kind: 'quadrant', quadrant: '右下' });
    expect(state.pending).toBeNull();
    const snapshot = state.replay[state.replay.length - 1].snapshot;
    expect(snapshot.infoHighlight).toMatchObject({
      kind: 'quadrant',
      quadrant: '右下',
      targetName: '乙',
    });
    const replayHtml = renderSchrodingerReplayModal(buildSchrodingerReplayViewFromState(state), {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState);
    expect(replayHtml).toContain('info-highlight--quadrant');
    expect(replayHtml).toContain('乙 · 右下');
    const liveHtml = renderSchrodingerTurnView(state, specUi);
    expect(liveHtml).toContain('info-highlight--quadrant');
    expect(liveHtml).toContain('乙 · 右下');
    expect(liveHtml).toContain('class="info-highlight-layer"');
    // 只显示一回合：到达失效回合后消失
    const expires = state.lastInfoHighlight!.expiresAtTurn;
    expect(state.turnNumber).toBeLessThan(expires);
    const expired = structuredClone(state);
    expired.turnNumber = expires;
    expect(renderSchrodingerTurnView(expired, specUi)).not.toContain('info-highlight');
  });

  it('查行列回放与局内同时高亮目标的对应行/列与询问者的对应列/行', () => {
    const state = createSchrodingerGame(config, FIXED_RNG);
    start(state, 'inspectLine');
    let guard = 0;
    while (state.pending && guard < 10) {
      guard += 1;
      const prompt = getSchrodingerPrompt(state)!;
      if (prompt.kind === 'targetPlayer') {
        answer(state, { kind: 'targetPlayer', targetId: 'p2' });
      } else if (prompt.kind === 'lineType') {
        answer(state, { kind: 'lineType', lineType: 'row' });
      } else if (prompt.kind === 'lineAnswer') {
        // 全部人报完前不显示本次查行列标注
        expect(renderSchrodingerTurnView(state, specUi)).not.toContain('info-highlight');
        // 乙报告第 5 行；甲同时公开自己所在 b 列
        answer(state, { kind: 'lineAnswer', index: prompt.lineType === 'row' ? 5 : 1 });
      } else {
        break;
      }
    }
    expect(state.pending).toBeNull();
    const snapshot = state.replay[state.replay.length - 1].snapshot;
    expect(snapshot.infoHighlight).toMatchObject({
      kind: 'lines',
      targetName: '乙',
      targetLineType: 'row',
      targetIndex: 4,
      actorName: '甲',
      actorLineType: 'col',
      actorIndex: 1,
    });
    const replayHtml = renderSchrodingerReplayModal(buildSchrodingerReplayViewFromState(state), {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState);
    expect(replayHtml).toContain('info-highlight--line');
    expect(replayHtml).toContain('info-highlight--target');
    expect(replayHtml).toContain('info-highlight--actor');
    expect(replayHtml).toContain('乙 · 第 5 行');
    expect(replayHtml).toContain('甲 · b 列');
    expect(replayHtml.match(/info-highlight info-highlight--line/g)?.length).toBe(2);
    const liveHtml = renderSchrodingerTurnView(state, specUi);
    expect(liveHtml).toContain('info-highlight--line');
    expect(liveHtml).toContain('乙 · 第 5 行');
    expect(liveHtml).toContain('甲 · b 列');
    const expires = state.lastInfoHighlight!.expiresAtTurn;
    const expired = structuredClone(state);
    expired.turnNumber = expires;
    expect(renderSchrodingerTurnView(expired, specUi)).not.toContain('info-highlight');
  });
});

describe('v3.1 薛定谔模式：被诅咒格子的紫色显示', () => {
  it('局内与回放中诅咒格使用紫色标记而不是攻击“×”', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['curse', 'bow', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    start(state, 'curse');
    answer(state, { kind: 'targetCoord', coord: c('2b') });
    let guard = 0;
    while (state.pending && guard < 10) {
      guard += 1;
      const prompt = getSchrodingerPrompt(state)!;
      if (prompt.kind !== 'cellPresence') break;
      answer(state, { kind: 'presence', inCells: false });
    }
    expect(state.pending).toBeNull();
    const step = state.replay[state.replay.length - 1];
    expect(
      step.snapshot.publicMarks.some(
        (mark) => mark.kind === 'curse' && mark.coord.row === 2 && mark.coord.col === 1,
      ),
    ).toBe(true);
    expect(
      step.snapshot.publicMarks.some(
        (mark) => mark.kind === 'attack' && mark.coord.row === 2 && mark.coord.col === 1,
      ),
    ).toBe(false);
    const replayHtml = renderSchrodingerReplayModal(buildSchrodingerReplayViewFromState(state), {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState);
    expect(replayHtml).toContain('schro-cell--cursed');
    expect(replayHtml).not.toContain('schro-cell-curse');
    const liveHtml = renderSchrodingerTurnView(state, {
      error: null,
      schroCrushCells: [],
    } as unknown as UiState);
    expect(liveHtml).toContain('schro-cell--cursed');
    expect(liveHtml).not.toContain('schro-cell-curse');
    // 诅咒标记只显示一回合
    const curseMark = step.snapshot.publicMarks.find(
      (mark) => mark.kind === 'curse' && mark.coord.row === 2 && mark.coord.col === 1,
    );
    expect(curseMark?.expiresAtTurn).toBeDefined();
    const expired = structuredClone(state);
    expired.turnNumber = curseMark!.expiresAtTurn!;
    expect(
      renderSchrodingerTurnView(expired, {
        error: null,
        schroCrushCells: [],
      } as unknown as UiState),
    ).not.toContain('schro-cell--cursed');
  });

  it('攻击“×”标记也只显示一回合后消失', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    start(state, 'normalAttack');
    answer(state, { kind: 'targetCoord', coord: c('2b') });
    let guard = 0;
    while (state.pending && guard < 10) {
      guard += 1;
      const prompt = getSchrodingerPrompt(state)!;
      if (prompt.kind !== 'cellPresence') break;
      answer(state, { kind: 'presence', inCells: false });
    }
    expect(state.pending).toBeNull();
    const step = state.replay[state.replay.length - 1];
    const attackMark = step.snapshot.publicMarks.find(
      (mark) => mark.kind === 'attack' && mark.coord.row === 2 && mark.coord.col === 1,
    );
    expect(attackMark).toBeTruthy();
    expect(attackMark?.expiresAtTurn).toBeDefined();
    const activeHtml = renderSchrodingerTurnView(state, {
      error: null,
      schroCrushCells: [],
    } as unknown as UiState);
    expect(activeHtml).toContain('schro-cell--attacked');
    const expired = structuredClone(state);
    expired.turnNumber = attackMark!.expiresAtTurn!;
    const expiredHtml = renderSchrodingerTurnView(expired, {
      error: null,
      schroCrushCells: [],
    } as unknown as UiState);
    expect(expiredHtml).not.toContain('schro-cell--attacked');
  });

  it('报告信息栏位于棋盘下方', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    const html = renderSchrodingerTurnView(state, {
      error: null,
      schroCrushCells: [],
    } as unknown as UiState);
    const boardIndex = html.indexOf('schro-board-panel');
    const reportIndex = html.indexOf('schro-report-box');
    expect(boardIndex).toBeGreaterThan(-1);
    expect(reportIndex).toBeGreaterThan(boardIndex);
  });

  it('缩圈预警位于棋盘下方、报告信息框上方', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    // 把首位存活玩家的已进行回合数推到缩圈预警回合，触发预警横幅。
    const leader = state.players.find((p) => p.id === state.turnOrder[0])!;
    leader.turnsTaken = 6; // 轮到首位存活玩家：当前轮 = 6 + 1 = 7 = 首次缩圈（9）前两轮 → 预警
    expect(shouldWarnShrink(state)).toBe(true);
    expect(nextShrinkLeaderTurnNumber(state)).toBe(9);
    const html = renderSchrodingerTurnView(state, {
      error: null,
      schroCrushCells: [],
    } as unknown as UiState);
    const boardIndex = html.indexOf('schro-board-panel');
    const warningIndex = html.indexOf('shrink-banner shrink-banner--warning');
    const reportIndex = html.indexOf('schro-report-box');
    expect(boardIndex).toBeGreaterThan(-1);
    expect(warningIndex).toBeGreaterThan(boardIndex);
    expect(reportIndex).toBeGreaterThan(warningIndex);
  });
});

describe('v3.2 薛定谔模式：击杀产生一回合阵亡公开标记', () => {
  it('攻击击杀会在阵亡坐标写入 death publicMark，只显示一回合并进入回放快照', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '丙', skillIds: ['sprint', 'invincible', 'bow'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    start(state, 'bow');
    answer(state, { kind: 'targetCoord', coord: c('2b') });
    let guard = 0;
    while (state.pending && guard < 12) {
      guard += 1;
      const prompt = getSchrodingerPrompt(state)!;
      if (prompt.kind !== 'cellPresence') break;
      if (prompt.playerId === 'p2') {
        answer(state, { kind: 'presence', inCells: true, coord: c('2b') });
      } else {
        answer(state, { kind: 'presence', inCells: false });
      }
    }
    expect(state.pending).toBeNull();
    expect(state.players[1].alive).toBe(false);
    const deathMark = state.publicMarks.find((mark) => mark.kind === 'death');
    expect(deathMark).toBeTruthy();
    expect(deathMark!.coord).toEqual(c('2b'));
    expect(deathMark!.label).toBe('乙');
    expect(deathMark!.playerId).toBe('p2');
    expect(deathMark!.expiresAtTurn).toBeGreaterThan(state.turnNumber);
    // 回放快照包含阵亡公开标记
    const step = state.replay[state.replay.length - 1];
    expect(
      step.snapshot.publicMarks.some(
        (mark) => mark.kind === 'death' && mark.coord.row === 2 && mark.coord.col === 1,
      ),
    ).toBe(true);
    // 局内棋盘在阵亡格显示阵亡标记（紫色框 + ✕）
    const liveUi = { error: null, schroCrushCells: [] } as unknown as UiState;
    const liveHtml = renderSchrodingerTurnView(state, liveUi);
    expect(liveHtml).toMatch(/schro-cell--death[^"]*" data-coord="2b"|data-coord="2b"[^>]*schro-cell--death/);
    expect(liveHtml).toContain('schro-cell-death');
    expect(liveHtml).toContain('阵亡公开位置：乙');
    // 一回合后过期：不再渲染
    const expired = structuredClone(state);
    expired.turnNumber = deathMark!.expiresAtTurn!;
    const expiredHtml = renderSchrodingerTurnView(expired, liveUi);
    expect(expiredHtml).not.toContain('schro-cell--death');
    expect(expiredHtml).not.toContain('schro-cell-death');
    // 回放同样显示阵亡公开标记
    const replayHtml = renderSchrodingerReplayModal(buildSchrodingerReplayViewFromState(state), {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState);
    expect(replayHtml).toContain('schro-cell--death');
    expect(replayHtml).toContain('schro-cell-death');
  });
});

describe('v3.2 薛定谔模式：查行列 / 搜区 / 手电与经典一致的动态效果', () => {
  const baseSnapshot = (over: Partial<SchrodingerReplaySnapshot>): SchrodingerReplaySnapshot => ({
    boardSize: 6,
    turnNumber: 1,
    completedTurns: 1,
    currentPlayerIndex: 0,
    players: [],
    removedCells: [],
    shrinkBatchesApplied: 0,
    nextShrinkCells: [],
    publicMarks: [],
    flashlightLine: null,
    infoHighlight: null,
    ...over,
  });
  const stepOf = (label: string, snapshot: SchrodingerReplaySnapshot) => ({
    index: 0,
    kind: 'action' as const,
    actorId: 'p1',
    actorName: '甲',
    label,
    detail: label,
    snapshot,
  });

  it('手电：贯穿光束 + 整行/列格子脉冲 + 公开浮标，不暴露行动者坐标', () => {
    const fx = buildSchroReplayBattleFx(
      stepOf(
        '手电 第 2 行',
        baseSnapshot({ flashlightLine: { lineType: 'row', index: 1, actorId: 'p1', actorName: '甲' } }),
      ),
      null,
    );
    expect(fx).not.toBeNull();
    expect(fx!.actionType).toBe('flashlight');
    expect(fx!.from).toBeNull();
    expect(fx!.cells).toHaveLength(6);
    expect(fx!.infoLabel).toBe('手电！');
    const html = renderBattleFxLayer(fx, 6);
    expect(html).toContain('data-fx="flashlight"');
    expect(html).toContain('fx-beam fx-beam--row');
    expect(html).toContain('fx-floating-label');
    expect(html).toContain('手电！');
    expect((html.match(/fx-cell-pulse/g) ?? []).length).toBe(6);
  });

  it('搜区：目标分区全部格子脉冲 + 分区中心扫描环与「搜区！」浮标', () => {
    const fx = buildSchroReplayBattleFx(
      stepOf(
        '搜区 乙→右下',
        baseSnapshot({
          infoHighlight: {
            kind: 'quadrant',
            quadrant: '右下',
            actorId: 'p1',
            actorName: '甲',
            targetId: 'p2',
            targetName: '乙',
          },
        }),
      ),
      null,
    );
    expect(fx!.actionType).toBe('searchArea');
    expect(fx!.from).toBeNull();
    expect(fx!.cells).toHaveLength(9);
    const html = renderBattleFxLayer(fx, 6);
    expect(html).toContain('data-fx="searchArea"');
    expect(html).toContain('fx-scan');
    expect(html).toContain('搜区！');
    expect((html.match(/fx-cell-pulse/g) ?? []).length).toBe(9);
  });

  it('查行列：目标行/列（金色）与行动者行/列（青色）双光束 + 扫描环', () => {
    const fx = buildSchroReplayBattleFx(
      stepOf(
        '查行列 乙 位于第 2 行',
        baseSnapshot({
          infoHighlight: {
            kind: 'lines',
            targetId: 'p2',
            targetName: '乙',
            targetLineType: 'row',
            targetIndex: 1,
            actorId: 'p1',
            actorName: '甲',
            actorLineType: 'col',
            actorIndex: 2,
          },
        }),
      ),
      null,
    );
    expect(fx!.actionType).toBe('inspectLine');
    expect(fx!.from).toBeNull();
    expect(fx!.beams).toEqual([
      { lineType: 'row', lineIndex: 1, tone: 'target' },
      { lineType: 'col', lineIndex: 2, tone: 'actor' },
    ]);
    // 行与列相交一格，共 6 + 6 - 1 = 11 格
    expect(fx!.cells).toHaveLength(11);
    const html = renderBattleFxLayer(fx, 6);
    expect(html).toContain('data-fx="inspectLine"');
    expect(html).toContain('fx-beam--row fx-beam--target');
    expect(html).toContain('fx-beam--col fx-beam--actor');
    expect(html).toContain('fx-scan');
    expect(html).toContain('查行列！');
  });

  it('攻击与击杀：目标格脉冲、命中爆裂与击杀闪光；局内传入 battleFx 时渲染到棋盘上', () => {
    const fx = buildSchroReplayBattleFx(
      stepOf(
        '弓箭 2b',
        baseSnapshot({
          players: [{ id: 'p2', name: '乙', alive: false } as SchrodingerReplaySnapshot['players'][number]],
          publicMarks: [
            { kind: 'attack', coord: c('2b'), expiresAtTurn: 3 },
            { kind: 'death', coord: c('2b'), label: '乙', playerId: 'p2', expiresAtTurn: 3 },
          ],
        }),
      ),
      baseSnapshot({ players: [{ id: 'p2', name: '乙', alive: true } as SchrodingerReplaySnapshot['players'][number]] }),
    );
    expect(fx!.actionType).toBe('normalAttack');
    expect(fx!.target).toEqual(c('2b'));
    expect(fx!.killedIds).toEqual(['p2']);
    const html = renderBattleFxLayer(fx, 6);
    expect(html).toContain('data-fx="normalAttack"');
    expect(html).toContain('fx-hit-burst');
    expect(html).toContain('fx-kill-flash');
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    const liveHtml = renderSchrodingerTurnView(state, {
      error: null,
      schroCrushCells: [],
      battleFx: fx,
    } as unknown as UiState);
    expect(liveHtml).toContain('board-fx-layer');
    expect(liveHtml).toContain('data-fx="normalAttack"');
  });

  it('回放布局：控制区位于棋盘下方，右侧玩家表直接列出可行集合（可能位置集合）与血量', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    start(state, 'le'); // 了无需报告，直接结算
    expect(state.pending).toBeNull();
    const html = renderSchrodingerReplayModal(buildSchrodingerReplayViewFromState(state), {
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayPlaying: false,
      sharedReplay: null,
    } as unknown as UiState);
    const boardIdx = html.indexOf('replay-board-panel');
    const controlsIdx = html.indexOf('panel replay-controls');
    const sideIdx = html.indexOf('class="replay-side"');
    expect(boardIdx).toBeGreaterThan(-1);
    expect(controlsIdx).toBeGreaterThan(boardIdx);
    expect(sideIdx).toBeGreaterThan(controlsIdx);
    // 可行集合列直接显示在右侧玩家表内，不需要横向滚动
    expect(sideIdx).toBeGreaterThan(-1);
    expect(html.indexOf('schro-possible-cell')).toBeGreaterThan(sideIdx);
    expect(html).toContain('可能位置集合（可行集合）');
    expect(html).toContain('schro-possible-text');
    expect(html).toContain('<th>血量</th>');
    expect(html).toContain('hp-badge');
  });
});

describe('v3.1 薛定谔模式：AI 制止对手呐喊', () => {
  it('对手已开始呐喊或接近靠呐喊获胜时，AI 不再对喊（除非自己立即获胜）', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].possible = [c('1a')];
    state.players[1].possible = [c('6f')];
    state.players[0].normalAttacksPerformed = 2;
    state.players[1].shoutStreak = 1;
    state.players[1].victoryPoints = 0;
    for (let seed = 1; seed <= 5; seed += 1) {
      const action = chooseSchrodingerActionType(state, () => (seed % 4) / 4 + 0.05);
      expect(action).not.toBeNull();
      expect(action).not.toBe('shout');
    }
    // 若自己再喊一次即可直接获胜，仍然立即获胜
    state.players[0].shoutStreak = 1;
    state.players[0].victoryPoints = 2;
    expect(chooseSchrodingerActionType(state, () => 0.5)).toBe('shout');
  });
});

describe('v3.1 薛定谔模式：AI 不做无意义的信息询问', () => {
  it('对手可能位置已收敛到单格时，AI 不再选择搜区或查行列', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].possible = [c('1a')];
    state.players[1].possible = [c('3c')];
    for (let seed = 1; seed <= 6; seed += 1) {
      const action = chooseSchrodingerActionType(state, () => (seed % 5) / 5 + 0.05);
      expect(action).not.toBeNull();
      expect(action).not.toBe('searchArea');
      expect(action).not.toBe('inspectLine');
    }
  });
});

describe('v3.1 薛定谔模式：AI 对诅咒致死风险的考虑', () => {
  it('半血时对手的诅咒会对可能位置集合带来可评估的致死风险，可能位置越少风险越高', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['bow', 'curse', 'sprint'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['bow', 'curse', 'sprint'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    state.players[0].hp = 0.5;
    const small = _schrodingerAiHelpers.curseGuessRisk(state, 'p1', [c('1a'), c('1b')]);
    const large = _schrodingerAiHelpers.curseGuessRisk(
      state,
      'p1',
      allCoords(6).slice(0, 12),
    );
    expect(small).toBeGreaterThan(0);
    expect(large).toBeGreaterThan(0);
    expect(small).toBeGreaterThan(large);
    state.players[0].hp = 1;
    expect(_schrodingerAiHelpers.curseGuessRisk(state, 'p1', [c('1a'), c('1b')])).toBe(0);
  });
});

describe('v3.0 薛定谔模式：AI 自对弈', () => {
  it('全 AI 对局在缩圈与攻击下合法结束', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: 'AI-乙', skillIds: ['goldenBlade', 'sprint', 'spikes'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    let guard = 0;
    while (state.phase !== 'gameOver' && guard < 4000) {
      guard += 1;
      if (state.pending) {
        const prompt = getSchrodingerPrompt(state);
        if (!prompt) throw new Error('pending 状态缺少问题');
        const answerValue = chooseSchrodingerPromptAnswer(state, prompt);
        const res = submitSchrodingerAnswer(state, answerValue);
        if (!res.ok) throw new Error(res.error);
        continue;
      }
      if (state.pendingTurnEnd) {
        const res = confirmSchrodingerTurn(state);
        if (!res.ok) throw new Error(res.error);
        continue;
      }
      const action = chooseSchrodingerActionType(state);
      if (!action) throw new Error('AI 没有可选行动');
      const res = startSchrodingerAction(state, action);
      if (!res.ok) throw new Error(`AI 行动 ${action} 被拒绝：${res.error}`);
      // AI 行动结束时会自动推进回合；若仍有 pending 则由下一轮回答
    }
    expect(guard).toBeLessThan(4000);
    expect(state.phase).toBe('gameOver');
    expect(state.result === 'winner' || state.result === 'draw').toBe(true);
    expect(state.replay.length).toBeGreaterThan(0);
    expect(allCoords(state.boardSize).length).toBe(36);
  });
});

describe('v3.2 薛定谔模式：布局、呐喊门槛与无敌目标', () => {
  it('回合页布局：公开信息占左侧；玩家信息位于右侧回合提示（行动面板）下方', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    const html = renderSchrodingerTurnView(state, {
      error: null,
      schroCrushCells: [],
    } as unknown as UiState);
    const leftIdx = html.indexOf('schro-side--left');
    const mainIdx = html.indexOf('class="schro-main"');
    const rightIdx = html.indexOf('schro-side--right');
    expect(leftIdx).toBeGreaterThan(-1);
    expect(mainIdx).toBeGreaterThan(leftIdx);
    expect(rightIdx).toBeGreaterThan(mainIdx);
    // 左侧：公开信息（公开记录），不含玩家信息卡
    const leftHtml = html.slice(leftIdx, mainIdx);
    expect(leftHtml).toContain('公开信息');
    expect(leftHtml).toContain('schro-log-card');
    expect(leftHtml).not.toContain('schro-players-card');
    // 右侧：先是回合提示/行动面板，其下才是场上玩家与技能
    const rightHtml = html.slice(rightIdx);
    const actionIdx = rightHtml.indexOf('schro-action-column');
    const playersIdx = rightHtml.indexOf('schro-players-card');
    expect(actionIdx).toBeGreaterThan(-1);
    expect(playersIdx).toBeGreaterThan(actionIdx);
    expect(rightHtml.slice(actionIdx, playersIdx)).toContain('schro-action-panel');
    expect(rightHtml.slice(playersIdx)).toContain('场上玩家与技能');
  });

  it('呐喊需先进行过 1 次普通攻击（v3.2 门槛与经典模式一致）', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
          { name: '乙', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    expect(canStartSchrodingerAction(state, 'shout')).toContain('必须先进行至少 1 次普通攻击');
    state.players[0].normalAttacksPerformed = 1;
    expect(canStartSchrodingerAction(state, 'shout')).toBeNull();
    state.players[0].normalAttacksPerformed = 0;
  });

  it('对手处于无敌且位置已被锁定时，攻击/诅咒不再被当作确定击杀收益，AI 不浪费一步去打无敌对手', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: '乙', skillIds: ['flashlight', 'sprint', 'curse'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    const actor = state.players[0];
    const opponent = state.players[1];
    actor.possible = [c('3b'), c('3d')];
    opponent.possible = [c('3c')];
    // 未无敌：攻击 3c 是确定击杀，分数极高
    const normalScore = _schrodingerAiHelpers.scoreTargetAttack(state, actor, 'normalAttack', c('3c'));
    const bowScore = _schrodingerAiHelpers.scoreTargetAttack(state, actor, 'bow', c('3c'));
    expect(normalScore).toBeGreaterThan(500);
    expect(bowScore).toBeGreaterThan(500);
    // 对手无敌：确定位置但攻击/诅咒不造成伤害、也不获得新信息 → 不应得分（并略微扣分）
    opponent.invincibleTurns = 4;
    const invincibleNormal = _schrodingerAiHelpers.scoreTargetAttack(state, actor, 'normalAttack', c('3c'));
    const invincibleBow = _schrodingerAiHelpers.scoreTargetAttack(state, actor, 'bow', c('3c'));
    const invincibleCurse = _schrodingerAiHelpers.scoreTargetAttack(state, actor, 'curse', c('3c'));
    expect(invincibleNormal).toBeLessThan(0);
    expect(invincibleBow).toBeLessThan(0);
    expect(invincibleCurse).toBeLessThan(0);
    // 行动选择不会选择去打无敌对手（不选择弓箭/普通攻击/诅咒）
    for (const r of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const action = chooseSchrodingerActionType(state, () => r);
      expect(action).not.toBe('bow');
      expect(action).not.toBe('normalAttack');
      expect(action).not.toBe('curse');
    }
  });
});

describe('v3.2 薛定谔模式：缩圈淘汰当前行动者后回合顺延（大规模自对弈训练发现）', () => {
  it('所有对手都拥有「隐秘」时引擎拒绝搜区/查行列（无合法目标），AI 也不会选择它们；空目标回答返回失败而不抛错', () => {
    // 大规模自对弈发现：薛定谔 AI 的 aiActionTypes 未排除隐秘对手，4 人局残局只剩隐秘对手时
    // AI 模拟「搜区/查行列」会生成 targetId='' 的回答，引擎 getSchrodingerPlayer('') 直接抛错。
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['flashlight', 'sprint', 'bow'], controller: 'ai' },
          { name: '乙', skillIds: ['stealth', 'spikes', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    expect(canStartSchrodingerAction(state, 'searchArea')).not.toBeNull();
    expect(canStartSchrodingerAction(state, 'inspectLine')).not.toBeNull();
    expect(startSchrodingerAction(state, 'searchArea').ok).toBe(false);
    expect(startSchrodingerAction(state, 'inspectLine').ok).toBe(false);
    for (const r of [0.1, 0.5, 0.9]) {
      const action = chooseSchrodingerActionType(state, () => r);
      expect(action).toBeTruthy();
      expect(action).not.toBe('searchArea');
      expect(action).not.toBe('inspectLine');
    }

    // 有可选目标时，提交空目标/不存在的目标必须被拒绝而不是抛出异常；随后仍可正常提交合法目标。
    const pendingState = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['flashlight', 'sprint', 'bow'], controller: 'human' },
          { name: '乙', skillIds: ['sprint', 'spikes', 'curse'], controller: 'human' },
        ],
      },
      FIXED_RNG,
    );
    expect(startSchrodingerAction(pendingState, 'searchArea').ok).toBe(true);
    const prompt = getSchrodingerPrompt(pendingState)!;
    expect(prompt.kind).toBe('targetPlayer');
    expect(submitSchrodingerAnswer(pendingState, { kind: 'targetPlayer', targetId: '' }).ok).toBe(false);
    expect(submitSchrodingerAnswer(pendingState, { kind: 'targetPlayer', targetId: 'nope' }).ok).toBe(false);
    expect(submitSchrodingerAnswer(pendingState, { kind: 'targetPlayer', targetId: 'p2' }).ok).toBe(true);
  });

  it('缩圈恰好淘汰当前应行动的玩家时自动顺延到下一个存活玩家，不会把回合卡在已淘汰玩家身上', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: '乙', skillIds: ['curse', 'goldenBlade', 'spikes'], controller: 'ai' },
          { name: '丙', skillIds: ['heavyStrike', 'crush', 'invincible'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p1');
    startShrinkPending(state);
    let guard = 0;
    let p1Answered = 0;
    while (state.pending && guard < 20) {
      guard += 1;
      const prompt = getSchrodingerPrompt(state)!;
      expect(prompt.kind).toBe('shrinkSafe');
      // 当前应行动的甲自报「不在安全区」被缩圈淘汰；其他人报告在安全区内。
      const res = submitSchrodingerAnswer(
        state,
        prompt.playerId === 'p1'
          ? { kind: 'shrinkSafe', safe: false }
          : { kind: 'shrinkSafe', safe: true },
      );
      if (!res.ok) throw new Error(res.error);
      if (prompt.playerId === 'p1') p1Answered += 1;
    }
    expect(p1Answered).toBeGreaterThan(0);
    expect(state.phase).not.toBe('gameOver');
    expect(state.players.find((p) => p.id === 'p1')?.alive).toBe(false);
    // 回合不能停在已淘汰的 p1 身上：顺延到下一个存活玩家，AI 仍可正常选择行动。
    const current = getSchrodingerCurrentPlayer(state);
    expect(current.alive).toBe(true);
    expect(current.id).toBe('p2');
    expect(chooseSchrodingerActionType(state, FIXED_RNG)).not.toBeNull();
  });

  it('攻击目标兜底选择不会打自己的单格：可能位置只剩目标格且没有确定在格内的对手时改选安全格', () => {
    // 大规模自对弈在 8×8 残局发现：所有候选目标都因自伤风险被否定时，旧的 targetCoord 兜底会选中
    // 「有对手可能所在的自己的单格」，行动者报告在目标格而对手报告不在 → 自己打死自己（finisherAttack 尤为明显）。
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: '乙', skillIds: ['curse', 'sprint', 'spikes'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    const p1 = state.players.find((p) => p.id === 'p1')!;
    const p2 = state.players.find((p) => p.id === 'p2')!;
    p1.possible = [c('1a')];
    p2.possible = [c('1a'), c('2b')]; // 对手可能与自己同格，但并未锁定在该格
    for (const actionType of ['normalAttack', 'finisherAttack', 'bow', 'curse'] as const) {
      state.pending = { actionType } as unknown as SchrodingerState['pending'];
      const answer = chooseSchrodingerPromptAnswer(state, {
        id: 'probe',
        playerId: 'p1',
        kind: 'targetCoord',
        question: '',
      });
      expect(answer.kind).toBe('targetCoord');
      if (answer.kind === 'targetCoord') {
        expect('1a').not.toBe(
          `${answer.coord.row}${String.fromCharCode(97 + answer.coord.col)}`,
        );
      }
    }

    // 自对弈种子 5223385（2 人 8×8 残局）：普攻未命中后触发补刀，p1 可能位置 {3d,4c}、p2 锁定在远处 5e。
    // 若补刀选目标 3d，报告目标后可能集合会收窄为「能普攻 3d 的起点」= {3d}，p1 必须报告在 3d 而附近无对手 → 自杀。
    p1.possible = [c('3d'), c('4c')];
    p2.possible = [c('5e')];
    for (const actionType of ['normalAttack', 'finisherAttack'] as const) {
      state.pending = { actionType } as unknown as SchrodingerState['pending'];
      const answer = chooseSchrodingerPromptAnswer(state, {
        id: 'probe2',
        playerId: 'p1',
        kind: 'targetCoord',
        question: '',
      });
      expect(answer.kind).toBe('targetCoord');
      if (answer.kind === 'targetCoord') {
        const text = `${answer.coord.row}${String.fromCharCode(97 + answer.coord.col)}`;
        expect(text).not.toBe('3d');
      }
    }
  });

  it('残局双方可能位置都是对角两格时不会互相空挥普通攻击；补刀没有安全目标时直接放弃', () => {
    // 大规模自对弈发现（8×8 种子 3221163）：缩圈后只剩中央 2×2（4d/4e/5d/5e），双方可能位置都是对角两格
    // {4d,5e}。攻击 4d/5e 会把行动者可能位置收窄为单人格并被迫报告在目标格（对手报告不在 → 自杀），
    // 4e/5d 又不在对手可能位置中；旧兜底会选一个必失目标，双方互相普通攻击空挥到 120 回合强制呐喊。
    const state = createSchrodingerGame(
      {
        boardSize: 8,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: '乙', skillIds: ['spikes', 'sprint', 'curse'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    const centralKeys = new Set(['4d', '4e', '5d', '5e']);
    state.removedCells = allCoords(8)
      .filter((coord) => !centralKeys.has(`${coord.row}${String.fromCharCode(97 + coord.col)}`))
      .map((coord) => ({ ...coord }));
    state.shrinkBatchesApplied = state.shrinkBatches.length;
    state.turnNumber = 30; // 未到 120 回合强制推进阈值
    const p1 = state.players.find((p) => p.id === 'p1')!;
    const p2 = state.players.find((p) => p.id === 'p2')!;
    p1.possible = [c('4d'), c('5e')];
    p2.possible = [c('4d'), c('5e')];
    for (const r of [0.1, 0.5, 0.9]) {
      const action = chooseSchrodingerActionType(state, () => r);
      expect(action).not.toBeNull();
      expect(action).not.toBe('normalAttack');
    }
    state.pendingFinisher = { playerId: 'p1' };
    expect(chooseSchrodingerActionType(state, FIXED_RNG)).toBe('declineFinisher');
  });

  it('缩圈必死风险在局面评估中权重足够高：可能位置全在下一批缩掉的格子上时评分大幅低于安全格', () => {
    // 大规模自对弈发现：旧评估对「可能位置全部落在下一批缩圈格」只扣 170 分（局面分再乘 ~0.35 ≈ 50），
    // 远小于击杀/进攻收益，导致 AI 为保留进攻机会把可能集合留在缩圈区、缩圈时被淘汰。
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: '乙', skillIds: ['curse', 'sprint', 'spikes'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    const p1 = state.players.find((p) => p.id === 'p1')!;
    p1.possible = [c('1a')]; // 首批缩掉的四角之一
    const dangerous = _schrodingerAiHelpers.evaluateSchrodingerState(state, 'p1');
    p1.possible = [c('2b')]; // 安全格
    const safe = _schrodingerAiHelpers.evaluateSchrodingerState(state, 'p1');
    expect(safe - dangerous).toBeGreaterThan(10_000);
  });

  it('终局僵局破除：2×2 残局无多格覆盖技能时不会无限「了」/查行列循环，超过 120 回合后主动普通攻击并呐喊推进', () => {
    // 大规模自对弈发现种子 3021507（玩家1：疾跑/隐秘/无敌，玩家2：大压/金刀/弓箭）：
    // 缩圈全部结束后只剩中央 2×2，双方都没有能一次覆盖多格的技能；单格攻击每次只能排除一个格，
    // 对手下一次「了」又把可能集合扩散回 3~4 格，双方又不愿先呐喊暴露自己，结果 1 万+ 回合不结束。
    function mulberry32(seed: number): () => number {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const rng = mulberry32(3021507);
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: 'AI-1', skillIds: ['sprint', 'stealth', 'invincible'], controller: 'ai' },
          { name: 'AI-2', skillIds: ['crush', 'goldenBlade', 'bow'], controller: 'ai' },
        ],
      },
      rng,
    );
    let guard = 0;
    while (state.phase !== 'gameOver' && guard < 2500) {
      guard += 1;
      if (state.pending) {
        const prompt = getSchrodingerPrompt(state)!;
        const res = submitSchrodingerAnswer(state, chooseSchrodingerPromptAnswer(state, prompt, rng));
        expect(res.ok).toBe(true);
        continue;
      }
      if (state.pendingTurnEnd) {
        expect(confirmSchrodingerTurn(state).ok).toBe(true);
        continue;
      }
      const actionType = chooseSchrodingerActionType(state, rng);
      expect(actionType).not.toBeNull();
      expect(startSchrodingerAction(state, actionType!).ok).toBe(true);
    }
    expect(state.phase).toBe('gameOver');
    expect(state.turnNumber).toBeLessThan(300);
    // 超过阈值后 AI 主动推进：出现普通攻击与呐喊，并由呐喊/淘汰正常分出胜负。
    expect(state.replay.some((step) => step.label.includes('呐喊'))).toBe(true);
  }, 30000);
});


describe('v3.2 薛定谔模式 2×2 连续「了」规则', () => {
  it('缩到中央 2×2 后连续「了」上限为 1；未缩完仍为 2；AI 不会在受限时选择「了」', () => {
    const state = createSchrodingerGame(
      {
        boardSize: 6,
        players: [
          { name: '甲', skillIds: ['bow', 'flashlight', 'sprint'], controller: 'ai' },
          { name: '乙', skillIds: ['bow', 'curse', 'spikes'], controller: 'ai' },
        ],
      },
      FIXED_RNG,
    );
    const p1 = state.players[0];
    expect(schrodingerLeLimit(state)).toBe(2);
    p1.consecutiveLeCount = 1;
    expect(canStartSchrodingerAction(state, 'le')).toBeNull();
    p1.consecutiveLeCount = 2;
    expect(canStartSchrodingerAction(state, 'le')).toContain('连续「了」已达 2 次');

    const center = new Set(['3c', '3d', '4c', '4d']);
    state.removedCells = allCoords(6)
      .filter((coord) => !center.has(coordKey(coord)))
      .map((coord) => ({ ...coord }));
    state.shrinkBatchesApplied = state.shrinkBatches.length;
    expect(schrodingerLeLimit(state)).toBe(1);
    expect(playableCells(state)).toHaveLength(4);

    p1.consecutiveLeCount = 1;
    p1.possible = [c('3c'), c('4d')];
    expect(canStartSchrodingerAction(state, 'le')).toContain('2×2');
    for (const r of [0.05, 0.5, 0.95]) {
      const probe = structuredClone(state);
      const action = chooseSchrodingerActionType(probe, () => r);
      expect(action).not.toBeNull();
      expect(action).not.toBe('le');
    }

    // 未使用「了」时仍可「了」一次；使用后连续「了」计数变为 1，本回合立即禁止再次「了」
    p1.consecutiveLeCount = 0;
    expect(startSchrodingerAction(state, 'le').ok).toBe(true);
    while (state.pending) {
      const prompt = getSchrodingerPrompt(state)!;
      answer(state, chooseSchrodingerPromptAnswer(state, prompt, FIXED_RNG));
    }
    expect(p1.consecutiveLeCount).toBe(1);
    if (state.pendingTurnEnd) expect(confirmSchrodingerTurn(state).ok).toBe(true);
    // 轮到乙：乙「了」一次 → 回到甲，此时甲连续「了」计数仍为 1，不能连续第二次「了」
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p2');
    const p2 = state.players[1];
    p2.consecutiveLeCount = 0;
    expect(startSchrodingerAction(state, 'le').ok).toBe(true);
    while (state.pending) {
      const prompt = getSchrodingerPrompt(state)!;
      answer(state, chooseSchrodingerPromptAnswer(state, prompt, FIXED_RNG));
    }
    if (state.pendingTurnEnd) expect(confirmSchrodingerTurn(state).ok).toBe(true);
    expect(getSchrodingerCurrentPlayer(state).id).toBe('p1');
    expect(p1.consecutiveLeCount).toBe(1);
    expect(canStartSchrodingerAction(state, 'le')).toContain('2×2');
  });
});
