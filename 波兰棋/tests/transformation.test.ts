import { describe, expect, it } from 'vitest';
import { parsePosition } from '../src/game/core/coordinates';
import {
  hasMetAllLivingAustrias,
  isGermanyOverlappingAustria,
} from '../src/game/mechanics/transformation';
import {
  addPiece,
  applyOptionOrThrow,
  blankState,
  eventTypes,
  giveTurn,
  killPieceOffBoard,
  requireOption,
} from './helpers';
import { getLegalActions } from '../src/game/engine/engine';

function addKings(state: ReturnType<typeof blankState>): void {
  addPiece(state, 'blue', 'usa', parsePosition('9a'));
  addPiece(state, 'yellow', 'usa', parsePosition('9h'));
}

function germanMove(state: ReturnType<typeof blankState>, germanyId: string, notation: string) {
  giveTurn(state, 'blue');
  return applyOptionOrThrow(state, requireOption(state, germanyId, notation));
}

describe('德国 → 德意志第三帝国：重叠历史与离开变身', () => {
  it('依次与所有存活奥地利重叠，再从最后一个奥地利所在格离开到无奥地利格时变身；变身后的第三帝国同样忽略奥地利', () => {
    const state = blankState();
    addKings(state);
    const germany = addPiece(state, 'blue', 'germany', parsePosition('4c'));
    const austria1 = addPiece(state, 'blue', 'austria', parsePosition('4d'));
    const austria2 = addPiece(state, 'blue', 'austria', parsePosition('4e'));

    // 第一步：德国向东进入奥地利 A 所在格（重叠，不变身）
    const afterFirst = germanMove(state, germany.id, '4d');
    let g = afterFirst.pieces[germany.id];
    expect(g.alive).toBe(true);
    expect(g.position).toEqual(parsePosition('4d'));
    expect(g.overlappedWith).toEqual([austria1.id]);
    expect(afterFirst.pieces[austria1.id].overlappedWith).toContain(germany.id);
    expect(hasMetAllLivingAustrias(afterFirst, germany.id)).toBe(false);
    expect(isGermanyOverlappingAustria(afterFirst, germany.id)).toBe(true);
    expect(afterFirst.events.some((event) => event.type === 'TransformationOccurred')).toBe(false);

    // 第二步：从 A 所在格移动到 B 所在格（仍是重叠，不是离开，不变身）
    const afterSecond = germanMove(afterFirst, germany.id, '4e');
    g = afterSecond.pieces[germany.id];
    expect(g.alive).toBe(true);
    expect(g.overlappedWith).toEqual([austria1.id, austria2.id]);
    expect(hasMetAllLivingAustrias(afterSecond, germany.id)).toBe(true);
    expect(afterSecond.events.some((event) => event.type === 'TransformationOccurred')).toBe(false);

    // 第三步：从 B 所在格离开到不含奥地利的一格 → 移动后立即变身
    const afterThird = germanMove(afterSecond, germany.id, '4f');
    const oldGermany = afterThird.pieces[germany.id];
    expect(oldGermany.alive).toBe(false);
    expect(oldGermany.deathReason).toBe('transformed');
    // 旧实例仍保留在 pieces 中（不删除历史记录）
    expect(afterThird.pieces[germany.id]).toBeDefined();

    const transformed = afterThird.events.find(
      (event) => event.type === 'TransformationOccurred',
    );
    expect(transformed).toBeDefined();
    if (transformed?.type !== 'TransformationOccurred') throw new Error('missing transformation event');
    expect(transformed).toMatchObject({
      owner: 'blue',
      at: parsePosition('4f'),
      fromPieceId: germany.id,
      fromDefinitionId: 'blue:germany',
      toDefinitionId: 'blue:third_reich',
    });

    const thirdReich = afterThird.pieces[transformed.toPieceId];
    expect(thirdReich.alive).toBe(true);
    expect(thirdReich.position).toEqual(parsePosition('4f'));
    expect(thirdReich.definitionId).toBe('blue:third_reich');
    expect(thirdReich.overlappedWith).toEqual([]);
    // 奥地利仍留在原格，未被吃掉或移动
    expect(afterThird.pieces[austria2.id].alive).toBe(true);
    expect(afterThird.pieces[austria2.id].position).toEqual(parsePosition('4e'));
    // 变身不是死亡/吃子事件
    expect(eventTypes(afterThird.events)).toEqual(['PieceMoved', 'TransformationOccurred']);
    expect(afterThird.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
    expect(afterThird.events.some((event) => event.type === 'PieceDied')).toBe(false);
    expect(afterThird.currentPlayer).toBe('yellow');
    expect(afterThird.status.phase).toBe('playing');

    // 新棋子是独立的第三帝国实例（不继承旧德国的重叠历史），但同样忽略友方奥地利：
    // 可以停在奥地利所在格重叠，也可以连续穿过两枚奥地利到达后方空格。
    giveTurn(afterThird, 'blue');
    const trTargets = new Set(
      getLegalActions(afterThird, thirdReich.id).map((option) => option.targetNotation),
    );
    expect(trTargets.has('4g')).toBe(true);
    expect(trTargets.has('4e')).toBe(true);
    expect(trTargets.has('4d')).toBe(true);
    expect(trTargets.has('4c')).toBe(true);
    const overlapAustria = requireOption(afterThird, thirdReich.id, '4e');
    expect(overlapAustria.captures).toEqual([]);
    expect(overlapAustria.tags).toContain('到位');
  });

  it('历史条件只看仍存活的奥地利：未重叠过的奥地利先死亡，则不再阻挡变身', () => {
    const state = blankState();
    addKings(state);
    const germany = addPiece(state, 'blue', 'germany', parsePosition('4c'));
    const austria1 = addPiece(state, 'blue', 'austria', parsePosition('4d'));
    const austria2 = addPiece(state, 'blue', 'austria', parsePosition('4e'));

    const overlapped = germanMove(state, germany.id, '4d');
    // 模拟 austria2 先前已被其他操作吃掉：从棋盘移除并标记死亡
    killPieceOffBoard(overlapped, austria2.id, 'capture');
    giveTurn(overlapped, 'blue');
    expect(hasMetAllLivingAustrias(overlapped, germany.id)).toBe(true);

    const after = applyOptionOrThrow(overlapped, requireOption(overlapped, germany.id, '4e'));
    const transformed = after.events.find((event) => event.type === 'TransformationOccurred');
    expect(transformed).toBeDefined();
    expect(after.pieces[germany.id].alive).toBe(false);
    expect(after.pieces[austria1.id].alive).toBe(true);
  });

  it('只剩最后一枚存活奥地利时仍可变身（只要已与它重叠并离开它）', () => {
    const state = blankState();
    addKings(state);
    const germany = addPiece(state, 'blue', 'germany', parsePosition('4d'));
    const austria = addPiece(state, 'blue', 'austria', parsePosition('4e'));

    // 初始：德国在 4d，奥地利在 4e；先让德国与奥地利重叠
    const onAustria = germanMove(state, germany.id, '4e');
    expect(onAustria.pieces[germany.id].overlappedWith).toEqual([austria.id]);
    expect(hasMetAllLivingAustrias(onAustria, germany.id)).toBe(true);

    // 离开唯一一枚奥地利 → 变身
    const after = germanMove(onAustria, germany.id, '4f');
    expect(after.pieces[germany.id].alive).toBe(false);
    expect(after.events.some((event) => event.type === 'TransformationOccurred')).toBe(true);
  });

  it('场上没有任何存活奥地利时不能变身', () => {
    const state = blankState();
    addKings(state);
    const germany = addPiece(state, 'blue', 'germany', parsePosition('4d'));
    const austria = addPiece(state, 'blue', 'austria', parsePosition('4e'));

    const onAustria = germanMove(state, germany.id, '4e');
    killPieceOffBoard(onAustria, austria.id, 'capture');
    giveTurn(onAustria, 'blue');

    const after = applyOptionOrThrow(onAustria, requireOption(onAustria, germany.id, '4f'));
    expect(after.pieces[germany.id].alive).toBe(true);
    expect(after.pieces[germany.id].position).toEqual(parsePosition('4f'));
    expect(after.events.some((event) => event.type === 'TransformationOccurred')).toBe(false);
  });

  it('历史条件未满足时离开奥地利不会变身', () => {
    const state = blankState();
    addKings(state);
    const germany = addPiece(state, 'blue', 'germany', parsePosition('4c'));
    const austria1 = addPiece(state, 'blue', 'austria', parsePosition('4d'));
    addPiece(state, 'blue', 'austria', parsePosition('4e')); // 尚未重叠

    const onAustria1 = germanMove(state, germany.id, '4d');
    expect(hasMetAllLivingAustrias(onAustria1, germany.id)).toBe(false);

    const after = germanMove(onAustria1, germany.id, '4c');
    expect(after.pieces[germany.id].alive).toBe(true);
    expect(after.pieces[germany.id].position).toEqual(parsePosition('4c'));
    expect(after.events.some((event) => event.type === 'TransformationOccurred')).toBe(false);
    expect(austria1.alive).toBe(true);
  });

  it('历史完成后若德国已不与任何奥地利同格，不能凭空变身；必须先再次重叠再离开', () => {
    const state = blankState();
    addKings(state);
    const germany = addPiece(state, 'blue', 'germany', parsePosition('4d'));
    const austria = addPiece(state, 'blue', 'austria', parsePosition('4e'));

    // 德国进入奥地利所在格，历史条件达成
    const overlapped = germanMove(state, germany.id, '4e');
    // 奥地利主动向前离开德国（4e → 5e）；德国留在 4e，不再与奥地利同格
    giveTurn(overlapped, 'blue');
    const austriaLeft = applyOptionOrThrow(
      overlapped,
      requireOption(overlapped, austria.id, '5e', (item) => item.title === '向前 1 格'),
    );
    expect(austriaLeft.pieces[austria.id].position).toEqual(parsePosition('5e'));
    expect(austriaLeft.pieces[germany.id].position).toEqual(parsePosition('4e'));
    expect(hasMetAllLivingAustrias(austriaLeft, germany.id)).toBe(true);
    expect(isGermanyOverlappingAustria(austriaLeft, germany.id)).toBe(false);

    // 德国从 4e 向下移动到 3e：起点没有奥地利，不是“离开奥地利”，不变身
    const movedAwayAlone = germanMove(austriaLeft, germany.id, '3e');
    expect(movedAwayAlone.pieces[germany.id].alive).toBe(true);
    expect(movedAwayAlone.pieces[germany.id].position).toEqual(parsePosition('3e'));
    expect(movedAwayAlone.events.some((event) => event.type === 'TransformationOccurred')).toBe(false);

    // 德国从 3e 向上两格走到奥地利所在的 5e（经过空的 4e），再次重叠：仍不变身
    const reoverlapped = germanMove(movedAwayAlone, germany.id, '5e');
    expect(reoverlapped.pieces[germany.id].alive).toBe(true);
    expect(reoverlapped.pieces[germany.id].position).toEqual(parsePosition('5e'));
    expect(isGermanyOverlappingAustria(reoverlapped, germany.id)).toBe(true);
    expect(reoverlapped.events.some((event) => event.type === 'TransformationOccurred')).toBe(false);

    // 再从 5e 离开到 6e → 变身
    const transformed = germanMove(reoverlapped, germany.id, '6e');
    expect(transformed.pieces[germany.id].alive).toBe(false);
    expect(transformed.events.some((event) => event.type === 'TransformationOccurred')).toBe(true);
  });

  it('德国变身后，新出现的德意志第三帝国作为本次操作的最终棋子接受敌方第三帝国的同线检查', () => {
    const state = blankState();
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('0h'));

    const germany = addPiece(state, 'blue', 'germany', parsePosition('2d'));
    const austria = addPiece(state, 'blue', 'austria', parsePosition('2d'));
    germany.overlappedWith.push(austria.id);
    austria.overlappedWith.push(germany.id);
    const enemyThirdReich = addPiece(state, 'yellow', 'third_reich', parsePosition('2h'));

    const option = requireOption(state, germany.id, '2f');
    const after = applyOptionOrThrow(state, option);

    const transformed = after.events.find((event) => event.type === 'TransformationOccurred');
    expect(transformed).toBeDefined();
    if (transformed?.type !== 'TransformationOccurred') throw new Error('missing transformation');
    const newThirdReich = after.pieces[transformed.toPieceId];
    expect(newThirdReich.position).toEqual(parsePosition('2f'));
    expect(newThirdReich.alive).toBe(false);
    expect(newThirdReich.deathReason).toBe('passive_direct');
    expect(eventTypes(after.events)).toEqual([
      'PieceMoved',
      'TransformationOccurred',
      'PassiveTriggered',
      'PieceDied',
    ]);
    expect(after.events[2]).toMatchObject({
      type: 'PassiveTriggered',
      pieceId: enemyThirdReich.id,
      targetPieceId: newThirdReich.id,
    });
    expect(after.events[3]).toMatchObject({
      type: 'PieceDied',
      pieceId: newThirdReich.id,
      cause: 'passive_direct',
      sourcePieceId: enemyThirdReich.id,
    });
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
    // 奥地利仍然安全地留在 2d；新第三帝国的实例保留在 pieces 中（已死亡）
    expect(after.pieces[austria.id].alive).toBe(true);
    expect(after.pieces[newThirdReich.id]).toMatchObject({
      alive: false,
      deathReason: 'passive_direct',
    });
  });

  it('德意志第三帝国被直接消灭后，其历史记录仍保留在 pieces 中（不会从状态中删除）', () => {
    const state = blankState();
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('0h'));
    const germany = addPiece(state, 'blue', 'germany', parsePosition('2d'));
    const austria = addPiece(state, 'blue', 'austria', parsePosition('2d'));
    germany.overlappedWith.push(austria.id);
    addPiece(state, 'yellow', 'third_reich', parsePosition('2h'));

    const after = applyOptionOrThrow(state, requireOption(state, germany.id, '2f'));
    expect(after.pieces[germany.id]).toMatchObject({
      alive: false,
      deathReason: 'transformed',
    });
    expect(Object.values(after.pieces).some((piece) => piece.deathReason === 'passive_direct')).toBe(true);
    expect(after.history).toHaveLength(1);
    expect(after.history[0].events.map((event) => event.type)).toEqual([
      'PieceMoved',
      'TransformationOccurred',
      'PassiveTriggered',
      'PieceDied',
    ]);
  });
});
