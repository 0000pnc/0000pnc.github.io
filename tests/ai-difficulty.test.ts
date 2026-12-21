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
import { buildObservation } from '../src/ai/observation';
import {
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

  it('selfExposure：初始未知；走 2 步公开出发点；查行列公开自己的一列/行；重击公开确切位置；未命中不暴露自己', () => {
    const s1 = started([
      { name: 'AI', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '4d' },
    ]);
    expect(buildObservation(s1, 'p1').selfExposure).toEqual({ candidates: null, exact: false });
    must(s1, { type: 'normalAttack', target: c('1b') }); // p1 未命中：不公开自己位置
    expect(buildObservation(s1, 'p1').selfExposure).toEqual({ candidates: null, exact: false });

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
