import { describe, expect, it } from 'vitest';
import { parsePosition } from '../src/game/core/coordinates';
import type { GameState } from '../src/game/core/types';
import {
  applyOptionOrThrow,
  blankState,
  addPiece,
  optionsAt,
  optionTitlesAt,
  requireOption,
} from './helpers';
import {
  computeThreatFlags,
  getCaptureThreats,
  getLegalActions,
  getLegalActions as legalActions,
} from '../src/game/engine/engine';
import { createInitialState } from '../src/game/core/state';
import { createSetup } from '../src/game/setup/initialBoard';

function targetSet(state: GameState, pieceId: string): string[] {
  return [...new Set(legalActions(state, pieceId).map((option) => option.targetNotation))].sort();
}

function addKings(state: GameState): void {
  addPiece(state, 'blue', 'usa', parsePosition('9a'));
  addPiece(state, 'yellow', 'usa', parsePosition('0h'));
}

describe('基础走法生成', () => {
  it('开局时只生成当前行动方的合法操作', () => {
    const state = createInitialState(createSetup({ startingPlayer: 'blue' }), () => 0);
    const actions = getLegalActions(state);
    expect(actions.length).toBeGreaterThan(0);
    for (const option of actions) {
      expect(state.pieces[option.actorPieceId].owner).toBe('blue');
      expect(state.pieces[option.actorPieceId].alive).toBe(true);
    }
    // 蓝方奥地利可以向前一步；匈牙利只能向正前方走 1 格（斜角只能用于吃子，开局斜角为空所以没有斜向选项）
    const austria = Object.values(state.pieces).find(
      (piece) => piece.owner === 'blue' && piece.definitionId === 'blue:austria',
    );
    const hungary = Object.values(state.pieces).find(
      (piece) => piece.owner === 'blue' && piece.definitionId === 'blue:hungary',
    );
    expect(austria).toBeDefined();
    expect(hungary).toBeDefined();
  });

  it('美国：推，周围一圈（8 个相邻格）', () => {
    const state = blankState();
    const usa = addPiece(state, 'blue', 'usa', parsePosition('4d'));
    expect(targetSet(state, usa.id)).toEqual(['3c', '3d', '3e', '4c', '4e', '5c', '5d', '5e']);
  });

  it('英国斜角 1 格、爱尔兰上下左右 1 格', () => {
    const ukState = blankState();
    const uk = addPiece(ukState, 'blue', 'uk', parsePosition('4d'));
    expect(targetSet(ukState, uk.id)).toEqual(['3c', '3e', '5c', '5e']);

    const irelandState = blankState();
    const ireland = addPiece(irelandState, 'blue', 'ireland', parsePosition('4d'));
    expect(targetSet(irelandState, ireland.id)).toEqual(['3d', '4c', '4e', '5d']);
  });

  it('奥地利与匈牙利按阵营朝向前进（黄方测试阵营向行号减少方向）', () => {
    const blueAustriaState = blankState();
    const blueAustria = addPiece(blueAustriaState, 'blue', 'austria', parsePosition('4d'));
    expect(targetSet(blueAustriaState, blueAustria.id)).toEqual(['5d']);

    const yellowAustriaState = blankState({ currentPlayer: 'yellow' });
    const yellowAustria = addPiece(yellowAustriaState, 'yellow', 'austria', parsePosition('4d'));
    expect(targetSet(yellowAustriaState, yellowAustria.id)).toEqual(['3d']);

    // 匈牙利在空格局面下：向前 1 格可以走，斜前一格不能走（斜角走法只能用于吃子）。
    const blueHungaryState = blankState();
    const blueHungary = addPiece(blueHungaryState, 'blue', 'hungary', parsePosition('4d'));
    expect(targetSet(blueHungaryState, blueHungary.id)).toEqual(['5d']);

    const yellowHungaryState = blankState({ currentPlayer: 'yellow' });
    const yellowHungary = addPiece(yellowHungaryState, 'yellow', 'hungary', parsePosition('4d'));
    expect(targetSet(yellowHungaryState, yellowHungary.id)).toEqual(['3d']);

    // 同阵营镜像测试：黄方席位使用蓝色阵营定义时，规则仍按上侧座位朝向旋转。
    const mirrorState = blankState({
      blueFaction: 'blue',
      yellowFaction: 'blue',
      allowSameFaction: true,
      currentPlayer: 'yellow',
    });
    const mirrorAustria = addPiece(mirrorState, 'yellow', 'austria', parsePosition('4d'));
    const mirrorHungary = addPiece(mirrorState, 'yellow', 'hungary', parsePosition('4e'));
    expect(targetSet(mirrorState, mirrorAustria.id)).toEqual(['3d']);
    expect(targetSet(mirrorState, mirrorHungary.id)).toEqual(['3e']);
  });

  it('匈牙利：向前 1 格只能走到空格，不能吃子；向前斜角 1 格只能吃子，不能走空格', () => {
    // 斜前方有敌人：正前方仍只能走空格，斜前方只出现“吃子”选项。
    const state = blankState();
    const hungary = addPiece(state, 'blue', 'hungary', parsePosition('4d'));
    const enemyLeft = addPiece(state, 'yellow', 'austria', parsePosition('5c'));
    const enemyRight = addPiece(state, 'yellow', 'austria', parsePosition('5e'));

    expect(targetSet(state, hungary.id)).toEqual(['5c', '5d', '5e']);

    const forward = requireOption(state, hungary.id, '5d');
    expect(forward.title).toBe('向前 1 格（不能吃子）');
    expect(forward.captures).toEqual([]);
    expect(forward.tags).toEqual(expect.arrayContaining(['不可吃子', '到位']));
    expect(forward.description).toContain('不能吃子');

    const captureLeft = requireOption(state, hungary.id, '5c');
    expect(captureLeft.title).toBe('向前斜角 1 格（仅吃子）');
    expect(captureLeft.captures).toEqual([enemyLeft.id]);
    expect(captureLeft.tags).toEqual(expect.arrayContaining(['仅吃子', '吃子']));
    const captureRight = requireOption(state, hungary.id, '5e');
    expect(captureRight.captures).toEqual([enemyRight.id]);

    // 执行斜向吃子：吃掉敌人并落入该格。
    const afterCapture = applyOptionOrThrow(state, captureLeft);
    expect(afterCapture.pieces[enemyLeft.id].alive).toBe(false);
    expect(afterCapture.pieces[hungary.id].position).toEqual(parsePosition('5c'));

    // 执行正向移动：只能走到空的 5d，两名敌人都还活着。
    const afterForward = applyOptionOrThrow(state, forward);
    expect(afterForward.pieces[hungary.id].position).toEqual(parsePosition('5d'));
    expect(afterForward.pieces[enemyLeft.id].alive).toBe(true);
    expect(afterForward.pieces[enemyRight.id].alive).toBe(true);
  });

  it('匈牙利：正前方被敌人占据时不能前进（不能吃子）；斜角为空时也不能斜走', () => {
    const state = blankState();
    const hungary = addPiece(state, 'blue', 'hungary', parsePosition('4d'));
    const enemyFront = addPiece(state, 'yellow', 'austria', parsePosition('5d'));

    // 不能吃正前方的敌人；斜角 5c / 5e 是空格，但斜向走法只能吃子，因此没有任何合法走法。
    expect(targetSet(state, hungary.id)).toEqual([]);
    expect(getLegalActions(state, hungary.id)).toEqual([]);
    expect(enemyFront.alive).toBe(true);
  });

  it('匈牙利：黄方席位斜向吃子的方向同样按座位旋转（向前为行号减少）', () => {
    const state = blankState({ currentPlayer: 'yellow' });
    const hungary = addPiece(state, 'yellow', 'hungary', parsePosition('4d'));
    const enemyLeft = addPiece(state, 'blue', 'austria', parsePosition('3c'));
    const enemyRight = addPiece(state, 'blue', 'austria', parsePosition('3e'));

    expect(targetSet(state, hungary.id)).toEqual(['3c', '3d', '3e']);
    const capture = requireOption(state, hungary.id, '3c');
    expect(capture.title).toBe('向前斜角 1 格（仅吃子）');
    expect(capture.captures).toEqual([enemyLeft.id]);
    expect(requireOption(state, hungary.id, '3e').captures).toEqual([enemyRight.id]);

    const forward = requireOption(state, hungary.id, '3d');
    expect(forward.title).toBe('向前 1 格（不能吃子）');
    expect(forward.captures).toEqual([]);
    expect(targetSet(state, hungary.id)).not.toContain('5c');
    expect(targetSet(state, hungary.id)).not.toContain('5d');
  });

  it('葡萄牙：周围一圈推 + 上下左右第 2 格跳；跳可越过阻挡并在终点吃子', () => {
    const state = blankState();
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('0h'));
    const portugal = addPiece(state, 'blue', 'portugal', parsePosition('4d'));
    addPiece(state, 'blue', 'ireland', parsePosition('4e')); // 东侧 1 格阻挡物，同时挡住 4d 的相邻东格
    const enemy = addPiece(state, 'yellow', 'hungary', parsePosition('4b'));

    // 4f 在东侧第 2 格，中间 4e 有友方阻挡，但“跳”忽略路径拦截。
    const jumpEast = requireOption(state, portugal.id, '4f', (item) => item.title === '上下左右第 2 格');
    expect(jumpEast.captures).toEqual([]);
    // 4b 是敌方匈牙利：跳可以吃子。
    const jumpWest = requireOption(state, portugal.id, '4b', (item) => item.title === '上下左右第 2 格');
    expect(jumpWest.captures).toEqual([enemy.id]);
    // 相邻的 4e 被友方占据，推不能进入。
    expect(optionsAt(state, portugal.id, '4e')).toHaveLength(0);
    // 上下第 2 格仍可跳。
    expect(optionsAt(state, portugal.id, '6d').some((item) => item.title === '上下左右第 2 格')).toBe(true);

    const after = applyOptionOrThrow(state, jumpWest);
    expect(after.pieces[enemy.id].alive).toBe(false);
    expect(after.pieces[portugal.id].position).toEqual(parsePosition('4b'));
  });

  it('西班牙：周围一圈推 + 斜角第 2 格跳；跳可越过阻挡并吃子', () => {
    const state = blankState();
    addKings(state);
    const spain = addPiece(state, 'blue', 'spain', parsePosition('4d'));
    addPiece(state, 'blue', 'ireland', parsePosition('5e')); // 斜向 1 格阻挡物
    const enemy = addPiece(state, 'yellow', 'austria', parsePosition('6f'));

    // 6f 是斜向第 2 格：即使 5e 有阻挡物，跳仍可到达并吃掉敌方奥地利。
    const jump = requireOption(state, spain.id, '6f', (item) => item.title === '斜角第 2 格');
    expect(jump.captures).toEqual([enemy.id]);
    // 斜向 1 格 5e 有友方，不能到达。
    expect(optionsAt(state, spain.id, '5e')).toHaveLength(0);
    // 另一条斜向的跳仍可用。
    expect(optionsAt(state, spain.id, '2f').some((item) => item.title === '斜角第 2 格')).toBe(true);

    const after = applyOptionOrThrow(state, jump);
    expect(after.pieces[enemy.id].alive).toBe(false);
    expect(after.pieces[spain.id].position).toEqual(parsePosition('6f'));
  });

  it('大英帝国：八方向任意格推，路径被阻挡时不能越过', () => {
    const state = blankState();
    const empire = addPiece(state, 'blue', 'british_empire', parsePosition('4d'));
    addPiece(state, 'blue', 'ireland', parsePosition('5e')); // 斜向东北的阻挡物
    addPiece(state, 'yellow', 'austria', parsePosition('6f'));

    const targets = targetSet(state, empire.id);
    // 东北方向：5e 被友方阻挡，6f 的敌方在阻挡物之后，不能越过。
    expect(targets).not.toContain('5e');
    expect(targets).not.toContain('6f');
    // 其他方向仍可到达远处。
    expect(targets).toContain('4h');
    expect(targets).toContain('0d');
    expect(targets).toContain('7a');
    // 西北斜线没有阻挡，最远到 7a；东南斜线到 1g。
    expect(targets).toContain('1g');
  });

  it('初始状态：蓝方普通棋子的基本走法符合开局阻挡', () => {
    const state = createInitialState(createSetup({ startingPlayer: 'blue' }), () => 0);
    const byCountry = (country: string): string => {
      const piece = Object.values(state.pieces).find(
        (item) => item.owner === 'blue' && item.definitionId === `blue:${country}`,
      );
      if (!piece) throw new Error(`missing ${country}`);
      return piece.id;
    };
    // 葡萄牙在 0c：周围一圈中 0b(法国)、0d(美国)、1b(奥地利)、1c(奥地利) 被占，只能到 1d 等空位吗？
    // 1d 有奥地利；0c 周围一圈为 -1b 越界、0b、1b、1c、1d、0d、越界、越界，全部被占；
    // 但跳“上下左右第 2 格”可到 2c（向上两格）——需要越过 1c 的奥地利。
    expect(targetSet(state, byCountry('portugal'))).toContain('2c');
    // 匈牙利 1e 正前方 2e 是空格，可以走过去；斜前方 2d 与 2f 也是空格，但斜角走法只能吃子，不能走向空格。
    expect(targetSet(state, byCountry('hungary'))).toEqual(['2e']);
    // 奥地利 1a 向前到 2a 被 1a 自身以外无阻挡（2a 为空）。
    expect(targetSet(state, byCountry('austria'))).toContain('2a');
  });
});

describe('意大利：基础推走法与同线扩展', () => {
  it('没有同行 / 同列友方时，只能推上下左右第 2 格，且中间格阻挡会使其失效', () => {
    const state = blankState();
    const italy = addPiece(state, 'blue', 'italy', parsePosition('4d'));
    expect(targetSet(state, italy.id)).toEqual(['2d', '4b', '4f', '6d']);

    addPiece(state, 'blue', 'ireland', parsePosition('4e')); // 东侧 1 格，同行友方
    // 现在触发了水平扩展，因此东侧被 4e 阻挡，4f 也不可达；西侧与竖直仍可用。
    const options = getLegalActions(state, italy.id);
    expect(options.some((item) => item.targetNotation === '4e')).toBe(false);
    expect(options.some((item) => item.targetNotation === '4f')).toBe(false);
    // 同行友方存在 → 水平任意格：4c、4b、4a 可用；4b 同时有两种操作方式。
    expect(optionsAt(state, italy.id, '4c').map((item) => item.title)).toContain('水平任意格（同线扩展）');
    expect(optionTitlesAt(state, italy.id, '4b').sort()).toEqual(['上下左右 2 格', '水平任意格（同线扩展）']);
    expect(optionsAt(state, italy.id, '4a').map((item) => item.title)).toContain('水平任意格（同线扩展）');
    // 没有同列友方：竖直方向只有基础的第 2 格，没有 5d 这样的相邻格。
    expect(optionsAt(state, italy.id, '5d')).toHaveLength(0);
    expect(optionsAt(state, italy.id, '6d').map((item) => item.title)).toEqual(['上下左右 2 格']);
  });

  it('同列友方触发竖直扩展；扩展走法保留吃子能力', () => {
    const state = blankState();
    const italy = addPiece(state, 'blue', 'italy', parsePosition('4d'));
    addPiece(state, 'blue', 'austria', parsePosition('7d')); // 同列友方（x=3）
    addPiece(state, 'blue', 'ireland', parsePosition('4f')); // 同行友方，位于东侧 2 格（会阻挡东向但触发水平扩展）
    const enemy = addPiece(state, 'yellow', 'hungary', parsePosition('4a')); // 同一行最西端

    // 竖直扩展可到 5d；6d 同时有基础与扩展两种方式；己方 7d 阻挡，不能进入也不能越过。
    expect(optionsAt(state, italy.id, '5d').map((item) => item.title)).toContain('竖直任意格（同线扩展）');
    expect(optionTitlesAt(state, italy.id, '6d').sort()).toEqual(['上下左右 2 格', '竖直任意格（同线扩展）']);
    expect(optionsAt(state, italy.id, '7d')).toHaveLength(0);

    // 水平向西一直可到 4a 并吃掉敌方匈牙利；向东被 4e 空、4f 友方阻挡。
    const capture = requireOption(state, italy.id, '4a');
    expect(capture.captures).toEqual([enemy.id]);
    expect(capture.tags).toContain('吃子');
    expect(optionsAt(state, italy.id, '4g')).toHaveLength(0);
  });
});

describe('德国：忽略友方奥地利', () => {
  it('友方奥地利不阻挡德国，德国可以穿过它并在其所在格重叠', () => {
    const state = blankState();
    const germany = addPiece(state, 'blue', 'germany', parsePosition('4d'));
    addPiece(state, 'blue', 'austria', parsePosition('4e')); // 东侧 1 格友方奥地利
    addPiece(state, 'blue', 'ireland', parsePosition('5d')); // 北侧 1 格非奥地利友方

    const targets = targetSet(state, germany.id);
    // 东向穿过奥地利：4e（重叠）、4f、4g、4h 均可达。
    expect(targets).toEqual(expect.arrayContaining(['4e', '4f', '4g', '4h']));
    // 北向被爱尔兰阻挡，不能到 5d，也不能越过。
    expect(targets).not.toContain('5d');
    expect(targets).not.toContain('6d');
    // 南、西无障碍。
    expect(targets).toEqual(expect.arrayContaining(['0d', '4a']));
  });

  it('只有“同一玩家的友方奥地利”被忽略；敌方奥地利照常阻挡并可在终点被吃', () => {
    // 蓝色阵营镜像对局：黄方席位使用同一套蓝方棋子，但仍是不同玩家。
    const state = blankState({
      blueFaction: 'blue',
      yellowFaction: 'blue',
      allowSameFaction: true,
    });
    const germany = addPiece(state, 'blue', 'germany', parsePosition('4d'));
    const enemyAustria = addPiece(state, 'yellow', 'austria', parsePosition('4e'));
    addPiece(state, 'yellow', 'germany', parsePosition('4f'));

    const targets = targetSet(state, germany.id);
    // 敌方的奥地利不是“友方奥地利”：不能穿过，不能到达 4f，也不能与它重叠。
    expect(targets).not.toContain('4f');
    const capture = requireOption(state, germany.id, '4e');
    expect(capture.captures).toEqual([enemyAustria.id]);
    expect(capture.tags).toContain('吃子');
  });

  it('德意志第三帝国同样忽略友方奥地利：可以穿过，也可以停在奥地利格重叠，不会吃掉它', () => {
    const state = blankState();
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('0h'));
    const thirdReich = addPiece(state, 'blue', 'third_reich', parsePosition('4d'));
    const austria = addPiece(state, 'blue', 'austria', parsePosition('4e'));

    const targets = targetSet(state, thirdReich.id);
    // 友方奥地利在 4e：第三帝国可以停在 4e 与它重叠，也可以穿过它到达 4f / 4g / 4h。
    expect(targets).toEqual(expect.arrayContaining(['4e', '4f', '4g', '4h']));
    // 其他方向照常通行，不受影响。
    expect(targets).toEqual(expect.arrayContaining(['4c', '4b', '4a', '5d', '3d']));

    // 走到奥地利格是“重叠”而不是“吃子”。
    const overlap = requireOption(state, thirdReich.id, '4e');
    expect(overlap.captures).toEqual([]);
    expect(overlap.title).toBe('上下左右任意格');
    expect(overlap.tags).toContain('到位');
    const after = applyOptionOrThrow(state, overlap);
    expect(after.pieces[thirdReich.id].alive).toBe(true);
    expect(after.pieces[austria.id].alive).toBe(true);
    expect(after.pieces[thirdReich.id].position).toEqual(parsePosition('4e'));
    expect(after.pieces[austria.id].position).toEqual(parsePosition('4e'));
    expect(after.pieces[thirdReich.id].overlappedWith).toContain(austria.id);
    expect(after.pieces[austria.id].overlappedWith).toContain(thirdReich.id);
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
    expect(after.events.some((event) => event.type === 'PieceDied')).toBe(false);

    // 穿过奥地利到 4f 也合法。
    const passThrough = requireOption(state, thirdReich.id, '4f');
    expect(passThrough.captures).toEqual([]);
  });

  it('奥地利同样可以主动走到己方第三帝国所在格重叠（重叠关系是对称的）', () => {
    const state = blankState();
    const austria = addPiece(state, 'blue', 'austria', parsePosition('4d'));
    const thirdReich = addPiece(state, 'blue', 'third_reich', parsePosition('5d'));

    const option = requireOption(state, austria.id, '5d', (item) => item.title === '向前 1 格');
    expect(option.captures).toEqual([]);
    const after = applyOptionOrThrow(state, option);
    expect(after.pieces[austria.id].alive).toBe(true);
    expect(after.pieces[thirdReich.id].alive).toBe(true);
    expect(after.pieces[austria.id].position).toEqual(parsePosition('5d'));
    expect(after.pieces[thirdReich.id].position).toEqual(parsePosition('5d'));
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
  });

  it('敌方奥地利仍然会阻挡第三帝国，并且可以在落点被吃掉', () => {
    const state = blankState({
      blueFaction: 'blue',
      yellowFaction: 'blue',
      allowSameFaction: true,
    });
    const thirdReich = addPiece(state, 'blue', 'third_reich', parsePosition('4d'));
    const enemyAustria = addPiece(state, 'yellow', 'austria', parsePosition('4e'));
    addPiece(state, 'yellow', 'third_reich', parsePosition('4f'));

    const targets = targetSet(state, thirdReich.id);
    // 敌方奥地利不是“友方奥地利”：不能穿过它到达 4f，也不能与它重叠。
    expect(targets).not.toContain('4f');
    const capture = requireOption(state, thirdReich.id, '4e');
    expect(capture.captures).toEqual([enemyAustria.id]);
    expect(capture.tags).toContain('吃子');
  });
});

describe('法国：普通走法与受威胁走法', () => {
  it('未受威胁时只推斜向 2 格，中间格阻挡时不可到达（推而非跳）', () => {
    const state = blankState();
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    expect(targetSet(state, france.id)).toEqual(['2b', '2f', '6b', '6f']);
    expect(optionTitlesAt(state, france.id, '2b')).toEqual(['斜向 2 格']);

    addPiece(state, 'blue', 'ireland', parsePosition('3c')); // 4d 到 2b 的斜向中间格
    // 同行友方不会影响法国（法国没有意大利的扩展被动）；3c 只阻挡 2b 这条线。
    expect(optionsAt(state, france.id, '2b')).toHaveLength(0);
    expect(optionsAt(state, france.id, '2f')).toHaveLength(1);
    expect(optionsAt(state, france.id, '3c')).toHaveLength(0);
    expect(optionsAt(state, france.id, '5e')).toHaveLength(0);
  });

  it('受到敌方普通吃子威胁时，走法集合完全切换为向后斜向/向后/向左/向右任意格', () => {
    const state = blankState();
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    addPiece(state, 'yellow', 'uk', parsePosition('5e')); // 斜角 1 格正威胁法国

    const flags = computeThreatFlags(state);
    expect(flags[france.id]).toBe(true);

    const options = getLegalActions(state, france.id);
    const titles = [...new Set(options.map((item) => item.title))].sort();
    expect(titles).toEqual(
      ['向后任意格', '向后斜向任意格', '向右任意格', '向左任意格'].sort(),
    );
    expect(options.some((item) => item.title === '斜向 2 格')).toBe(false);

    const targets = new Set(options.map((item) => item.targetNotation));
    // 向后：3d、2d、1d、0d；向后斜向（左下与右下）：3c、2b、1a 与 3e、2f、1g
    for (const notation of ['3d', '2d', '1d', '0d', '3c', '2b', '1a', '3e', '2f', '1g']) {
      expect(targets.has(notation)).toBe(true);
    }
    // 向左 / 向右任意格
    for (const notation of ['4a', '4b', '4c', '4e', '4f', '4g', '4h']) {
      expect(targets.has(notation)).toBe(true);
    }
    // 不再拥有向前方向：5d、6d、6b、6f 均不可到达
    for (const notation of ['5d', '6d', '6b', '6f']) {
      expect(targets.has(notation)).toBe(false);
    }
  });

  it('受威胁走法仍然是“推”：后方有友方阻挡时不能穿过', () => {
    const state = blankState();
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    addPiece(state, 'yellow', 'uk', parsePosition('5e'));
    addPiece(state, 'blue', 'ireland', parsePosition('3d')); // 正后方相邻格阻挡

    expect(computeThreatFlags(state)[france.id]).toBe(true);
    expect(optionsAt(state, france.id, '3d')).toHaveLength(0);
    expect(optionsAt(state, france.id, '2d')).toHaveLength(0);
    expect(optionsAt(state, france.id, '1d')).toHaveLength(0);
    // 斜向后方仍可用
    expect(optionsAt(state, france.id, '2b').some((item) => item.title === '向后斜向任意格')).toBe(true);
  });

  it('大英帝国传送的“技能吃”也构成对法国的威胁', () => {
    const state = blankState();
    const blueFrance = addPiece(state, 'blue', 'france', parsePosition('4d'));
    addPiece(state, 'yellow', 'france', parsePosition('5e'));
    addPiece(state, 'yellow', 'british_empire', parsePosition('0a'));

    const flags = computeThreatFlags(state);
    expect(flags[blueFrance.id]).toBe(true);
    const threats = getCaptureThreats(state, blueFrance.id);
    const skillThreat = threats.find((item) => item.kind === 'active_skill');
    expect(skillThreat?.title).toBe('大英帝国传送');
    expect(skillThreat?.targetNotation).toBe('4d');
    expect(skillThreat?.captures).toContain(blueFrance.id);
  });

  it('第三帝国的被动直接死亡不计入法国威胁', () => {
    const state = blankState();
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    // 敌方第三帝国在 4h 与法国同行；它的一枚友方匈牙利停在 4g。
    // 匈牙利不是奥地利，所以会挡住第三帝国的普通推走法（不能立即吃掉法国）；
    // 但第三帝国的“同线直接消灭”不把己方棋子视为阻挡物，如果法国移动后仍停在同线就会被直接消灭。
    addPiece(state, 'yellow', 'third_reich', parsePosition('4h'));
    addPiece(state, 'yellow', 'hungary', parsePosition('4g'));

    // 确认没有普通走法或技能能立即吃掉法国：第三帝国被自己的匈牙利挡住。
    // 这种“法国若移动就可能被被动直接消灭”的情况不计入威胁，因此法国仍使用普通走法。
    const threats = getCaptureThreats(state, france.id);
    expect(threats).toHaveLength(0);
    expect(computeThreatFlags(state)[france.id]).toBe(false);
    // 因此法国仍使用普通走法（斜向 2 格），而不是受威胁走法。
    expect(optionsAt(state, france.id, '2b').map((item) => item.title)).toEqual(['斜向 2 格']);
    expect(optionsAt(state, france.id, '4e')).toHaveLength(0);
  });

  it('己方被将军不限制走法：法国可以合法走出让己方王棋被吃的一步（送将合法）', () => {
    const state = blankState();
    addPiece(state, 'blue', 'usa', parsePosition('0a'));
    addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    // 黄方葡萄牙可以吃蓝方王棋（0a 相邻），但蓝方仍可自由走法国。
    addPiece(state, 'yellow', 'portugal', parsePosition('1a'));
    expect(getLegalActions(state, france.id).length).toBeGreaterThan(0);
  });
});
