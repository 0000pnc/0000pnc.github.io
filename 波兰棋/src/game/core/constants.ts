import type { RelativeOffset } from './types';

export const BOARD_WIDTH = 8;
export const BOARD_HEIGHT = 10;
export const CELL_COUNT = BOARD_WIDTH * BOARD_HEIGHT;

export const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

/** 结算安全阀：只用于发现引擎缺陷，不代替游戏规则。 */
export const MAX_SETTLEMENT_STEPS = 512;

/** 常用方向（以蓝方视角为基准：前 = +y）。 */
export const RING_STEPS: RelativeOffset[] = [
  { dx: -1, dy: -1 },
  { dx: 0, dy: -1 },
  { dx: 1, dy: -1 },
  { dx: -1, dy: 0 },
  { dx: 1, dy: 0 },
  { dx: -1, dy: 1 },
  { dx: 0, dy: 1 },
  { dx: 1, dy: 1 },
];

export const ORTHOGONAL_DIRS: RelativeOffset[] = [
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
];

export const DIAGONAL_DIRS: RelativeOffset[] = [
  { dx: 1, dy: 1 },
  { dx: -1, dy: 1 },
  { dx: 1, dy: -1 },
  { dx: -1, dy: -1 },
];

export const ALL_DIRS: RelativeOffset[] = [...ORTHOGONAL_DIRS, ...DIAGONAL_DIRS];

export const DIAGONAL_STEPS_1: RelativeOffset[] = [
  { dx: -1, dy: -1 },
  { dx: -1, dy: 1 },
  { dx: 1, dy: -1 },
  { dx: 1, dy: 1 },
];

export const DIAGONAL_STEPS_2: RelativeOffset[] = [
  { dx: -2, dy: -2 },
  { dx: -2, dy: 2 },
  { dx: 2, dy: -2 },
  { dx: 2, dy: 2 },
];

export const ORTHOGONAL_STEPS_2: RelativeOffset[] = [
  { dx: 0, dy: -2 },
  { dx: 0, dy: 2 },
  { dx: -2, dy: 0 },
  { dx: 2, dy: 0 },
];
