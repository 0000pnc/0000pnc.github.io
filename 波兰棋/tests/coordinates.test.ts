import { describe, expect, it } from 'vitest';
import {
  cellIndex,
  formatPosition,
  indexToPosition,
  intermediatePositions,
  isInsideBoard,
  parsePosition,
  rotateOffset,
  unrotateOffset,
} from '../src/game/core/coordinates';
import { createSetup } from '../src/game/setup/initialBoard';
import { createInitialState } from '../src/game/core/state';
import { getFaction } from '../src/game/pieces/factions';

describe('棋盘坐标', () => {
  it('规则书坐标与内部坐标互相转换', () => {
    expect(parsePosition('0a')).toEqual({ x: 0, y: 0 });
    expect(parsePosition('3a')).toEqual({ x: 0, y: 3 });
    expect(parsePosition('1h')).toEqual({ x: 7, y: 1 });
    expect(parsePosition('9h')).toEqual({ x: 7, y: 9 });
    expect(formatPosition({ x: 0, y: 3 })).toBe('3a');
    expect(formatPosition({ x: 7, y: 9 })).toBe('9h');
    expect(() => parsePosition('10a')).toThrow();
    expect(() => parsePosition('0i')).toThrow();
  });

  it('0a 对应索引 0，9h 对应索引 79，且索引可逆', () => {
    expect(cellIndex({ x: 0, y: 0 })).toBe(0);
    expect(cellIndex({ x: 0, y: 1 })).toBe(8);
    expect(cellIndex({ x: 7, y: 9 })).toBe(79);
    for (let index = 0; index < 80; index += 1) {
      expect(cellIndex(indexToPosition(index))).toBe(index);
    }
  });

  it('边界判定覆盖 8×10 棋盘', () => {
    expect(isInsideBoard({ x: 0, y: 0 })).toBe(true);
    expect(isInsideBoard({ x: 7, y: 9 })).toBe(true);
    expect(isInsideBoard({ x: -1, y: 0 })).toBe(false);
    expect(isInsideBoard({ x: 8, y: 0 })).toBe(false);
    expect(isInsideBoard({ x: 0, y: 10 })).toBe(false);
    expect(isInsideBoard({ x: 1.5, y: 2 })).toBe(false);
  });

  it('列出连线之间严格位于内部的格子', () => {
    expect(intermediatePositions({ x: 0, y: 0 }, { x: 3, y: 0 })).toEqual([
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ]);
    expect(intermediatePositions({ x: 1, y: 1 }, { x: 3, y: 3 })).toEqual([{ x: 2, y: 2 }]);
    expect(intermediatePositions({ x: 1, y: 1 }, { x: 2, y: 2 })).toEqual([]);
  });

  it('阵营视角旋转：蓝方朝 +y，黄方测试阵营作 180° 旋转', () => {
    const blue = getFaction('blue');
    const yellow = getFaction('yellow');
    expect(rotateOffset({ dx: 0, dy: 1 }, blue.rotation)).toEqual({ dx: 0, dy: 1 });
    expect(rotateOffset({ dx: 0, dy: 1 }, yellow.rotation)).toEqual({ dx: 0, dy: -1 });
    expect(rotateOffset({ dx: -1, dy: 1 }, yellow.rotation)).toEqual({ dx: 1, dy: -1 });
    for (const rotation of [blue.rotation, yellow.rotation]) {
      const offset = { dx: -1, dy: 1 };
      expect(unrotateOffset(rotateOffset(offset, rotation), rotation)).toEqual(offset);
    }
  });
});

describe('初始布局', () => {
  it('蓝方 16 枚棋子位于规则规定的第 0、1 行', () => {
    const state = createInitialState(
      createSetup({ startingPlayer: 'blue' }),
      () => 0,
    );
    const bluePieces = Object.values(state.pieces).filter((piece) => piece.owner === 'blue');
    expect(bluePieces).toHaveLength(16);

    const at = (notation: string): string[] =>
      state.board[cellIndex(parsePosition(notation))].map((id) => {
        const defId = state.pieces[id].definitionId;
        return defId.split(':')[1];
      });

    const expectedRow0 = [
      'uk',
      'france',
      'portugal',
      'usa',
      'spain',
      'italy',
      'ireland',
      'germany',
    ];
    expectedRow0.forEach((country, x) => {
      expect(at(`0${'abcdefgh'[x]}`)).toEqual([country]);
    });
    for (const file of ['a', 'b', 'c', 'd']) {
      expect(at(`1${file}`)).toEqual(['austria']);
    }
    for (const file of ['e', 'f', 'g', 'h']) {
      expect(at(`1${file}`)).toEqual(['hungary']);
    }
  });

  it('先手未指定时随机决定；指定时使用指定先手', () => {
    const blueFirst = createInitialState(createSetup(), () => 0.1);
    const yellowFirst = createInitialState(createSetup(), () => 0.9);
    expect(blueFirst.currentPlayer).toBe('blue');
    expect(yellowFirst.currentPlayer).toBe('yellow');
    const fixed = createInitialState(createSetup({ startingPlayer: 'yellow' }), () => 0);
    expect(fixed.currentPlayer).toBe('yellow');
  });

  it('默认不允许相同阵营；测试模式允许同阵营对弈', () => {
    const same = createSetup({ blueFaction: 'blue', yellowFaction: 'blue' });
    expect(() => createInitialState(same, () => 0)).toThrow(/相同阵营/);
    const allowed = createSetup({
      blueFaction: 'blue',
      yellowFaction: 'blue',
      allowSameFaction: true,
    });
    const state = createInitialState(allowed, () => 0);
    expect(state.setup.players.blue.faction).toBe('blue');
    expect(state.setup.players.yellow.faction).toBe('blue');
    expect(Object.values(state.pieces).filter((piece) => piece.owner === 'yellow')).toHaveLength(16);
    // 同阵营测试模式下，黄方席位仍位于上侧：使用同一套定义的镜像布局，不会与蓝方棋子挤在同两行。
    expect(state.board.every((cell) => cell.length <= 1)).toBe(true);
    const yellowAt9a = state.board[cellIndex(parsePosition('9a'))].map((id) => state.pieces[id]);
    expect(yellowAt9a).toHaveLength(1);
    expect(yellowAt9a[0]).toMatchObject({ owner: 'yellow', definitionId: 'blue:uk' });
    const blueAt0a = state.board[cellIndex(parsePosition('0a'))].map((id) => state.pieces[id]);
    expect(blueAt0a[0]).toMatchObject({ owner: 'blue', definitionId: 'blue:uk' });
    // 上侧棋子的朝向按座位旋转：黄方席位的奥地利向前（行号减少）走。
    const yellowAustria = Object.values(state.pieces).find(
      (piece) => piece.owner === 'yellow' && piece.definitionId === 'blue:austria',
    );
    expect(yellowAustria?.position.y).toBe(8);
  });

  it('未开放阵营不能用于开局', () => {
    expect(() =>
      createInitialState(createSetup({ blueFaction: 'red', yellowFaction: 'yellow' }), () => 0),
    ).toThrow(/尚未开放/);
  });
});
