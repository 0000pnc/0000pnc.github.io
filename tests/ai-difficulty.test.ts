import { describe, expect, it } from 'vitest';
import {
  AiDifficulty,
  Coord,
  GameState,
  SkillId,
  coordsInCol,
  formatCoord,
  getCurrentPicker,
  getCurrentPlayer,
} from '../src/engine/state';
import {
  applyAction,
  createGame,
  pickStartPosition,
  validateGameConfig,
} from '../src/engine/turnEngine';
import { getWalkTwoDestinations } from '../src/engine/moveRules';
import { generateShrinkBatches } from '../src/engine/shrink';
import { buildObservation } from '../src/ai/observation';
import {
  _classicAiInternals,
  chooseAction,
  chooseDuelStartPosition,
  chooseStartPosition,
} from '../src/ai/agent';
import { FIXED_RNG, c, must, p, started } from './helpers';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function coordKeys(coords: Coord[]): string[] {
  return coords.map(formatCoord).sort();
}

type SimResult = { state: GameState; steps: number; actions: number };

function simulate(
  skills: SkillId[],
  diffs: AiDifficulty[],
  seed: number,
  maxSteps = 1000,
): SimResult {
  const rng = mulberry32(seed);
  const state = createGame(
    {
      players: skills.map((skillId, index) => ({
        name: `AI-${index + 1}`,
        skillId,
        controller: 'ai' as const,
        aiDifficulty: diffs[index],
      })),
    },
    rng,
  );
  let steps = 0;
  let actions = 0;
  while (state.phase !== 'gameOver' && steps < maxSteps) {
    const inDuelPicking = state.phase === 'duel' && state.duel?.stage === 'picking';
    if (state.phase === 'picking' || inDuelPicking) {
      const picker = getCurrentPicker(state)!;
      const obs = buildObservation(state, picker.id);
      const coord =
        obs.phase === 'duelPicking' ? chooseDuelStartPosition(obs, rng) : chooseStartPosition(obs, rng);
      const result = pickStartPosition(state, picker.id, coord);
      if (!result.ok) throw new Error(`AI 选位被拒绝：${result.error}`);
    } else {
      const actor = getCurrentPlayer(state);
      const obs = buildObservation(state, actor.id);
      const action = chooseAction(obs, rng);
      const inDuelTurn = state.phase === 'duel';
      const result = applyAction(state, action, rng);
      if (!result.ok) throw new Error(`AI 行动被拒绝（${JSON.stringify(action)}）：${result.error}`);
      actions += 1;
      // 死斗回合中三档 AI 都只能使用 了 / 走 2 步 / 普通攻击
      if (inDuelTurn) {
        expect(['le', 'walkTwo', 'normalAttack']).toContain(action.type);
      }
    }
    steps += 1;
  }
  return { state, steps, actions };
}

describe('AI 难度配置与信息对称', () => {
  it('validateGameConfig 校验 AI 难度；未指定默认 normal；人类玩家固定 normal', () => {
    const base = [
      {
        name: '甲',
        skillId: 'bow' as const,
        controller: 'ai' as const,
        aiDifficulty: 'hard' as const,
      },
      { name: '乙', skillId: 'flashlight' as const, controller: 'ai' as const },
    ];
    expect(validateGameConfig({ players: base })).toBeNull();
    expect(
      validateGameConfig({
        players: [
          { ...base[0], aiDifficulty: 'nightmare' as unknown as AiDifficulty },
          base[1],
        ],
      }),
    ).toContain('AI 难度无效');

    const state = createGame({ players: base }, FIXED_RNG);
    expect(p(state, 'p1').aiDifficulty).toBe('hard');
    expect(p(state, 'p2').aiDifficulty).toBe('normal');

    const humanState = createGame(
      {
        players: [
          { name: '甲', skillId: 'bow', controller: 'human', aiDifficulty: 'hard' },
          { name: '乙', skillId: 'flashlight', controller: 'ai', aiDifficulty: 'easy' },
        ],
      },
      FIXED_RNG,
    );
    expect(p(humanState, 'p1').aiDifficulty).toBe('normal');
    expect(p(humanState, 'p2').aiDifficulty).toBe('easy');
  });

  it('难度只保存在自身公开配置中，不改变观察与对手隐藏信息', () => {
    const stateA = started([
      { name: 'AI', skillId: 'bow', at: '1a', controller: 'ai', aiDifficulty: 'easy' },
      { name: '乙', skillId: 'stealth', at: '5f' },
    ]);
    const stateB = started([
      { name: 'AI', skillId: 'bow', at: '1a', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'stealth', at: '2b' },
    ]);
    const obsA = buildObservation(stateA, 'p1');
    const obsB = buildObservation(stateB, 'p1');
    expect(obsA.self.aiDifficulty).toBe('easy');
    expect(obsB.self.aiDifficulty).toBe('hard');
    expect(obsA.beliefs.p2).toEqual({ candidates: null, exact: false });
    expect(obsB.beliefs.p2).toEqual({ candidates: null, exact: false });
    expect(obsA.selfExposure).toEqual(obsB.selfExposure);
  });

  it('selfExposure：初始未知；走 2 步公开出发点；查行列公开自己的一列/行；重击公开确切位置；普通攻击也会按攻击范围缩小攻击者可能位置', () => {
    const s1 = started([
      { name: 'AI', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '4d' },
    ]);
    expect(buildObservation(s1, 'p1').selfExposure).toEqual({ candidates: null, exact: false });
    must(s1, { type: 'normalAttack', target: c('1b') }); // p1 未命中：未命中不暴露落点，但攻击范围暴露攻击者只能位于 1b 及其相邻格
    const exp1 = buildObservation(s1, 'p1').selfExposure;
    expect(exp1.exact).toBe(false);
    expect(coordKeys(exp1.candidates!)).toEqual(coordKeys([c('1a'), c('1b'), c('1c'), c('2b')]));

    const s2 = started([
      { name: 'AI', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '4d' },
    ]);
    must(s2, { type: 'walkTwo', to: c('1c') });
    const exp2 = buildObservation(s2, 'p1').selfExposure;
    expect(exp2.exact).toBe(false);
    expect(coordKeys(exp2.candidates!)).toEqual(coordKeys(getWalkTwoDestinations(c('1a'), 6)));
    expect(exp2.candidates).toContainEqual(c('1c'));
    expect(exp2.candidates).not.toContainEqual(c('1a'));

    const s3 = started([
      { name: 'AI', skillId: 'bow', at: '2c', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '5e' },
    ]);
    must(s3, { type: 'inspectLine', targetId: 'p2', lineType: 'row' }); // 问行 → 公开自己所在列
    const exp3 = buildObservation(s3, 'p1').selfExposure;
    expect(exp3.exact).toBe(false);
    expect(coordKeys(exp3.candidates!)).toEqual(coordKeys(coordsInCol(2, 6)));

    const s4 = started([
      { name: 'AI', skillId: 'heavyStrike', at: '3c', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    must(s4, { type: 'heavyStrike' });
    expect(buildObservation(s4, 'p1').selfExposure).toEqual({
      candidates: [c('3c')],
      exact: true,
    });
  });
});

describe('三档难度的决策特征', () => {
  it('位置未知时普通/困难先搜区；简单只会基础移动与普通攻击，且不会使用技能', () => {
    const state = started([
      { name: 'AI', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    expect(chooseAction(buildObservation(state, 'p1'), mulberry32(9), 'normal')).toEqual({
      type: 'searchArea',
      targetId: 'p2',
    });
    expect(chooseAction(buildObservation(state, 'p1'), mulberry32(9), 'hard').type).toBe(
      'searchArea',
    );
    for (let seed = 1; seed <= 12; seed += 1) {
      const action = chooseAction(buildObservation(state, 'p1'), mulberry32(seed), 'easy');
      expect(['le', 'walkTwo', 'normalAttack']).toContain(action.type);
    }

    // 确切知道远处敌人：普通与困难会用弓箭击杀；简单不用技能
    const exactObs = buildObservation(state, 'p1');
    exactObs.beliefs.p2 = { candidates: [c('6f')], exact: true };
    expect(chooseAction(exactObs, mulberry32(5), 'normal')).toEqual({
      type: 'bow',
      target: c('6f'),
    });
    expect(chooseAction(exactObs, mulberry32(5), 'hard')).toEqual({
      type: 'bow',
      target: c('6f'),
    });
    for (let seed = 1; seed <= 12; seed += 1) {
      const action = chooseAction(exactObs, mulberry32(seed), 'easy');
      // v2.0：面对没有攻击性技能的远处对手，简单 AI 也会在安全时尝试「呐喊」。
      expect(['le', 'walkTwo', 'shout']).toContain(action.type);
    }
  });

  it('困难难度不会在 3×3 内没有对手时发动领域自损', () => {
    const state = started([
      { name: 'AI', skillId: 'domain', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    for (let seed = 1; seed <= 12; seed += 1) {
      const action = chooseAction(buildObservation(state, 'p1'), mulberry32(seed), 'hard');
      expect(action.type).not.toBe('domain');
    }
  });

  it('困难难度在无法立即击杀、但下回合会被强敌重击命中时会开启无敌', () => {
    const state = started([
      { name: 'AI', skillId: 'invincible', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'heavyStrike', at: '2b' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.beliefs.p2 = { candidates: [c('2b')], exact: true };
    expect(chooseAction(obs, mulberry32(3), 'hard')).toEqual({ type: 'invincible' });
  });

  it('补刀：困难难度对确切目标追加攻击；简单难度总是放弃补刀', () => {
    const state = started([
      { name: 'AI', skillId: 'finisher', at: '2b', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '2c' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.pendingFinisher = true;
    obs.beliefs.p2 = { candidates: [c('2c')], exact: true };
    expect(chooseAction(obs, mulberry32(3), 'hard')).toEqual({
      type: 'finisherAttack',
      target: c('2c'),
    });
    expect(chooseAction(obs, mulberry32(3), 'easy')).toEqual({ type: 'declineFinisher' });
  });
});

describe('v1.5 · 困难 AI 的深度搜索与参数重评', () => {
  it('开局位置未知时不会盲目使用范围技能并公开自己的位置', () => {
    const state = started([
      { name: 'AI', skillId: 'heavyStrike', at: '1a', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'heavyStrike', at: '6f' },
    ]);
    const obs = buildObservation(state, 'p1');
    // 开局全盘未知：重击覆盖 8/36 格，不足 0.4 的期望覆盖阈值，不应作为开局首选。
    for (let seed = 1; seed <= 8; seed += 1) {
      const action = chooseAction(obs, mulberry32(seed), 'hard');
      expect(action.type).not.toBe('heavyStrike');
    }
  });

  it('死斗 2×2 中经过探测收敛到两个候选格时，不会选择有 50% 自杀风险的自格攻击', () => {
    const state = started([
      { name: 'AI', skillId: 'domain', at: '3c', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'domain', at: '3d' },
    ]);
    must(state, { type: 'domain' });
    expect(pickStartPosition(state, 'p1', c('2a')).ok).toBe(true);
    expect(pickStartPosition(state, 'p2', c('1b')).ok).toBe(true);
    // 双方轮流攻击空格，使公开信息收敛到 p1 视角下 p2 位于 {1b, 2a}。
    must(state, { type: 'normalAttack', target: c('2b') });
    must(state, { type: 'normalAttack', target: c('1a') });
    must(state, { type: 'normalAttack', target: c('1a') });
    must(state, { type: 'normalAttack', target: c('2b') });
    const obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2.candidates?.map(formatCoord).sort()).toEqual(['1b', '2a']);
    const action = chooseAction(obs, () => 0.5, 'hard');
    if (action.type === 'normalAttack') {
      expect(formatCoord(action.target)).not.toBe('2a');
    }
  });
});

describe('v1.4 · 困难 AI 的简单搜索', () => {
  it('浅层搜索会避开对手下一回合可直接击杀的落点', () => {
    const state = started([
      { name: 'AI', skillId: 'flashlight', at: '3c', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'goldenBlade', at: '2b' },
    ]);
    // 通过公开信息得知对手确切位置（模拟公开揭示后的认知，不读取隐藏位置）。
    const obs = buildObservation(state, 'p1');
    obs.beliefs.p2 = { candidates: [c('2b')], exact: true };
    // 2b 的对手下一步可击杀：3c（金刀斜角）、2c / 3b（普通攻击相邻）。
    // 安全落点为 4c 或 3d（远离上述攻击范围）。
    const danger = new Set(['3c', '2c', '3b']);
    for (let seed = 1; seed <= 6; seed += 1) {
      const action = chooseAction(obs, mulberry32(seed), 'hard');
      expect(['le', 'walkTwo']).toContain(action.type);
      if (action.type === 'le' || action.type === 'walkTwo') {
        expect(danger.has(formatCoord(action.to))).toBe(false);
      }
    }
  });

  it('经典 AI 用对手可能位置集合约束攻击：只打可能格，确定击杀时直接使用弓箭', () => {
    const state = started([
      { name: 'AI', skillId: 'bow', at: '3c', controller: 'ai', aiDifficulty: 'normal' },
      { name: '乙', skillId: 'sprint', at: '4e' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.beliefs.p2 = { candidates: [c('1a')], exact: true };
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 4; seed += 1) {
        const action = chooseAction(obs, mulberry32(seed), difficulty);
        expect(action).toMatchObject({ type: 'bow', target: c('1a') });
      }
    }

    // 范围技能同样不能选择完全覆盖不到对手可能位置的方向/区域
    const areaState = started([
      { name: 'AI', skillId: 'heavyStrike', at: '3c', controller: 'ai', aiDifficulty: 'normal' },
      { name: '乙', skillId: 'sprint', at: '4e' },
    ]);
    const areaObs = buildObservation(areaState, 'p1');
    areaObs.beliefs.p2 = { candidates: [c('6f')], exact: false };
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 4; seed += 1) {
        const action = chooseAction(areaObs, mulberry32(seed), difficulty);
        expect(action.type).not.toBe('heavyStrike');
        if (action.type === 'normalAttack' || action.type === 'goldenBlade') {
          expect(formatCoord(action.target)).toBe('6f');
        }
      }
    }
  });

  it('经典 AI 更谨慎地暴露自己：位置已公开且对手可能在一步击杀范围内时，移动到安全格而不是原地查行列', () => {
    const state = started([
      { name: 'AI', skillId: 'bow', at: '2d', controller: 'ai', aiDifficulty: 'normal' },
      { name: '乙', skillId: 'flashlight', at: '5e' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.selfExposure = { candidates: [c('2d')], exact: true };
    obs.beliefs.p2 = { candidates: [c('2d'), c('3e'), c('1a')], exact: false };
    // 对手可能位于 2d / 3e / 1a，其普通攻击一步可击杀的范围：
    const danger = new Set([
      '2d', '1d', '2c', '2e', '3d',
      '3e', '3f', '4e',
      '1a', '1b', '2a',
    ]);
    for (const difficulty of ['normal', 'hard'] as const) {
      const action = chooseAction(obs, FIXED_RNG, difficulty);
      expect(['le', 'walkTwo', 'sprint']).toContain(action.type);
      if (action.type === 'le' || action.type === 'walkTwo' || action.type === 'sprint') {
        expect(danger.has(formatCoord(action.to))).toBe(false);
      }
    }
  });

  it('经典 AI 结合分区与攻击范围推断对手确切位置：已知在左下区且对手攻击 3a ⇒ 必定在 4a', () => {
    const state = started([
      { name: 'AI', skillId: 'bow', at: '6a', controller: 'ai', aiDifficulty: 'normal' },
      { name: '乙', skillId: 'sprint', at: '4a' },
    ]);
    must(state, { type: 'searchArea', targetId: 'p2' }); // 公开乙在「左下」分区
    must(state, { type: 'normalAttack', target: c('3a') }); // 乙从 4a 普通攻击 3a（未命中）
    expect(getCurrentPlayer(state).id).toBe('p1');
    const obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2).toEqual({ candidates: [c('4a')], exact: true });
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 3; seed += 1) {
        const action = chooseAction(obs, mulberry32(seed), difficulty);
        expect(action).toMatchObject({ type: 'bow', target: c('4a') });
      }
    }
  });

  it('经典 AI 面对已经呐喊或接近靠呐喊获胜的对手会停止对喊并逼近制止', () => {
    const state = started([
      { name: 'AI', skillId: 'sprint', at: '1a', controller: 'ai', aiDifficulty: 'normal' },
      { name: '乙', skillId: 'sprint', at: '6f' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.self.normalAttacksPerformed = 2;
    obs.beliefs.p2 = { candidates: [c('6f')], exact: true };
    const distance = (coord: Coord) => Math.abs(coord.row - 6) + Math.abs(coord.col - 5);
    // 对手已开始连续呐喊（位置已公开）
    obs.players[1].shoutStreak = 1;
    obs.players[1].victoryPoints = 0;
    for (const difficulty of ['normal', 'hard'] as const) {
      const action = chooseAction(obs, FIXED_RNG, difficulty);
      expect(action.type).not.toBe('shout');
      expect(['le', 'walkTwo', 'sprint']).toContain(action.type);
      if (action.type === 'le' || action.type === 'walkTwo' || action.type === 'sprint') {
        expect(distance(action.to)).toBeLessThan(distance(c('1a')));
      }
    }
    // 对手已接近靠下一次连续呐喊获胜（胜利点数达到目标前 1 点）
    obs.players[1].shoutStreak = 0;
    obs.players[1].victoryPoints = 2;
    for (const difficulty of ['normal', 'hard'] as const) {
      const action = chooseAction(obs, FIXED_RNG, difficulty);
      expect(action.type).not.toBe('shout');
    }
  });

  it('经典 AI 不会忽视半血后被诅咒致死的风险：位置已公开时优先走位而不是原地查行列', () => {
    const state = started([
      { name: 'AI', skillId: 'bow', at: '2b', controller: 'ai', aiDifficulty: 'normal' },
      { name: '乙', skillId: 'curse', at: '6f' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.self.hp = 0.5;
    obs.selfExposure = { candidates: [c('2b')], exact: true };
    for (const difficulty of ['normal', 'hard'] as const) {
      const action = chooseAction(obs, FIXED_RNG, difficulty);
      expect(['le', 'walkTwo', 'sprint']).toContain(action.type);
    }
  });

  it('回放复现：位置已被公开锁定且对手有明显一步杀威胁时，优先走位逃离而不是继续查行列', () => {
    // 复现分享回放：p1(弓箭 0 次) 位于 6c，公开信息已被锁定到 6c；
    // p2 从 4a 走 2 步后，可能位置为 {2a,3b,4c,5b,6a}，其中 5b 可用金刀一步击杀 6c。
    const state = createGame(
      {
        boardSize: 6,
        players: [
          { name: '玩家1', skillId: 'bow', controller: 'ai', aiDifficulty: 'normal' },
          { name: '玩家2', skillId: 'goldenBlade', controller: 'ai', aiDifficulty: 'normal' },
        ],
      },
      FIXED_RNG,
    );
    state.turnOrder = ['p2', 'p1'];
    state.pickIndex = 0;
    expect(pickStartPosition(state, 'p2', c('3a')).ok).toBe(true);
    expect(pickStartPosition(state, 'p1', c('6c')).ok).toBe(true);
    const actions = [
      { type: 'searchArea', targetId: 'p1' },
      { type: 'searchArea', targetId: 'p2' },
      { type: 'normalAttack', target: c('4a') },
      { type: 'bow', target: c('1c') },
      { type: 'goldenBlade', target: c('4b') },
      { type: 'inspectLine', targetId: 'p2', lineType: 'col' },
      { type: 'le', to: c('4a') },
      { type: 'inspectLine', targetId: 'p2', lineType: 'row' },
      { type: 'walkTwo', to: c('5b') },
    ] as const;
    for (const action of actions) {
      const result = applyAction(state, action as never, FIXED_RNG);
      expect(result.ok).toBe(true);
    }
    expect(getCurrentPlayer(state).id).toBe('p1');
    const obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2.candidates?.map(formatCoord).sort()).toEqual(['2a', '3b', '4c', '5b', '6a']);
    // p1 已在 6c 被完全锁定：原地查行列/搜区会在下一回合被 5b 的金刀击杀；
    // 安全落点只有 6d（一步）与 6e（走 2 步）。
    const safe = new Set(['6d', '6e']);
    for (const difficulty of ['normal', 'hard'] as const) {
      const action = chooseAction(obs, FIXED_RNG, difficulty);
      expect(['le', 'walkTwo']).toContain(action.type);
      if (action.type === 'le' || action.type === 'walkTwo') {
        expect(safe.has(formatCoord(action.to))).toBe(true);
      }
    }
  });
});

describe('三档难度自对弈与强度', () => {
  it('只通过观察决策：困难/普通/简单独立与混合对局均合法结束，死斗只使用基础操作', () => {
    const scenarios: Array<{ skills: SkillId[]; diffs: AiDifficulty[]; seeds: number[] }> = [
      { skills: ['domain', 'domain'], diffs: ['hard', 'hard'], seeds: [1, 2, 3] },
      { skills: ['bow', 'stealth', 'curse'], diffs: ['hard', 'normal', 'easy'], seeds: [1, 2, 3] },
      {
        skills: ['finisher', 'spikes', 'domain', 'sprint'],
        diffs: ['hard', 'hard', 'easy', 'normal'],
        seeds: [1, 2, 3, 4],
      },
      { skills: ['bow', 'goldenBlade'], diffs: ['easy', 'easy'], seeds: [1, 2, 3] },
    ];
    for (const scenario of scenarios) {
      for (const seed of scenario.seeds) {
        const result = simulate(scenario.skills, scenario.diffs, seed, 1000);
        expect(result.state.phase).toBe('gameOver');
        expect(result.state.result === 'winner' || result.state.result === 'draw').toBe(true);
        expect(result.state.duel).toBeNull();
        expect(result.state.players.every((player) => !player.inDuel)).toBe(true);
        expect(result.actions).toBeGreaterThan(0);
      }
    }
  });

  it('固定种子镜像对弈中强度排序为 困难 > 普通 > 简单', { timeout: 30000 }, () => {
    const skills: SkillId[] = [
      'bow',
      'heavyStrike',
      'crush',
      'curse',
      'sprint',
      'finisher',
      'goldenBlade',
      'returnSpear',
    ];
    const play = (a: AiDifficulty, b: AiDifficulty) => {
      let aWins = 0;
      let bWins = 0;
      let stalls = 0;
      for (let skillIdx = 0; skillIdx < skills.length; skillIdx += 1) {
        for (let seed = 1; seed <= 20; seed += 1) {
          const swapSeats = seed % 2 === 0;
          const diffs: AiDifficulty[] = swapSeats ? [b, a] : [a, b];
          const result = simulate(
            [skills[skillIdx], skills[skillIdx]],
            diffs,
            seed * 131 + skillIdx * 29 + 9000,
          );
          if (result.state.phase !== 'gameOver') {
            stalls += 1;
            continue;
          }
          if (result.state.result === 'draw') continue;
          const aSeat = swapSeats ? 1 : 0;
          if (result.state.winnerIds[0] === `p${aSeat + 1}`) aWins += 1;
          else bWins += 1;
        }
      }
      return { aWins, bWins, stalls };
    };

    const hardVsNormal = play('hard', 'normal');
    const hardVsEasy = play('hard', 'easy');
    const normalVsEasy = play('normal', 'easy');
    expect(hardVsNormal.stalls + hardVsEasy.stalls + normalVsEasy.stalls).toBe(0);
    expect(hardVsNormal.aWins).toBeGreaterThan(hardVsNormal.bWins);
    expect(hardVsEasy.aWins).toBeGreaterThan(hardVsEasy.bWins);
    expect(normalVsEasy.aWins).toBeGreaterThan(normalVsEasy.bWins);
  });
});

describe('v3.2 自对弈训练修订：暴露评估、技能时机与残血领域', () => {
  it('普通攻击会公开攻击格：已被搜区锁定在分区后原地攻击会让坐标完全暴露，普通/困难 AI 都不会这样送命', () => {
    // 复现玩家反馈回放（6×6，玩家1=弓箭、玩家2=金刀）：双方各搜区一次后，
    // 玩家2 知道玩家1 在左下分区；玩家2 若在 5c 普通攻击 5d 未命中，合法起点 {5c,5d,5e,4d} ∩ 左下 = {5c}，
    // 坐标完全暴露，随后被玩家1 的弓箭直接击杀。
    const state = started([
      { name: '玩家1', skillId: 'goldenBlade', at: '5c', controller: 'ai', aiDifficulty: 'hard' },
      { name: '玩家2', skillId: 'bow', at: '5f' },
    ]);
    must(state, { type: 'searchArea', targetId: 'p2' }); // 玩家1 → 玩家2 在右下分区
    must(state, { type: 'searchArea', targetId: 'p1' }); // 玩家2 → 玩家1 在左下分区
    expect(getCurrentPlayer(state).id).toBe('p1');
    const obs = buildObservation(state, 'p1');
    expect(obs.selfExposure.exact).toBe(false);
    expect(obs.selfExposure.candidates?.map(formatCoord).sort()).toEqual([
      '4a', '4b', '4c', '5a', '5b', '5c', '6a', '6b', '6c',
    ]);
    // 直接验证暴露评估：在 5c 普通攻击 5d 后，对手眼中只剩 5c 一个可能位置（暴露度 1）。
    expect(
      _classicAiInternals.exposureAfterAction(obs, { type: 'normalAttack', target: c('5d') }, c('5c')),
    ).toBe(1);
    // 移动到其他格（如 5b）时不会完全暴露：公开可能位置从 9 格扩散到 15 格，5b 只是其中之一。
    expect(
      _classicAiInternals.exposureAfterAction(obs, { type: 'le', to: c('5b') }, c('5b')),
    ).toBeCloseTo(1 / 15, 5);
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 8; seed += 1) {
        const action = chooseAction(structuredClone(obs), mulberry32(seed * 13 + 5), difficulty);
        const attacksExposedCell =
          action.type === 'normalAttack' && formatCoord(action.target) === '5d';
        expect(attacksExposedCell).toBe(false);
      }
    }
  });

  it('有限次数技能的时机评估：困难 AI 不会把仅 1 次的弓箭用在 1/3 命中率的猜测上，确定击杀时果断使用', () => {
    const state = started([
      { name: 'AI', skillId: 'bow', at: '2d', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'sprint', at: '6f' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.beliefs.p2 = { candidates: [c('1a'), c('6a'), c('6e')], exact: false };
    for (let seed = 1; seed <= 8; seed += 1) {
      const action = chooseAction(structuredClone(obs), mulberry32(seed * 7 + 1), 'hard');
      expect(action.type).not.toBe('bow');
    }
    const exact = buildObservation(state, 'p1');
    exact.beliefs.p2 = { candidates: [c('1a')], exact: true };
    for (let seed = 1; seed <= 4; seed += 1) {
      expect(chooseAction(structuredClone(exact), mulberry32(seed * 7 + 1), 'hard')).toMatchObject({
        type: 'bow',
        target: c('1a'),
      });
    }
  });

  it('残血时发动「领域」必须确认 3×3 内确有对手：低把握时普通/困难都不会自扣 0.5 送死', () => {
    const state = started([
      { name: 'AI', skillId: 'domain', at: '2d', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'sprint', at: '6f' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.self.hp = 0.5;
    // 3 个可能位置里只有 1 个在 2d 的 3×3 领域范围内（其余在远处）。
    obs.beliefs.p2 = { candidates: [c('2e'), c('6a'), c('6f')], exact: false };
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 6; seed += 1) {
        const action = chooseAction(structuredClone(obs), mulberry32(seed * 3 + 1), difficulty);
        expect(action.type).not.toBe('domain');
      }
    }
    // 确定对手就在 3×3 内（斜角相邻、不在普通攻击范围）时，困难 AI 仍会选择领域（进入自己先手的死斗）。
    const certain = buildObservation(state, 'p1');
    certain.self.hp = 0.5;
    certain.beliefs.p2 = { candidates: [c('1c')], exact: true };
    const chosen = new Set<string>();
    for (let seed = 1; seed <= 6; seed += 1) {
      chosen.add(chooseAction(structuredClone(certain), mulberry32(seed), 'hard').type);
    }
    expect(chosen.has('domain')).toBe(true);
  });

  it('多人局「领域」命中评估按“至少有一名对手在 3×3 内”的概率计算：5 名各 20% 的对手不能被当成 100% 命中', () => {
    // 大规模自对弈发现：旧评估把期望人数（概率之和）当成命中概率；5 名对手各 20% → 和=1.0 被当成必中，
    // 实际至少一人在范围内的概率只有 1 − 0.8^5 ≈ 67%，导致六人局约三成领域空放扣血、残血时自杀。
    const state = started([
      { name: 'AI', skillId: 'domain', at: '2d', controller: 'ai', aiDifficulty: 'hard' },
      { name: '乙', skillId: 'sprint', at: '6a' },
      { name: '丙', skillId: 'sprint', at: '6b' },
      { name: '丁', skillId: 'sprint', at: '6c' },
      { name: '戊', skillId: 'sprint', at: '6d' },
      { name: '己', skillId: 'sprint', at: '6e' },
    ]);
    const obs = buildObservation(state, 'p1');
    obs.self.hp = 0.5;
    const far = ['1a', '1f', '6a', '6f'];
    for (const id of ['p2', 'p3', 'p4', 'p5', 'p6']) {
      // 每人 5 个可能位置：只有 3c 落在 2d 的 3×3 领域范围内（每名对手 p=0.2）。
      obs.beliefs[id] = { candidates: [c('3c'), ...far.map((text) => c(text))], exact: false };
    }
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 10; seed += 1) {
        const action = chooseAction(structuredClone(obs), mulberry32(seed * 11 + 3), difficulty);
        expect(action.type).not.toBe('domain');
      }
    }
  });

  it('多名对手同格的概率按独立事件 1−∏(1−p) 计算：两名各 50% 同格的对手是 75% 而非概率之和 100%', () => {
    // 4x4 非 6×6 训练暴露的同类错误：攻击自己格/诅咒自己格/领域都依赖「格内是否至少有一名其他存活玩家」。
    // 旧实现把多名对手的概率之和 clamp 到 1（两名各 50% → 100% 必有人），自伤风险被算成 0。
    const state = started(
      [
        { name: 'AI', skillId: 'finisher', at: '2b', controller: 'ai', aiDifficulty: 'hard' },
        { name: '乙', skillId: 'flashlight', at: '4d' },
        { name: '丙', skillId: 'flashlight', at: '4c' },
      ],
      4,
    );
    const obs = buildObservation(state, 'p1');
    obs.beliefs.p2 = { candidates: [c('2b'), c('3c')], exact: false };
    obs.beliefs.p3 = { candidates: [c('2b'), c('3c')], exact: false };
    const opponents = obs.players.filter((p) => p.id !== 'p1');
    expect(_classicAiInternals.probabilityAnyOpponentIn(obs, [c('2b')], opponents)).toBeCloseTo(0.75, 6);
    expect(_classicAiInternals.probabilityAnyOpponentIn(obs, [c('3c')], opponents)).toBeCloseTo(0.75, 6);
    expect(_classicAiInternals.probabilityAnyOpponentIn(obs, [c('1a')], opponents)).toBe(0);
  });

  it('经典 AI 在缩到 2×2 后连续「了」上限降为 1：已用一次后不会再选择「了」，未缩完时仍为 2', () => {
    const state = started([
      { skillId: 'flashlight', at: '3c' },
      { name: '对手', skillId: 'flashlight', at: '4d' },
    ]);
    const p1 = p(state, 'p1');
    // 未缩圈：连续「了」上限为 2
    p1.consecutiveLeCount = 1;
    const fullObs = buildObservation(state, 'p1');
    expect(_classicAiInternals.maxConsecutiveLeForObs(fullObs)).toBe(2);
    p1.consecutiveLeCount = 2;
    expect(_classicAiInternals.maxConsecutiveLeForObs(buildObservation(state, 'p1'))).toBe(2);

    // 缩到中央 2×2：连续「了」上限为 1，已用一次后 AI 不得再选择「了」
    p1.consecutiveLeCount = 1;
    const batches = generateShrinkBatches(6);
    state.shrinkBatches = batches;
    state.shrinkBatchesApplied = batches.length;
    state.removedCells = batches.flat().map((coord) => ({ ...coord }));
    expect(_classicAiInternals.maxConsecutiveLeForObs(buildObservation(state, 'p1'))).toBe(1);
    for (const difficulty of ['normal', 'hard'] as const) {
      for (let seed = 1; seed <= 12; seed += 1) {
        const action = chooseAction(buildObservation(structuredClone(state), 'p1'), mulberry32(seed * 13 + 5), difficulty);
        expect(action.type).not.toBe('le');
      }
    }
  });
});
