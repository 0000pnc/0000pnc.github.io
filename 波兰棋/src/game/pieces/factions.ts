import type { FactionDefinition, FactionId, InitialPlacement } from '../core/types';

/** 蓝方初始布局：下排第 0 行，上排第 1 行。 */
export const BLUE_INITIAL_PLACEMENTS: InitialPlacement[] = [
  { country: 'uk', position: { x: 0, y: 0 } },
  { country: 'france', position: { x: 1, y: 0 } },
  { country: 'portugal', position: { x: 2, y: 0 } },
  { country: 'usa', position: { x: 3, y: 0 } },
  { country: 'spain', position: { x: 4, y: 0 } },
  { country: 'italy', position: { x: 5, y: 0 } },
  { country: 'ireland', position: { x: 6, y: 0 } },
  { country: 'germany', position: { x: 7, y: 0 } },
  { country: 'austria', position: { x: 0, y: 1 } },
  { country: 'austria', position: { x: 1, y: 1 } },
  { country: 'austria', position: { x: 2, y: 1 } },
  { country: 'austria', position: { x: 3, y: 1 } },
  { country: 'hungary', position: { x: 4, y: 1 } },
  { country: 'hungary', position: { x: 5, y: 1 } },
  { country: 'hungary', position: { x: 6, y: 1 } },
  { country: 'hungary', position: { x: 7, y: 1 } },
];

/**
 * 黄方测试布局：把蓝方布局上下镜像到第 8、9 行，列不变。
 * 这是测试阵营的占位布局，不是已确认的正式黄方初始布局。
 */
export const YELLOW_TEST_INITIAL_PLACEMENTS: InitialPlacement[] = BLUE_INITIAL_PLACEMENTS.map(
  (placement) => ({
    country: placement.country,
    position: { x: placement.position.x, y: 9 - placement.position.y },
  }),
);

const PENDING_NOTE = '棋子规则与初始布局尚待录入。';

export const FACTIONS: Record<FactionId, FactionDefinition> = {
  red: {
    id: 'red',
    name: '红色阵营',
    englishName: 'Red',
    color: '#e06060',
    rotation: { x: 1, y: 1 },
    playable: false,
    ruleStatus: 'pending',
    note: PENDING_NOTE,
    initialPlacements: [],
  },
  orange: {
    id: 'orange',
    name: '橙色阵营',
    englishName: 'Orange',
    color: '#ee8b40',
    rotation: { x: 1, y: 1 },
    playable: false,
    ruleStatus: 'pending',
    note: PENDING_NOTE,
    initialPlacements: [],
  },
  yellow: {
    id: 'yellow',
    name: '黄色阵营',
    englishName: 'Yellow',
    color: '#e9b53f',
    rotation: { x: -1, y: -1 },
    playable: true,
    ruleStatus: 'test',
    note: '正式黄方规则尚未录入。当前为“测试镜像阵营”：使用与蓝方相同的 12 种棋子蓝图，位于棋盘上侧，向前为行号减少的方向，用于验证双向对弈与全部机制。',
    initialPlacements: YELLOW_TEST_INITIAL_PLACEMENTS,
  },
  green: {
    id: 'green',
    name: '绿色阵营',
    englishName: 'Green',
    color: '#57b874',
    rotation: { x: 1, y: 1 },
    playable: false,
    ruleStatus: 'pending',
    note: PENDING_NOTE,
    initialPlacements: [],
  },
  cyan: {
    id: 'cyan',
    name: '青色阵营',
    englishName: 'Cyan',
    color: '#43c5cb',
    rotation: { x: 1, y: 1 },
    playable: false,
    ruleStatus: 'pending',
    note: PENDING_NOTE,
    initialPlacements: [],
  },
  blue: {
    id: 'blue',
    name: '蓝色阵营',
    englishName: 'Blue',
    color: '#4d7df2',
    rotation: { x: 1, y: 1 },
    playable: true,
    ruleStatus: 'complete',
    note: '当前完整实装的阵营：12 种棋子（含合成棋大英帝国、变身棋德意志第三帝国），位于棋盘下侧，向前为行号增加的方向。',
    initialPlacements: BLUE_INITIAL_PLACEMENTS,
  },
  purple: {
    id: 'purple',
    name: '紫色阵营',
    englishName: 'Purple',
    color: '#9b72f2',
    rotation: { x: 1, y: 1 },
    playable: false,
    ruleStatus: 'pending',
    note: PENDING_NOTE,
    initialPlacements: [],
  },
  black: {
    id: 'black',
    name: '黑色阵营',
    englishName: 'Black',
    color: '#454c5c',
    rotation: { x: 1, y: 1 },
    playable: false,
    ruleStatus: 'pending',
    note: PENDING_NOTE,
    initialPlacements: [],
  },
  white: {
    id: 'white',
    name: '白色阵营',
    englishName: 'White',
    color: '#eee9dc',
    rotation: { x: 1, y: 1 },
    playable: false,
    ruleStatus: 'pending',
    note: PENDING_NOTE,
    initialPlacements: [],
  },
};

/** 九阵营展示顺序（红、橙、黄、绿、青、蓝、紫、黑、白）。 */
export const FACTION_ORDER: FactionId[] = [
  'red',
  'orange',
  'yellow',
  'green',
  'cyan',
  'blue',
  'purple',
  'black',
  'white',
];

export function getFaction(factionId: FactionId): FactionDefinition {
  return FACTIONS[factionId];
}
