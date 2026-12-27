import type {
  AiDifficulty,
  Coord,
  Direction,
  GameAction,
  LineType,
  PlayerController,
  SkillId,
} from '../engine/state';
import type { SharedReplay } from '../share/replayLink';
import type { StaffActionType } from '../engine/staff';

export type Screen =
  | 'setup'
  | 'handoff'
  | 'pick'
  | 'ai'
  | 'turn'
  | 'final'
  | 'reveal'
  | 'result';
export type GameMode = 'classic' | 'schrodinger' | 'staff';

export type SetupEntry = {
  name: string;
  skillId: SkillId;
  controller: PlayerController;
  /** 薛定谔模式：每位玩家的 3 个不同技能。 */
  schroSkillIds: [SkillId, SkillId, SkillId];
};

export type AiStep = {
  playerId: string;
  purpose: HandoffPurpose;
};

export type Selection =
  | { type: 'le'; footStrengthTwo: boolean }
  | { type: 'walkTwo' }
  | { type: 'shout' }
  | { type: 'searchArea' }
  | { type: 'inspectLine' }
  | { type: 'normalAttack' }
  | { type: 'flashlight' }
  | { type: 'heavyStrike' }
  | { type: 'goldenBlade' }
  | { type: 'bow' }
  | { type: 'curse' }
  | { type: 'sprint' }
  | { type: 'stun' }
  | { type: 'spikes' }
  | { type: 'crush' }
  | { type: 'invincible' }
  | { type: 'domain' };

export type SelectionType = Selection['type'];

export type HandoffPurpose = 'pick' | 'turn' | 'forcedLe';

export type HandoffState = {
  playerId: string;
  purpose: HandoffPurpose;
};

/**
 * 一次成功行动后的短暂战斗动态效果（只渲染一次，下一次 render 前自动清除）。
 * 只包含公开可见的行动信息与行动者的公开位置，不包含对手隐藏位置。
 */
export type BattleFxTag = 'footStrength' | 'returnSpear' | 'stealth';

/** 战斗/回放动态效果类型：真实行动类型、制杖/拆杖，或选位步骤专用的 pick / duelPick。 */
export type BattleFxActionType = GameAction['type'] | 'pick' | 'duelPick' | 'craftStaff' | 'dismantleStaff';

/** 额外公开光束（薛定谔模式查行列的公开目标行/列与行动者行/列；不依赖行动者真实坐标）。 */
export type BattleFxBeam = {
  lineType: LineType;
  lineIndex: number;
  tone?: 'target' | 'actor';
};

export type BattleFx = {
  actionType: BattleFxActionType;
  actorId: string;
  actorName: string;
  skillId: SkillId | null;
  inDuel: boolean;
  boardSize: number;
  from: Coord | null;
  to: Coord | null;
  target: Coord | null;
  cells: Coord[];
  lineType?: LineType;
  lineIndex?: number;
  direction?: Direction;
  killedIds: string[];
  /** 被动/触发技能带来的额外视觉标签（属私密信息；对手公开版会被清空）。 */
  tags?: BattleFxTag[];
  /** 额外公开光束（查行列等），逐条播放与手电一致的贯穿光束动画。 */
  beams?: BattleFxBeam[];
  /** 公开信息标注位置：行动者位置不公开时，把扫描环与浮标放在公开结果区域（如分区中心）。 */
  infoAt?: Coord | null;
  /** 公开信息浮标文案；缺省按 actionType 取「搜区！/ 查行列！/ 手电！」等。 */
  infoLabel?: string;
};

export type UiState = {
  screen: Screen;
  setup: {
    mode: GameMode;
    count: number;
    /** 主棋盘尺寸 N×N（4~10，默认 6）；主界面输入框可定制。 */
    boardSize: number;
    /** 所有 AI 座位共用的难度（简单 / 普通 / 困难）。 */
    difficulty: AiDifficulty;
    /** 调试模式：公开裁判面板；人类玩家可连续行动，直到手动「确认结束回合」。 */
    debug: boolean;
    /** 固定保存 6 个席位，切换人数时不丢失已填写的名字与技能。 */
    entries: SetupEntry[];
  };
  handoff: HandoffState | null;
  /** AI 正在思考/选位的自动流程（全屏遮罩，不显示任何私密信息）。 */
  ai: AiStep | null;
  /** 单人模式的短暂提示（例如「AI 已全部行动完毕」）；只显示在选位/回合页顶部，不遮挡棋盘。 */
  notice: string | null;
  pickCoord: Coord | null;
  selection: Selection | null;
  /** 移动、普通攻击、金刀、弓箭、诅咒、疾跑的棋盘目标格。 */
  boardTarget: Coord | null;
  /** 搜区、查行列的目标玩家 id。 */
  supportTargetId: string | null;
  /** 查行列 / 手电询问的是行还是列。 */
  lineType: LineType;
  /** 手电选择的行/列序号（0 起，最多到当前棋盘尺寸 - 1）。 */
  lineIndex: number | null;
  /** 大压选择的攻击方向。 */
  crushDirection: Direction | null;
  /** 待结算补刀的追加攻击目标格。 */
  finisherTarget: Coord | null;
  /** 刚刚成功行动的战斗动态效果；仅用于下一次渲染，随后清空。 */
  battleFx: BattleFx | null;
  error: string | null;
  refereeOpen: boolean;
  /** 设置页「雾里棋」大标题右上方的规则介绍（雾中手札）是否打开。 */
  rulesOpen: boolean;
  /** 规则手札中当前打开的技能详情页（null 表示技能列表/规则主页）。 */
  rulesSkillId: SkillId | null;
  /** 主界面顶栏版本更新日志弹窗是否打开。 */
  changelogOpen: boolean;
  /** 对局结束后打开的完整对局回放弹窗。 */
  replayOpen: boolean;
  /** 回放当前步骤下标（0 起）。 */
  replayStep: number;
  /** 操作时间线中单独打开详情的步骤下标（null 表示未打开）。 */
  replayDetailStep: number | null;
  /** 回放是否正在自动播放。 */
  replayPlaying: boolean;
  /** 通过分享链接打开的回放（无本地对局时使用只读回放）。 */
  sharedReplay: SharedReplay | null;
  /** 回放分享弹窗中的链接（null 表示未打开分享弹窗）。 */
  shareLink: string | null;
  /** 分享链接是否刚复制成功。 */
  shareCopied: boolean;
  /** 薛定谔模式「大压」多选中的攻击格。 */
  schroCrushCells: Coord[];
  /** 制杖模式当前选择的行动类型。 */
  staffSelection: StaffActionType | null;
  /** 制杖模式当前选择的棋盘目标格。 */
  staffTarget: Coord | null;
};
