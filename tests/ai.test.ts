import { describe, expect, it } from 'vitest';
import {
  Coord,
  GameState,
  SkillId,
  addPrivateLog,
  coordsInCol,
  coordsInRow,
  formatCoord,
  getCurrentPicker,
  getCurrentPlayer,
  parseCoord,
  requirePlayer,
} from '../src/engine/state';
import {
  applyAction,
  createGame,
  pickStartPosition,
  validateGameConfig,
  type GameConfig,
} from '../src/engine/turnEngine';
import { getOneStepDestinations, getWalkTwoDestinations } from '../src/engine/moveRules';
import { buildObservation } from '../src/ai/observation';
import {
  chooseAction,
  chooseDuelStartPosition,
  chooseStartPosition,
  emergencyActions,
} from '../src/ai/agent';
import { FIXED_RNG, attempt, c, lastPublic, must, p, started } from './helpers';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function keySet(coords: Coord[]): string[] {
  return coords.map(formatCoord).sort();
}

// ---------------------------------------------------------------------------
// 信息对称：观察只包含公开信息 + 自己的私密信息
// ---------------------------------------------------------------------------

describe('AI 信息集：信息对称保证', () => {
  it('对手隐藏位置、私密日志、未公开的对手状态不会进入 AI 观察', () => {
    const specsA = [
      { name: 'AI甲', skillId: 'bow' as const, at: '3c', controller: 'ai' as const },
      { name: '乙', skillId: 'stealth' as const, at: '5f', controller: 'human' as const },
      { name: '丙', skillId: 'flashlight' as const, at: '6f', controller: 'human' as const },
    ];
    const specsB = [
      { name: 'AI甲', skillId: 'bow' as const, at: '3c', controller: 'ai' as const },
      { name: '乙', skillId: 'stealth' as const, at: '1a', controller: 'human' as const },
      { name: '丙', skillId: 'flashlight' as const, at: '2a', controller: 'human' as const },
    ];
    const a = started(specsA);
    const b = started(specsB);

    // 只修改 B 中对手的隐藏/未公开信息：真实位置已经不同，再改技能次数、连续「了」、
    // 无敌、足力健标记、额外/跳过回合，并追加裁判私密日志。公开日志仍完全相同。
    const b2 = p(b, 'p2');
    b2.skillUsesLeft = 0;
    if (b2.skills[0]) b2.skills[0].usesLeft = 0;
    b2.consecutiveLeCount = 2;
    b2.invincibleTurns = 3;
    b2.footStrengthUsedLastTurn = true;
    b2.extraTurns = 2;
    b2.stunSkipTurns = 1;
    addPrivateLog(b, 'p2', 'skill', '只有乙和裁判知道的秘密');

    const obsA = buildObservation(a, 'p1');
    const obsB = buildObservation(b, 'p1');

    expect(obsA).toEqual(obsB);
    expect(obsA.selfId).toBe('p1');
    expect(obsA.self.isAi).toBe(true);
    expect(obsA.beliefs.p2).toEqual({ candidates: null, exact: false });
    expect(obsA.beliefs.p3).toEqual({ candidates: null, exact: false });

    const publicP2 = obsA.players.find((player) => player.id === 'p2')!;
    expect(publicP2).toMatchObject({
      name: '乙',
      skillId: 'stealth',
      alive: true,
      hp: 1,
      inDuel: false,
    });
    // 公开玩家视图不包含对手的隐藏状态字段。
    expect(Object.keys(publicP2).sort()).toEqual(
      [
        'alive',
        'hasUnknownSkills',
        'hp',
        'id',
        'inDuel',
        // v3.2：无敌剩余回合数改为公开可推导信息（使用「无敌」公开宣布 5 回合、每个自己的回合结束公开可数），
        // 仍不读取对手隐藏状态：上面篡改 b2.invincibleTurns 并不影响观察（obsA 与 obsB 完全相等）。
        'invincibleTurns',
        'isAi',
        'isSelf',
        'name',
        'normalAttacksPerformed',
        'publicSkills',
        'shoutStreak',
        'skillId',
        'victoryPoints',
        'victoryPointsToWin',
      ].sort(),
    );

    const json = JSON.stringify(obsA);
    expect(json).not.toContain('privateLogs');
    expect(json).not.toContain('只有乙和裁判知道的秘密');
    expect(json).not.toContain('5f');
    expect(json).not.toContain('6f');

    // 同样的观察 + 同样的 rng ⇒ 完全相同的决策。
    expect(chooseAction(obsA, mulberry32(7))).toEqual(chooseAction(obsB, mulberry32(7)));
  });

  it('公开揭示会更新 AI 的位置认知；后续隐藏移动会把确切认知变为可能范围', () => {
    const state = started([
      { name: 'AI甲', skillId: 'flashlight', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '3c' },
      { name: '丙', skillId: 'flashlight', at: '3e' },
      { name: '丁', skillId: 'curse', at: '6f' },
    ]);

    // p1 手电照射 c 列：公开乙在 3c（只照到乙）。
    must(state, { type: 'flashlight', lineType: 'col', index: 2 });
    let obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2).toEqual({ candidates: [{ row: 3, col: 2 }], exact: true });
    expect(obs.beliefs.p3).toEqual({ candidates: null, exact: false });

    // 乙使用「了」（不公开落点）：从确切位置 3c 只能推导到上下左右相邻格。
    must(state, { type: 'le', to: c('3b') });
    obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2.exact).toBe(false);
    expect(keySet(obs.beliefs.p2.candidates!)).toEqual(
      keySet(getOneStepDestinations(c('3c'), 6)),
    );

    // 丙走 2 步：公开出发点 3e，落点未知但必定是恰好 2 步可达且不回到出发格的格子。
    must(state, { type: 'walkTwo', to: c('3c') });
    obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p3.exact).toBe(false);
    expect(keySet(obs.beliefs.p3.candidates!)).toEqual(
      keySet(getWalkTwoDestinations(c('3e'), 6)),
    );
    expect(obs.beliefs.p3.candidates!.some((coord) => formatCoord(coord) === '3e')).toBe(false);
    expect(obs.beliefs.p3.candidates!.some((coord) => formatCoord(coord) === '3c')).toBe(true);

    // 丁空过，回到 p1；p1 查乙所在列：与「3c 走 1 步」的可能范围求交集，只剩 3b。
    must(state, { type: 'le', to: c('6e') }); // 丁：6f → 6e
    expect(getCurrentPlayer(state).id).toBe('p1');
    must(state, { type: 'inspectLine', targetId: 'p2', lineType: 'col' });
    obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2).toEqual({ candidates: [{ row: 3, col: 1 }], exact: true });
    expect(buildObservation(state, 'p1').players.find((player) => player.isSelf)?.id).toBe('p1');
  });

  it('搜区给出 3×3 分区范围；之后再隐藏移动则按移动规则扩散为并集；疾跑后按 ≤6 格推导', () => {
    const searchState = started([
      { name: 'AI甲', skillId: 'flashlight', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '4d' },
      { name: '丙', skillId: 'flashlight', at: '6a' },
    ]);
    must(searchState, { type: 'searchArea', targetId: 'p2' });
    let obs = buildObservation(searchState, 'p1');
    expect(obs.beliefs.p2.exact).toBe(false);
    expect(obs.beliefs.p2.candidates).toHaveLength(9);
    const quadrantKeys = keySet(obs.beliefs.p2.candidates!);
    expect(quadrantKeys).toContain('4d');
    expect(quadrantKeys).toContain('6f');
    expect(quadrantKeys).not.toContain('3c');

    // 乙走了 1 步：从「右下」3×3 范围出发，可能落点是这 9 格各走 1 步可达格的并集
    // （第 3~6 行 × c~f 列，缺 (3,c)，共 15 格），仍保留部分认知而不是全部丢弃。
    must(searchState, { type: 'le', to: c('4c') });
    obs = buildObservation(searchState, 'p1');
    expect(obs.beliefs.p2.exact).toBe(false);
    expect(obs.beliefs.p2.candidates).toHaveLength(15);
    expect(obs.beliefs.p2.candidates).toContainEqual({ row: 3, col: 3 });
    expect(obs.beliefs.p2.candidates).toContainEqual({ row: 4, col: 2 });
    expect(obs.beliefs.p2.candidates).toContainEqual({ row: 6, col: 5 });
    expect(obs.beliefs.p2.candidates).not.toContainEqual({ row: 3, col: 2 });
    expect(obs.beliefs.p2.candidates).not.toContainEqual({ row: 2, col: 2 });

    const sprintState = started([
      { name: 'AI甲', skillId: 'flashlight', at: '1b', controller: 'ai' },
      { name: '乙', skillId: 'sprint', at: '1a' },
    ]);
    must(sprintState, { type: 'flashlight', lineType: 'row', index: 0 });
    obs = buildObservation(sprintState, 'p1');
    expect(obs.beliefs.p2.exact).toBe(true);
    expect(obs.beliefs.p2.candidates).toEqual([{ row: 1, col: 0 }]);

    must(sprintState, { type: 'sprint', to: c('4d') });
    obs = buildObservation(sprintState, 'p1');
    expect(obs.beliefs.p2.exact).toBe(false);
    const expected = [];
    for (let row = 1; row <= 6; row += 1) {
      for (let col = 0; col < 6; col += 1) {
        const coord = { row, col };
        const distance = Math.abs(row - 1) + Math.abs(col - 0);
        if (distance <= 6) expected.push(coord);
      }
    }
    expect(keySet(obs.beliefs.p2.candidates!)).toEqual(keySet(expected));
    expect(keySet(obs.beliefs.p2.candidates!)).not.toContain('6f');
  });

  it('查行列公开询问者自己的列/行：问行→观察者得知询问者所在列；问列→得知询问者所在行', () => {
    const specs = [
      { name: '甲', skillId: 'bow' as const, at: '2c', controller: 'ai' as const }, // 询问者
      { name: '乙', skillId: 'flashlight' as const, at: '4e' }, // 目标
      { name: '丙', skillId: 'flashlight' as const, at: '6a' }, // 观察者/AI
    ];

    // 问目标所在行：公开目标第 4 行，同时公开询问者自己所在列 c 列。
    const rowState = started(specs);
    must(rowState, { type: 'inspectLine', targetId: 'p2', lineType: 'row' });
    expect(lastPublic(rowState)).toBe(
      '甲 对 乙 执行「查行列」，询问所在行：乙 位于第 4 行；甲 公开自己所在列为 c 列。',
    );
    const rowObs = buildObservation(rowState, 'p3');
    expect(rowObs.beliefs.p2.exact).toBe(false);
    expect(keySet(rowObs.beliefs.p2.candidates!)).toEqual(keySet(coordsInRow(4, 6)));
    expect(rowObs.beliefs.p1.exact).toBe(false);
    expect(keySet(rowObs.beliefs.p1.candidates!)).toEqual(keySet(coordsInCol(2, 6)));

    // 问目标所在列：公开目标 e 列，同时公开询问者自己所在行第 2 行。
    const colState = started(specs);
    must(colState, { type: 'inspectLine', targetId: 'p2', lineType: 'col' });
    expect(lastPublic(colState)).toBe(
      '甲 对 乙 执行「查行列」，询问所在列：乙 位于 e 列；甲 公开自己所在行为第 2 行。',
    );
    const colObs = buildObservation(colState, 'p3');
    expect(colObs.beliefs.p2.exact).toBe(false);
    expect(keySet(colObs.beliefs.p2.candidates!)).toEqual(keySet(coordsInCol(4, 6)));
    expect(colObs.beliefs.p1.exact).toBe(false);
    expect(keySet(colObs.beliefs.p1.candidates!)).toEqual(keySet(coordsInRow(2, 6)));
  });

  it('公开攻击未命中会把这些格子从对手可能位置中排除，且不影响攻击者自己的位置', () => {
    const state = started([
      { name: 'AI甲', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '2b' },
      { name: '丙', skillId: 'flashlight', at: '5e' },
    ]);
    must(state, { type: 'normalAttack', target: c('1b') }); // 未命中任何玩家
    let obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2.exact).toBe(false);
    expect(obs.beliefs.p2.candidates).toHaveLength(35);
    expect(obs.beliefs.p2.candidates).not.toContainEqual({ row: 1, col: 1 });
    expect(obs.beliefs.p3.candidates).toHaveLength(35);
    expect(obs.beliefs.p3.candidates).not.toContainEqual({ row: 1, col: 1 });
    // 攻击者自己的位置仍为确切位置（攻击空格不会排除自己的位置）。
    expect(obs.beliefs.p1).toEqual({ candidates: [{ row: 1, col: 0 }], exact: true });

    // 乙使用「了」后，35 格的可能范围按 1 步扩散覆盖全盘，等同于完全未知。
    must(state, { type: 'le', to: c('2c') });
    obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2).toEqual({ candidates: null, exact: false });
  });

  it('死斗中不能搜区/查行列/呐喊；2×2 走 2 步只能到对角格，攻击未命中可更新认知', () => {
    const state = started([
      { name: 'AI甲', skillId: 'domain', at: '3c', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '3d' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    pickStartPosition(state, 'p1', parseCoord('1a')!);
    pickStartPosition(state, 'p2', parseCoord('2b')!);
    expect(state.phase).toBe('duel');

    let obs = buildObservation(state, 'p1');
    expect(obs.phase).toBe('duel');
    expect(obs.boardSize).toBe(2);
    expect(obs.duel?.participants).toEqual(['p1', 'p2']);
    expect(obs.beliefs.p2).toEqual({ candidates: null, exact: false });
    // 乙在主棋盘上的真实位置 3d 没有出现在死斗位置认知中。
    expect(JSON.stringify(obs.beliefs)).not.toContain('"row":3,"col":3');

    // 规则更新：死斗中搜区、查行列与呐喊都非法，也不会产生任何公开揭示事件。
    const search = attempt(state, { type: 'searchArea', targetId: 'p2' });
    expect(search.ok).toBe(false);
    const inspect = attempt(state, { type: 'inspectLine', targetId: 'p2', lineType: 'row' });
    expect(inspect.ok).toBe(false);
    const shout = attempt(state, { type: 'shout' });
    expect(shout.ok).toBe(false);
    if (!shout.ok) expect(shout.error).toContain('呐喊');
    expect(buildObservation(state, 'p1').beliefs.p2).toEqual({ candidates: null, exact: false });

    // p1 走 2 步 1a → 对角 2b（不能折返回 1a）：公开出发点 1a，观察者可知唯一可能落点为对角 2b。
    expect(attempt(state, { type: 'walkTwo', to: c('1a') }).ok).toBe(false);
    must(state, { type: 'walkTwo', to: c('2b') });
    const observerB = buildObservation(state, 'p2');
    expect(observerB.beliefs.p1).toEqual({ candidates: [c('2b')], exact: true });

    // 轮到 p2：攻击 1b 未命中，普通攻击范围使 p2 只能位于 1b 及其相邻格（1a/2b）；
    // 随后 p1 同样攻击 1b 未命中，把 1b 从 p2 可能位置排除，只剩 1a/2b。
    must(state, { type: 'normalAttack', target: c('1b') });
    must(state, { type: 'normalAttack', target: c('1b') });
    obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2.exact).toBe(false);
    expect(keySet(obs.beliefs.p2.candidates!)).toEqual(keySet([c('1a'), c('2b')]));

    // 回到 p2：走 2 步 2b → 对角 1a：公开出发点 2b，p1 可知 p2 现在确定在 1a。
    must(state, { type: 'walkTwo', to: c('1a') });
    obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2).toEqual({ candidates: [{ row: 1, col: 0 }], exact: true });
    expect(obs.phase).toBe('duel');
  });
});

// ---------------------------------------------------------------------------
// AI 决策质量 / 合法性（基于观察）
// ---------------------------------------------------------------------------

describe('AI 决策（仅基于观察）', () => {
  it('根据公开揭示到的确切位置选择攻击：普通攻击相邻敌人 / 金刀斜对角敌人', () => {
    const normalState = started([
      { name: 'AI甲', skillId: 'footStrength', at: '2b', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '2c' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);
    const normalObs = buildObservation(normalState, 'p1');
    normalObs.beliefs.p2 = { candidates: [{ row: 2, col: 2 }], exact: true };
    const normalAction = chooseAction(normalObs, mulberry32(1));
    expect(normalAction).toEqual({ type: 'normalAttack', target: { row: 2, col: 2 } });

    const bladeState = started([
      { name: 'AI甲', skillId: 'goldenBlade', at: '2b', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '3c' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);
    const bladeObs = buildObservation(bladeState, 'p1');
    bladeObs.beliefs.p2 = { candidates: [{ row: 3, col: 2 }], exact: true };
    const bladeAction = chooseAction(bladeObs, mulberry32(1));
    expect(bladeAction).toEqual({ type: 'goldenBlade', target: { row: 3, col: 2 } });
  });

  it('补刀：有把握命中时追加攻击，没有信息时放弃', () => {
    const state = started([
      { name: 'AI甲', skillId: 'finisher', at: '2b', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '2c' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);

    const informed = buildObservation(state, 'p1');
    informed.pendingFinisher = true;
    informed.beliefs.p2 = { candidates: [{ row: 2, col: 2 }], exact: true };
    expect(chooseAction(informed, mulberry32(3))).toEqual({
      type: 'finisherAttack',
      target: { row: 2, col: 2 },
    });

    const blind = buildObservation(state, 'p1');
    blind.pendingFinisher = true;
    expect(chooseAction(blind, mulberry32(3))).toEqual({ type: 'declineFinisher' });
  });

  it('死斗 2×2 中：AI 只使用 了/走 2 步/普通攻击，绝不选择搜区或查行列；已知斜对角敌人后移动靠近', () => {
    const state = started([
      { name: 'AI甲', skillId: 'domain', at: '3c', controller: 'ai' },
      { name: '乙', skillId: 'bow', at: '3d' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    pickStartPosition(state, 'p1', parseCoord('1a')!);
    pickStartPosition(state, 'p2', parseCoord('2b')!);

    // 位置未知：死斗中不能搜区/查行列，AI 只能选择合法的普通行动（且每个选择都被裁判接受）。
    const firstObs = buildObservation(state, 'p1');
    const seenTypes = new Set<string>();
    for (let seed = 1; seed <= 24; seed += 1) {
      const action = chooseAction(firstObs, mulberry32(seed));
      expect(['le', 'walkTwo', 'normalAttack']).toContain(action.type);
      expect(action.type).not.toBe('searchArea');
      expect(action.type).not.toBe('inspectLine');
      seenTypes.add(action.type);
      const clone = structuredClone(state);
      const result = applyAction(clone, action, mulberry32(seed));
      expect(result.ok).toBe(true);
    }
    expect(seenTypes.size).toBeGreaterThan(0);

    // 已知斜对角敌人在 2b：走向 1b 或 2a（同时与 2b 相邻），而不是走到敌人所在格 2b。
    const knownObs = buildObservation(state, 'p1');
    knownObs.beliefs.p2 = { candidates: [c('2b')], exact: true };
    const action = chooseAction(knownObs, mulberry32(5));
    expect(action.type).toBe('le');
    if (action.type === 'le') {
      expect(['1b', '2a']).toContain(formatCoord(action.to));
    }
  });

  it('信息行动权衡：位置未知时优先搜区（不暴露自己）；已有分区线索后用查行列锁定目标', () => {
    const state = started([
      { name: 'AI甲', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    const initial = buildObservation(state, 'p1');
    // 全盘未知：搜区不暴露自己，查行列（问行公开自己列 / 问列公开自己行）有自我暴露成本，故优先搜区。
    expect(chooseAction(initial, mulberry32(9))).toEqual({ type: 'searchArea', targetId: 'p2' });

    must(state, { type: 'searchArea', targetId: 'p2' }); // AI甲搜区：乙在右下 3×3
    must(state, { type: 'searchArea', targetId: 'p1' }); // 乙原地搜区，不改变位置
    const afterQuadrant = buildObservation(state, 'p1');
    expect(afterQuadrant.beliefs.p2.candidates).toHaveLength(9);
    // 搜区已无增益；查行列可把 9 格缩小到一行/列，即使会公开自己的一条线也值得使用。
    const action = chooseAction(afterQuadrant, mulberry32(9));
    expect(action.type).toBe('inspectLine');
    if (action.type === 'inspectLine') {
      expect(action.targetId).toBe('p2');
      expect(['row', 'col']).toContain(action.lineType);
    }
  });

  it('对手查行列公开了自己的列后，AI 会用「问所在行」把对手缩小到唯一格', () => {
    const state = started([
      { name: 'AI甲', skillId: 'flashlight', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'curse', at: '4d' },
      { name: '丙', skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'le', to: c('1b') }); // AI甲空过一回合，停在 1b
    // 乙对丙问所在行：公开丙在第 6 行，同时按新规则公开乙自己所在列 d 列。
    must(state, { type: 'inspectLine', targetId: 'p3', lineType: 'row' });
    must(state, { type: 'le', to: c('6e') }); // 丙空过一回合

    const obs = buildObservation(state, 'p1');
    expect(obs.beliefs.p2.exact).toBe(false);
    expect(keySet(obs.beliefs.p2.candidates!)).toEqual(keySet(coordsInCol(3, 6)));
    // 搜区对同一列只剩 0.5 的信息增益，而「问所在行」可以直接把 6 个候选缩小到唯一格。
    const action = chooseAction(obs, mulberry32(13));
    expect(action).toEqual({ type: 'inspectLine', targetId: 'p2', lineType: 'row' });
  });

  it('选位函数仅依赖观察与 rng：坐标合法、可复现、不读取隐藏对手位置', () => {
    const stateA = started([
      { name: 'AI甲', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'stun', at: '6f' },
    ]);
    const stateB = started([
      { name: 'AI甲', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'stun', at: '2b' },
    ]);
    // 注意：第二局 2 人局中乙使用 stun 合法；两局 p1 的观察相同。
    const obsA = buildObservation(stateA, 'p1');
    const obsB = buildObservation(stateB, 'p1');
    expect(obsA).toEqual(obsB);

    const mainA = chooseStartPosition(obsA, mulberry32(11));
    const mainB = chooseStartPosition(obsB, mulberry32(11));
    expect(mainA).toEqual(mainB);
    expect(mainA.row).toBeGreaterThanOrEqual(1);
    expect(mainA.row).toBeLessThanOrEqual(6);
    expect(mainA.col).toBeGreaterThanOrEqual(0);
    expect(mainA.col).toBeLessThanOrEqual(5);

    const picks = new Set<string>();
    for (let seed = 1; seed <= 12; seed += 1) {
      const duelPick = chooseDuelStartPosition(obsA, mulberry32(seed));
      const text = formatCoord(duelPick);
      expect(['1a', '1b', '2a', '2b']).toContain(text);
      picks.add(text);
    }
    expect(picks.size).toBeGreaterThan(1);
  });

  it('紧急回退行动同样只来自观察', () => {
    const state = started([
      { name: 'AI甲', skillId: 'bow', at: '1a', controller: 'ai' },
      { name: '乙', skillId: 'flashlight', at: '6f' },
    ]);
    const obs = buildObservation(state, 'p1');
    const actions = emergencyActions(obs);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      // 每个回退行动都应从同一初始局面出发时合法；用克隆避免前一个行动推进回合。
      const result = applyAction(structuredClone(state), action);
      expect(result.ok).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 全 AI 自对弈：只通过 Observation 决策，所有行动都必须被裁判接受
// ---------------------------------------------------------------------------

type SimResult = {
  state: GameState;
  steps: number;
  actions: number;
  duelTurns: number;
  actionTypes: Set<string>;
};

function simulateAllAi(config: GameConfig, seed: number, maxSteps = 900): SimResult {
  const rng = mulberry32(seed);
  const state = createGame(config, rng);
  let steps = 0;
  let actions = 0;
  let duelTurns = 0;
  const actionTypes = new Set<string>();

  while (state.phase !== 'gameOver' && steps < maxSteps) {
    const inDuelPicking = state.phase === 'duel' && state.duel?.stage === 'picking';
    if (state.phase === 'picking' || inDuelPicking) {
      const picker = getCurrentPicker(state);
      if (!picker) throw new Error('选位阶段没有选位者');
      const obs = buildObservation(state, picker.id);
      const coord =
        obs.phase === 'duelPicking'
          ? chooseDuelStartPosition(obs, rng)
          : chooseStartPosition(obs, rng);
      const result = pickStartPosition(state, picker.id, coord);
      if (!result.ok) throw new Error(`AI 选位被拒绝：${result.error}`);
    } else {
      const actor = getCurrentPlayer(state);
      const obs = buildObservation(state, actor.id);
      const action = chooseAction(obs, rng);
      const beforePhase = state.phase;
      const result = applyAction(state, action, rng);
      if (!result.ok) {
        throw new Error(`AI 行动被拒绝（${JSON.stringify(action)}）：${result.error}`);
      }
      actions += 1;
      actionTypes.add(action.type);
      if (beforePhase === 'duel' || state.phase === 'duel') duelTurns += 1;
    }
    steps += 1;
  }

  return { state, steps, actions, duelTurns, actionTypes };
}

function aiConfig(skillIds: SkillId[]): GameConfig {
  return {
    players: skillIds.map((skillId, index) => ({
      name: `AI-${index + 1}`,
      skillId,
      controller: 'ai',
    })),
  };
}

describe('全 AI 自对弈（仅通过观察决策）', () => {
  const scenarios: Array<{ name: string; skills: SkillId[]; seeds: number[]; maxSteps?: number }> = [
    { name: '2 人：眩晕 vs 领域', skills: ['stun', 'domain'], seeds: [1, 2, 3, 4, 5] },
    { name: '2 人：补刀 vs 手电', skills: ['finisher', 'flashlight'], seeds: [51, 52] },
    { name: '2 人：隐秘 vs 弓箭（含无法被搜区/查行列指定的对手）', skills: ['stealth', 'bow'], seeds: [1, 2, 3] },
    { name: '2 人：弓箭 vs 隐秘', skills: ['bow', 'stealth'], seeds: [1, 2, 3] },
    { name: '3 人：金刀 / 回马枪 / 足力健', skills: ['goldenBlade', 'returnSpear', 'footStrength'], seeds: [11, 12, 13] },
    { name: '4 人：领域 / 诅咒 / 疾跑 / 尖刺', skills: ['domain', 'curse', 'sprint', 'spikes'], seeds: [21, 22, 23] },
    { name: '5 人：重击 / 隐秘 / 弓箭 / 无敌 / 大压', skills: ['heavyStrike', 'stealth', 'bow', 'invincible', 'crush'], seeds: [31, 32] },
    {
      name: '6 人：手电 / 诅咒 / 重击 / 尖刺 / 大压 / 领域',
      skills: ['flashlight', 'curse', 'heavyStrike', 'spikes', 'crush', 'domain'],
      seeds: [41],
      maxSteps: 1200,
    },
  ];

  for (const scenario of scenarios) {
    it(`${scenario.name} 的所有行动合法并能正常结束对局`, () => {
      for (const seed of scenario.seeds) {
        const config = aiConfig(scenario.skills);
        expect(validateGameConfig(config)).toBeNull();
        const result = simulateAllAi(config, seed, scenario.maxSteps ?? 900);
        expect(result.state.phase).toBe('gameOver');
        expect(result.state.result === 'winner' || result.state.result === 'draw').toBe(true);
        expect(result.actions).toBeGreaterThan(0);
        expect(result.state.duel).toBeNull();
        // 游戏结束时不应留下仍标记为死斗中的玩家。
        expect(result.state.players.every((player) => !player.inDuel)).toBe(true);
        if (result.state.result === 'winner') {
          expect(result.state.winnerIds).toHaveLength(1);
          expect(requirePlayer(result.state, result.state.winnerIds[0]).alive).toBe(true);
        }
        if (result.state.result === 'draw') {
          expect(result.state.winnerIds).toEqual([]);
        }
      }
    });
  }

  it('3 个 AI 均使用领域时，自对弈能够进入死斗并仅凭观察完成死斗流程', () => {
    let sawDuel = false;
    for (const seed of [61, 62, 63, 64, 65]) {
      const config = aiConfig(['domain', 'domain', 'domain']);
      const result = simulateAllAi(config, seed, 900);
      expect(result.state.phase).toBe('gameOver');
      expect(result.state.duel).toBeNull();
      expect(result.state.players.every((player) => !player.inDuel)).toBe(true);
      if (result.duelTurns > 0) sawDuel = true;
    }
    expect(sawDuel).toBe(true);
  });
});
