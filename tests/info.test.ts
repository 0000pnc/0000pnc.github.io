import { describe, expect, it } from 'vitest';
import {
  allPublicText,
  attempt,
  c,
  current,
  flashPass,
  lastPublic,
  must,
  p,
  started,
} from './helpers';
import { getPlayersInLine, lineLabel } from '../src/engine/infoRules';
import { Coord, coordsInCol, coordsInRow, formatCoord } from '../src/engine/state';
import { buildObservation } from '../src/ai/observation';

function keySet(coords: Coord[]): string[] {
  return coords.map(formatCoord).sort();
}

describe('普通操作 3「搜区」', () => {
  it('让目标公开所在四分区，并清空连续「了」计数', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '5f' },
      { skillId: 'flashlight', at: '3d' },
    ]);

    expect(attempt(state, { type: 'searchArea', targetId: 'p1' }).ok).toBe(false);
    expect(attempt(state, { type: 'searchArea', targetId: 'nobody' }).ok).toBe(false);
    expect(current(state)).toBe('p1');

    must(state, { type: 'le', to: c('1b') });
    flashPass(state);
    flashPass(state);
    must(state, { type: 'le', to: c('1c') });
    flashPass(state);
    flashPass(state);
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);

    must(state, { type: 'searchArea', targetId: 'p2' });

    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    expect(current(state)).toBe('p2');
    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.kind).toBe('info');
    expect(entry.text).toBe('玩家1 对 玩家2 执行「搜区」：玩家2 位于「右下」分区。');
  });

  it('不能指定隐秘玩家为目标', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'stealth', at: '5f' },
      { skillId: 'flashlight', at: '3d' },
    ]);

    const concealed = attempt(state, { type: 'searchArea', targetId: 'p2' });
    expect(concealed.ok).toBe(false);
    if (!concealed.ok) expect(concealed.error).toContain('隐秘');
    expect(current(state)).toBe('p1');
    expect(state.publicLog.some((log) => log.text.includes('搜区'))).toBe(false);

    must(state, { type: 'searchArea', targetId: 'p3' });
    expect(lastPublic(state)).toBe('玩家1 对 玩家3 执行「搜区」：玩家3 位于「右上」分区。');
    expect(current(state)).toBe('p2');
  });

  it('不能指定已死亡的玩家；死亡玩家会被跳过', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '1b' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'normalAttack', target: c('1b') });
    expect(p(state, 'p2').alive).toBe(false);
    // 击杀 p2 触发奖励：p1 先秘密学习/放弃并额外行动一次，之后才轮到 p3。
    expect(current(state)).toBe('p1');
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'normalAttack', target: c('1b') }); // 额外行动空过，p1 留在 1a
    expect(current(state)).toBe('p3');

    const searchDead = attempt(state, { type: 'searchArea', targetId: 'p2' });
    expect(searchDead.ok).toBe(false);
    if (!searchDead.ok) expect(searchDead.error).toContain('死亡玩家');
    const inspectDead = attempt(state, { type: 'inspectLine', targetId: 'p2', lineType: 'row' });
    expect(inspectDead.ok).toBe(false);
    if (!inspectDead.ok) expect(inspectDead.error).toContain('死亡玩家');

    must(state, { type: 'searchArea', targetId: 'p1' });
    expect(current(state)).toBe('p1'); // 跳过已死亡的 p2
  });
});

describe('普通操作 5「查行列」', () => {
  it('询问行/列会公开目标真实答案，并公开询问者自己的列/行；隐秘玩家不能被指定，但仍可正常行动', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'stealth', at: '5f' },
      { skillId: 'flashlight', at: '3d' },
    ]);

    // p1 不能查隐秘玩家 p2。
    for (const lineType of ['row', 'col'] as const) {
      const result = attempt(state, { type: 'inspectLine', targetId: 'p2', lineType });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('隐秘');
    }
    // 不能指定自己。
    expect(attempt(state, { type: 'inspectLine', targetId: 'p1', lineType: 'row' }).ok).toBe(false);
    expect(current(state)).toBe('p1');

    // 查 p3 所在行：p3 在 3d；询问者 p1 在 1a → 必须同时公开自己所在列 a 列。
    must(state, { type: 'inspectLine', targetId: 'p3', lineType: 'row' });
    expect(lastPublic(state)).toBe(
      '玩家1 对 玩家3 执行「查行列」，询问所在行：玩家3 位于第 3 行；玩家1 公开自己所在列为 a 列。',
    );
    expect(current(state)).toBe('p2');
    // 公开事件同时留下 p2 的「行 3」认知与 p1 的「列 a」认知。
    expect(buildObservation(state, 'p2').beliefs.p3).toMatchObject({ exact: false });
    expect(keySet(buildObservation(state, 'p2').beliefs.p3.candidates!)).toEqual(
      keySet(coordsInRow(3, 6)),
    );
    expect(keySet(buildObservation(state, 'p2').beliefs.p1.candidates!)).toEqual(
      keySet(coordsInCol(0, 6)),
    );

    // 隐秘玩家 p2 可以正常查别人：p1 在 a 列；询问者 p2 在 5f → 必须同时公开自己所在行第 5 行。
    must(state, { type: 'inspectLine', targetId: 'p1', lineType: 'col' });
    expect(lastPublic(state)).toBe(
      '玩家2 对 玩家1 执行「查行列」，询问所在列：玩家1 位于 a 列；玩家2 公开自己所在行为第 5 行。',
    );
    expect(current(state)).toBe('p3');

    // p3 同样不能查隐秘玩家 p2。
    expect(attempt(state, { type: 'inspectLine', targetId: 'p2', lineType: 'col' }).ok).toBe(false);
    // 查 p1 所在行：p1 在 1a；询问者 p3 在 3d → 必须同时公开自己所在列 d 列。
    must(state, { type: 'inspectLine', targetId: 'p1', lineType: 'row' });
    expect(lastPublic(state)).toBe(
      '玩家3 对 玩家1 执行「查行列」，询问所在行：玩家1 位于第 1 行；玩家3 公开自己所在列为 d 列。',
    );
    expect(current(state)).toBe('p1');
  });

  it('查行列同样清空连续「了」计数', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'le', to: c('1b') });
    flashPass(state);
    must(state, { type: 'le', to: c('1a') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(2);
    flashPass(state);

    must(state, { type: 'inspectLine', targetId: 'p2', lineType: 'col' });
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    expect(lastPublic(state)).toBe(
      '玩家1 对 玩家2 执行「查行列」，询问所在列：玩家2 位于 f 列；玩家1 公开自己所在行为第 1 行。',
    );
  });
});

describe('技能「手电」', () => {
  it('照亮整行：公开包括自己在内的全部存活玩家位置，隐秘不能免疫', () => {
    const state = started([
      { skillId: 'flashlight', at: '2b' },
      { skillId: 'stealth', at: '2e' },
      { skillId: 'flashlight', at: '4c' },
    ]);

    must(state, { type: 'flashlight', lineType: 'row', index: 1 }); // 第 2 行

    expect(current(state)).toBe('p2');
    expect(p(state, 'p1').skillUsesLeft).toBeNull();
    const entry = state.publicLog[state.publicLog.length - 1];
    expect(entry.kind).toBe('info');
    expect(entry.text).toBe('玩家1 使用「手电」照射第 2 行：玩家1：2b；玩家2：2e');
    // 隐秘玩家 p2 的位置被公开。
    expect(entry.text).toContain('玩家2：2e');
  });

  it('照亮整列：公开该列所有存活玩家（包括自己）', () => {
    const state = started([
      { skillId: 'flashlight', at: '2c' },
      { skillId: 'stealth', at: '2e' },
      { skillId: 'flashlight', at: '4c' },
    ]);

    must(state, { type: 'flashlight', lineType: 'col', index: 2 }); // c 列：p1 与 p3

    expect(lastPublic(state)).toBe('玩家1 使用「手电」照射 c 列：玩家1：2c；玩家3：4c');
    expect(current(state)).toBe('p2');
  });

  it('手电可以连续使用且无次数限制；列照射按行动顺序列出所有存活玩家', () => {
    const state = started([
      { skillId: 'flashlight', at: '2b' },
      { skillId: 'stealth', at: '5e' },
      { skillId: 'flashlight', at: '2e' },
    ]);

    // 第 2 行：p1 与 p3 都在，p2 不在。
    must(state, { type: 'flashlight', lineType: 'row', index: 1 });
    expect(lastPublic(state)).toBe('玩家1 使用「手电」照射第 2 行：玩家1：2b；玩家3：2e');
    expect(current(state)).toBe('p2');

    // p2 用查行列空过。
    must(state, { type: 'inspectLine', targetId: 'p1', lineType: 'col' });
    expect(current(state)).toBe('p3');

    // p3 用普通行动空过：走 2 步 2e → 4e。
    must(state, { type: 'walkTwo', to: c('4e') });
    expect(current(state)).toBe('p1');

    // p1 再次使用手电，照射 e 列：p2（隐秘）与 p3。
    must(state, { type: 'flashlight', lineType: 'col', index: 4 });
    expect(lastPublic(state)).toBe('玩家1 使用「手电」照射 e 列：玩家2：5e；玩家3：4e');
    expect(current(state)).toBe('p2');
    expect(p(state, 'p1').skillUsesLeft).toBeNull();
  });

  it('手电只公开存活玩家，不列出死者', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'stealth', at: '1b' },
      { skillId: 'flashlight', at: '1f' },
    ]);

    must(state, { type: 'normalAttack', target: c('1b') }); // p2 死亡
    // 击杀奖励：p1 秘密学习/放弃并额外行动一次（原地攻击空置的 1b），然后轮到 p3。
    expect(current(state)).toBe('p1');
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'normalAttack', target: c('1b') });
    expect(current(state)).toBe('p3');

    must(state, { type: 'flashlight', lineType: 'row', index: 0 }); // 第 1 行
    const text = lastPublic(state);
    expect(text).toBe('玩家3 使用「手电」照射第 1 行：玩家1：1a；玩家3：1f');
    expect(text).not.toContain('玩家2');
    expect(text).not.toContain('1b');
  });

  it('空行/空列会明确报告没有存活玩家；非法行列序号被拒绝', () => {
    const state = started([
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    for (const index of [-1, 6, 1.5]) {
      const bad = attempt(state, { type: 'flashlight', lineType: 'row', index });
      expect(bad.ok).toBe(false);
    }
    expect(current(state)).toBe('p1');

    must(state, { type: 'flashlight', lineType: 'row', index: 2 }); // 第 3 行，无人
    expect(lastPublic(state)).toBe('玩家1 使用「手电」照射第 3 行：该行没有存活玩家。');
    expect(allPublicText(state)).not.toContain('金刀');
  });

  it('只有拥有手电的玩家才能使用', () => {
    const state = started([
      { skillId: 'bow', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    const result = attempt(state, { type: 'flashlight', lineType: 'row', index: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('手电');
    expect(current(state)).toBe('p1');
  });
});

describe('公开行列工具函数', () => {
  it('行列标签与 6×6 坐标一致', () => {
    expect(lineLabel('row', 0)).toBe('第 1 行');
    expect(lineLabel('row', 5)).toBe('第 6 行');
    expect(lineLabel('col', 0)).toBe('a 列');
    expect(lineLabel('col', 5)).toBe('f 列');
  });

  it('getPlayersInLine 只包含存活玩家并按行动顺序返回', () => {
    const state = started([
      { skillId: 'flashlight', at: '2b' },
      { skillId: 'flashlight', at: '2a' },
      { skillId: 'flashlight', at: '5f' },
    ]);
    const row2 = getPlayersInLine(state, 'row', 1);
    expect(row2.map((player) => player.id)).toEqual(['p1', 'p2']);
    const colF = getPlayersInLine(state, 'col', 5);
    expect(colF.map((player) => player.id)).toEqual(['p3']);
  });
});
