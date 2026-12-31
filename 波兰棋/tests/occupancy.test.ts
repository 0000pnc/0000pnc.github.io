import { describe, expect, it } from 'vitest';
import { parsePosition } from '../src/game/core/coordinates';
import { evaluateTarget } from '../src/game/movement/occupancy';
import {
  addPiece,
  applyOptionOrThrow,
  blankState,
  eventTypes,
  optionsAt,
  requireOption,
} from './helpers';
import { getLegalActions } from '../src/game/engine/engine';

describe('占位、重叠与吃子判定', () => {
  it('英国可以进入爱尔兰所在格，其他友方棋子阻挡', () => {
    const state = blankState();
    const uk = addPiece(state, 'blue', 'uk', parsePosition('0a'));
    const ireland = addPiece(state, 'blue', 'ireland', parsePosition('1b'));

    expect(evaluateTarget(state, uk.id, parsePosition('1b'), { allowCapture: true })).toMatchObject({
      ok: true,
      captures: [],
      overlapsWith: [ireland.id],
    });
    expect(optionsAt(state, uk.id, '1b')).toHaveLength(1);

    const blocked = blankState();
    const uk2 = addPiece(blocked, 'blue', 'uk', parsePosition('0a'));
    addPiece(blocked, 'blue', 'portugal', parsePosition('1b'));
    expect(evaluateTarget(blocked, uk2.id, parsePosition('1b'), { allowCapture: true })).toMatchObject({
      ok: false,
      reason: '目标格有不能重叠的友方棋子',
    });
    expect(optionsAt(blocked, uk2.id, '1b')).toHaveLength(0);

    // 同种棋子的不同实例默认不能重叠
    const sameKind = blankState();
    const g1 = addPiece(sameKind, 'blue', 'germany', parsePosition('0a'));
    addPiece(sameKind, 'blue', 'germany', parsePosition('0b'));
    expect(evaluateTarget(sameKind, g1.id, parsePosition('0b'), { allowCapture: true }).ok).toBe(false);
  });

  it('德国与友方奥地利可以重叠，但该格对其他友方棋子仍然封闭', () => {
    // 干净的格子 3d 只有一枚奥地利：另一枚德国可以进入并与它重叠。
    const clean = blankState();
    const loneGermany = addPiece(clean, 'blue', 'germany', parsePosition('3b'));
    const loneAustria = addPiece(clean, 'blue', 'austria', parsePosition('3d'));
    expect(evaluateTarget(clean, loneGermany.id, parsePosition('3d'), { allowCapture: true })).toMatchObject({
      ok: true,
      captures: [],
      overlapsWith: [loneAustria.id],
    });

    // 现在让另一枚德国先进入奥地利格，形成“德国 + 奥地利”。
    const state = blankState();
    addPiece(state, 'blue', 'germany', parsePosition('3d'));
    addPiece(state, 'blue', 'austria', parsePosition('3d'));
    const otherGermany = addPiece(state, 'blue', 'germany', parsePosition('3b'));
    // 它想进入的 3d 已有一枚德国和一枚奥地利：能与奥地利重叠，却不能再与另一枚德国重叠 → 整格禁止。
    expect(evaluateTarget(state, otherGermany.id, parsePosition('3d'), { allowCapture: true })).toMatchObject({
      ok: false,
      reason: '目标格有不能重叠的友方棋子',
    });
    const options = getLegalActions(state, otherGermany.id);
    expect(options.some((option) => option.targetNotation === '3d')).toBe(false);
  });

  it('允许吃子时消灭终点敌方棋子；禁止吃子时终点有敌方棋子即非法', () => {
    const state = blankState();
    const portugal = addPiece(state, 'blue', 'portugal', parsePosition('2b'));
    const enemyHungary = addPiece(state, 'yellow', 'hungary', parsePosition('3c'));

    const allowed = evaluateTarget(state, portugal.id, parsePosition('3c'), { allowCapture: true });
    expect(allowed.ok).toBe(true);
    expect(allowed.captures).toEqual([enemyHungary.id]);

    const forbidden = evaluateTarget(state, portugal.id, parsePosition('3c'), { allowCapture: false });
    expect(forbidden.ok).toBe(false);
    expect(forbidden.captures).toEqual([]);
  });

  it('落入“德国 + 奥地利”重叠格时，按顺序结算全部占位：两枚敌方棋子都被吃掉', () => {
    const state = blankState({ currentPlayer: 'yellow' });
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('0h'));
    const blueGermany = addPiece(state, 'blue', 'germany', parsePosition('4d'));
    const blueAustria = addPiece(state, 'blue', 'austria', parsePosition('4d'));
    const yellowPortugal = addPiece(state, 'yellow', 'portugal', parsePosition('4c'));

    const option = requireOption(state, yellowPortugal.id, '4d');
    expect(new Set(option.captures)).toEqual(new Set([blueGermany.id, blueAustria.id]));

    const after = applyOptionOrThrow(state, option);
    expect(after.pieces[blueGermany.id].alive).toBe(false);
    expect(after.pieces[blueAustria.id].alive).toBe(false);
    expect(after.pieces[blueGermany.id].deathReason).toBe('capture');
    expect(after.pieces[blueAustria.id].deathReason).toBe('capture');
    expect(after.pieces[yellowPortugal.id].position).toEqual(parsePosition('4d'));
    expect(eventTypes(after.events)).toEqual([
      'PieceMoved',
      'PieceCaptured',
      'PieceDied',
      'PieceCaptured',
      'PieceDied',
    ]);
    expect(after.events.filter((event) => event.type === 'PieceCaptured')).toHaveLength(2);
  });

  it('德国进入友方奥地利所在格属于重叠而非吃子，并记录双向重叠历史', () => {
    const state = blankState();
    const germany = addPiece(state, 'blue', 'germany', parsePosition('2c'));
    const austria = addPiece(state, 'blue', 'austria', parsePosition('2e'));

    const option = requireOption(state, germany.id, '2e');
    expect(option.captures).toEqual([]);

    const after = applyOptionOrThrow(state, option);
    expect(after.pieces[germany.id].alive).toBe(true);
    expect(after.pieces[austria.id].alive).toBe(true);
    expect(after.pieces[germany.id].position).toEqual(parsePosition('2e'));
    expect(after.pieces[austria.id].position).toEqual(parsePosition('2e'));
    expect(after.pieces[germany.id].overlappedWith).toContain(austria.id);
    expect(after.pieces[austria.id].overlappedWith).toContain(germany.id);
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
    expect(after.events.some((event) => event.type === 'PieceDied')).toBe(false);
  });

  it('奥地利主动移动到德国所在格同样记录重叠，且德国不会被吃掉', () => {
    const state = blankState();
    const germany = addPiece(state, 'blue', 'germany', parsePosition('2e'));
    const austria = addPiece(state, 'blue', 'austria', parsePosition('1e'));

    const option = requireOption(state, austria.id, '2e', (item) => item.title === '向前 1 格');
    expect(option.captures).toEqual([]);

    const after = applyOptionOrThrow(state, option);
    expect(after.pieces[austria.id].position).toEqual({ x: 4, y: 2 });
    expect(after.pieces[germany.id].alive).toBe(true);
    expect(after.pieces[austria.id].alive).toBe(true);
    expect(after.pieces[germany.id].overlappedWith).toContain(austria.id);
    expect(after.pieces[austria.id].overlappedWith).toContain(germany.id);
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
  });
});
