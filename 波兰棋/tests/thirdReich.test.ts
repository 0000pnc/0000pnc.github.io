import { describe, expect, it } from 'vitest';
import { parsePosition } from '../src/game/core/coordinates';
import {
  addPiece,
  applyOptionOrThrow,
  blankState,
  eventTypes,
  requireOption,
} from './helpers';

/**
 * 德意志第三帝国“同线直接消灭”的细节规则：
 * - 只检查本次操作中实际改变位置的对方棋子（边沿触发，不因静态同线而触发）；
 * - 连线之间只有“对方棋子”构成阻挡；第三帝国一方的棋子（包括它自己）不阻挡；
 * - 死亡是直接死亡，不产生吃子事件，也不视为吃子。
 */
describe('德意志第三帝国：同线直接消灭', () => {
  function scenario() {
    const state = blankState({ currentPlayer: 'blue' });
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    const thirdReich = addPiece(state, 'yellow', 'third_reich', parsePosition('3h'));
    const mover = addPiece(state, 'blue', 'germany', parsePosition('3d'));
    return { state, thirdReich, mover };
  }

  it('第三帝国一方的棋子不阻挡同线直接消灭（它自己的其他棋子也不是阻挡物）', () => {
    const { state, thirdReich, mover } = scenario();
    // 黄方（第三帝国一方）的匈牙利停在移动落点与第三帝国之间
    addPiece(state, 'yellow', 'hungary', parsePosition('3g'));

    const option = requireOption(state, mover.id, '3f');
    const after = applyOptionOrThrow(state, option);
    expect(after.pieces[mover.id].alive).toBe(false);
    expect(after.pieces[mover.id].deathReason).toBe('passive_direct');
    expect(eventTypes(after.events)).toEqual(['PieceMoved', 'PassiveTriggered', 'PieceDied']);
    expect(after.events[1]).toMatchObject({
      type: 'PassiveTriggered',
      pieceId: thirdReich.id,
      owner: 'yellow',
      targetPieceId: mover.id,
    });
    expect(after.events[2]).toMatchObject({
      type: 'PieceDied',
      pieceId: mover.id,
      owner: 'blue',
      cause: 'passive_direct',
      sourcePieceId: thirdReich.id,
      at: parsePosition('3f'),
    });
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
    expect(after.status.phase).toBe('playing');
    expect(after.currentPlayer).toBe('yellow');
  });

  it('连线之间严格位于中间的其他对方棋子会阻挡该被动', () => {
    const { state, mover } = scenario();
    // 蓝方自己的爱尔兰停在落点 3f 与第三帝国 3h 之间的 3g。
    const blocker = addPiece(state, 'blue', 'ireland', parsePosition('3g'));

    const after = applyOptionOrThrow(state, requireOption(state, mover.id, '3f'));
    expect(after.pieces[mover.id].alive).toBe(true);
    expect(after.pieces[blocker.id].alive).toBe(true);
    expect(eventTypes(after.events)).toEqual(['PieceMoved']);
    expect(after.events.some((event) => event.type === 'PassiveTriggered')).toBe(false);
  });

  it('只有同行或同列才触发；不同行不同列的落点安全', () => {
    const state = blankState({ currentPlayer: 'blue' });
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    // 第三帝国在 5f；蓝方德国从 3d 走到 4d（x 变 1、y 不变，但仍在第 3 行，与第 5 行不同行）。
    addPiece(state, 'yellow', 'third_reich', parsePosition('5f'));
    const mover = addPiece(state, 'blue', 'germany', parsePosition('3d'));

    const after = applyOptionOrThrow(state, requireOption(state, mover.id, '4d'));
    expect(after.pieces[mover.id].alive).toBe(true);
    expect(eventTypes(after.events)).toEqual(['PieceMoved']);
  });

  it('只检查本次操作中改变位置的棋子：原本已同线的棋子不会在别人行动后被连带消灭', () => {
    const { state } = scenario();
    // 蓝方德国原本就在 3e，与第三帝国 3h 同行；蓝方改走葡萄牙（0a → 1b）。
    const staticGermany = addPiece(state, 'blue', 'germany', parsePosition('3e'));
    const portugal = addPiece(state, 'blue', 'portugal', parsePosition('0a'));

    const after = applyOptionOrThrow(state, requireOption(state, portugal.id, '1b'));
    expect(after.pieces[staticGermany.id].alive).toBe(true);
    expect(after.pieces[staticGermany.id].position).toEqual(parsePosition('3e'));
    expect(eventTypes(after.events)).toEqual(['PieceMoved']);
    expect(after.events.some((event) => event.type === 'PassiveTriggered')).toBe(false);
  });

  it('被动是边沿触发：棋子被消灭后不会因“条件仍满足”而重复触发或继续杀伤其他棋子', () => {
    const state = blankState({ currentPlayer: 'blue' });
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    // 两枚黄方第三帝国同时在列上；蓝方还有一枚静态同线棋子。
    addPiece(state, 'yellow', 'third_reich', parsePosition('3h'));
    addPiece(state, 'yellow', 'third_reich', parsePosition('4h'));
    addPiece(state, 'blue', 'germany', parsePosition('3e')); // 静态，不应被连带
    const mover = addPiece(state, 'blue', 'germany', parsePosition('4d'));

    // 移动到 4f：与 4h 的第三帝国同行，但与 3h 的不同行；仅被 4h 消灭。
    const after = applyOptionOrThrow(state, requireOption(state, mover.id, '4f'));
    expect(after.pieces[mover.id].alive).toBe(false);
    const passiveTriggers = after.events.filter((event) => event.type === 'PassiveTriggered');
    const deaths = after.events.filter((event) => event.type === 'PieceDied');
    expect(passiveTriggers).toHaveLength(1);
    expect(deaths).toHaveLength(1);
    expect(deaths[0]).toMatchObject({ pieceId: mover.id, cause: 'passive_direct' });
    const staticGermany = Object.values(after.pieces).find(
      (piece) => piece.owner === 'blue' && piece.definitionId === 'blue:germany' && piece.id !== mover.id,
    );
    expect(staticGermany?.alive).toBe(true);
  });

  it('双向适用：蓝方第三帝国同样会在黄方棋子完成操作后检查同线', () => {
    const state = blankState({ currentPlayer: 'yellow' });
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    const blueThirdReich = addPiece(state, 'blue', 'third_reich', parsePosition('3h'));
    const yellowMover = addPiece(state, 'yellow', 'germany', parsePosition('3d'));

    const after = applyOptionOrThrow(state, requireOption(state, yellowMover.id, '3f'));
    expect(after.pieces[yellowMover.id].alive).toBe(false);
    expect(after.pieces[yellowMover.id].deathReason).toBe('passive_direct');
    expect(eventTypes(after.events)).toEqual(['PieceMoved', 'PassiveTriggered', 'PieceDied']);
    expect(after.events[1]).toMatchObject({
      type: 'PassiveTriggered',
      pieceId: blueThirdReich.id,
      owner: 'blue',
      targetPieceId: yellowMover.id,
    });
  });
});
