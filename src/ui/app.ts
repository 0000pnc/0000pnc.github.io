/** 浏览器端控制器：持有对局与界面状态，负责事件委托、隐私交接与重绘。 */

import {
  AiDifficulty,
  BOARD_SIZE,
  Coord,
  DUEL_SIZE,
  Direction,
  GameAction,
  GameState,
  LineType,
  MAX_BOARD_SIZE,
  MIN_BOARD_SIZE,
  PlayerController,
  PlayerState,
  Quadrant,
  SHOUT_NORMAL_ATTACKS_REQUIRED,
  SkillId,
  activePosition,
  allCoords,
  parseCoord,
  getCurrentPicker,
  getCurrentPlayer,
  isValidBoardSize,
} from '../engine/state';
import {
  getCrushTargets,
  getHeavyStrikeTargets,
  getSpikeTargets,
} from '../engine/attackRules';
import {
  EngineResult,
  applyAction,
  confirmEndTurn,
  createGame,
  endDebugTurn,
  isClassicTwoByTwoBoard,
  pickStartPosition,
  validateGameConfig,
  type GameConfig,
} from '../engine/turnEngine';
import { canUseFootStrengthTwo, canUseLe } from '../engine/moveRules';
import {
  getPlayerSkillUses,
  isActiveSkill,
  isSkillId,
  playerHasSkill,
  SKILLS,
  SKILL_ORDER,
} from '../engine/skillRules';
import { buildObservation } from '../ai/observation';
import {
  chooseAction,
  chooseDuelStartPosition,
  chooseStartPosition,
  emergencyActions,
} from '../ai/agent';
import { chooseSchrodingerActionType, chooseSchrodingerPromptAnswer } from '../ai/schrodingerAi';
import { chooseStaffAction, chooseStaffForcedLe, chooseStaffStartPosition } from '../ai/staffAi';
import {
  applyStaffAction,
  confirmStaffTurn,
  createStaffGame,
  endStaffDebugTurn,
  getStaffCurrentPicker,
  getStaffCurrentPlayer,
  getStaffPlayerSafe,
  isStaffAiOnly,
  pickStaffStartPosition,
  resolveStaffForcedLe,
  validateStaffConfig,
  type StaffAction,
  type StaffActionType,
  type StaffConfig,
  type StaffState,
} from '../engine/staff';
import {
  SCHRODINGER_SKILL_POOL,
  confirmSchrodingerTurn,
  createSchrodingerGame,
  endSchrodingerDebugTurn,
  getSchrodingerCurrentPlayer,
  getSchrodingerCurrentPlayerSafe,
  getSchrodingerPrompt,
  getSchrodingerPlayer,
  startSchrodingerAction,
  submitSchrodingerAnswer,
  validateSchrodingerConfig,
  type SchrodingerActionType,
  type SchrodingerAnswer,
  type SchrodingerConfig,
  type SchrodingerState,
} from '../engine/schrodinger';
import {
  buildClassicSharePayload,
  buildSchrodingerSharePayload,
  buildStaffSharePayload,
  buildShareUrl,
  decodeSharedReplay,
  encodeSharedReplay,
  extractShareTokenFromHash,
  type SharedReplay,
} from '../share/replayLink';
import type {
  BattleFx,
  BattleFxTag,
  GameMode,
  HandoffPurpose,
  Screen,
  Selection,
  SetupEntry,
  UiState,
} from './types';
import { initialOf } from './theme';
import { renderBattleFxLayer, sanitizeBattleFxForPublic } from './board';
import { buildSchroReplayBattleFx, buildStaffReplayBattleFx } from './modeFx';
import { morphHtml } from './morph';
import {
  buildSchrodingerReplayViewFromShared,
  buildSchrodingerReplayViewFromState,
  renderSchrodingerRefereeModal,
  renderSchrodingerFinalView,
  renderSchrodingerReplayModal,
  renderSchrodingerResultView,
  renderSchrodingerRevealView,
  renderSchrodingerTurnView,
  renderShareModal,
} from './schrodingerViews';
import {
  buildStaffReplayViewFromShared,
  buildStaffReplayViewFromState,
  renderStaffHandoffView,
  renderStaffPickView,
  renderStaffRefereeModal,
  renderStaffReplayModal,
  renderStaffResultView,
  renderStaffRevealView,
  renderStaffSpectateView,
  renderStaffTurnView,
} from './staffViews';
import {
  applyTutorialCell,
  applyTutorialControl,
  createTutorialState,
  getTutorialDef,
  renderTutorialView,
  tutorialAdvanceLesson,
  tutorialPreviousLesson,
  tutorialRetryLesson,
  tutorialSelectLesson,
  tutorialSwitchMode,
  type TutorialState,
} from './tutorial';
import {
  isClassicAiOnly,
  isSinglePlayerGame,
  renderAiView,
  renderChangelogModal,
  renderClassicSpectateView,
  renderHandoffView,
  renderNotice,
  renderPickView,
  renderRefereeModal,
  renderReplayModal,
  renderResultView,
  renderRevealView,
  renderRulesModal,
  renderSetupView,
  renderTopbar,
  renderTurnView,
} from './views';

const DEFAULT_COUNT = 2;
const DEFAULT_SKILLS: SkillId[] = [
  'bow',
  'goldenBlade',
  'stealth',
  'curse',
  'domain',
  'sprint',
  'flashlight',
  'heavyStrike',
];
const DEFAULT_CONTROLLERS: PlayerController[] = [
  'human',
  'ai',
  'human',
  'human',
  'human',
  'human',
  'human',
  'human',
];
const DEFAULT_SCHRO_POOL: SkillId[] = SCHRODINGER_SKILL_POOL.filter((id) => id !== 'stun');
const DEFAULT_AI_DIFFICULTY: AiDifficulty = 'normal';

/** AI 自动选位/行动的展示延迟（毫秒）：进一步放慢，便于人类看清每一步公开日志、动画与操作结果。 */
const AI_PICK_DELAY_MS = 1000;
const AI_TURN_DELAY_MS = 1700;
/** 仅剩 AI 玩家进入观战模式时，每步停留时长（毫秒），保证操作动画完整播放、方便人类观察；v3.2 起由 2800ms 下调 500ms。 */
const AI_SPECTATE_DELAY_MS = 2300;
/** 薛定谔模式 AI 自动报告/行动延迟：报坐标保持快速，行动结算展示放慢便于观察。 */
const SCHRO_AI_PROMPT_DELAY_MS = 120;
const SCHRO_AI_ACTION_DELAY_MS = 1600;
/** 制杖模式 AI 强制「了」落点选择的展示延迟（毫秒）。 */
const STAFF_FORCED_LE_DELAY_MS = 1100;
/** 困难 AI（对抗搜索/枚举）额外预留约 0.5s 的思考时间；所有模式的困难 AI 都会叠加这段延迟。 */
const HARD_AI_THINK_MS = 500;
/** 对局结束时最后一步（击杀最后对手的攻击等）动画停留时长（毫秒），随后直接进入结算页。 */
const FINAL_FX_DURATION_MS = 900;
/** 单人模式「AI 已全部行动完毕」提示条的展示时长（毫秒）。 */
const NOTICE_DURATION_MS = 3000;
const SINGLE_PLAYER_NOTICE = 'AI 已全部行动完毕';
/** 对局回放自动播放时每步停留时长（毫秒）；略长于战斗动效，保证每步动态效果能完整播放。 */
const REPLAY_INTERVAL_MS = 1250;
/** 人类行动后战斗动态效果的展示时长（毫秒）；期间锁住点击，播放完毕再进入下一画面。 */
const BATTLE_FX_DURATION_MS = 650;

let root: HTMLElement;
let game: GameState | null = null;
let lastConfig: GameConfig | null = null;
let schroGame: SchrodingerState | null = null;
let lastSchroConfig: SchrodingerConfig | null = null;
let staffGame: StaffState | null = null;
let lastStaffConfig: StaffConfig | null = null;
let ui: UiState = createInitialUiState();
/** 新手教程（主界面图案美术入口）：独立于对局状态，退出后回到设置页。 */
let tutorial: TutorialState | null = null;
let tutorialTimer: number | null = null;
let tutorialRunId = 0;
/** 演示阶段每一步高亮的停留时长（毫秒）。 */
const TUTORIAL_DEMO_STEP_MS = 900;
let aiTimer: number | null = null;
let aiRunId = 0;
let schroTimer: number | null = null;
let schroRunId = 0;
let staffTimer: number | null = null;
let staffRunId = 0;
/** 制杖模式：当前回合/选位/强制「了」页面正在展示其私密信息的玩家 id（AI 公开等待视图为 null）。 */
let staffViewerId: string | null = null;
/** 打开技能详情前规则介绍列表的滚动位置；返回时恢复并定位到对应技能卡片。 */
let rulesListScrollTop = 0;
let noticeTimer: number | null = null;
let replayTimer: number | null = null;
let battleFxTimer: number | null = null;
let battleFxLock = false;
let finalTimer: number | null = null;
let finalRunId = 0;

function defaultSchroSkills(index: number): [SkillId, SkillId, SkillId] {
  const pool = DEFAULT_SCHRO_POOL;
  const a = index % pool.length;
  return [pool[a], pool[(a + 1) % pool.length], pool[(a + 2) % pool.length]];
}

function createDefaultEntries(): SetupEntry[] {
  return DEFAULT_SKILLS.map((skillId, index) => ({
    name: `玩家${index + 1}`,
    skillId,
    controller: DEFAULT_CONTROLLERS[index] ?? 'human',
    schroSkillIds: defaultSchroSkills(index),
  }));
}

function createInitialUiState(): UiState {
  return {
    screen: 'setup',
    setup: {
      mode: 'classic',
      count: DEFAULT_COUNT,
      boardSize: BOARD_SIZE,
      difficulty: DEFAULT_AI_DIFFICULTY,
      debug: false,
      entries: createDefaultEntries(),
    },
    handoff: null,
    ai: null,
    notice: null,
    pickCoord: null,
    selection: null,
    boardTarget: null,
    supportTargetId: null,
    lineType: 'row',
    lineIndex: null,
    crushDirection: null,
    finisherTarget: null,
    battleFx: null,
    error: null,
    refereeOpen: false,
    rulesOpen: false,
    rulesSkillId: null,
    changelogOpen: false,
    replayOpen: false,
    replayStep: 0,
    replayDetailStep: null,
    replayPlaying: false,
    sharedReplay: null,
    shareLink: null,
    shareCopied: false,
    schroCrushCells: [],
    staffSelection: null,
    staffTarget: null,
  };
}

/** 清空当前回合内所有临时选择与目标（不改变屏幕与对局）。 */
function resetTurnUi(): void {
  ui.selection = null;
  ui.boardTarget = null;
  ui.supportTargetId = null;
  ui.lineType = 'row';
  ui.lineIndex = null;
  ui.crushDirection = null;
  ui.finisherTarget = null;
  ui.error = null;
  ui.schroCrushCells = [];
  ui.staffSelection = null;
  ui.staffTarget = null;
}

function clonePlayerForFx(player: PlayerState): PlayerState {
  return {
    ...player,
    position: player.position ? { ...player.position } : null,
    ...(player.duelPosition ? { duelPosition: { ...player.duelPosition } } : {}),
  };
}

function aliveIdsOf(state: GameState): Set<string> {
  return new Set(state.players.filter((player) => player.alive).map((player) => player.id));
}

/** 根据刚执行的行动与行动前快照构造一次性的棋盘动态效果数据（只含公开可见信息）。 */
function buildBattleFx(
  action: GameAction,
  actorBefore: PlayerState,
  state: GameState,
  aliveBefore: Set<string>,
): BattleFx {
  const actor = clonePlayerForFx(actorBefore);
  const from = activePosition(actor);
  const inDuel = actor.inDuel;
  const boardSize = inDuel ? DUEL_SIZE : state.boardSize;
  const killedIds = state.players
    .filter((player) => aliveBefore.has(player.id) && !player.alive)
    .map((player) => player.id);
  let to: Coord | null = null;
  let target: Coord | null = null;
  let cells: Coord[] = [];
  let lineType: LineType | undefined;
  let lineIndex: number | undefined;
  let direction: Direction | undefined;
  const tags: BattleFxTag[] = [];
  if (
    playerHasSkill(actor, 'stealth') &&
    (action.type === 'le' || action.type === 'walkTwo' || action.type === 'sprint')
  ) {
    tags.push('stealth');
  }
  if (action.type === 'walkTwo' && playerHasSkill(actor, 'returnSpear')) {
    tags.push('returnSpear');
  }
  if (action.type === 'le' && action.footStrengthTwo) {
    tags.push('footStrength');
  }

  switch (action.type) {
    case 'le':
    case 'walkTwo':
    case 'sprint':
      to = { ...action.to };
      cells = [{ ...action.to }];
      break;
    case 'shout':
      target = from ? { ...from } : null;
      cells = from ? [{ ...from }] : [];
      break;
    case 'flashlight':
      lineType = action.lineType;
      lineIndex = action.index;
      break;
    case 'heavyStrike':
      cells = getHeavyStrikeTargets(actor);
      break;
    case 'spikes':
      cells = getSpikeTargets(actor);
      break;
    case 'crush':
      direction = action.direction;
      cells = getCrushTargets(actor, action.direction);
      break;
    case 'goldenBlade':
    case 'bow':
    case 'curse':
    case 'normalAttack':
    case 'finisherAttack':
      target = { ...action.target };
      cells = [{ ...action.target }];
      break;
    case 'domain': {
      if (from) {
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            const cell = { row: from.row + dr, col: from.col + dc };
            if (
              cell.row >= 1 &&
              cell.row <= boardSize &&
              cell.col >= 0 &&
              cell.col < boardSize
            ) {
              cells.push(cell);
            }
          }
        }
      }
      break;
    }
    case 'invincible':
    case 'stun':
    case 'learnSkill':
    case 'skipLearnSkill':
    case 'searchArea':
    case 'inspectLine':
      cells = from ? [{ ...from }] : [];
      break;
    default:
      break;
  }

  return {
    actionType: action.type,
    actorId: actor.id,
    actorName: actor.name,
    skillId: actor.skillId,
    inDuel,
    boardSize,
    from: from ? { ...from } : null,
    to,
    target,
    cells,
    ...(lineType ? { lineType } : {}),
    ...(lineIndex !== undefined ? { lineIndex } : {}),
    ...(direction ? { direction } : {}),
    killedIds,
    ...(tags.length > 0 ? { tags } : {}),
  };
}

/** 薛定谔模式：把刚结算的一步（最后一步回放快照）还原为动态效果；不暴露行动者真实坐标。 */
function schroBattleFxFromLastStep(): BattleFx | null {
  if (!schroGame || schroGame.replay.length === 0) return null;
  const last = schroGame.replay.length - 1;
  return buildSchroReplayBattleFx(
    schroGame.replay[last],
    last > 0 ? schroGame.replay[last - 1].snapshot : null,
  );
}

/** 制杖模式局内：只把公开信息（制杖/拆杖/攻击目标/诅咒目标/击杀）还原为动态效果。 */
function staffBattleFxFromLastStep(): BattleFx | null {
  if (!staffGame || staffGame.replay.length === 0) return null;
  const last = staffGame.replay.length - 1;
  return buildStaffReplayBattleFx(
    staffGame.replay[last],
    last > 0 ? staffGame.replay[last - 1].snapshot : null,
    { publicAll: false },
  );
}

// ---------------------------------------------------------------------------
// 屏幕切换
// ---------------------------------------------------------------------------

function scrollPageToTop(): void {
  window.scrollTo(0, 0);
}

function clearNotice(): void {
  if (noticeTimer !== null) {
    window.clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  ui.notice = null;
}

/** 显示单人模式的短暂提示条，并安排自动消失（不遮挡棋盘，也不需要玩家点击确认）。 */
function showNotice(text: string): void {
  clearNotice();
  ui.notice = text;
  noticeTimer = window.setTimeout(() => {
    noticeTimer = null;
    if (!ui.notice) return;
    ui.notice = null;
    if (ui.screen === 'pick' || ui.screen === 'turn') render();
  }, NOTICE_DURATION_MS);
}

function clearReplayTimer(): void {
  if (replayTimer !== null) {
    window.clearTimeout(replayTimer);
    replayTimer = null;
  }
}

function stopReplay(): void {
  clearReplayTimer();
  ui.replayPlaying = false;
}

function resetReplayState(): void {
  clearReplayTimer();
  ui.replayOpen = false;
  ui.replayPlaying = false;
  ui.replayStep = 0;
  ui.replayDetailStep = null;
}

function replayStepCount(): number {
  if (ui.sharedReplay) {
    if (ui.sharedReplay.mode === 'schrodinger') {
      return ui.sharedReplay.schrodinger?.replay.length ?? 0;
    }
    if (ui.sharedReplay.mode === 'staff') {
      return ui.sharedReplay.staff?.replay.length ?? 0;
    }
    return ui.sharedReplay.replay?.length ?? 0;
  }
  if (schroGame && ui.replayOpen) return schroGame.replay.length;
  if (staffGame && ui.replayOpen) return staffGame.replay.length;
  if (game && ui.replayOpen) return game.replay.length;
  return 0;
}

/** 安排下一步自动播放；到达最后一步时自动停止。 */
function scheduleReplayTick(): void {
  clearReplayTimer();
  if (!ui.replayOpen || !ui.replayPlaying) return;
  replayTimer = window.setTimeout(() => {
    replayTimer = null;
    if (!ui.replayOpen || !ui.replayPlaying) return;
    const total = replayStepCount();
    if (ui.replayStep >= total - 1) {
      ui.replayPlaying = false;
      refreshReplayModal();
      return;
    }
    ui.replayStep += 1;
    if (ui.replayStep >= total - 1) ui.replayPlaying = false;
    refreshReplayModal();
    if (ui.replayPlaying) scheduleReplayTick();
  }, REPLAY_INTERVAL_MS);
}

/**
 * 回放步骤/播放状态变化时原地更新回放内容：
 * - 渲染改为 DOM 原地同步（morph），未变化的 `.replay-modal` 节点不会被重建；
 * - 不会重播 modalIn 淡入动画，棋盘/时间线/侧栏的滚动位置与焦点保持不变；
 * - 每一步新增的战斗动态效果层会被插入并播放一次。
 */
function refreshReplayModal(): void {
  if (!ui.replayOpen) return;
  render();
}

function setReplayStep(nextStep: number): void {
  if (!ui.replayOpen) return;
  stopReplay();
  const total = replayStepCount();
  ui.replayStep = Math.min(Math.max(0, nextStep), Math.max(0, total - 1));
  ui.replayDetailStep = null;
  refreshReplayModal();
}

function toggleReplayPlayback(): void {
  if (!ui.replayOpen) return;
  const total = replayStepCount();
  if (total === 0) return;
  if (ui.replayPlaying) {
    stopReplay();
    refreshReplayModal();
    return;
  }
  if (ui.replayStep >= total - 1) ui.replayStep = 0;
  ui.replayPlaying = true;
  refreshReplayModal();
  scheduleReplayTick();
}

function clearFinalTimer(): void {
  finalRunId += 1;
  if (finalTimer !== null) {
    window.clearTimeout(finalTimer);
    finalTimer = null;
  }
}

/** 取消尚未触发的 AI 计时器与遮罩，并使旧的异步回调失效。 */
function clearAiPending(): void {
  aiRunId += 1;
  clearFinalTimer();
  if (aiTimer !== null) {
    window.clearTimeout(aiTimer);
    aiTimer = null;
  }
  ui.ai = null;
  clearNotice();
  resetReplayState();
}

function clearSchroTimer(): void {
  schroRunId += 1;
  if (schroTimer !== null) {
    window.clearTimeout(schroTimer);
    schroTimer = null;
  }
}

function refreshSchroAfterChange(delay = 160): void {
  if (!schroGame) return;
  if (schroGame.phase === 'gameOver') {
    if (ui.screen !== 'result' && ui.screen !== 'final') showFinalFrameAndResult();
    return;
  }
  render();
  // 薛定谔模式的 AI 固定为困难：轮到 AI 决策行动（而非逐条报坐标）时额外预留 0.5s 思考时间。
  const nextActor = schroGame.pending ? null : getSchrodingerCurrentPlayerSafe(schroGame);
  scheduleSchroAuto(delay + (nextActor?.isAi ? HARD_AI_THINK_MS : 0));
}

function scheduleSchroAuto(delay = 180): void {
  if (!schroGame) return;
  if (schroTimer !== null) {
    window.clearTimeout(schroTimer);
    schroTimer = null;
  }
  const runId = ++schroRunId;
  schroTimer = window.setTimeout(() => {
    schroTimer = null;
    if (runId !== schroRunId || !schroGame) return;
    schroAutoStep();
  }, delay);
}

/** 薛定谔模式自动推进：AI 当前提示自动回答；轮到 AI 行动时自动选择行动。 */
function schroAutoStep(): void {
  if (!schroGame) return;
  const state = schroGame;
  if (state.phase === 'gameOver') {
    if (ui.screen === 'turn') refreshSchroAfterChange();
    return;
  }
  if (state.pending) {
    const prompt = getSchrodingerPrompt(state);
    if (!prompt) return;
    const player = getSchrodingerPlayer(state, prompt.playerId);
    if (!player.isAi) return; // 等待人类玩家在报告信息框回答
    const answer = chooseSchrodingerPromptAnswer(state, prompt, Math.random);
    const result = submitSchrodingerAnswer(state, answer);
    if (!result.ok) {
      console.error('薛定谔模式 AI 回答失败：', result.error);
      return;
    }
    ui.error = null;
    ui.schroCrushCells = [];
    const stillPending = !!state.pending;
    if (!stillPending) ui.battleFx = schroBattleFxFromLastStep();
    refreshSchroAfterChange(
      stillPending ? SCHRO_AI_PROMPT_DELAY_MS : SCHRO_AI_ACTION_DELAY_MS,
    );
    return;
  }
  const actor = getSchrodingerCurrentPlayer(state);
  if (state.pendingTurnEnd) return;
  if (state.pendingFinisher && !actor.isAi) return; // 等待人类选择补刀 / 放弃
  if (!actor.isAi) return;
  const action = chooseSchrodingerActionType(state, Math.random);
  if (!action) {
    console.error('薛定谔模式 AI 没有可选行动');
    return;
  }
  const result = startSchrodingerAction(state, action);
  if (!result.ok) {
    console.error('薛定谔模式 AI 行动失败：', result.error);
    return;
  }
  ui.error = null;
  if (!state.pending) ui.battleFx = schroBattleFxFromLastStep();
  refreshSchroAfterChange(
    state.pending ? SCHRO_AI_PROMPT_DELAY_MS : SCHRO_AI_ACTION_DELAY_MS,
  );
}

// ---------------------------------------------------------------------------
// 制杖模式（v3.1）：AI 自动推进、隐私路由、强制「了」交接
// ---------------------------------------------------------------------------

function clearStaffTimer(): void {
  staffRunId += 1;
  if (staffTimer !== null) {
    window.clearTimeout(staffTimer);
    staffTimer = null;
  }
}

function isSingleStaffHuman(): boolean {
  if (!staffGame) return false;
  return staffGame.players.filter((player) => !player.isAi).length === 1;
}

function scheduleStaffAuto(delay = 180): void {
  if (!staffGame) return;
  if (staffTimer !== null) {
    window.clearTimeout(staffTimer);
    staffTimer = null;
  }
  const runId = ++staffRunId;
  staffTimer = window.setTimeout(() => {
    staffTimer = null;
    if (runId !== staffRunId || !staffGame) return;
    staffAutoStep();
  }, delay);
}

/** 制杖模式自动推进：AI 选位、AI 行动与 AI 强制「了」落点选择。 */
function staffAutoStep(): void {
  if (!staffGame) return;
  const state = staffGame;
  if (state.phase === 'gameOver') {
    staffAfterChange();
    return;
  }
  if (state.pendingForcedLe.length > 0) {
    const pending = state.pendingForcedLe[0];
    const player = getStaffPlayerSafe(state, pending.playerId);
    if (!player || !player.isAi) return; // 等待人类玩家交接后选择
    const to = chooseStaffForcedLe(state, player.id);
    if (!to) {
      console.error('制杖模式 AI 强制「了」没有合法落点');
      return;
    }
    const result = resolveStaffForcedLe(state, player.id, to);
    if (!result.ok) {
      console.error('制杖模式 AI 强制「了」失败：', result.error);
      return;
    }
    resetTurnUi();
    ui.error = null;
    ui.battleFx = staffBattleFxFromLastStep();
    staffAfterChange(160);
    return;
  }
  if (state.phase === 'picking') {
    const picker = getStaffCurrentPicker(state);
    if (!picker || !picker.isAi) return;
    const coord = chooseStaffStartPosition(state, picker.id);
    const result = pickStaffStartPosition(state, picker.id, coord);
    if (!result.ok) {
      console.error('制杖模式 AI 选位失败：', result.error);
      return;
    }
    resetTurnUi();
    ui.error = null;
    staffAfterChange(160);
    return;
  }
  if (state.pendingTurnEnd) return; // 等待人类确认结束回合
  const actor = getStaffCurrentPlayer(state);
  if (!actor.isAi) return;
  const action = chooseStaffAction(state);
  if (!action) {
    console.error('制杖模式 AI 没有可选行动');
    return;
  }
  const result = applyStaffAction(state, action);
  if (!result.ok) {
    console.error('制杖模式 AI 行动失败：', result.error);
    return;
  }
  resetTurnUi();
  ui.error = null;
  ui.battleFx = staffBattleFxFromLastStep();
  staffAfterChange(160);
}

/**
 * 根据制杖模式当前状态，把页面路由到正确的玩家：
 * - AI 目标：显示不含私密信息的公开等待视图并安排自动行动；
 * - 人类目标：单人模式直接进入对应页面；多人热座先进入隐私交接；
 * - 已经在展示同一玩家的对应页面（如调试连续行动、等待确认结束回合）时原地重绘。
 */
function routeStaff(delay = 160): void {
  if (!staffGame) return;
  const state = staffGame;
  clearStaffTimer();

  const target = state.pendingForcedLe[0]
    ? getStaffPlayerSafe(state, state.pendingForcedLe[0].playerId)
    : state.phase === 'picking'
      ? getStaffCurrentPicker(state)
      : state.phase === 'normal'
        ? getStaffCurrentPlayer(state)
        : null;
  if (!target) return;
  const kind: 'pick' | 'forcedLe' | 'turn' =
    state.pendingForcedLe.length > 0 ? 'forcedLe' : state.phase === 'picking' ? 'pick' : 'turn';
  const screenFor: Screen = kind === 'pick' ? 'pick' : 'turn';

  if (target.isAi) {
    staffViewerId = null;
    ui.handoff = null;
    ui.pickCoord = null;
    ui.refereeOpen = false;
    ui.screen = 'turn';
    render();
    // 制杖模式的 AI 固定为困难：按当前阶段使用对应的展示延迟，并额外预留 0.5s 思考时间。
    const baseDelay = isStaffAiOnly(state)
      ? AI_SPECTATE_DELAY_MS
      : kind === 'pick'
        ? AI_PICK_DELAY_MS
        : kind === 'forcedLe'
          ? STAFF_FORCED_LE_DELAY_MS
          : AI_TURN_DELAY_MS;
    void delay;
    scheduleStaffAuto(baseDelay + HARD_AI_THINK_MS);
    return;
  }

  if (staffViewerId === target.id && ui.screen === screenFor && !ui.handoff) {
    render();
    return;
  }

  resetTurnUi();
  ui.refereeOpen = false;
  ui.pickCoord = null;

  if (isSingleStaffHuman()) {
    ui.handoff = null;
    staffViewerId = target.id;
    ui.screen = screenFor;
    scrollPageToTop();
    render();
    return;
  }

  staffViewerId = null;
  ui.handoff = { playerId: target.id, purpose: kind };
  ui.screen = 'handoff';
  scrollPageToTop();
  render();
}

/** 制杖模式任何状态变化后的统一导航：对局结束先播放最后一步动画再直接进入结算页，否则路由到当前应行动的玩家。 */
function staffAfterChange(delay = 140): void {
  if (!staffGame) return;
  if (staffGame.phase === 'gameOver') {
    clearStaffTimer();
    if (ui.screen !== 'result' && ui.screen !== 'final') showFinalFrameAndResult();
    return;
  }
  routeStaff(delay);
}

function startNewStaffGame(config: StaffConfig): void {
  clearAiPending();
  clearSchroTimer();
  clearStaffTimer();
  resetReplayState();
  if (battleFxTimer !== null) {
    window.clearTimeout(battleFxTimer);
    battleFxTimer = null;
  }
  battleFxLock = false;
  ui.rulesOpen = false;
  ui.rulesSkillId = null;
  ui.changelogOpen = false;
  ui.refereeOpen = false;
  ui.battleFx = null;
  ui.shareLink = null;
  ui.shareCopied = false;
  ui.sharedReplay = null;
  staffViewerId = null;
  lastStaffConfig = {
    debugMode: config.debugMode,
    confirmEndTurn: config.confirmEndTurn,
    players: config.players.map((player) => ({ ...player })),
  };
  lastConfig = null;
  lastSchroConfig = null;
  game = null;
  schroGame = null;
  staffGame = createStaffGame(config);
  ui.screen = 'turn';
  resetTurnUi();
  scrollPageToTop();
  routeStaff(220);
}

function startNewSchrodingerGame(config: SchrodingerConfig): void {
  clearAiPending();
  clearSchroTimer();
  clearStaffTimer();
  resetReplayState();
  if (battleFxTimer !== null) {
    window.clearTimeout(battleFxTimer);
    battleFxTimer = null;
  }
  battleFxLock = false;
  ui.rulesOpen = false;
  ui.rulesSkillId = null;
  ui.changelogOpen = false;
  ui.refereeOpen = false;
  ui.battleFx = null;
  ui.shareLink = null;
  ui.shareCopied = false;
  ui.sharedReplay = null;
  lastSchroConfig = {
    boardSize: config.boardSize,
    debugMode: config.debugMode,
    players: config.players.map((p) => ({ ...p, skillIds: [...p.skillIds] })),
  };
  lastConfig = null;
  lastStaffConfig = null;
  game = null;
  staffGame = null;
  staffViewerId = null;
  schroGame = createSchrodingerGame(config);
  ui.screen = 'turn';
  resetTurnUi();
  scrollPageToTop();
  refreshSchroAfterChange(220);
}

function gotoHandoff(playerId: string, purpose: HandoffPurpose): void {
  clearAiPending();
  resetTurnUi();
  ui.refereeOpen = false;
  ui.pickCoord = null;
  ui.handoff = { playerId, purpose };
  ui.screen = 'handoff';
  // 交接屏是 fixed 覆盖层；顺手把底层页面滚回顶部，下一位玩家进入回合时不会被留在页面中间。
  scrollPageToTop();
  render();
}

/**
 * 轮到人类玩家选位/行动时的导航：
 * - 单人模式（全场只有一名人类玩家，其余都是 AI）：不需要把设备交给别人，也不隐藏棋盘，
 *   直接进入选位/回合页；如果刚才是 AI 在连续行动，只在页面顶部短暂提示「AI 已全部行动完毕」。
 * - 多人热座：保持原有的全屏隐私交接屏。
 */
function gotoHumanStep(playerId: string, purpose: HandoffPurpose, fromAi: boolean): void {
  if (!game) return;
  if (!isSinglePlayerGame(game)) {
    gotoHandoff(playerId, purpose);
    return;
  }
  clearAiPending();
  resetTurnUi();
  ui.refereeOpen = false;
  ui.pickCoord = null;
  ui.handoff = null;
  ui.screen = purpose === 'pick' ? 'pick' : 'turn';
  if (fromAi) showNotice(SINGLE_PLAYER_NOTICE);
  scrollPageToTop();
  render();
}

function startNewGame(config: GameConfig): void {
  clearAiPending();
  clearSchroTimer();
  clearStaffTimer();
  if (battleFxTimer !== null) {
    window.clearTimeout(battleFxTimer);
    battleFxTimer = null;
  }
  battleFxLock = false;
  ui.rulesOpen = false;
  ui.rulesSkillId = null;
  ui.changelogOpen = false;
  ui.refereeOpen = false;
  ui.battleFx = null;
  ui.shareLink = null;
  ui.shareCopied = false;
  ui.sharedReplay = null;
  schroGame = null;
  lastSchroConfig = null;
  staffGame = null;
  lastStaffConfig = null;
  staffViewerId = null;
  lastConfig = {
    players: config.players.map((player) => ({ ...player })),
    boardSize: config.boardSize,
    debugMode: config.debugMode,
    confirmEndTurn: config.confirmEndTurn,
  };
  game = createGame(config);
  proceedAfterStateChange();
}

/**
 * 对局结束后不再显示需要确认的「雾散」页：
 * 先在棋盘上停留播放最后一步（包括击杀最后对手的攻击）动画，再自动进入结算页。
 */
function showFinalFrameAndResult(): void {
  if (ui.screen === 'result' || ui.screen === 'final') return;
  clearAiPending();
  clearSchroTimer();
  clearStaffTimer();
  resetTurnUi();
  ui.handoff = null;
  ui.refereeOpen = false;
  ui.pickCoord = null;
  staffViewerId = null;
  ui.screen = 'final';
  render();
  clearFinalTimer();
  const runId = finalRunId;
  finalTimer = window.setTimeout(() => {
    finalTimer = null;
    if (runId !== finalRunId) return;
    showResultScreen();
  }, FINAL_FX_DURATION_MS);
}

function showResultScreen(): void {
  clearAiPending();
  clearSchroTimer();
  clearStaffTimer();
  resetTurnUi();
  ui.handoff = null;
  ui.refereeOpen = false;
  ui.screen = 'result';
  scrollPageToTop();
  render();
}

/**
 * AI 自动步骤：显示不含任何私密信息的 AI 遮罩，稍后只通过 Observation 做决策并执行。
 * AI 的选位、回合、额外回合、死斗选位与死斗回合都走这一条路径。
 */
function startAiStep(playerId: string, purpose: HandoffPurpose): void {
  if (!game) return;
  clearAiPending();
  resetTurnUi();
  ui.refereeOpen = false;
  ui.pickCoord = null;
  ui.handoff = null;
  ui.ai = { playerId, purpose };
  ui.screen = 'ai';
  const spectating = isClassicAiOnly(game);
  // 观战模式逐步渲染时不要重置页面滚动位置，避免用户滚动查看棋盘时被拉回顶部。
  if (!spectating) scrollPageToTop();
  render();

  const runId = aiRunId;
  // 困难 AI 的对抗搜索/枚举额外预留约 0.5s 思考时间（所有模式一致）。
  const hardThinking =
    game.players.find((player) => player.id === playerId)?.aiDifficulty === 'hard'
      ? HARD_AI_THINK_MS
      : 0;
  aiTimer = window.setTimeout(
    () => {
      aiTimer = null;
      if (runId !== aiRunId || !game || ui.screen !== 'ai' || !ui.ai) return;
      executeAiStep();
    },
    (spectating ? AI_SPECTATE_DELAY_MS : purpose === 'pick' ? AI_PICK_DELAY_MS : AI_TURN_DELAY_MS) +
      hardThinking,
  );
}

/** 执行当前 AI 遮罩对应的一步；只把 buildObservation 的结果交给 AI 决策函数。 */
function executeAiStep(): void {
  if (!game || !ui.ai) return;
  const step = ui.ai;
  const playerId = step.playerId;
  let result: EngineResult | null = null;

  if (step.purpose === 'pick') {
    const picker = getCurrentPicker(game);
    if (!picker || picker.id !== playerId) {
      proceedAfterStateChange();
      return;
    }
    const obs = buildObservation(game, playerId);
    const preferred =
      obs.phase === 'duelPicking'
        ? chooseDuelStartPosition(obs, Math.random)
        : chooseStartPosition(obs, Math.random);
    // 回退顺序也只来自观察中的公开棋盘尺寸；选位本身不读取任何隐藏位置。
    for (const coord of [preferred, ...allCoords(obs.boardSize)]) {
      const attempt = pickStartPosition(game, playerId, coord);
      if (attempt.ok) {
        result = attempt;
        break;
      }
    }
  } else {
    const actor = getCurrentPlayer(game);
    if (actor.id !== playerId) {
      proceedAfterStateChange();
      return;
    }
    const actorSnapshot = clonePlayerForFx(actor);
    const aliveBefore = aliveIdsOf(game);
    const obs = buildObservation(game, playerId);
    let appliedAction: GameAction | null = null;
    try {
      const action = chooseAction(obs, Math.random);
      const attempt = applyAction(game, action);
      result = attempt;
      if (attempt.ok) appliedAction = action;
    } catch (error) {
      console.error('AI 决策异常：', error);
      result = null;
    }
    if (!result || !result.ok) {
      // 理论上不会发生；若发生，仅尝试同样由 Observation 推导出的紧急回退行动。
      for (const fallback of emergencyActions(obs)) {
        const attempt = applyAction(game, fallback);
        if (attempt.ok) {
          result = attempt;
          appliedAction = fallback;
          break;
        }
      }
    }
    if (result && result.ok && appliedAction) {
      // AI 的行动效果会展示在随后的人类回合棋盘上：必须过滤为仅含公开信息的效果，
      // 不能把 AI 的真实起点/落点/行进路线画在人类棋盘上。
      ui.battleFx = sanitizeBattleFxForPublic(
        buildBattleFx(appliedAction, actorSnapshot, game, aliveBefore),
      );
    }
  }

  if (!result || !result.ok) {
    console.error('AI 无法完成行动：', result && !result.ok ? result.error : '未知原因');
    return;
  }

  if (game.phase === 'gameOver') {
    showFinalFrameAndResult();
    return;
  }

  // AI 的补刀待结算：不显示人类回合界面，直接再次进入 AI 思考遮罩。
  if (game.pendingFinisher && game.phase === 'normal') {
    const next = getCurrentPlayer(game);
    if (next.isAi) {
      startAiStep(next.id, 'turn');
    } else {
      afterAction();
    }
    return;
  }

  proceedAfterStateChange(true);
}

/**
 * 任何「选位完成」或「行动结算完成」后的统一导航：
 * - 对局结束 → 结算页；
 * - 仍有玩家等待选位（主棋盘或死斗 2×2）→ 下一位选位者（AI 走自动遮罩，人类走隐私交接/单人直接进入）；
 * - 否则（主回合或死斗回合）→ 当前行动者（AI 自动行动，人类走隐私交接/单人直接进入）。
 * 眩晕的额外回合会让当前行动者仍是同一人；若该玩家是 AI 会自动继续，否则回到该玩家的选位/回合页。
 * @param fromAi 上一步是否由 AI 完成（用于单人模式在回到人类时显示「AI 已全部行动完毕」提示）。
 */
function proceedAfterStateChange(fromAi = false): void {
  if (!game) return;
  if (game.phase === 'gameOver') {
    showFinalFrameAndResult();
    return;
  }

  const picker = getCurrentPicker(game);
  if (picker) {
    if (picker.isAi) startAiStep(picker.id, 'pick');
    else gotoHumanStep(picker.id, 'pick', fromAi);
    return;
  }

  const actor = getCurrentPlayer(game);
  if (actor.isAi) startAiStep(actor.id, 'turn');
  else gotoHumanStep(actor.id, 'turn', fromAi);
}

function afterAction(stayOnSameTurn = false, expectedActorId?: string): void {
  if (!game) return;
  clearNotice();

  const activeTurn =
    game.phase === 'normal' || (game.phase === 'duel' && game.duel?.stage === 'active');
  const currentActor = activeTurn
    ? (() => {
        try {
          return getCurrentPlayer(game);
        } catch {
          return undefined;
        }
      })()
    : undefined;
  // 调试模式：人类玩家行动后仍由同一玩家继续操作，直到手动点击「确认结束回合」。
  const debugStay =
    game.debugMode &&
    expectedActorId !== undefined &&
    currentActor?.id === expectedActorId &&
    !currentActor.isAi;

  // 人类玩家的补刀待结算 / 击杀奖励待领取 / 刚秘密学习完技能后的额外行动 / 调试连续行动 /
  // 非调试模式下等待点击「确认结束回合」：同一玩家留在回合页，不提前进入下一屏。
  if (
    stayOnSameTurn ||
    debugStay ||
    game.pendingTurnEnd ||
    ((game.pendingFinisher || game.pendingKillReward) &&
      (game.phase === 'normal' || game.phase === 'duel'))
  ) {
    resetTurnUi();
    ui.screen = 'turn';
    ui.refereeOpen = false;
    render();
    return;
  }

  proceedAfterStateChange();
}

/**
 * 在“行动刚结算、尚未切换画面”的旧棋盘上直接播放一次动态效果，播放完再进入下一画面。
 * 这样人类玩家也能看到自己刚使用的技能效果（手电光束、打击、呐喊、学习新技能等），
 * 而不是页面立刻被交接屏 / AI 遮罩 / 下一回合替换。
 */
function playBattleFxThenContinue(
  fx: BattleFx,
  stayOnSameTurn = false,
  expectedActorId?: string,
): void {
  const board = root.querySelector<HTMLElement>('.board-grid');
  const reducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const overlay = renderBattleFxLayer(fx, fx.boardSize);
  ui.battleFx = null;
  if (!board || !overlay || reducedMotion) {
    if (game && game.phase === 'gameOver') {
      showResultScreen();
      return;
    }
    afterAction(stayOnSameTurn, expectedActorId);
    return;
  }
  for (const existing of board.querySelectorAll('.board-fx-layer')) existing.remove();
  board.insertAdjacentHTML('beforeend', overlay);
  battleFxLock = true;
  if (battleFxTimer !== null) window.clearTimeout(battleFxTimer);
  battleFxTimer = window.setTimeout(() => {
    battleFxTimer = null;
    battleFxLock = false;
    // 人类玩家击杀最后一个对手：先完整播放本次攻击动画，再直接进入结算页（不再经过雾散确认页）。
    if (game && game.phase === 'gameOver') {
      showResultScreen();
      return;
    }
    afterAction(stayOnSameTurn, expectedActorId);
  }, BATTLE_FX_DURATION_MS);
}

function submitAction(action: GameAction): void {
  if (!game) return;
  // 立即清除单人提示条及其定时器：避免提示条在战斗动态效果播放的延迟期间到期，
  // 触发一次使用“行动后新状态”的 render() 而提前显示下一位玩家（可能是 AI）的私密视图。
  clearNotice();
  const actorBefore = clonePlayerForFx(getCurrentPlayer(game));
  const aliveBefore = aliveIdsOf(game);
  const result = applyAction(game, action);
  if (!result.ok) {
    ui.battleFx = null;
    ui.error = result.error;
    render();
    return;
  }
  const fx = buildBattleFx(action, actorBefore, game, aliveBefore);
  ui.battleFx = fx;
  const stayOnSameTurn = action.type === 'learnSkill' || action.type === 'skipLearnSkill';
  playBattleFxThenContinue(fx, stayOnSameTurn, actorBefore.id);
}

// ---------------------------------------------------------------------------
// 从界面状态构造引擎行动
// ---------------------------------------------------------------------------

function buildActionFromUi(): GameAction | string {
  const selection = ui.selection;
  if (!selection) return '请先选择一项行动。';

  switch (selection.type) {
    case 'le':
      if (!ui.boardTarget) return '请在棋盘上选择落点。';
      return {
        type: 'le',
        to: { ...ui.boardTarget },
        footStrengthTwo: selection.footStrengthTwo,
      };
    case 'walkTwo':
      if (!ui.boardTarget) return '请在棋盘上选择落点。';
      return { type: 'walkTwo', to: { ...ui.boardTarget } };
    case 'shout':
      return { type: 'shout' };
    case 'searchArea':
      if (!ui.supportTargetId) return '请选择目标玩家。';
      return { type: 'searchArea', targetId: ui.supportTargetId };
    case 'inspectLine':
      if (!ui.supportTargetId) return '请选择目标玩家。';
      return { type: 'inspectLine', targetId: ui.supportTargetId, lineType: ui.lineType };
    case 'normalAttack':
      if (!ui.boardTarget) return '请在棋盘上选择攻击目标。';
      return { type: 'normalAttack', target: { ...ui.boardTarget } };
    case 'flashlight':
      if (ui.lineIndex === null) return '请选择要照射的行或列。';
      return { type: 'flashlight', lineType: ui.lineType, index: ui.lineIndex };
    case 'heavyStrike':
      return { type: 'heavyStrike' };
    case 'goldenBlade':
      if (!ui.boardTarget) return '请在棋盘上选择攻击目标。';
      return { type: 'goldenBlade', target: { ...ui.boardTarget } };
    case 'bow':
      if (!ui.boardTarget) return '请在棋盘上选择攻击目标。';
      return { type: 'bow', target: { ...ui.boardTarget } };
    case 'curse':
      if (!ui.boardTarget) return '请在棋盘上选择诅咒目标格。';
      return { type: 'curse', target: { ...ui.boardTarget } };
    case 'sprint':
      if (!ui.boardTarget) return '请在棋盘上选择疾跑落点。';
      return { type: 'sprint', to: { ...ui.boardTarget } };
    case 'stun':
      return { type: 'stun' };
    case 'spikes':
      return { type: 'spikes' };
    case 'crush':
      if (!ui.crushDirection) return '请选择大压的攻击方向。';
      return { type: 'crush', direction: ui.crushDirection };
    case 'invincible':
      return { type: 'invincible' };
    case 'domain':
      return { type: 'domain' };
  }
}

// ---------------------------------------------------------------------------
// 事件处理
// ---------------------------------------------------------------------------

function focusRefereeClose(): void {
  root.querySelector<HTMLElement>('[data-focus-key="referee-close"]')?.focus();
}

function focusRulesClose(): void {
  root.querySelector<HTMLElement>('[data-focus-key="rules-close"]')?.focus();
}

function focusRulesSkillBack(): void {
  root.querySelector<HTMLElement>('[data-focus-key="rules-skill-back"]')?.focus();
}

function focusRuleSkill(skillId: SkillId): void {
  root.querySelector<HTMLElement>(`[data-focus-key="rules-skill-${skillId}"]`)?.focus({ preventScroll: true });
}

/** 从技能详情返回规则介绍：恢复原滚动位置，并确保对应技能卡片在可视区域内。 */
function restoreRulesListPosition(skillId: SkillId): void {
  const body = root.querySelector<HTMLElement>('.rules-modal .rules-body');
  if (!body) return;
  body.scrollTop = rulesListScrollTop;
  const card = root.querySelector<HTMLElement>(`.rules-skill-item[data-skill="${skillId}"]`);
  if (!card) return;
  const bodyRect = body.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  if (cardRect.top < bodyRect.top + 8 || cardRect.bottom > bodyRect.bottom - 8) {
    body.scrollTop += cardRect.top - bodyRect.top - body.clientHeight / 2 + cardRect.height / 2;
  }
}

function focusRulesTrigger(): void {
  root.querySelector<HTMLElement>('[data-focus-key="open-rules"]')?.focus();
}

function focusChangelogClose(): void {
  root.querySelector<HTMLElement>('[data-focus-key="changelog-close"]')?.focus();
}

function focusChangelogTrigger(): void {
  root.querySelector<HTMLElement>('[data-focus-key="open-changelog"]')?.focus();
}

function focusReplayClose(): void {
  root.querySelector<HTMLElement>('[data-focus-key="replay-close"]')?.focus();
}

function focusReplayTrigger(): void {
  root.querySelector<HTMLElement>('[data-action="open-replay"]')?.focus();
}

function clearSetupErrorDom(): void {
  if (!ui.error) return;
  ui.error = null;
  root.querySelector('.setup-card .inline-error')?.remove();
}

function clearShareHash(): void {
  if (window.location.hash.startsWith('#replay=')) {
    window.history.replaceState(null, '', window.location.href.split('#')[0]);
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // file:// 下剪贴板 API 可能不可用，回退到选中文本
  }
  const input = root.querySelector<HTMLInputElement>('[data-share-link]');
  if (input) {
    input.focus();
    input.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
  return false;
}

async function handleShareReplay(): Promise<void> {
  let payload: SharedReplay | null = null;
  if (ui.sharedReplay) {
    payload = ui.sharedReplay;
  } else if (schroGame) {
    payload = buildSchrodingerSharePayload(schroGame);
  } else if (staffGame) {
    payload = buildStaffSharePayload(staffGame);
  } else if (game) {
    payload = buildClassicSharePayload(game);
  }
  if (!payload) return;
  try {
    const encoded = await encodeSharedReplay(payload);
    const link = buildShareUrl(encoded);
    ui.shareLink = link;
    ui.shareCopied = false;
    render();
    const copied = await copyTextToClipboard(link);
    ui.shareCopied = copied;
    render();
  } catch (error) {
    ui.error = error instanceof Error ? error.message : '生成分享链接失败。';
    render();
  }
}

function submitSchroAnswer(answer: SchrodingerAnswer): void {
  if (!schroGame) return;
  const result = submitSchrodingerAnswer(schroGame, answer);
  if (!result.ok) {
    ui.error = result.error;
    render();
    return;
  }
  ui.error = null;
  ui.schroCrushCells = [];
  if (!schroGame.pending) ui.battleFx = schroBattleFxFromLastStep();
  refreshSchroAfterChange(80);
}

function schroAnswerFromElement(actionEl: HTMLElement): SchrodingerAnswer | null {
  const kind = actionEl.dataset.kind;
  switch (kind) {
    case 'targetPlayer':
      return { kind: 'targetPlayer', targetId: actionEl.dataset.player ?? '' };
    case 'lineType':
      return {
        kind: 'lineType',
        lineType: actionEl.dataset.lineType === 'col' ? 'col' : 'row',
      };
    case 'lineChoice': {
      const lineType: LineType = actionEl.dataset.lineType === 'col' ? 'col' : 'row';
      return { kind: 'lineChoice', lineType, index: Number(actionEl.dataset.index) };
    }
    case 'originCoord':
    case 'coord':
      return { kind: 'coord', coord: parseCoord(actionEl.dataset.coord ?? '') ?? { row: 1, col: 0 } };
    case 'targetCoord':
      return {
        kind: 'targetCoord',
        coord: parseCoord(actionEl.dataset.coord ?? '') ?? { row: 1, col: 0 },
      };
    case 'presence': {
      const inCells = actionEl.dataset.in === '1';
      const coord = actionEl.dataset.coord
        ? (parseCoord(actionEl.dataset.coord) ?? undefined)
        : undefined;
      return coord ? { kind: 'presence', inCells, coord } : { kind: 'presence', inCells };
    }
    case 'linePresence': {
      const inLine = actionEl.dataset.in === '1';
      const coord = actionEl.dataset.coord
        ? (parseCoord(actionEl.dataset.coord) ?? undefined)
        : undefined;
      return coord ? { kind: 'linePresence', inLine, coord } : { kind: 'linePresence', inLine };
    }
    case 'lineAnswer':
      return { kind: 'lineAnswer', index: Number(actionEl.dataset.index) };
    case 'quadrant':
      return { kind: 'quadrant', quadrant: (actionEl.dataset.quadrant ?? '左上') as Quadrant };
    case 'shrinkSafe':
      return { kind: 'shrinkSafe', safe: actionEl.dataset.safe === '1' };
    default:
      return null;
  }
}

async function loadSharedReplayFromLocation(): Promise<void> {
  const token = extractShareTokenFromHash(window.location.hash);
  if (!token) return;
  try {
    const payload = await decodeSharedReplay(token);
    ui.sharedReplay = payload;
    ui.replayOpen = true;
    ui.replayStep = 0;
    ui.replayDetailStep = null;
    ui.replayPlaying = false;
    ui.screen = 'setup';
    render();
  } catch (error) {
    ui.error = error instanceof Error ? error.message : '回放链接无效或已损坏。';
    clearShareHash();
    render();
  }
}

function clearTutorialTimer(): void {
  tutorialRunId += 1;
  if (tutorialTimer !== null) {
    window.clearTimeout(tutorialTimer);
    tutorialTimer = null;
  }
}

/** 教程演示阶段：按步骤逐个高亮操作按钮/棋盘格，全部演示完后自动进入「轮到你操作」。 */
function scheduleTutorialDemo(): void {
  clearTutorialTimer();
  if (!tutorial || tutorial.phase !== 'demo') return;
  const runId = tutorialRunId;
  const tick = (): void => {
    if (runId !== tutorialRunId || !tutorial || tutorial.phase !== 'demo') return;
    const lesson = getTutorialDef(tutorial.mode).lessons[tutorial.lessonIndex];
    if (!lesson) return;
    if (tutorial.demoStepIndex < lesson.steps.length - 1) {
      tutorial = { ...tutorial, demoStepIndex: tutorial.demoStepIndex + 1 };
      render();
      tutorialTimer = window.setTimeout(tick, TUTORIAL_DEMO_STEP_MS);
      return;
    }
    tutorial = {
      ...tutorial,
      phase: 'practice',
      demoStepIndex: 0,
      stepIndex: 0,
      picks: [],
      feedback: null,
    };
    tutorialTimer = null;
    render();
  };
  tutorialTimer = window.setTimeout(tick, TUTORIAL_DEMO_STEP_MS);
}

function openTutorialMode(mode: GameMode): void {
  clearTutorialTimer();
  ui.error = null;
  ui.rulesOpen = false;
  ui.rulesSkillId = null;
  ui.changelogOpen = false;
  ui.shareLink = null;
  tutorial = createTutorialState(mode);
  render();
  scheduleTutorialDemo();
}

function exitTutorial(): void {
  clearTutorialTimer();
  tutorial = null;
  ui.rulesOpen = false;
  ui.rulesSkillId = null;
  render();
  root.querySelector<HTMLElement>('[data-focus-key="open-tutorial"]')?.focus({ preventScroll: true });
}

function handleTutorialInteract(el: HTMLElement): void {
  if (!tutorial) return;
  const tutAction = el.dataset.tutAction;
  if (tutAction) {
    switch (tutAction) {
      case 'exit':
        exitTutorial();
        return;
      case 'restart':
        clearTutorialTimer();
        tutorial = createTutorialState(tutorial.mode);
        render();
        scheduleTutorialDemo();
        return;
      case 'rules':
        ui.rulesOpen = true;
        ui.rulesSkillId = null;
        render();
        focusRulesClose();
        return;
      case 'next': {
        if (tutorial.phase !== 'done') return;
        const next = tutorialAdvanceLesson(tutorial);
        if (next === tutorial) return;
        clearTutorialTimer();
        tutorial = next;
        render();
        if (next.phase === 'demo') scheduleTutorialDemo();
        return;
      }
      case 'prev': {
        if (tutorial.lessonIndex <= 0) return;
        const next = tutorialPreviousLesson(tutorial);
        if (next === tutorial) return;
        clearTutorialTimer();
        tutorial = next;
        render();
        scheduleTutorialDemo();
        return;
      }
      case 'retry-lesson': {
        clearTutorialTimer();
        tutorial = tutorialRetryLesson(tutorial);
        render();
        scheduleTutorialDemo();
        return;
      }
      case 'select-lesson': {
        const index = Number(el.dataset.tutLessonIndex);
        const next = tutorialSelectLesson(tutorial, index);
        if (next === tutorial) return;
        clearTutorialTimer();
        tutorial = next;
        render();
        scheduleTutorialDemo();
        return;
      }
      case 'switch-mode': {
        const mode = el.dataset.tutMode;
        if (mode !== 'classic' && mode !== 'schrodinger' && mode !== 'staff') return;
        const next = tutorialSwitchMode(tutorial, mode);
        if (next === tutorial) return;
        clearTutorialTimer();
        tutorial = next;
        render();
        scheduleTutorialDemo();
        return;
      }
      default:
        return;
    }
  }
  if (el.dataset.tutControl) {
    const next = applyTutorialControl(tutorial, el.dataset.tutControl);
    if (next !== tutorial) {
      tutorial = next;
      render();
    }
    return;
  }
  if (el.dataset.tutCell) {
    const next = applyTutorialCell(tutorial, el.dataset.tutCell);
    if (next !== tutorial) {
      tutorial = next;
      render();
    }
  }
}

function handleClick(event: MouseEvent): void {
  if (battleFxLock) return;
  const targetEl = event.target instanceof Element ? event.target : null;
  if (!targetEl) return;
  if (tutorial && !targetEl.closest('.rules-modal')) {
    const tutorialEl = targetEl.closest<HTMLElement>(
      '[data-tut-action], [data-tut-control], [data-tut-cell]',
    );
    if (tutorialEl) {
      if (tutorialEl instanceof HTMLButtonElement && tutorialEl.disabled) return;
      handleTutorialInteract(tutorialEl);
      return;
    }
  }
  const actionEl = targetEl.closest<HTMLElement>('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;

  // 点击遮罩空白处关闭裁判面板；点击弹窗内容不关闭。
  if (action === 'referee-backdrop') {
    if (targetEl === actionEl) {
      ui.refereeOpen = false;
      render();
    }
    return;
  }

  if (action === 'replay-detail-backdrop') {
    if (targetEl === actionEl) {
      ui.replayDetailStep = null;
      render();
    }
    return;
  }
  if (action === 'replay-step-detail') {
    if (!ui.replayOpen) return;
    const stepIndex = Number(actionEl.dataset.step);
    if (!Number.isInteger(stepIndex)) return;
    const total = replayStepCount();
    if (stepIndex < 0 || stepIndex >= total) return;
    ui.replayDetailStep = stepIndex;
    render();
    root.querySelector<HTMLElement>('[data-focus-key="close-replay-detail"]')?.focus({ preventScroll: true });
    return;
  }
  if (action === 'close-replay-detail') {
    if (ui.replayDetailStep === null) return;
    ui.replayDetailStep = null;
    render();
    return;
  }

  // 点击遮罩空白处关闭规则介绍；点击手札内容不关闭。
  if (action === 'rules-backdrop') {
    if (targetEl === actionEl) {
      ui.rulesOpen = false;
      ui.rulesSkillId = null;
      render();
      focusRulesTrigger();
    }
    return;
  }

  // 点击遮罩空白处关闭版本更新日志；点击日志内容不关闭。
  if (action === 'changelog-backdrop') {
    if (targetEl === actionEl) {
      ui.changelogOpen = false;
      render();
      focusChangelogTrigger();
    }
    return;
  }

  // 点击遮罩空白处关闭对局回放；点击回放内容不关闭。
  if (action === 'replay-backdrop') {
    if (targetEl === actionEl) {
      stopReplay();
      ui.replayOpen = false;
      if (ui.sharedReplay) {
        ui.sharedReplay = null;
        clearShareHash();
      }
      render();
      if (!ui.sharedReplay) focusReplayTrigger();
    }
    return;
  }

  if (action === 'share-backdrop') {
    if (targetEl === actionEl) {
      ui.shareLink = null;
      ui.shareCopied = false;
      render();
    }
    return;
  }

  switch (action) {
    case 'open-tutorial': {
      if (game || schroGame || staffGame) return;
      openTutorialMode(ui.setup.mode);
      return;
    }

    case 'set-mode': {
      if (game || schroGame || staffGame) return;
      const mode = actionEl.dataset.mode;
      if (mode !== 'classic' && mode !== 'schrodinger' && mode !== 'staff') return;
      ui.setup.mode = mode as GameMode;
      if (mode === 'staff' && ui.setup.count > 4) {
        ui.setup.count = 4;
      }
      if (mode === 'schrodinger') {
        // 保证每人 3 个不同技能且不包含领域 / 足力健 / 非双人局眩晕
        for (const entry of ui.setup.entries) {
          const fixed = entry.schroSkillIds.map((id) => {
            if (id === 'domain') return 'bow';
            if (id === 'footStrength') return 'flashlight';
            if (id === 'stun' && ui.setup.count !== 2) return 'flashlight';
            return id;
          });
          const used = new Set<SkillId>();
          entry.schroSkillIds = fixed.map((id) => {
            if (used.has(id)) {
              const replacement = DEFAULT_SCHRO_POOL.find((sid) => !used.has(sid)) ?? 'bow';
              used.add(replacement);
              return replacement;
            }
            used.add(id);
            return id;
          }) as [SkillId, SkillId, SkillId];
        }
      } else if (ui.setup.count > 6) {
        ui.setup.count = 6;
      }
      ui.error = null;
      render();
      return;
    }

    case 'set-count': {
      if (game || schroGame || staffGame) return;
      const nextCount = Number(actionEl.dataset.count);
      const isSchro = ui.setup.mode === 'schrodinger';
      const isStaff = ui.setup.mode === 'staff';
      const max = isStaff ? 4 : isSchro ? 8 : 6;
      if (!Number.isInteger(nextCount) || nextCount < 2 || nextCount > max) return;
      if (nextCount !== 2) {
        for (const entry of ui.setup.entries) {
          if (entry.skillId === 'stun') entry.skillId = 'flashlight';
          entry.schroSkillIds = entry.schroSkillIds.map((id) =>
            id === 'stun' ? 'flashlight' : id,
          ) as [SkillId, SkillId, SkillId];
          // 替换后若出现重复，修正为不同技能
          const used = new Set<SkillId>();
          entry.schroSkillIds = entry.schroSkillIds.map((id) => {
            if (used.has(id)) {
              const replacement =
                DEFAULT_SCHRO_POOL.find((sid) => !used.has(sid) && sid !== 'stun') ?? 'bow';
              used.add(replacement);
              return replacement;
            }
            used.add(id);
            return id;
          }) as [SkillId, SkillId, SkillId];
        }
      }
      ui.setup.count = nextCount;
      ui.error = null;
      render();
      return;
    }

    case 'set-ai-difficulty': {
      if (game || schroGame || staffGame || ui.setup.mode === 'schrodinger' || ui.setup.mode === 'staff') return;
      const level = actionEl.dataset.difficulty;
      if (level !== 'easy' && level !== 'normal' && level !== 'hard') return;
      ui.setup.difficulty = level;
      ui.error = null;
      render();
      return;
    }

    case 'toggle-debug': {
      if (game || schroGame || staffGame) return;
      ui.setup.debug = !ui.setup.debug;
      ui.error = null;
      render();
      return;
    }

    case 'start-game': {
      if (game || schroGame || staffGame) return;
      if (ui.setup.mode === 'staff') {
        const staffConfig: StaffConfig = {
          debugMode: ui.setup.debug,
          confirmEndTurn: true,
          players: ui.setup.entries.slice(0, ui.setup.count).map((entry) => ({
            name: entry.name.trim(),
            controller: entry.controller,
          })),
        };
        const staffError = validateStaffConfig(staffConfig);
        if (staffError) {
          ui.error = staffError;
          render();
          return;
        }
        startNewStaffGame(staffConfig);
        return;
      }
      if (ui.setup.mode === 'schrodinger') {
        const schroConfig: SchrodingerConfig = {
          boardSize: ui.setup.boardSize,
          debugMode: ui.setup.debug,
          players: ui.setup.entries.slice(0, ui.setup.count).map((entry) => ({
            name: entry.name.trim(),
            skillIds: [...entry.schroSkillIds],
            controller: entry.controller,
          })),
        };
        const schroError = validateSchrodingerConfig(schroConfig);
        if (schroError) {
          ui.error = schroError;
          render();
          return;
        }
        startNewSchrodingerGame(schroConfig);
        return;
      }
      const config: GameConfig = {
        boardSize: ui.setup.boardSize,
        debugMode: ui.setup.debug,
        // 界面中对局始终要求人类玩家在行动与动画结束后点击「确认结束回合」；
        // 调试模式走连续行动与手动结束回合逻辑，此开关不产生额外影响。
        confirmEndTurn: true,
        players: ui.setup.entries.slice(0, ui.setup.count).map((entry) => ({
          name: entry.name.trim(),
          skillId: entry.skillId,
          controller: entry.controller,
          aiDifficulty: entry.controller === 'ai' ? ui.setup.difficulty : undefined,
        })),
      };
      const configError = validateGameConfig(config);
      if (configError) {
        ui.error = configError;
        render();
        return;
      }
      startNewGame(config);
      return;
    }

    case 'begin-handoff': {
      if (staffGame) {
        if (ui.screen !== 'handoff' || !ui.handoff) return;
        const purpose = ui.handoff.purpose;
        staffViewerId = ui.handoff.playerId;
        ui.handoff = null;
        ui.screen = purpose === 'pick' ? 'pick' : 'turn';
        ui.pickCoord = null;
        resetTurnUi();
        scrollPageToTop();
        render();
        return;
      }
      if (!game || ui.screen !== 'handoff' || !ui.handoff) return;
      clearNotice();
      ui.screen = ui.handoff.purpose === 'pick' ? 'pick' : 'turn';
      ui.pickCoord = null;
      resetTurnUi();
      scrollPageToTop();
      render();
      return;
    }

    case 'pick-cell': {
      if (!game || ui.screen !== 'pick') return;
      const coord = parseCoord(actionEl.dataset.coord ?? '');
      if (!coord) return;
      ui.pickCoord = coord;
      ui.error = null;
      render();
      return;
    }

    case 'staff-pick-cell': {
      if (!staffGame || ui.screen !== 'pick') return;
      const coord = parseCoord(actionEl.dataset.coord ?? '');
      if (!coord) return;
      ui.pickCoord = coord;
      ui.error = null;
      render();
      return;
    }

    case 'confirm-pick': {
      if (staffGame) {
        if (ui.screen !== 'pick' || !ui.pickCoord) return;
        const picker = getStaffCurrentPicker(staffGame);
        if (!picker) return;
        const result = pickStaffStartPosition(staffGame, picker.id, ui.pickCoord);
        if (!result.ok) {
          ui.error = result.error;
          render();
          return;
        }
        ui.error = null;
        ui.pickCoord = null;
        staffAfterChange(140);
        return;
      }
      if (!game || ui.screen !== 'pick' || !ui.pickCoord) return;
      const picker = getCurrentPicker(game);
      if (!picker) return;
      const result = pickStartPosition(game, picker.id, ui.pickCoord);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      ui.error = null;
      ui.pickCoord = null;
      proceedAfterStateChange();
      return;
    }

    case 'staff-select-op': {
      if (!staffGame || ui.screen !== 'turn' || staffGame.phase !== 'normal') return;
      if (staffGame.pendingForcedLe.length > 0 || staffGame.pendingTurnEnd) return;
      const actor = getStaffCurrentPlayer(staffGame);
      if (actor.isAi) return;
      const op = actionEl.dataset.op;
      if (
        op !== 'le' &&
        op !== 'walkTwo' &&
        op !== 'normalAttack' &&
        op !== 'curse' &&
        op !== 'craftStaff' &&
        op !== 'dismantleStaff'
      ) {
        return;
      }
      ui.staffSelection = op as StaffActionType;
      ui.staffTarget = null;
      ui.error = null;
      render();
      return;
    }

    case 'staff-board-target': {
      if (!staffGame || ui.screen !== 'turn' || !ui.staffSelection) return;
      if (staffGame.pendingForcedLe.length > 0 || staffGame.pendingTurnEnd) return;
      const coord = parseCoord(actionEl.dataset.coord ?? '');
      if (!coord) return;
      ui.staffTarget = coord;
      ui.error = null;
      render();
      return;
    }

    case 'staff-cancel-selection': {
      if (!staffGame) return;
      ui.staffSelection = null;
      ui.staffTarget = null;
      ui.error = null;
      render();
      return;
    }

    case 'staff-confirm-action': {
      if (!staffGame || ui.screen !== 'turn' || !ui.staffSelection || !ui.staffTarget) return;
      const op = ui.staffSelection;
      const target = { ...ui.staffTarget };
      let action: StaffAction;
      if (op === 'le') action = { type: 'le', to: target };
      else if (op === 'walkTwo') action = { type: 'walkTwo', to: target };
      else if (op === 'normalAttack') action = { type: 'normalAttack', target };
      else if (op === 'curse') action = { type: 'curse', target };
      else if (op === 'craftStaff') action = { type: 'craftStaff', target };
      else action = { type: 'dismantleStaff', target };
      const result = applyStaffAction(staffGame, action);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      resetTurnUi();
      ui.battleFx = staffBattleFxFromLastStep();
      staffAfterChange(140);
      return;
    }

    case 'staff-forced-le': {
      if (!staffGame || ui.screen !== 'turn') return;
      const pending = staffGame.pendingForcedLe[0];
      if (!pending) return;
      const player = getStaffPlayerSafe(staffGame, pending.playerId);
      if (!player || player.isAi) return;
      const coord = parseCoord(actionEl.dataset.coord ?? '');
      if (!coord) return;
      const result = resolveStaffForcedLe(staffGame, pending.playerId, coord);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      resetTurnUi();
      staffAfterChange(140);
      return;
    }

    case 'staff-confirm-end-turn': {
      if (!staffGame || ui.screen !== 'turn' || staffGame.debugMode) return;
      clearStaffTimer();
      const result = confirmStaffTurn(staffGame);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      resetTurnUi();
      ui.refereeOpen = false;
      staffAfterChange(140);
      return;
    }

    case 'staff-debug-end-turn': {
      if (!staffGame || ui.screen !== 'turn' || !staffGame.debugMode) return;
      clearStaffTimer();
      const result = endStaffDebugTurn(staffGame);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      resetTurnUi();
      ui.refereeOpen = false;
      staffAfterChange(140);
      return;
    }

    case 'select-op': {
      if (!game || game.pendingFinisher || game.pendingKillReward) return;
      if (game.phase !== 'normal' && game.phase !== 'duel') return;
      const actor = getCurrentPlayer(game);
      const inDuel = actor.inDuel;
      const op = actionEl.dataset.op;
      resetTurnUi();

      if (op === 'le') {
        const twoByTwo = isClassicTwoByTwoBoard(game);
        if (!canUseLe(actor, twoByTwo)) return;
        ui.selection = {
          type: 'le',
          footStrengthTwo: inDuel ? false : canUseFootStrengthTwo(actor, twoByTwo),
        };
      } else if (op === 'searchArea' || op === 'inspectLine') {
        if (inDuel) return; // 规则更新：死斗中不能进行搜区和查行列（按钮也不会渲染）。
        if (op === 'searchArea' && actor.searchUsesLeft <= 0) return; // 每位玩家一局最多 5 次搜区。
        ui.selection = { type: op };
      } else if (op === 'shout') {
        if (inDuel) return; // 死斗中不能呐喊。
        if (actor.normalAttacksPerformed < SHOUT_NORMAL_ATTACKS_REQUIRED) return;
        ui.selection = { type: 'shout' };
      } else if (op === 'walkTwo' || op === 'normalAttack') {
        ui.selection = { type: op };
      } else if (op === 'skill') {
        if (inDuel) return; // 死斗中技能按钮不渲染，这里再做一次防护。
        const skillId = actionEl.dataset.skillId;
        if (!skillId || !isSkillId(skillId)) return;
        if (!playerHasSkill(actor, skillId)) return;
        const usesLeft = getPlayerSkillUses(actor, skillId);
        const available = usesLeft === null || (usesLeft !== undefined && usesLeft > 0);
        if (!isActiveSkill(skillId) || !available) return;
        if (SKILLS[skillId].requiresTwoPlayers && game.players.length !== 2) return;
        ui.selection = { type: skillId } as Selection;
      } else {
        return;
      }
      render();
      return;
    }

    case 'cancel-selection': {
      if (!game) return;
      resetTurnUi();
      render();
      return;
    }

    case 'set-le-mode': {
      if (!game || ui.selection?.type !== 'le') return;
      const actor = getCurrentPlayer(game);
      if (actor.inDuel) return; // 死斗中足力健失效，没有模式切换。
      const mode = actionEl.dataset.mode;
      if (mode !== 'one' && mode !== 'two') return;
      if (mode === 'two' && !canUseFootStrengthTwo(actor, isClassicTwoByTwoBoard(game))) return;
      ui.selection = { type: 'le', footStrengthTwo: mode === 'two' };
      ui.boardTarget = null;
      ui.error = null;
      render();
      return;
    }

    case 'board-target': {
      if (!game || (game.phase !== 'normal' && game.phase !== 'duel')) return;
      const coord = parseCoord(actionEl.dataset.coord ?? '');
      if (!coord) return;

      if (game.pendingFinisher) {
        ui.finisherTarget = coord;
        ui.error = null;
        render();
        return;
      }
      if (!ui.selection) return;
      // 只有需要点击棋盘目标格的行动才接受 board-target。
      const needsBoardTarget =
        ui.selection.type === 'le' ||
        ui.selection.type === 'walkTwo' ||
        ui.selection.type === 'normalAttack' ||
        ui.selection.type === 'goldenBlade' ||
        ui.selection.type === 'bow' ||
        ui.selection.type === 'curse' ||
        ui.selection.type === 'sprint';
      if (!needsBoardTarget) return;

      ui.boardTarget = coord;
      ui.error = null;
      render();
      return;
    }

    case 'select-support-target': {
      if (!game || !ui.selection) return;
      if (ui.selection.type !== 'searchArea' && ui.selection.type !== 'inspectLine') return;
      const playerId = actionEl.dataset.playerId;
      if (!playerId) return;
      ui.supportTargetId = playerId;
      ui.error = null;
      render();
      return;
    }

    case 'set-line-type': {
      if (!game || !ui.selection) return;
      if (ui.selection.type !== 'inspectLine' && ui.selection.type !== 'flashlight') return;
      const lineType = actionEl.dataset.lineType;
      if (lineType !== 'row' && lineType !== 'col') return;
      ui.lineType = lineType;
      if (ui.selection.type === 'flashlight') ui.lineIndex = null;
      ui.error = null;
      render();
      return;
    }

    case 'select-line-index': {
      if (!game || ui.selection?.type !== 'flashlight') return;
      const index = Number(actionEl.dataset.index);
      if (!Number.isInteger(index) || index < 0 || index >= game.boardSize) return;
      ui.lineIndex = index;
      ui.error = null;
      render();
      return;
    }

    case 'set-crush-direction': {
      if (!game || ui.selection?.type !== 'crush') return;
      const direction = actionEl.dataset.direction;
      if (direction !== 'up' && direction !== 'right' && direction !== 'down' && direction !== 'left') {
        return;
      }
      ui.crushDirection = direction as Direction;
      ui.error = null;
      render();
      return;
    }

    case 'confirm-action': {
      if (!game) return;
      const built = buildActionFromUi();
      if (typeof built === 'string') {
        ui.error = built;
        render();
        return;
      }
      submitAction(built);
      return;
    }

    case 'confirm-finisher': {
      if (!game || !game.pendingFinisher || !ui.finisherTarget) return;
      submitAction({ type: 'finisherAttack', target: { ...ui.finisherTarget } });
      return;
    }

    case 'decline-finisher': {
      if (!game || !game.pendingFinisher) return;
      submitAction({ type: 'declineFinisher' });
      return;
    }

    case 'learn-skill': {
      if (!game || !game.pendingKillReward) return;
      const skillId = actionEl.dataset.skill;
      if (!skillId || !isSkillId(skillId)) return;
      submitAction({ type: 'learnSkill', skillId });
      return;
    }

    case 'skip-learn-skill': {
      if (!game || !game.pendingKillReward) return;
      submitAction({ type: 'skipLearnSkill' });
      return;
    }

    case 'open-rules': {
      if (game || schroGame || staffGame || ui.rulesOpen) return;
      ui.error = null;
      ui.rulesOpen = true;
      ui.rulesSkillId = null;
      render();
      focusRulesClose();
      return;
    }

    case 'close-rules': {
      if (!ui.rulesOpen) return;
      ui.rulesOpen = false;
      ui.rulesSkillId = null;
      render();
      focusRulesTrigger();
      return;
    }

    case 'open-skill-detail': {
      if (!ui.rulesOpen) return;
      const skillId = actionEl.dataset.skill;
      if (!skillId || !isSkillId(skillId)) return;
      const rulesBody = root.querySelector<HTMLElement>('.rules-modal .rules-body');
      rulesListScrollTop = rulesBody?.scrollTop ?? 0;
      ui.rulesSkillId = skillId;
      render();
      focusRulesSkillBack();
      return;
    }

    case 'rules-skill-back': {
      if (!ui.rulesOpen || !ui.rulesSkillId) return;
      const previous = ui.rulesSkillId;
      ui.rulesSkillId = null;
      render();
      restoreRulesListPosition(previous);
      focusRuleSkill(previous);
      return;
    }

    case 'rules-skill-prev':
    case 'rules-skill-next': {
      if (!ui.rulesOpen || !ui.rulesSkillId) return;
      const index = SKILL_ORDER.indexOf(ui.rulesSkillId);
      if (index < 0) return;
      const delta = action === 'rules-skill-next' ? 1 : -1;
      ui.rulesSkillId = SKILL_ORDER[(index + delta + SKILL_ORDER.length) % SKILL_ORDER.length];
      render();
      return;
    }

    case 'rules-demo-replay': {
      if (!ui.rulesOpen || !ui.rulesSkillId) return;
      const runner = root.querySelector<HTMLElement>('.skill-demo-runner');
      if (!runner) return;
      runner.classList.remove('demo-run');
      void runner.offsetWidth;
      runner.classList.add('demo-run');
      return;
    }

    case 'open-changelog': {
      if (game || schroGame || staffGame || ui.changelogOpen) return;
      ui.error = null;
      ui.changelogOpen = true;
      render();
      focusChangelogClose();
      return;
    }

    case 'close-changelog': {
      if (!ui.changelogOpen) return;
      ui.changelogOpen = false;
      render();
      focusChangelogTrigger();
      return;
    }

    case 'schro-action': {
      if (!schroGame || ui.screen !== 'turn') return;
      const actionType = actionEl.dataset.actionType as SchrodingerActionType;
      const result = startSchrodingerAction(schroGame, actionType);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      ui.error = null;
      ui.schroCrushCells = [];
      // 无需报告的行动（如「了」「疾跑」「无敌」等）在这里直接结算：同样播放一次动态效果。
      if (!schroGame.pending) ui.battleFx = schroBattleFxFromLastStep();
      refreshSchroAfterChange(90);
      return;
    }

    case 'schro-answer': {
      if (!schroGame || ui.screen !== 'turn') return;
      const answer = schroAnswerFromElement(actionEl);
      if (answer) submitSchroAnswer(answer);
      return;
    }

    case 'schro-toggle-cell': {
      if (!schroGame || ui.screen !== 'turn') return;
      const coord = parseCoord(actionEl.dataset.coord ?? '');
      if (!coord) return;
      const existing = ui.schroCrushCells.findIndex(
        (cell) => cell.row === coord.row && cell.col === coord.col,
      );
      if (existing >= 0) {
        ui.schroCrushCells = ui.schroCrushCells.filter((_, i) => i !== existing);
      } else if (ui.schroCrushCells.length < 3) {
        ui.schroCrushCells = [...ui.schroCrushCells, coord];
      }
      render();
      return;
    }

    case 'schro-clear-crush': {
      ui.schroCrushCells = [];
      render();
      return;
    }

    case 'schro-answer-crush': {
      if (!schroGame || ui.screen !== 'turn') return;
      const prompt = getSchrodingerPrompt(schroGame);
      if (!prompt || prompt.kind !== 'crushCells') return;
      if (ui.schroCrushCells.length === 0) return;
      submitSchroAnswer({
        kind: 'crushCells',
        cells: ui.schroCrushCells.map((cell) => ({ ...cell })),
      });
      return;
    }

    case 'schro-confirm-end-turn': {
      if (!schroGame || ui.screen !== 'turn' || schroGame.debugMode) return;
      clearSchroTimer();
      const result = confirmSchrodingerTurn(schroGame);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      resetTurnUi();
      ui.error = null;
      ui.refereeOpen = false;
      refreshSchroAfterChange(120);
      return;
    }

    case 'schro-debug-end-turn': {
      if (!schroGame || ui.screen !== 'turn' || !schroGame.debugMode) return;
      clearSchroTimer();
      const result = endSchrodingerDebugTurn(schroGame);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      resetTurnUi();
      ui.error = null;
      ui.refereeOpen = false;
      refreshSchroAfterChange(120);
      return;
    }

    case 'share-replay': {
      void handleShareReplay();
      return;
    }

    case 'copy-share-link': {
      if (!ui.shareLink) return;
      void copyTextToClipboard(ui.shareLink).then((copied) => {
        ui.shareCopied = copied;
        render();
      });
      return;
    }

    case 'close-share': {
      ui.shareLink = null;
      ui.shareCopied = false;
      render();
      return;
    }

    case 'open-replay': {
      const classicReady =
        !!game && ui.screen === 'result' && game.replay.length > 0;
      const schroReady =
        !!schroGame && ui.screen === 'result' && schroGame.replay.length > 0;
      const staffReady =
        !!staffGame && ui.screen === 'result' && staffGame.replay.length > 0;
      if (!classicReady && !schroReady && !staffReady) return;
      stopReplay();
      ui.refereeOpen = false;
      ui.sharedReplay = null;
      ui.replayOpen = true;
      ui.replayStep = 0;
      ui.replayDetailStep = null;
      ui.replayPlaying = false;
      render();
      focusReplayClose();
      return;
    }

    case 'close-replay': {
      if (!ui.replayOpen) return;
      stopReplay();
      ui.replayOpen = false;
      ui.replayDetailStep = null;
      ui.shareLink = null;
      ui.shareCopied = false;
      if (ui.sharedReplay) {
        ui.sharedReplay = null;
        clearShareHash();
        render();
        return;
      }
      render();
      focusReplayTrigger();
      return;
    }

    case 'replay-first': {
      setReplayStep(0);
      return;
    }

    case 'replay-prev': {
      setReplayStep(ui.replayStep - 1);
      return;
    }

    case 'replay-next': {
      setReplayStep(ui.replayStep + 1);
      return;
    }

    case 'replay-last': {
      if (!ui.replayOpen) return;
      setReplayStep(replayStepCount() - 1);
      return;
    }

    case 'replay-toggle': {
      toggleReplayPlayback();
      return;
    }

    case 'replay-step': {
      if (!ui.replayOpen) return;
      const stepIndex = Number(actionEl.dataset.step);
      const total = replayStepCount();
      if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= total) return;
      setReplayStep(stepIndex);
      return;
    }

    case 'open-referee': {
      // 普通对局：对局进行中不开放裁判面板，仅结算页可公开查看；
      // 调试模式：对局中公开裁判面板，可在选位、回合、雾散、结算页随时打开。
      if (staffGame) {
        const allowed =
          ui.screen === 'result' || (staffGame.debugMode && ui.screen !== 'setup');
        if (!allowed) return;
        ui.refereeOpen = true;
        render();
        focusRefereeClose();
        return;
      }
      if (schroGame) {
        const allowed =
          ui.screen === 'result' || (schroGame.debugMode && ui.screen !== 'setup');
        if (!allowed) return;
        ui.refereeOpen = true;
        render();
        focusRefereeClose();
        return;
      }
      if (!game) return;
      const refereeAllowed = ui.screen === 'result' || (game.debugMode && ui.screen !== 'setup');
      if (!refereeAllowed) return;
      ui.refereeOpen = true;
      render();
      focusRefereeClose();
      return;
    }

    case 'debug-end-turn': {
      if (!game || !game.debugMode) return;
      if (ui.screen !== 'turn') return;
      clearNotice();
      const result = endDebugTurn(game);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      resetTurnUi();
      ui.battleFx = null;
      ui.error = null;
      ui.refereeOpen = false;
      proceedAfterStateChange();
      return;
    }

    case 'confirm-end-turn': {
      if (!game || game.debugMode) return;
      if (ui.screen !== 'turn') return;
      clearNotice();
      const result = confirmEndTurn(game);
      if (!result.ok) {
        ui.error = result.error;
        render();
        return;
      }
      resetTurnUi();
      ui.battleFx = null;
      ui.error = null;
      ui.refereeOpen = false;
      proceedAfterStateChange();
      return;
    }

    case 'close-referee': {
      ui.refereeOpen = false;
      render();
      return;
    }

    case 'confirm-result': {
      if (staffGame) {
        if (ui.screen !== 'reveal' || staffGame.phase !== 'gameOver') return;
        clearStaffTimer();
        resetTurnUi();
        ui.refereeOpen = false;
        ui.screen = 'result';
        scrollPageToTop();
        render();
        return;
      }
      if (schroGame) {
        if (ui.screen !== 'reveal' || schroGame.phase !== 'gameOver') return;
        clearSchroTimer();
        resetTurnUi();
        ui.refereeOpen = false;
        ui.screen = 'result';
        scrollPageToTop();
        render();
        return;
      }
      if (!game || ui.screen !== 'reveal' || game.phase !== 'gameOver') return;
      showResultScreen();
      return;
    }

    case 'play-again': {
      if (lastStaffConfig) {
        startNewStaffGame({
          debugMode: lastStaffConfig.debugMode,
          confirmEndTurn: lastStaffConfig.confirmEndTurn,
          players: lastStaffConfig.players.map((player) => ({ ...player })),
        });
        return;
      }
      if (lastSchroConfig) {
        startNewSchrodingerGame({
          boardSize: lastSchroConfig.boardSize,
          debugMode: lastSchroConfig.debugMode,
          players: lastSchroConfig.players.map((p) => ({
            ...p,
            skillIds: [...p.skillIds],
          })),
        });
        return;
      }
      if (!lastConfig) return;
      startNewGame({
        players: lastConfig.players.map((player) => ({ ...player })),
        boardSize: lastConfig.boardSize,
        debugMode: lastConfig.debugMode,
        confirmEndTurn: lastConfig.confirmEndTurn,
      });
      return;
    }

    case 'back-to-setup': {
      clearAiPending();
      clearSchroTimer();
      clearStaffTimer();
      if (battleFxTimer !== null) {
        window.clearTimeout(battleFxTimer);
        battleFxTimer = null;
      }
      battleFxLock = false;
      game = null;
      lastConfig = null;
      schroGame = null;
      lastSchroConfig = null;
      staffGame = null;
      lastStaffConfig = null;
      staffViewerId = null;
      ui.refereeOpen = false;
      ui.rulesOpen = false;
      ui.rulesSkillId = null;
      ui.changelogOpen = false;
      ui.shareLink = null;
      ui.shareCopied = false;
      ui.sharedReplay = null;
      ui.handoff = null;
      ui.pickCoord = null;
      ui.battleFx = null;
      ui.screen = 'setup';
      resetTurnUi();
      scrollPageToTop();
      render();
      return;
    }

    default:
      return;
  }
}

function handleInput(event: Event): void {
  const el = event.target;
  if (!(el instanceof HTMLInputElement)) return;

  // 主界面棋盘大小输入框（N×N，4~10，默认 6）。
  if (el.dataset.setupBoardSize !== undefined) {
    const raw = el.value.trim();
    const parsed = raw === '' ? NaN : Number(raw);
    ui.setup.boardSize = parsed;
    const valid = isValidBoardSize(parsed);
    const preview = root.querySelector<HTMLElement>('[data-board-size-preview]');
    if (preview) {
      preview.textContent = valid
        ? `${parsed}×${parsed} 棋盘`
        : `仅支持 ${MIN_BOARD_SIZE}~${MAX_BOARD_SIZE} 的偶数`;
    }
    clearSetupErrorDom();
    return;
  }

  const indexAttr = el.dataset.setupName;
  if (indexAttr === undefined) return;
  const index = Number(indexAttr);
  if (!Number.isInteger(index) || index < 0 || index >= ui.setup.entries.length) return;

  ui.setup.entries[index].name = el.value;
  const setupPlayer = el.closest('.setup-player');
  const tokenEl = setupPlayer?.querySelector<HTMLElement>(`[data-token-for="${index}"] .token`);
  if (tokenEl) {
    tokenEl.textContent = initialOf(el.value);
    tokenEl.title = el.value.trim() || `玩家${index + 1}`;
  }
  clearSetupErrorDom();
}

function handleChange(event: Event): void {
  const el = event.target;
  if (!(el instanceof HTMLSelectElement)) return;

  // 控制方式：人类 / AI
  const controllerAttr = el.dataset.setupController;
  if (controllerAttr !== undefined) {
    const index = Number(controllerAttr);
    if (!Number.isInteger(index) || index < 0 || index >= ui.setup.entries.length) return;
    if (el.value !== 'human' && el.value !== 'ai') return;
    ui.setup.entries[index].controller = el.value;
    el.classList.toggle('is-ai', el.value === 'ai');
    clearSetupErrorDom();
    return;
  }

  // 薛定谔模式：每位玩家 3 个不同技能
  if (el.dataset.setupSchroSkillIndex !== undefined) {
    const index = Number(el.dataset.setupSchroSkillIndex);
    const slot = Number(el.dataset.setupSchroSkillSlot);
    if (!Number.isInteger(index) || index < 0 || index >= ui.setup.entries.length) return;
    if (!Number.isInteger(slot) || slot < 0 || slot > 2) return;
    if (!isSkillId(el.value) || el.value === 'domain' || el.value === 'footStrength') return;
    if (el.value === 'stun' && ui.setup.count !== 2) return;
    const entry = ui.setup.entries[index];
    const old = entry.schroSkillIds[slot];
    if (old === el.value) return;
    const otherSlot = entry.schroSkillIds.findIndex((id, i) => i !== slot && id === el.value);
    if (otherSlot >= 0) entry.schroSkillIds[otherSlot] = old;
    entry.schroSkillIds[slot] = el.value;
    ui.error = null;
    render();
    return;
  }

  // 技能选择
  const indexAttr = el.dataset.setupSkill;
  if (indexAttr === undefined) return;
  const index = Number(indexAttr);
  if (!Number.isInteger(index) || index < 0 || index >= ui.setup.entries.length) return;
  if (!isSkillId(el.value)) return;

  ui.setup.entries[index].skillId = el.value;
  const setupPlayer = el.closest('.setup-player');
  const descEl = setupPlayer?.querySelector<HTMLElement>(`[data-skill-desc="${index}"]`);
  if (descEl) descEl.textContent = SKILLS[el.value].description;
  clearSetupErrorDom();
}

function handleKeydown(event: KeyboardEvent): void {
  // 教程中按 Esc：规则介绍弹窗优先由下方逻辑关闭；没有弹窗时 Esc 直接返回主界面。
  if (
    tutorial &&
    event.key === 'Escape' &&
    !ui.rulesOpen &&
    !ui.changelogOpen &&
    !ui.replayOpen &&
    !ui.shareLink
  ) {
    exitTutorial();
    return;
  }
  if (
    !ui.refereeOpen &&
    !ui.rulesOpen &&
    !ui.changelogOpen &&
    !ui.replayOpen &&
    !ui.shareLink
  ) {
    return;
  }

  if (event.key === 'Escape') {
    if (ui.shareLink) {
      ui.shareLink = null;
      ui.shareCopied = false;
      render();
      return;
    }
    if (ui.replayDetailStep !== null) {
      ui.replayDetailStep = null;
      render();
      return;
    }
    // 技能详情页内按 Esc：先返回技能列表（不直接关闭手札）。
    if (
      ui.rulesOpen &&
      ui.rulesSkillId &&
      !ui.refereeOpen &&
      !ui.changelogOpen &&
      !ui.replayOpen
    ) {
      const previous = ui.rulesSkillId;
      ui.rulesSkillId = null;
      render();
      restoreRulesListPosition(previous);
      focusRuleSkill(previous);
      return;
    }
    const wasRules = ui.rulesOpen && !ui.refereeOpen && !ui.changelogOpen && !ui.replayOpen;
    const wasChangelog = ui.changelogOpen && !ui.refereeOpen && !ui.rulesOpen && !ui.replayOpen;
    const wasReplay = ui.replayOpen && !ui.refereeOpen && !ui.rulesOpen && !ui.changelogOpen;
    ui.refereeOpen = false;
    ui.rulesOpen = false;
    ui.rulesSkillId = null;
    ui.changelogOpen = false;
    ui.replayOpen = false;
    ui.replayDetailStep = null;
    ui.shareLink = null;
    ui.shareCopied = false;
    stopReplay();
    if (ui.sharedReplay) {
      ui.sharedReplay = null;
      clearShareHash();
    }
    render();
    if (wasRules) focusRulesTrigger();
    else if (wasChangelog) focusChangelogTrigger();
    else if (wasReplay) focusReplayTrigger();
    return;
  }

  // 回放弹窗的键盘快捷键：← / → 切换步骤，空格播放/暂停。
  if (
    ui.replayOpen &&
    ui.replayDetailStep === null &&
    !ui.refereeOpen &&
    !ui.rulesOpen &&
    !ui.changelogOpen &&
    !ui.shareLink &&
    (game || schroGame || staffGame || ui.sharedReplay)
  ) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setReplayStep(ui.replayStep - 1);
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setReplayStep(ui.replayStep + 1);
      return;
    }
    if (event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault();
      toggleReplayPlayback();
      return;
    }
  }

  // 简单的焦点陷阱：Tab 键只在当前打开的弹窗内循环。
  if (event.key === 'Tab') {
    const modal =
      root.querySelector<HTMLElement>('.replay-detail-modal') ??
      root.querySelector<HTMLElement>('.share-modal') ??
      root.querySelector<HTMLElement>('.referee-modal, .rules-modal, .changelog-modal, .replay-modal');
    if (!modal) return;
    const focusables = Array.from(
      modal.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    const inside = active instanceof Node && modal.contains(active);

    if (event.shiftKey) {
      if (!inside || active === first) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  }
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

function scrollLogsToBottom(): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-log-scroll]')) {
    el.scrollTop = el.scrollHeight;
  }
}

function restoreFocus(focusKey: string | undefined): void {
  if (!focusKey) return;
  let el = root.querySelector<HTMLElement>(`[data-focus-key="${focusKey}"]`);

  // 选定行动后操作列表被详情面板替换：把焦点交给「重选」按钮；
  // 取消选择后菜单重新出现：把焦点交给第一个可用操作。
  if (!el && focusKey.startsWith('op-')) {
    el = root.querySelector<HTMLElement>('[data-focus-key="cancel-selection"]');
  }
  if (!el && focusKey === 'cancel-selection') {
    el = root.querySelector<HTMLElement>('.op-btn:not([disabled])');
  }
  if (!el) return;
  if (el instanceof HTMLButtonElement && el.disabled) return;
  el.focus({ preventScroll: true });
}

function renderAppShell(): string {
  // 新手教程：主界面图案美术入口进入；教程期间只显示教程与可能打开的规则介绍弹窗。
  if (tutorial) {
    const rulesModal = ui.rulesOpen ? renderRulesModal(ui.rulesSkillId, tutorial.mode) : '';
    return `
      <div class="app-shell tutorial-shell">
        ${renderTutorialView(tutorial)}
      </div>
      ${rulesModal}
    `;
  }

  // 制杖模式（v3.1）：3×3 高度棋盘、隐私交接、强制「了」与专属回放
  if (staffGame) {
    if (ui.screen === 'handoff' && ui.handoff) {
      return renderStaffHandoffView(staffGame, ui);
    }
    let body = '';
    if (ui.screen === 'pick') body = renderStaffPickView(staffGame, ui);
    else if (ui.screen === 'turn') body = renderStaffTurnView(staffGame, ui);
    else if (ui.screen === 'final') body = renderStaffSpectateView(staffGame, ui);
    else if (ui.screen === 'reveal') body = renderStaffRevealView(staffGame);
    else if (ui.screen === 'result') body = renderStaffResultView(staffGame);
    else body = renderStaffTurnView(staffGame, ui);
    const rulesModal = ui.rulesOpen ? renderRulesModal(ui.rulesSkillId, 'staff') : '';
    const changelogModal = ui.changelogOpen ? renderChangelogModal() : '';
    const shareModal = ui.shareLink ? renderShareModal(ui.shareLink, ui.shareCopied) : '';
    const replayModal = ui.replayOpen
      ? renderStaffReplayModal(buildStaffReplayViewFromState(staffGame), ui)
      : '';
    const refereeModal = ui.refereeOpen ? renderStaffRefereeModal(staffGame, ui) : '';
    const notice = ui.screen === 'pick' || ui.screen === 'turn' ? renderNotice(ui) : '';
    return `
      <div class="app-shell">
        ${renderTopbar(staffGame, ui)}
        <main class="main${ui.screen === 'turn' || ui.screen === 'final' ? ' main--turn main--schro staff-mode' : ''}">${body}</main>
      </div>
      ${notice}
      ${rulesModal}
      ${changelogModal}
      ${replayModal}
      ${refereeModal}
      ${shareModal}
    `;
  }

  // 薛定谔模式（单屏共享）：专门的回合/缩圈/报告视图
  if (schroGame && (ui.screen === 'turn' || ui.screen === 'final' || ui.screen === 'reveal' || ui.screen === 'result')) {
    let body = '';
    if (ui.screen === 'turn') body = renderSchrodingerTurnView(schroGame, ui);
    else if (ui.screen === 'final') body = renderSchrodingerFinalView(schroGame, ui);
    else if (ui.screen === 'reveal') body = renderSchrodingerRevealView(schroGame);
    else body = renderSchrodingerResultView(schroGame);
    const rulesModal = ui.rulesOpen ? renderRulesModal(ui.rulesSkillId, 'schrodinger') : '';
    const changelogModal = ui.changelogOpen ? renderChangelogModal() : '';
    const shareModal = ui.shareLink ? renderShareModal(ui.shareLink, ui.shareCopied) : '';
    const replayModal = ui.replayOpen
      ? renderSchrodingerReplayModal(buildSchrodingerReplayViewFromState(schroGame), ui)
      : '';
    const refereeModal = ui.refereeOpen ? renderSchrodingerRefereeModal(schroGame, ui) : '';
    return `
      <div class="app-shell">
        ${renderTopbar(schroGame, ui)}
        <main class="main${ui.screen === 'turn' || ui.screen === 'final' ? ' main--turn main--schro' : ''}">${body}</main>
      </div>
      ${rulesModal}
      ${changelogModal}
      ${replayModal}
      ${refereeModal}
      ${shareModal}
    `;
  }

  if (ui.screen === 'handoff' && game && ui.handoff) {
    return renderHandoffView(game, ui);
  }
  if (ui.screen === 'ai' && game && ui.ai && !isClassicAiOnly(game)) {
    return renderAiView(game, ui);
  }

  let body = '';
  if (!game || ui.screen === 'setup') {
    body = renderSetupView(ui);
  } else if (ui.screen === 'pick') {
    body = renderPickView(game, ui);
  } else if (ui.screen === 'turn') {
    body = renderTurnView(game, ui);
  } else if (ui.screen === 'ai' || ui.screen === 'final') {
    // 仅剩 AI 玩家 / 对局结束的最后一帧：不退化为全屏 AI 遮罩或确认页，
    // 而是以“回放式”观战棋盘显示所有位置并播放操作动画。
    body = renderClassicSpectateView(game, ui);
  } else if (ui.screen === 'reveal') {
    body = renderRevealView(game);
  } else {
    body = renderResultView(game);
  }

  const modal = game && ui.refereeOpen ? renderRefereeModal(game, ui) : '';
  const classicReplayModal =
    game && ui.replayOpen ? renderReplayModal(game, ui) : '';
  const sharedSchroView = ui.sharedReplay
    ? buildSchrodingerReplayViewFromShared(ui.sharedReplay)
    : null;
  const sharedStaffView = ui.sharedReplay
    ? buildStaffReplayViewFromShared(ui.sharedReplay)
    : null;
  const replayModal = ui.sharedReplay
    ? ui.sharedReplay.mode === 'schrodinger' && sharedSchroView
      ? renderSchrodingerReplayModal(sharedSchroView, ui)
      : ui.sharedReplay.mode === 'staff' && sharedStaffView
        ? renderStaffReplayModal(sharedStaffView, ui)
        : renderReplayModal(
            {
              replay: ui.sharedReplay.replay ?? [],
              result: ui.sharedReplay.result,
              winnerIds: ui.sharedReplay.winnerIds,
              players: ui.sharedReplay.players,
            },
            ui,
          )
    : classicReplayModal;
  const rulesModal = ui.rulesOpen
    ? renderRulesModal(ui.rulesSkillId, ui.setup.mode)
    : '';
  const changelogModal = ui.changelogOpen ? renderChangelogModal() : '';
  const shareModal = ui.shareLink ? renderShareModal(ui.shareLink, ui.shareCopied) : '';
  const notice =
    ui.screen === 'pick' || ui.screen === 'turn' ? renderNotice(ui) : '';
  return `
    <div class="app-shell">
      ${renderTopbar(game, ui)}
      <main class="main${ui.screen === 'turn' || ui.screen === 'ai' || ui.screen === 'final' ? ' main--turn' : ''}">${body}</main>
    </div>
    ${notice}
    ${rulesModal}
    ${changelogModal}
    ${replayModal}
    ${modal}
    ${shareModal}
  `;
}

/** 上一次自动滚动时间线时的「回放身份 + 总步数 + 当前步骤」；仅在当前步骤真正切换时滚动。 */
let lastReplayScrollKey: string | null = null;

function scrollReplayTimelineToCurrent(): void {
  // 仅在回放打开且当前步骤发生变化时滚动；打开/关闭「详情」弹窗或其他重绘保持时间线原位置。
  const key = ui.replayOpen
    ? `${ui.sharedReplay?.mode ?? 'live'}:${replayStepCount()}:${ui.replayStep}`
    : null;
  if (key === lastReplayScrollKey) return;
  lastReplayScrollKey = key;
  if (key === null) return;
  const list = root.querySelector<HTMLElement>('.replay-timeline');
  const active = root.querySelector<HTMLElement>('.replay-step.is-current');
  if (!list || !active) return;
  const listRect = list.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  if (activeRect.top < listRect.top || activeRect.bottom > listRect.bottom) {
    list.scrollTop +=
      activeRect.top - listRect.top - list.clientHeight / 2 + activeRect.height / 2;
  }
}

function render(): void {
  const focusKey =
    document.activeElement instanceof HTMLElement ? document.activeElement.dataset.focusKey : undefined;
  const html = renderAppShell();
  // 战斗动态效果只随下一次渲染播放一次，避免后续点击/重绘重复触发。
  ui.battleFx = null;
  // 旧的动态效果层先移除：这样本次 HTML 中的新效果层会被当作新节点插入并重新播放动画，
  // 同时避免旧效果层被 DOM 同步误复用。
  for (const oldFx of Array.from(root.querySelectorAll('.board-fx-layer'))) oldFx.remove();
  // 原地更新 DOM（不整体 innerHTML 重建）：低性能设备不再因整页重绘而闪黑，
  // 输入框焦点、滚动位置与正在进行的动画也能保留。
  morphHtml(root, html);
  restoreFocus(focusKey);
  scrollLogsToBottom();
  scrollReplayTimelineToCurrent();
}

export function startApp(mount: HTMLElement): void {
  root = mount;
  root.addEventListener('click', handleClick);
  root.addEventListener('input', handleInput);
  root.addEventListener('change', handleChange);
  document.addEventListener('keydown', handleKeydown);
  if (aiTimer !== null) {
    window.clearTimeout(aiTimer);
    aiTimer = null;
  }
  if (schroTimer !== null) {
    window.clearTimeout(schroTimer);
    schroTimer = null;
  }
  if (staffTimer !== null) {
    window.clearTimeout(staffTimer);
    staffTimer = null;
  }
  clearFinalTimer();
  clearTutorialTimer();
  tutorial = null;
  aiRunId += 1;
  schroRunId += 1;
  staffRunId += 1;
  game = null;
  lastConfig = null;
  schroGame = null;
  lastSchroConfig = null;
  staffGame = null;
  lastStaffConfig = null;
  staffViewerId = null;
  ui = createInitialUiState();
  render();
  void loadSharedReplayFromLocation();
}
