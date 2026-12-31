import { describe, expect, it } from 'vitest';
import { parsePosition } from '../src/game/core/coordinates';
import { applyAction, resignGame } from '../src/game/engine/engine';
import { evaluateVictory } from '../src/game/engine/victory';
import { hasAnyLegalAction } from '../src/game/engine/actions';
import {
  addPiece,
  applyOptionOrThrow,
  blankState,
  eventTypes,
  killPieceOffBoard,
  requireOption,
} from './helpers';
import { getLegalActions } from '../src/game/engine/engine';

describe('胜负判定', () => {
  it('普通走法吃掉对方王棋：吃子方获胜，对局立即结束', () => {
    const state = blankState({ currentPlayer: 'yellow' });
    const blueKing = addPiece(state, 'blue', 'usa', parsePosition('0a'));
    const yellowKing = addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    const portugal = addPiece(state, 'yellow', 'portugal', parsePosition('1a'));

    const option = requireOption(state, portugal.id, '0a', (item) => item.title === '周围一圈');
    expect(option.captures).toEqual([blueKing.id]);
    const after = applyOptionOrThrow(state, option);

    expect(after.pieces[blueKing.id].alive).toBe(false);
    expect(after.pieces[blueKing.id].deathReason).toBe('capture');
    expect(after.pieces[yellowKing.id].alive).toBe(true);
    expect(after.status).toEqual({ phase: 'finished', winner: 'yellow', reason: 'kings_lost' });
    expect(eventTypes(after.events)).toEqual([
      'PieceMoved',
      'PieceCaptured',
      'PieceDied',
      'GameEnded',
    ]);
    expect(after.events.at(-1)).toEqual({
      type: 'GameEnded',
      winner: 'yellow',
      reason: 'kings_lost',
    });
    // 最后一步仍记在行动方名下，回合数不增加
    expect(after.currentPlayer).toBe('yellow');
    expect(after.turn).toBe(1);
    expect(after.history[0].player).toBe('yellow');

    const next = applyAction(after, {
      type: 'MOVE',
      pieceId: portugal.id,
      moveId: 'portugal_ring_push',
      target: parsePosition('0b'),
    });
    expect(next.ok).toBe(false);
    expect(next.state).toBe(after);
  });

  it('允许送将：王棋可以主动走到被对方吃的位置，对局不会因“被威胁”而结束', () => {
    const state = blankState({ currentPlayer: 'blue' });
    const blueKing = addPiece(state, 'blue', 'usa', parsePosition('0a'));
    const yellowKing = addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    const portugal = addPiece(state, 'yellow', 'portugal', parsePosition('2b'));

    // 蓝王从 0a 走到 1b；1b 正处于黄方葡萄牙 2b 的周围一圈内，但这一步合法。
    const after = applyOptionOrThrow(state, requireOption(state, blueKing.id, '1b'));
    expect(after.pieces[blueKing.id].alive).toBe(true);
    expect(after.pieces[blueKing.id].position).toEqual(parsePosition('1b'));
    expect(after.status.phase).toBe('playing');
    expect(after.currentPlayer).toBe('yellow');

    // 下一手黄方葡萄牙确实可以吃掉王棋并获胜
    const capture = requireOption(after, portugal.id, '1b');
    expect(capture.captures).toEqual([blueKing.id]);
    const finished = applyOptionOrThrow(after, capture);
    expect(finished.status).toEqual({ phase: 'finished', winner: 'yellow', reason: 'kings_lost' });
    expect(finished.pieces[yellowKing.id].alive).toBe(true);
  });

  it('王棋被第三帝国被动直接消灭（没有吃子）时，其所有者同样判负', () => {
    const state = blankState({ currentPlayer: 'blue' });
    const blueKing = addPiece(state, 'blue', 'usa', parsePosition('2d'));
    addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    const thirdReich = addPiece(state, 'yellow', 'third_reich', parsePosition('2h'));

    // 蓝王从 2d 走到 2e：仍在第三帝国同一行，且两格之间没有其他蓝方棋子。
    const after = applyOptionOrThrow(state, requireOption(state, blueKing.id, '2e'));
    expect(after.pieces[blueKing.id].alive).toBe(false);
    expect(after.pieces[blueKing.id].deathReason).toBe('passive_direct');
    expect(after.status).toEqual({ phase: 'finished', winner: 'yellow', reason: 'kings_lost' });
    expect(eventTypes(after.events)).toEqual([
      'PieceMoved',
      'PassiveTriggered',
      'PieceDied',
      'GameEnded',
    ]);
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
    expect(after.events[2]).toMatchObject({
      type: 'PieceDied',
      pieceId: blueKing.id,
      owner: 'blue',
      cause: 'passive_direct',
      sourcePieceId: thirdReich.id,
    });
    expect(after.events[3]).toMatchObject({
      type: 'GameEnded',
      winner: 'yellow',
      reason: 'kings_lost',
    });
    // 王棋的死亡实例仍保留在 pieces 中
    expect(after.pieces[blueKing.id]).toMatchObject({ alive: false, deathReason: 'passive_direct' });
    expect(after.currentPlayer).toBe('blue');
  });

  it('王棋被主动技能（大英帝国传送）吃掉也判负', () => {
    const state = blankState({ currentPlayer: 'blue' });
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    const yellowKing = addPiece(state, 'yellow', 'usa', parsePosition('4e'));
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    addPiece(state, 'blue', 'british_empire', parsePosition('0a'));

    const option = requireOption(state, france.id, '4e', (item) => item.title === '大英帝国传送');
    const after = applyOptionOrThrow(state, option);
    expect(after.pieces[yellowKing.id].alive).toBe(false);
    expect(after.status).toEqual({ phase: 'finished', winner: 'blue', reason: 'kings_lost' });
    expect(after.events.some((event) => event.type === 'PieceCaptured' && event.cause === 'active_skill')).toBe(true);
  });

  it('双方王棋同时死亡（或同时不存在）时判平局；仅一方死亡时另一方获胜', () => {
    const state = blankState();
    const blueKing = addPiece(state, 'blue', 'usa', parsePosition('0a'));
    const yellowKing = addPiece(state, 'yellow', 'usa', parsePosition('9h'));
    expect(evaluateVictory(state)).toBeNull();

    killPieceOffBoard(state, blueKing.id, 'passive_direct');
    expect(evaluateVictory(state)).toEqual({ winner: 'yellow', reason: 'kings_lost' });

    killPieceOffBoard(state, yellowKing.id, 'passive_direct');
    expect(evaluateVictory(state)).toEqual({ winner: 'draw', reason: 'kings_lost' });

    const empty = blankState();
    expect(evaluateVictory(empty)).toEqual({ winner: 'draw', reason: 'kings_lost' });
  });

  it('认输：对方获胜，记录进入历史，原状态不被修改', () => {
    const state = blankState();
    addPiece(state, 'blue', 'usa', parsePosition('0a'));
    addPiece(state, 'yellow', 'usa', parsePosition('9h'));

    const after = resignGame(state, 'blue');
    expect(after.status).toEqual({ phase: 'finished', winner: 'yellow', reason: 'resignation' });
    expect(after.history).toHaveLength(1);
    expect(after.history[0].action).toEqual({ type: 'RESIGN' });
    expect(after.history[0].player).toBe('blue');
    expect(after.history[0].summary).toBe('蓝方认输');
    expect(after.events).toEqual([
      { type: 'GameEnded', winner: 'yellow', reason: 'resignation' },
    ]);
    // 原状态保持不变
    expect(state.status).toEqual({ phase: 'playing' });
    expect(state.history).toHaveLength(0);

    // 对局结束后重复认输不会改变结果
    expect(resignGame(after, 'blue')).toBe(after);
  });

  it('没有任何合法操作时，hasAnyLegalAction 返回 false（整盘被己方棋子堵死）', () => {
    const state = blankState({ currentPlayer: 'blue' });
    addPiece(state, 'blue', 'usa', parsePosition('0a'));
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        if (x === 0 && y === 0) continue;
        addPiece(state, 'blue', 'uk', { x, y });
      }
    }
    expect(getLegalActions(state)).toEqual([]);
    expect(hasAnyLegalAction(state)).toBe(false);
    // 直接执行任何操作都会被拒绝
    const rejected = applyAction(state, {
      type: 'MOVE',
      pieceId: state.board[0][0],
      moveId: 'usa_ring_push',
      target: parsePosition('1b'),
    });
    expect(rejected.ok).toBe(false);
  });
});
