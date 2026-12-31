import {
  ALL_DIRS,
  DIAGONAL_STEPS_1,
  DIAGONAL_STEPS_2,
  ORTHOGONAL_DIRS,
  ORTHOGONAL_STEPS_2,
  RING_STEPS,
} from '../core/constants';
import type {
  ActiveSkillDefinition,
  FactionId,
  MoveRule,
  PassiveDefinition,
  PieceDefinition,
} from '../core/types';

/** 被动技能 ID：规则引擎与记录系统通过这些稳定 ID 识别机制。 */
export const PASSIVE_FRANCE_THREAT = 'france:threatened_movement';
export const PASSIVE_ITALY_LINES = 'italy:friendly_line_expansion';
export const PASSIVE_GERMANY_IGNORE_AUSTRIA = 'germany:ignore_austria';
export const PASSIVE_THIRD_REICH_LINE_KILL = 'third_reich:same_line_direct_death';

export const SKILL_TELEPORT_UK = 'teleport_uk';
export const SKILL_TELEPORT_BRITISH_EMPIRE = 'teleport_british_empire';

/** 与阵营朝向无关的走法集合；生成走法时会按阵营旋转。 */
const RING_PUSH: MoveRule = {
  id: 'ring_push',
  label: '周围一圈',
  method: 'push',
  steps: RING_STEPS,
};

const FRANCE_DIAGONAL_2: MoveRule = {
  id: 'france_diagonal_2',
  label: '斜向 2 格',
  method: 'push',
  steps: DIAGONAL_STEPS_2,
  condition: 'france_not_threatened',
};

const FRANCE_THREATENED_MOVES: MoveRule[] = [
  {
    id: 'france_threatened_back_diagonal',
    label: '向后斜向任意格',
    method: 'push',
    rays: [
      { dir: { dx: -1, dy: -1 }, min: 1, max: Number.POSITIVE_INFINITY },
      { dir: { dx: 1, dy: -1 }, min: 1, max: Number.POSITIVE_INFINITY },
    ],
    condition: 'france_threatened',
  },
  {
    id: 'france_threatened_back',
    label: '向后任意格',
    method: 'push',
    rays: [{ dir: { dx: 0, dy: -1 }, min: 1, max: Number.POSITIVE_INFINITY }],
    condition: 'france_threatened',
  },
  {
    id: 'france_threatened_left',
    label: '向左任意格',
    method: 'push',
    rays: [{ dir: { dx: -1, dy: 0 }, min: 1, max: Number.POSITIVE_INFINITY }],
    condition: 'france_threatened',
  },
  {
    id: 'france_threatened_right',
    label: '向右任意格',
    method: 'push',
    rays: [{ dir: { dx: 1, dy: 0 }, min: 1, max: Number.POSITIVE_INFINITY }],
    condition: 'france_threatened',
  },
];

const FRANCE_SKILLS: ActiveSkillDefinition[] = [
  {
    id: SKILL_TELEPORT_UK,
    name: '英国传送',
    description:
      '把己方英国传送到法国周围一圈；不能吃子，落在爱尔兰格会立即合成为大英帝国。',
    kind: 'teleport_ally',
    targetCountry: 'uk',
    targetMode: 'ring_around_actor',
    capture: false,
  },
  {
    id: SKILL_TELEPORT_BRITISH_EMPIRE,
    name: '大英帝国传送',
    description:
      '把己方大英帝国传送到法国周围一圈；落点上的敌方棋子全部被吃掉（技能吃）。',
    kind: 'teleport_ally',
    targetCountry: 'british_empire',
    targetMode: 'ring_around_actor',
    capture: true,
  },
];

const PASSIVES: Record<string, PassiveDefinition> = {
  franceThreat: {
    id: PASSIVE_FRANCE_THREAT,
    name: '受威胁时改变走法',
    description:
      '法国不移动就会被吃掉时，改用向后、向后斜线或左右横走的走法；第三帝国的被动直接死亡不算。',
  },
  italyLines: {
    id: PASSIVE_ITALY_LINES,
    name: '同线扩展',
    description:
      '同行有己方棋子时可沿水平方向走任意格；同列有己方棋子时可沿竖直方向走任意格。扩展走法可以吃子。',
  },
  germanyIgnoreAustria: {
    id: PASSIVE_GERMANY_IGNORE_AUSTRIA,
    name: '忽略奥地利',
    description:
      '己方奥地利不会挡住德国或德意志第三帝国；两者都可以穿过奥地利，也可以和它同格重叠，但不能互相吃。',
  },
  thirdReichLineKill: {
    id: PASSIVE_THIRD_REICH_LINE_KILL,
    name: '同线直接消灭',
    description:
      '对方棋子完成操作后，若停在同行或同列且中间没有其他对方棋子，则直接死亡；不算吃子。',
  },
};

export interface BlueStyleRosterOptions {
  testOnly?: boolean;
}

/**
 * 蓝方棋子定义工厂。
 * 黄方在正式规则录入前，用同一套蓝图生成“黄方测试阵营”的独立定义；
 * 这些定义拥有各自的 ID 与阵营归属，并不是蓝方定义本身。
 */
export function createBlueStyleDefinitions(
  faction: FactionId,
  options: BlueStyleRosterOptions = {},
): PieceDefinition[] {
  const testOnly = options.testOnly ?? false;
  const make = (
    country: PieceDefinition['country'],
    data: Omit<PieceDefinition, 'id' | 'faction' | 'country' | 'testOnly'>,
  ): PieceDefinition => ({
    ...data,
    id: `${faction}:${country}`,
    faction,
    country,
    testOnly,
  });

  return [
    make('usa', {
      name: '美国',
      shortName: '美',
      latin: 'USA',
      role: 'king',
      isKing: true,
      moves: [{ ...RING_PUSH, id: 'usa_ring_push', label: '周围一圈' }],
      activeSkills: [],
      passives: [],
      summary: '王棋。可以走到身边一圈的任意空格，或吃掉相邻的敌方棋子。',
      details: [
        '走法：向周围 8 个相邻格走 1 格，可以吃子。',
        '王棋：这枚棋子死亡时，己方立即输掉对局。',
      ],
    }),
    make('uk', {
      name: '英国',
      shortName: '英',
      latin: 'UK',
      role: 'standard',
      isKing: false,
      moves: [
        {
          id: 'uk_diagonal_push_1',
          label: '斜角 1 格',
          method: 'push',
          steps: DIAGONAL_STEPS_1,
        },
      ],
      activeSkills: [],
      passives: [],
      summary: '向四个斜角方向走 1 格；与己方爱尔兰站到同一格时自动合成为大英帝国。',
      details: [
        '走法：向四个斜角方向走 1 格，可以吃子。',
        '合成：与己方爱尔兰站到同一格时，自动合成为大英帝国（不额外消耗回合）。',
      ],
    }),
    make('france', {
      name: '法国',
      shortName: '法',
      latin: 'FR',
      role: 'standard',
      isKing: false,
      moves: [FRANCE_DIAGONAL_2, ...FRANCE_THREATENED_MOVES],
      activeSkills: FRANCE_SKILLS,
      passives: [PASSIVES.franceThreat],
      summary: '平时沿斜线走 2 格；被敌人盯上时改为后退或横走，还能传送英国与大英帝国。',
      details: [
        '普通走法：沿斜线走 2 格，中间格不能被棋子阻挡，可以吃子。',
        '受威胁时：如果法国不移动就会被吃掉，改走“向后斜线、正后方、正左方、正右方”任意格，可以吃子。',
        '主动技能：英国传送（不能吃子，送到爱尔兰格会合成大英帝国）；大英帝国传送（落点敌方全部被技能吃掉）。',
        '注意：第三帝国被动的直接死亡不算“会被吃掉”，不会触发受威胁走法。',
      ],
    }),
    make('portugal', {
      name: '葡萄牙',
      shortName: '葡',
      latin: 'PT',
      role: 'standard',
      isKing: false,
      moves: [
        { ...RING_PUSH, id: 'portugal_ring_push' },
        {
          id: 'portugal_orthogonal_jump_2',
          label: '上下左右第 2 格',
          method: 'jump',
          steps: ORTHOGONAL_STEPS_2,
        },
      ],
      activeSkills: [],
      passives: [],
      summary: '可以走到周围一圈，也可以跳过 1 格，走到上下左右第 2 格。',
      details: [
        '走法：向周围一圈走 1 格，可以吃子。',
        '跳跃：向上下左右跳 2 格，可以越过中间棋子并吃子。',
      ],
    }),
    make('spain', {
      name: '西班牙',
      shortName: '西',
      latin: 'ES',
      role: 'standard',
      isKing: false,
      moves: [
        { ...RING_PUSH, id: 'spain_ring_push' },
        {
          id: 'spain_diagonal_jump_2',
          label: '斜角第 2 格',
          method: 'jump',
          steps: DIAGONAL_STEPS_2,
        },
      ],
      activeSkills: [],
      passives: [],
      summary: '可以走到周围一圈，也可以跳过 1 格，走到斜角第 2 格。',
      details: [
        '走法：向周围一圈走 1 格，可以吃子。',
        '跳跃：向四个斜角方向跳 2 格，可以越过中间棋子并吃子。',
      ],
    }),
    make('italy', {
      name: '意大利',
      shortName: '意',
      latin: 'IT',
      role: 'standard',
      isKing: false,
      moves: [
        {
          id: 'italy_orthogonal_push_2',
          label: '上下左右 2 格',
          method: 'push',
          rays: ORTHOGONAL_DIRS.map((dir) => ({ dir, min: 2, max: 2 })),
        },
        {
          id: 'italy_extended_horizontal',
          label: '水平任意格（同线扩展）',
          method: 'push',
          rays: [
            { dir: { dx: -1, dy: 0 }, min: 1, max: Number.POSITIVE_INFINITY },
            { dir: { dx: 1, dy: 0 }, min: 1, max: Number.POSITIVE_INFINITY },
          ],
          condition: 'italy_row_friendly',
        },
        {
          id: 'italy_extended_vertical',
          label: '竖直任意格（同线扩展）',
          method: 'push',
          rays: [
            { dir: { dx: 0, dy: -1 }, min: 1, max: Number.POSITIVE_INFINITY },
            { dir: { dx: 0, dy: 1 }, min: 1, max: Number.POSITIVE_INFINITY },
          ],
          condition: 'italy_col_friendly',
        },
      ],
      activeSkills: [],
      passives: [PASSIVES.italyLines],
      summary: '通常向上下左右走 2 格；同行或同列有己方棋子时，对应方向可以走任意格。',
      details: [
        '基础走法：向上下左右走 2 格，中间格不能有棋子，可以吃子。',
        '同行有己方棋子时：可以沿水平方向走任意格；同列有己方棋子时：可以沿竖直方向走任意格。',
        '扩展走法同样不能穿过棋子，可以吃子；同一格有多种走法时会让你选择。',
      ],
    }),
    make('ireland', {
      name: '爱尔兰',
      shortName: '爱',
      latin: 'IE',
      role: 'standard',
      isKing: false,
      moves: [
        {
          id: 'ireland_orthogonal_push_1',
          label: '上下左右 1 格',
          method: 'push',
          steps: ORTHOGONAL_DIRS,
        },
      ],
      activeSkills: [],
      passives: [],
      summary: '向上下左右走 1 格；与己方英国站到同一格时自动合成为大英帝国。',
      details: [
        '走法：向上下左右走 1 格，可以吃子，不能斜走。',
        '合成：与己方英国站到同一格时，自动合成为大英帝国（不额外消耗回合）。',
      ],
    }),
    make('germany', {
      name: '德国',
      shortName: '德',
      latin: 'DE',
      role: 'standard',
      isKing: false,
      moves: [
        {
          id: 'germany_orthogonal_push_any',
          label: '上下左右任意格',
          method: 'push',
          rays: ORTHOGONAL_DIRS.map((dir) => ({
            dir,
            min: 1,
            max: Number.POSITIVE_INFINITY,
          })),
        },
      ],
      activeSkills: [],
      passives: [PASSIVES.germanyIgnoreAustria],
      summary: '沿上下左右走任意格；己方奥地利不会挡住它。与所有存活奥地利重叠过再离开时，变身为德意志第三帝国。',
      details: [
        '走法：沿上下左右走任意格，路径不能有棋子阻挡，可以吃子。',
        '己方奥地利不挡路：德国可以穿过它，也可以和它同格重叠（两者不能互相吃）。',
        '变身：与所有存活的己方奥地利都重叠过后，从奥地利所在格走到没有奥地利的格子，即变身为德意志第三帝国。',
      ],
    }),
    make('austria', {
      name: '奥地利',
      shortName: '奥',
      latin: 'AT',
      role: 'standard',
      isKing: false,
      moves: [
        {
          id: 'austria_forward_push_1',
          label: '向前 1 格',
          method: 'push',
          steps: [{ dx: 0, dy: 1 }],
        },
      ],
      activeSkills: [],
      passives: [],
      summary: '只向正前方走 1 格；可以和己方德国站到同一格，两者不会互相吃掉。',
      details: [
        '走法：只向正前方走 1 格，可以吃子，不能横走、后退或斜走。',
        '与德国同格：可以和己方德国重叠，两者不能互相吃；重叠会记录进德国的变身条件。',
      ],
    }),
    make('hungary', {
      name: '匈牙利',
      shortName: '匈',
      latin: 'HU',
      role: 'standard',
      isKing: false,
      moves: [
        {
          id: 'hungary_forward_push_1',
          label: '向前 1 格（不能吃子）',
          method: 'push',
          steps: [{ dx: 0, dy: 1 }],
          allowCapture: false,
        },
        {
          id: 'hungary_forward_diagonal_capture_1',
          label: '向前斜角 1 格（仅吃子）',
          method: 'push',
          steps: [
            { dx: -1, dy: 1 },
            { dx: 1, dy: 1 },
          ],
          captureOnly: true,
        },
      ],
      activeSkills: [],
      passives: [],
      summary: '向前 1 格只能走空格；向前斜角 1 格只能吃子。',
      details: [
        '向前 1 格：只能走到空格，不能吃子。',
        '向前斜角 1 格：只能吃子，不能走到空格。',
        '方向按己方视角：蓝方朝上，黄方朝下。',
      ],
    }),
    make('british_empire', {
      name: '大英帝国',
      shortName: '帝',
      latin: 'BE',
      role: 'fused',
      isKing: false,
      moves: [
        {
          id: 'british_empire_queen_push',
          label: '八方向任意格',
          method: 'push',
          rays: ALL_DIRS.map((dir) => ({ dir, min: 1, max: Number.POSITIVE_INFINITY })),
        },
      ],
      activeSkills: [],
      passives: [],
      summary: '由英国和爱尔兰合成。可以沿八个方向走任意格，但不能穿过棋子。',
      details: [
        '来源：英国与己方爱尔兰同格时自动合成，不额外消耗回合。',
        '走法：沿八个方向走任意格，不能穿过棋子，可以吃子。',
      ],
    }),
    make('third_reich', {
      name: '德意志第三帝国',
      shortName: 'III',
      latin: 'TR',
      role: 'transformed',
      isKing: false,
      moves: [
        {
          id: 'third_reich_orthogonal_push_any',
          label: '上下左右任意格',
          method: 'push',
          rays: ORTHOGONAL_DIRS.map((dir) => ({
            dir,
            min: 1,
            max: Number.POSITIVE_INFINITY,
          })),
        },
      ],
      activeSkills: [],
      passives: [PASSIVES.germanyIgnoreAustria, PASSIVES.thirdReichLineKill],
      summary: '由德国变身而成。走法同德国，己方奥地利同样不挡路；对方棋子完成操作后若停在它的同行或同列、且中间没有其他对方棋子，会直接死亡。',
      details: [
        '走法同德国：沿上下左右走任意格，路径不能有棋子阻挡，可以吃子。',
        '己方奥地利不挡路：第三帝国可以穿过奥地利，也可以和它同格重叠，两者不能互相吃。',
        '被动：对方棋子完成操作后，若与它同行或同列且中间没有其他对方棋子，则直接死亡（不算吃子）。第三帝国一方的棋子不阻挡这条线。',
      ],
    }),
  ];
}

export const BLUE_PIECE_DEFINITIONS: PieceDefinition[] = createBlueStyleDefinitions('blue');
