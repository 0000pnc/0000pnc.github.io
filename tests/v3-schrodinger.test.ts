import { describe, expect, it } from 'vitest';
import { allCoords } from '../src/engine/state';
import {
  SCHRODINGER_MAX_PLAYERS,
  SCHRODINGER_SKILL_POOL,
  type SchrodingerConfig,
  confirmSchrodingerTurn,
  createSchrodingerGame,
  generateShrinkBatches,
  getSchrodingerCurrentPlayer,
  getSchrodingerPrompt,
  playableCells,
  safeCellCount,
  startSchrodingerAction,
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
  renderSchrodingerReplayModal,
} from '../src/ui/schrodingerViews';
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

  it('缩圈批次：6x6 为 4+8+8 留中央 4x4；4x4 不缩；8x8/10x10 逐层缩到 4x4', () => {
    const b6 = generateShrinkBatches(6);
    expect(b6.map((batch) => batch.length)).toEqual([4, 8, 8]);
    expect(b6[0].map((x) => `${x.row}${String.fromCharCode(97 + x.col)}`).sort()).toEqual(
      ['1a', '1f', '6a', '6f'].sort(),
    );
    expect(new Set(b6.flat().map((x) => `${x.row},${x.col}`)).size).toBe(20);

    expect(generateShrinkBatches(4)).toEqual([]);
    for (const size of [8, 10]) {
      const batches = generateShrinkBatches(size);
      const removed = new Set(batches.flat().map((x) => `${x.row},${x.col}`));
      expect(size * size - removed.size).toBe(16);
      // 最后剩下的一定是中央 4x4
      const remaining = allCoords(size).filter((x) => !removed.has(`${x.row},${x.col}`));
      expect(
        remaining.every(
          (x) =>
            x.row >= size / 2 - 1 &&
            x.row <= size / 2 + 2 &&
            x.col >= size / 2 - 2 &&
            x.col <= size / 2 + 1,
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

  it('手电报告阶段只高亮被照射的行/列，不显示其他内容', () => {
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
    const html = renderPublicBoard(state, null);
    const highlightedKeys = Array.from(
      html.matchAll(/class="[^"]*schro-cell--flashlight[^"]*"\s+data-coord="([^"]+)"/g),
      (match) => match[1],
    ).sort();
    expect(highlightedKeys).toEqual(['3a', '3b', '3c', '3d', '3e', '3f']);
    expect(html).not.toContain('schro-reveal-tag');
    expect(html).not.toContain('可能位置');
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
    state.completedTurns = 15; // 2 人局第 8 轮结束（16 回合）后第一次缩圈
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
