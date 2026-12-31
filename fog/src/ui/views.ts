/** 页面视图：全部为纯函数（状态 → HTML 字符串），由 app.ts 统一挂载与事件委托。 */

import {
  AiDifficulty,
  BOARD_SIZE,
  COL_LETTERS,
  Coord,
  DIRECTIONS,
  DUEL_SIZE,
  Direction,
  GameState,
  LineType,
  LogEntry,
  MAX_BOARD_SIZE,
  MIN_BOARD_SIZE,
  SEARCH_AREA_LIMIT,
  SHOUT_NORMAL_ATTACKS_REQUIRED,
  VICTORY_POINTS_TO_WIN,
  PlayerState,
  ReplayPlayerSnapshot,
  ReplaySnapshot,
  ReplayStepKind,
  SkillId,
  activePosition,
  coordKey,
  coordsEqual,
  coordsInCol,
  coordsInRow,
  formatCoord,
  getCurrentPicker,
  getCurrentPlayer,
  getDuelOrderedPlayers,
  getPlayer,
  getPlayerIndex,
  getTurnOrderedPlayers,
  isValidBoardSize,
  quadrantOf,
} from '../engine/state';
import { canUseFootStrengthTwo, getMoveDestinations, maxConsecutiveLe } from '../engine/moveRules';
import {
  getBowTargets,
  getCrushTargets,
  getGoldenBladeTargets,
  getHeavyStrikeTargets,
  getNormalAttackTargets,
  getSpikeTargets,
} from '../engine/attackRules';
import { lineLabel } from '../engine/infoRules';
import {
  classicCurrentRoundNumber,
  getActiveBoardMarks,
  getClassicShrinkLeader,
  hasClassicWalkTwoPath,
  isClassicTwoByTwoBoard,
  nextClassicShrinkCells,
  nextClassicShrinkLeaderTurnNumber,
  nextClassicShrinkRoundNumber,
  shouldWarnClassicShrink,
} from '../engine/turnEngine';
import {
  SKILL_ORDER,
  SKILLS,
  STAFF_SKILL_IDS,
  formatSkillUses,
  getPlayerSkillUses,
  hasPassiveSkill,
  isPassiveSkill,
  playerHasSkill,
  requiredVictoryPointsFor,
} from '../engine/skillRules';
import type { GameMode, UiState } from './types';
import type { SchrodingerState } from '../engine/schrodinger';
import { SCHRODINGER_SKILL_POOL } from '../engine/schrodinger';
import type { StaffState } from '../engine/staff';
import { CHANGELOG, CURRENT_VERSION, RULES_VERSION } from './changelog';
import { escapeHtml, cx } from './dom';
import { icon, SKILL_ICONS, type IconName } from './icons';
import { renderSkillGuideModal } from './skillGuide';
import { renderSchrodingerRulesModal } from './schrodingerViews';
import { renderStaffRulesModal, staffSkillDescription } from './staffViews';
import { colorVars, tokenMarkup } from './theme';
import {
  type BoardHighlight,
  type BoardPublicMarks,
  type HighlightTone,
  type InfoBoardHighlight,
  renderFinalRevealBoard,
  renderInfoHighlightLayer,
  renderPickBoard,
  renderRefereeBoard,
  renderReplayBoard,
  renderTurnBoard,
  replayMarksForSnapshot,
} from './board';
import { buildReplayBattleFx, isReplayDuelSnapshot } from './replayFx';
import {
  renderReplayDetailModal,
  replayPlayerTypeLabel,
} from './replayDetail';

// ---------------------------------------------------------------------------
// 通用片段
// ---------------------------------------------------------------------------

/** 品牌徽记「雾里棋」：雾中棋盘、流动雾线与一点暖灯。 */
function brandSigil(): string {
  return `
    <span class="brand-mark" aria-hidden="true">
      <svg class="brand-sigil" viewBox="0 0 44 44" focusable="false">
        <defs>
          <linearGradient id="wuliMist" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#e6fff8" />
            <stop offset="1" stop-color="#5fd6c4" />
          </linearGradient>
          <radialGradient id="wuliLamp" cx="0.38" cy="0.32" r="0.8">
            <stop offset="0" stop-color="#fff4d6" />
            <stop offset="0.55" stop-color="#f2c879" />
            <stop offset="1" stop-color="#c48a3c" />
          </radialGradient>
        </defs>
        <rect x="1.5" y="1.5" width="41" height="41" rx="12.5" fill="#0a2429" stroke="rgba(159,216,207,.34)" stroke-width="1" />
        <g stroke="rgba(159,216,207,.26)" stroke-width="1" stroke-linecap="round" opacity=".8">
          <path d="M13 14.5h18M13 21h18M13 27.5h18M18.5 11v20M25.5 11v20" />
        </g>
        <path d="M5.5 27.5c4.6-3.8 8.4 1.8 13.2-.8 4.8-2.6 7.6 1.4 11.4-1.4 2.8-2 5.4-1.6 8.4-.6" fill="none" stroke="url(#wuliMist)" stroke-width="2.2" stroke-linecap="round" />
        <path d="M7 33.2c4-2.7 7.8 1 11.8-.8 4-1.8 7 .8 10.6-.8" fill="none" stroke="#9fd8cf" stroke-width="1.25" stroke-linecap="round" opacity=".5" />
        <circle cx="27" cy="18" r="8.4" fill="none" stroke="rgba(242,200,121,.32)" stroke-width="1" />
        <circle cx="27" cy="18" r="5" fill="url(#wuliLamp)" />
      </svg>
    </span>
  `;
}

/** 单人模式：全场只有一名人类玩家，其余座位都是 AI（无需交接设备或隐藏棋盘）。 */
export function isSinglePlayerGame(game: GameState): boolean {
  return game.players.filter((player) => !player.isAi).length === 1;
}

/** 仅剩 AI 玩家：所有存活玩家均为 AI（含全 AI 对局，以及人类玩家全部淘汰后）。 */
export function isClassicAiOnly(game: GameState): boolean {
  const alive = game.players.filter((player) => player.alive);
  return alive.length > 0 && alive.every((player) => player.isAi);
}

/** 单人模式下的短暂提示条（固定在被左上/顶部、不遮挡棋盘与操作，由 app.ts 定时自动消失）。 */
export function renderNotice(ui: UiState): string {
  if (!ui.notice) return '';
  return `
    <div class="mode-notice" role="status" aria-live="polite">
      <span class="mode-notice-icon" aria-hidden="true">${icon('check')}</span>
      <span>${escapeHtml(ui.notice)}</span>
    </div>
  `;
}

function phaseLabel(game: GameState): string {
  if (game.phase === 'picking') return '秘密选位';
  if (game.phase === 'normal') return '正常回合';
  if (game.phase === 'duel') return game.duel?.stage === 'picking' ? '死斗选位' : '死斗进行中';
  return '对局结束';
}

function errorHtml(error: string | null): string {
  if (!error) return '';
  return `<div class="inline-error" role="alert">${icon('alert')}<span>${escapeHtml(error)}</span></div>`;
}

function targetKey(coord: Coord | null): string | null {
  return coord ? coordKey(coord) : null;
}

/** 取当前棋盘（主棋盘 / 死斗 2×2）仍在显示期内（一轮内）的公开临时标记。 */
function boardMarksFor(game: GameState, scope: 'main' | 'duel'): BoardPublicMarks | undefined {
  const marks = getActiveBoardMarks(game).filter((mark) => mark.scope === scope);
  if (marks.length === 0) return undefined;
  const attacks = new Set<string>();
  const curses = new Set<string>();
  const deaths = new Map<string, Array<{ name: string; seatIndex: number }>>();
  for (const mark of marks) {
    const key = coordKey(mark.coord);
    if (mark.kind === 'attack') {
      attacks.add(key);
    } else if (mark.kind === 'curse') {
      curses.add(key);
    } else if (mark.playerId) {
      const player = getPlayer(game, mark.playerId);
      if (!player) continue;
      const list = deaths.get(key) ?? [];
      list.push({ name: player.name, seatIndex: getPlayerIndex(game, player.id) });
      deaths.set(key, list);
    }
  }
  if (attacks.size === 0 && curses.size === 0 && deaths.size === 0) return undefined;
  return { attacks, curses, deaths };
}

function boardMarksLegendHtml(marks: BoardPublicMarks | undefined): string {
  if (!marks) return '';
  const parts: string[] = [];
  if (marks.attacks.size > 0) parts.push('<span class="board-legend-item"><i class="legend-x">×</i> 被攻击的格子</span>');
  if (marks.curses.size > 0) parts.push('<span class="board-legend-item"><i class="legend-curse"></i> 被诅咒的格子</span>');
  if (marks.deaths.size > 0) parts.push('<span class="board-legend-item"><i class="legend-fallen"></i> 阵亡玩家公开位置</span>');
  if (parts.length === 0) return '';
  return `<div class="board-mark-legend" role="note">${parts.join('')}<small>仅显示一轮</small></div>`;
}

/** 玩家拥有的技能及次数描述（自己：真实全部技能；用于侧栏/面板）。 */
function ownedSkillNames(player: PlayerState): string {
  return player.skills
    .map((entry) => {
      const uses = entry.usesLeft === null ? '∞' : `${entry.usesLeft}`;
      return `${SKILLS[entry.skillId].name}(${uses})`;
    })
    .join(' · ');
}

/** 公开已知技能（以及是否存在未知秘密学习）描述；用于其他玩家列表/裁判面板。 */
function publicSkillSummary(player: PlayerState): string {
  const known = player.publicSkills.map((skillId) => SKILLS[skillId].name).join(' / ');
  const hidden = player.secretLearnCount > 0 ? `${known ? `${known} + ` : ''}未知技能/强化×${player.secretLearnCount}` : known;
  return hidden || '未知技能';
}



const DIRECTION_META: Record<Direction, { arrow: string; name: string }> = {
  up: { arrow: '↑', name: '上' },
  right: { arrow: '→', name: '右' },
  down: { arrow: '↓', name: '下' },
  left: { arrow: '←', name: '左' },
};

function directionText(direction: Direction): string {
  return `${DIRECTION_META[direction].arrow} ${DIRECTION_META[direction].name}`;
}

function activeSkillShortDesc(skillId: SkillId): string {
  switch (skillId) {
    case 'flashlight':
      return '公开一行或一列上所有存活玩家的位置';
    case 'heavyStrike':
      return '攻击周围一圈 8 格 · 公开自己位置与结果';
    case 'goldenBlade':
      return '攻击斜对角相邻 1 格 · 公开日志不显示技能名';
    case 'bow':
      return '攻击场上任意一格';
    case 'curse':
      return '诅咒任意格：其他玩家各扣 0.5；独自在目标格则自扣 0.5';
    case 'sprint':
      return '至多移动 6 格 · 不公开出发位置与落点';
    case 'stun':
      return '仅双人：对方跳过 2 回合，自己获得 2 个额外回合';
    case 'spikes':
      return '攻击十字距离 1~2 的 8 格 · 公开自己位置与结果';
    case 'crush':
      return '选一个方向，攻击距离 1~3 的格子 · 公开攻击格与结果';
    case 'invincible':
      return '立即免疫伤害，连续 5 个自己的回合';
    case 'domain':
      return '3×3 内所有玩家进入 2×2 死斗；仅自己则扣 0.5';
    default:
      return SKILLS[skillId].tagline;
  }
}

function debugRefereeButton(focusKey: string): string {
  return `
    <button
      type="button"
      class="btn btn-debug btn-sm"
      data-action="open-referee"
      data-focus-key="${focusKey}"
      aria-label="打开裁判面板（调试模式 · 对局中公开）"
      title="调试模式 · 对局中公开查看完整裁判信息"
    >
      ${icon('referee')}<span>裁判面板</span>
      <em class="debug-mini-tag">DEBUG</em>
    </button>`;
}

export function renderTopbar(
  game: GameState | SchrodingerState | StaffState | null,
  ui: UiState,
): string {
  let right = '';
  const schro = !!game && 'mode' in game && game.mode === 'schrodinger';
  const staff = !!game && 'mode' in game && game.mode === 'staff';

  if (ui.screen === 'setup') {
    right = `
      <button
        type="button"
        class="version-pill version-pill--action"
        data-action="open-changelog"
        data-focus-key="open-changelog"
        aria-label="查看版本更新日志"
        aria-haspopup="dialog"
        title="版本更新日志（当前 ${CURRENT_VERSION}）"
      >
        ${icon('history')}
        <span>${CURRENT_VERSION} · 更新日志</span>
        <i class="version-pill-dot" aria-hidden="true"></i>
      </button>
    `;
  } else if (game && (ui.screen === 'turn' || ui.screen === 'reveal' || ui.screen === 'result')) {
    const status =
      ui.screen === 'result' || ui.screen === 'reveal'
        ? '对局结束'
        : staff
          ? `制杖模式 · 第 ${game.turnNumber} 回合`
          : schro
            ? `薛定谔模式 · 第 ${game.turnNumber} 回合`
            : game.phase === 'duel'
              ? `死斗 · 第 ${game.turnNumber} 回合`
              : `第 ${game.turnNumber} 回合`;
    const debugTag = game.debugMode
      ? `<span class="debug-chip" title="调试模式已开启">DEBUG</span>`
      : '';
    const modeTag = staff
      ? '<span class="mode-chip">制杖</span>'
      : schro
        ? '<span class="mode-chip">薛定谔</span>'
        : '';
    const replayButton =
      ui.screen === 'result'
        ? `
      <button
        type="button"
        class="btn btn-primary btn-sm"
        data-action="open-replay"
        data-focus-key="top-replay"
        aria-label="打开对局回放"
        title="对局结束 · 查看完整对局回放"
      >
        ${icon('play')}<span>对局回放</span>
      </button>`
        : '';
    // 普通对局只在结算页公开裁判面板；调试模式对局中即可随时打开。
    const canOpenReferee = ui.screen === 'result' || game.debugMode;
    const refereeButton = canOpenReferee
      ? game.debugMode && ui.screen !== 'result'
        ? debugRefereeButton('top-referee')
        : `
      <button
        type="button"
        class="btn btn-ghost btn-sm"
        data-action="open-referee"
        data-focus-key="top-referee"
        aria-label="打开裁判面板（对局已结束，可公开查看）"
        title="对局结束 · 公开查看机器裁判记录"
      >
        ${icon('referee')}<span>裁判面板</span>
      </button>`
      : '';
    right = `
      <div class="topbar-status"><span class="status-dot"></span><span>${status}</span>${modeTag}${debugTag}</div>
      ${replayButton}
      ${refereeButton}
    `;
  } else if (game && ui.screen === 'pick') {
    const isDuelPick = !schro && !staff && game.phase === 'duel' && game.duel?.stage === 'picking';
    right = `
      <span class="topbar-phase">${icon('lock')} ${isDuelPick ? '死斗选位中' : '秘密选位中'}</span>
      ${game.debugMode ? debugRefereeButton('top-referee') : ''}
    `;
  }

  return `
    <header class="topbar">
      <div class="brand">
        ${brandSigil()}
        <div class="brand-text">
          <span class="brand-name">雾里棋</span>
          <span class="brand-sub">MIST-VEILED BOARD · 机器裁判</span>
        </div>
      </div>
      <div class="topbar-right">${right}</div>
    </header>
  `;
}

function renderLogItem(entry: LogEntry, latest: boolean): string {
  const turnLabel = entry.turn === 0 ? '选位' : `T${entry.turn}`;
  return `
    <li class="log-item log-item--${entry.kind}${latest ? ' is-latest' : ''}">
      <span class="log-turn">${turnLabel}</span>
      <p>${escapeHtml(entry.text)}</p>
    </li>
  `;
}

function renderLogCard(game: GameState, variant: 'turn' | 'result'): string {
  const entries = game.publicLog;
  const list = entries.length
    ? `<ol class="log-list">${entries.map((entry, index) => renderLogItem(entry, index === entries.length - 1)).join('')}</ol>`
    : `<p class="empty-note">暂无公开记录。</p>`;
  return `
    <section class="log-column">
      <div class="panel log-card${variant === 'result' ? ' log-card--result' : ''}">
        <div class="panel-title-row">
          <h3>${icon('eye')} 公开日志</h3>
          <span class="log-count">${entries.length} 条 · 所有人可见</span>
        </div>
        <div class="log-scroll" data-log-scroll tabindex="0" aria-label="公开日志">${list}</div>
      </div>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// 设置页
// ---------------------------------------------------------------------------

function renderHeroVisual(mode: GameMode): string {
  const cells = Array.from({ length: 36 }, (_, index) => {
    const row = Math.floor(index / 6);
    const col = index % 6;
    if (row === 2 && col === 2) {
      return `<span class="mv-cell mv-cell--self">${tokenMarkup('你', 0, { size: 'sm', self: true })}</span>`;
    }
    if ([4, 13, 26, 31].includes(index)) {
      return `<span class="mv-cell mv-cell--unknown">?</span>`;
    }
    if (row === 2 && (col === 3 || col === 4)) {
      return `<span class="mv-cell mv-cell--beam"></span>`;
    }
    return `<span class="mv-cell"></span>`;
  }).join('');
  const modeLabel = mode === 'staff' ? '制杖' : mode === 'schrodinger' ? '薛定谔' : '经典';

  // v3.2：原「雾中藏子」图案美术改为新手教程入口——整块棋盘插画可点击进入当前模式的互动教程。
  return `
    <button
      type="button"
      class="hero-visual hero-visual--tutorial"
      data-action="open-tutorial"
      data-focus-key="open-tutorial"
      aria-label="新手教程：点击进入${modeLabel}模式互动教学"
      title="进入${modeLabel}模式新手教程"
    >
      <span class="mv-board" aria-hidden="true">${cells}</span>
      <span class="mv-caption mv-caption--tutorial">
        <span class="mv-tutorial-badge">${icon('sparkles')} 新手教程</span>
        <b class="mv-tutorial-title">点击进入${modeLabel}模式互动教学</b>
        <span class="mv-tutorial-sub">先看演示，再亲手操作一遍</span>
        <span class="mv-tutorial-meta">${icon('users')} 含普通操作 · 全部技能 · 死亡结算 · 多人模式</span>
      </span>
      <span class="mv-tutorial-arrow" aria-hidden="true">${icon('arrowRight')}</span>
    </button>
  `;
}

const AI_DIFFICULTY_META: Record<AiDifficulty, { label: string; desc: string }> = {
  easy: {
    label: '简单',
    desc: '新手雾行者：出手较随性，偶尔会错过良机；也会在安全时尝试呐喊与领取击杀奖励。',
  },
  normal: {
    label: '普通',
    desc: '雾中棋客：会按公开线索搜区、查行列，常规局面下能稳定判断攻防、领取击杀奖励并在安全时呐喊攒分。',
  },
  hard: {
    label: '困难',
    desc: '雾中棋手：会评估对手威胁与击杀收益、规避危险落位，并判断何时呐喊、秘密学习哪个技能最有利。',
  },
};

const AI_DIFFICULTY_ORDER: readonly AiDifficulty[] = ['easy', 'normal', 'hard'];

export function renderSetupView(ui: UiState): string {
  const { count, entries } = ui.setup;
  const mode: GameMode = ui.setup.mode;
  const isSchro = mode === 'schrodinger';
  const isStaff = mode === 'staff';
  const fixedHardAi = isSchro || isStaff;
  const modeLabel = isStaff ? '制杖' : isSchro ? '薛定谔' : '经典';
  const difficulty = ui.setup.difficulty;
  const debugMode = ui.setup.debug;
  const boardSize = ui.setup.boardSize;
  const previewSize = isValidBoardSize(boardSize) ? boardSize : null;
  const boardSizeInputValue = Number.isFinite(boardSize) ? String(boardSize) : '';
  const boardSizeText = isStaff ? '3×3' : previewSize ? `${previewSize}×${previewSize}` : '?×?';
  const availableSkills = isStaff
    ? []
    : isSchro
      ? SCHRODINGER_SKILL_POOL.filter((skillId) => count === 2 || skillId !== 'stun')
      : SKILL_ORDER.filter((skillId) => count === 2 || skillId !== 'stun');
  const countChoices = isStaff ? [2, 3, 4] : isSchro ? [2, 3, 4, 5, 6, 7, 8] : [2, 3, 4, 5, 6];

  const playerRows = entries
    .slice(0, count)
    .map((entry, index) => {
      const seat = index;
      const skill = SKILLS[entry.skillId];
      return `
        <div class="setup-player" data-seat="${seat}" style="${colorVars(seat)}">
          <div class="setup-token" data-token-for="${seat}">
            ${tokenMarkup(entry.name, seat, { size: 'md', title: `玩家 ${index + 1}` })}
          </div>
          <div class="setup-fields">
            <div class="setup-input-row">
              <label class="sr-only" for="setup-name-${index}">玩家 ${index + 1} 的名字</label>
              <input
                id="setup-name-${index}"
                class="input name-input"
                type="text"
                maxlength="12"
                autocomplete="off"
                spellcheck="false"
                placeholder="玩家 ${index + 1}"
                value="${escapeHtml(entry.name)}"
                data-setup-name="${index}"
              />
              ${
                isStaff
                  ? `<span class="staff-fixed-skills" aria-label="玩家 ${index + 1} 的固定技能">
                      ${STAFF_SKILL_IDS.map(
                        (sid) =>
                          `<span class="staff-fixed-skill" title="${escapeHtml(staffSkillDescription(sid))}">${icon(SKILL_ICONS[sid])}<span>${escapeHtml(SKILLS[sid].name)}</span><small>∞</small></span>`,
                      ).join('')}
                    </span>`
                  : isSchro
                    ? `<span class="schro-skill-selects" aria-label="玩家 ${index + 1} 的三个技能">
                        ${entry.schroSkillIds
                          .map(
                            (skillId, slot) => `
                              <label class="sr-only" for="setup-schro-skill-${index}-${slot}">玩家 ${index + 1} 的技能 ${slot + 1}</label>
                              <select
                                id="setup-schro-skill-${index}-${slot}"
                                class="input select skill-select schro-skill-select"
                                data-setup-schro-skill-index="${index}"
                                data-setup-schro-skill-slot="${slot}"
                                title="技能 ${slot + 1}（三个技能必须互不相同）"
                              >
                                ${availableSkills
                                  .map(
                                    (sid) =>
                                      `<option value="${sid}"${sid === skillId ? ' selected' : ''}>${slot + 1}. ${SKILLS[sid].name}</option>`,
                                  )
                                  .join('')}
                              </select>`,
                          )
                          .join('')}
                      </span>`
                    : `<label class="sr-only" for="setup-skill-${index}">玩家 ${index + 1} 的技能</label>
                      <select id="setup-skill-${index}" class="input select skill-select" data-setup-skill="${index}">
                        ${availableSkills
                          .map(
                            (skillId) =>
                              `<option value="${skillId}"${skillId === entry.skillId ? ' selected' : ''}>${SKILLS[skillId].name} · ${SKILLS[skillId].tagline}</option>`,
                          )
                          .join('')}
                      </select>`
              }
              <label class="sr-only" for="setup-controller-${index}">玩家 ${index + 1} 的控制方式</label>
              <select
                id="setup-controller-${index}"
                class="input select controller-select${entry.controller === 'ai' ? ' is-ai' : ''}"
                data-setup-controller="${index}"
                title="控制方式：本地人类玩家或${fixedHardAi ? '困难' : ''} AI"
              >
                <option value="human"${entry.controller === 'human' ? ' selected' : ''}>人类</option>
                <option value="ai"${entry.controller === 'ai' ? ' selected' : ''}>AI</option>
              </select>
            </div>
            <p class="setup-skill-desc" data-skill-desc="${index}">${
              isStaff
                ? '固定技能：诅咒 / 制杖 / 拆杖（均无限制）。'
                : isSchro
                  ? '选择 3 个不同技能（可多被动；眩晕仅双人模式可选；薛定谔模式无领域与击杀奖励）。'
                  : escapeHtml(skill.description)
            }</p>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="page setup-page">
      <div class="setup-top">
        <section class="hero">
          <div class="eyebrow">${icon(isStaff ? 'craftStaff' : 'sparkles')} ${isStaff ? '2–4 人 · 3×3 高度棋盘 · 制杖模式' : isSchro ? '2–8 人 · 单屏共享 · 薛定谔模式' : '2–6 人 · 本地热座 · 雾中藏子'}</div>
          <div class="hero-title-row">
            <h1 class="hero-title">
              <span class="hero-title-glyph hero-title-glyph--mist">雾</span>
              <span class="hero-title-glyph hero-title-glyph--mid">里</span>
              <span class="hero-title-glyph hero-title-glyph--accent">棋</span>
            </h1>
            <button
              type="button"
              class="rules-fab"
              data-action="open-rules"
              data-focus-key="open-rules"
              aria-label="查看规则介绍"
              aria-haspopup="dialog"
              title="规则介绍"
            >
              <span class="rules-fab-ring" aria-hidden="true"></span>
              <span class="rules-fab-mark" aria-hidden="true">?</span>
            </button>
          </div>
          <div class="mode-switch mode-switch--three" role="group" aria-label="选择游戏模式">
            <button type="button" class="${cx('mode-btn', !isSchro && !isStaff && 'is-active')}" data-action="set-mode" data-mode="classic" data-focus-key="mode-classic" aria-pressed="${!isSchro && !isStaff}">
              <span class="mode-btn-icon">${icon('sparkles')}</span>
              <span><b>经典模式</b><small>秘密选位 · 击杀奖励 · 领域死斗</small></span>
            </button>
            <button type="button" class="${cx('mode-btn', isSchro && 'is-active')}" data-action="set-mode" data-mode="schrodinger" data-focus-key="mode-schrodinger" aria-pressed="${isSchro}">
              <span class="mode-btn-icon">${icon('eye')}</span>
              <span><b>薛定谔模式</b><small>无初始坐标 · 手动报告 · 缩圈</small></span>
            </button>
            <button type="button" class="${cx('mode-btn', isStaff && 'is-active')}" data-action="set-mode" data-mode="staff" data-focus-key="mode-staff" aria-pressed="${isStaff}">
              <span class="mode-btn-icon">${icon('craftStaff')}</span>
              <span><b>制杖模式</b><small>3×3 · 制杖拆杖 · 高度</small></span>
            </button>
          </div>
          ${
            isStaff
              ? `
                <p class="hero-lead">在 3×3 的雾中棋盘上，用杖堆出高度，也埋下拆杖的杀机。</p>
                <p class="hero-desc">
                  2~4 人秘密选位；每人固定拥有「诅咒」「制杖」「拆杖」，全部无限制。每格的杖数与归属公开，高度决定移动与攻击：
                  在空地制杖会暴露并逼出站在其上的其他玩家；拆杖能清空高度 ≥ 2 的整格并杀死站在上面的所有人。
                </p>
                <div class="hero-chips">
                  <span class="hero-chip">${icon('grid')} 固定 3×3 棋盘</span>
                  <span class="hero-chip">${icon('users')} 2~4 人 · 秘密选位</span>
                  <span class="hero-chip">${icon('craftStaff')} 固定 3 技能 ∞</span>
                  <span class="hero-chip">${icon('eye')} 高度与归属公开</span>
                  <span class="hero-chip">${icon('sparkles')} 困难 AI · 信息对称</span>
                </div>
                <div class="hero-points">
                  <div class="hero-point">
                    <span class="hero-point-icon">${icon('craftStaff')}</span>
                    <div><b>制杖堆高，拆杖清场</b><p>制杖在脚下或周围 8 格 +1 根自己的杖；空地上的其他玩家会被公开坐标并强制「了」；拆杖可选择任意高度 ≥ 2 的格子，清空全部杖并杀死站在上面的所有人（包括自己）。</p></div>
                  </div>
                  <div class="hero-point">
                    <span class="hero-point-icon">${icon('normalAttack')}</span>
                    <div><b>高度决定移动与攻击</b><p>只能停留在空地或拥有自己杖的格子上；每步至多把高度提升 1 格；普通攻击只能打自己或上下左右相邻且高度不高于自己的格子；活到最后者获胜。</p></div>
                  </div>
                </div>`
              : isSchro
              ? `
                <p class="hero-lead">没有初始坐标，只有可能位置集合。</p>
                <p class="hero-desc">
                  在 ${boardSizeText} 的雾中棋盘上进行报告推理：开局不选点，每人选择 3 个不同技能；每次行动由信息所有者自己报告，
                  系统检验报告是否自洽（不自洽扣 0.5 血并重报）；第 9 轮开始前开始缩圈，最终缩到中央 2×2。
                </p>
                <div class="hero-chips">
                  <span class="hero-chip">${icon('grid')} ${boardSizeText} 棋盘（4/6/8/10）</span>
                  <span class="hero-chip">${icon('users')} 2~8 人 · 单屏共享</span>
                  <span class="hero-chip">${icon('sparkles')} 每人 3 个不同技能</span>
                  <span class="hero-chip">${icon('eye')} 手动报告 · 自洽检验</span>
                  <span class="hero-chip">${icon('domain')} 缩圈到 2×2</span>
                </div>
                <div class="hero-points">
                  <div class="hero-point">
                    <span class="hero-point-icon">${icon('eye')}</span>
                    <div><b>没有真实坐标，只有可能集合</b><p>所有玩家看到同一屏幕；你的每句报告都必须与自己的可能位置集合自洽，由玩家自己计算与决策。</p></div>
                  </div>
                  <div class="hero-point">
                    <span class="hero-point-icon">${icon('domain')}</span>
                    <div><b>无领域 / 无击杀奖励；缩圈保证终局</b><p>击杀只淘汰对手；第 9 轮开始前首次缩圈，提前两轮预警；不在安全区则直接淘汰。</p></div>
                  </div>
                </div>`
              : `
                <p class="hero-lead">雾里看不见对手，也别让对手看见你。</p>
                <p class="hero-desc">
                  在 ${boardSizeText} 的雾中棋盘上秘密选位、试探、出手。机器裁判替你守住每一格秘密；
                  战场会从第 9 个自己的回合起逐层缩圈直到中央 2×2，留在被缩掉的格子上会被淘汰，
                  直到雾散，只剩最后一名存活者。
                </p>
                <div class="hero-chips">
                  <span class="hero-chip">${icon('grid')} ${boardSizeText} 雾中棋盘（可定制）</span>
                  <span class="hero-chip">${icon('domain')} 2×2 死斗 · 缩圈到 2×2</span>
                  <span class="hero-chip">${icon('le')} 6 种普通操作</span>
                  <span class="hero-chip">${icon('sparkles')} 15 种可选技能</span>
                  <span class="hero-chip">${icon('users')} AI 对手 · 信息对称</span>
                </div>
                <div class="hero-points">
                  <div class="hero-point">
                    <span class="hero-point-icon">${icon('lock')}</span>
                    <div><b>位置隐于雾中，日志公开</b><p>选位与移动隐于雾中，只有规则要求的信息才进入公开日志。</p></div>
                  </div>
                  <div class="hero-point">
                    <span class="hero-point-icon">${icon('normalAttack')}</span>
                    <div><b>一回合，一次行动；击杀可学技再动</b><p>普通操作或技能二选一；击杀玩家后秘密新增一个技能或叠加已有技能次数，并再行动一次；进行 1 次普通攻击后即可「呐喊」，连续呐喊攒满胜利点数（普通 3 点 / 眩晕 4 点）也能直接获胜；战场逐层缩圈到中央 2×2。</p></div>
                  </div>
                </div>`
          }
          ${renderHeroVisual(mode)}
        </section>

        <section class="panel setup-card" aria-labelledby="setup-title">
          <div class="panel-head">
            <div>
              <span class="eyebrow">雾起一局</span>
              <h2 id="setup-title">${isStaff ? '配置玩家（技能固定）' : '配置玩家与技能'}</h2>
            </div>
            <span class="count-badge">${count} 人局 · ${modeLabel}</span>
          </div>

          <div class="field-block">
            <span class="field-label" id="count-label">玩家人数</span>
            <div class="segmented segmented--count" role="group" aria-labelledby="count-label" style="grid-template-columns:repeat(${countChoices.length},1fr)">
              ${countChoices
                .map(
                  (n) => `
                    <button
                      type="button"
                      class="${cx('seg-btn', n === count && 'is-active')}"
                      data-action="set-count"
                      data-count="${n}"
                      data-focus-key="count-${n}"
                      aria-pressed="${n === count}"
                    >${n}</button>
                  `,
                )
                .join('')}
            </div>
          </div>

          <div class="field-block board-size-block">
            <div class="field-label-row">
              <label class="field-label" for="${isStaff ? 'staff-board-size-note' : 'setup-board-size'}">棋盘大小</label>
              <small class="field-hint">${isStaff ? '制杖模式固定为 3×3' : `${MIN_BOARD_SIZE} ~ ${MAX_BOARD_SIZE} 的偶数 · 默认 ${BOARD_SIZE}×${BOARD_SIZE}`}</small>
            </div>
            ${
              isStaff
                ? `<div class="staff-fixed-board" id="staff-board-size-note"><b>3 × 3</b><span>固定棋盘，不可更改</span></div>
                   <p class="field-hint board-size-note">每一格都可叠加任意玩家的杖，杖数即该格高度（高度公开）。</p>`
                : `<div class="board-size-row">
                    <input
                      id="setup-board-size"
                      class="input board-size-input"
                      type="number"
                      min="${MIN_BOARD_SIZE}"
                      max="${MAX_BOARD_SIZE}"
                      step="2"
                      inputmode="numeric"
                      autocomplete="off"
                      value="${boardSizeInputValue}"
                      data-setup-board-size
                      data-focus-key="board-size"
                      aria-describedby="board-size-preview"
                    />
                    <span class="board-size-x" aria-hidden="true">×</span>
                    <span class="board-size-preview" id="board-size-preview" data-board-size-preview>${boardSizeText} 棋盘</span>
                  </div>
                  <p class="field-hint board-size-note">仅支持偶数（${MIN_BOARD_SIZE}/${MIN_BOARD_SIZE + 2}/${MIN_BOARD_SIZE + 4}/${MAX_BOARD_SIZE}）；${isSchro ? '薛定谔模式会逐层缩圈直到中央 2×2（4×4 也会继续缩圈）。' : '主棋盘按 N×N 生成，死斗地图固定 2×2。'}</p>`
            }
          </div>

          <div class="field-block ai-difficulty-block">
            <div class="field-label-row">
              <span class="field-label" id="ai-difficulty-label">AI 难度</span>
              <small class="field-hint">${isStaff ? '制杖模式固定为困难' : isSchro ? '薛定谔模式固定为困难' : '仅对 AI 座位生效'}</small>
            </div>
            ${
              fixedHardAi
                ? `<div class="schro-ai-fixed">${icon('sparkles')} <span>${
                    isStaff
                      ? '<b>困难 AI</b>（唯一难度）：与人类信息对称，只依据公开的杖与归属、公开日志与公开事件维护的对手可能位置集合，以及自己的真实位置与血量行动。'
                      : '<b>困难 AI</b>（唯一难度）：与所有玩家掌握完全相同的信息，只依据公开报告推导可能位置集合，并自动选择自洽且有利的报告与行动。'
                  }</span></div>`
                : `<div class="segmented ai-difficulty-seg" role="group" aria-labelledby="ai-difficulty-label">
                    ${AI_DIFFICULTY_ORDER.map(
                      (level) => `
                        <button
                          type="button"
                          class="${cx('seg-btn', 'ai-diff-btn', difficulty === level && 'is-active')}"
                          data-action="set-ai-difficulty"
                          data-difficulty="${level}"
                          data-focus-key="ai-difficulty-${level}"
                          aria-pressed="${difficulty === level}"
                        >${AI_DIFFICULTY_META[level].label}</button>
                      `,
                    ).join('')}
                  </div>
                  <p class="ai-difficulty-desc">${AI_DIFFICULTY_META[difficulty].desc}</p>`
            }
          </div>

          <div class="field-block debug-block">
            <div class="field-label-row">
              <span class="field-label" id="debug-mode-label">调试模式</span>
              <small class="field-hint">测试用 · 默认关闭</small>
            </div>
            <button
              type="button"
              class="debug-toggle${debugMode ? ' is-on' : ''}"
              data-action="toggle-debug"
              data-focus-key="toggle-debug"
              aria-labelledby="debug-mode-label"
              aria-pressed="${debugMode}"
            >
              <span class="debug-switch" aria-hidden="true"><i></i></span>
              <span class="debug-toggle-text">
                <b>${debugMode ? '调试模式已开启' : '调试模式已关闭'}</b>
                <small>开启后：对局中公开裁判面板；人类玩家可连续行动多次，直到点击「确认结束回合」才交给下一位（AI 仍按正常单步行动）。</small>
              </span>
            </button>
          </div>

          <div class="setup-players">${playerRows}</div>

          ${errorHtml(ui.error)}

          <div class="setup-foot">
            ${
              isStaff
                ? `<p class="setup-note">${icon('info')}<span>制杖模式：2~4 人、固定 3×3 棋盘；每人固定拥有诅咒 / 制杖 / 拆杖（均无限制）。只能停在空地或自己的杖格；每步至多 +1 高度；普通攻击只能打不高于自己的相邻格；制杖可在空地暴露并逼出其他玩家；拆杖清空高度 ≥ 2 的格子并杀死站在上面的所有人；诅咒伤害为 1/初始人数（2 人 0.5、3 人 1/3、4 人 0.25）。</span></p>
                   <p class="setup-note setup-note--ai">${icon('users')}<span>AI 固定为困难难度，与人类信息对称：只读取公开的杖与归属、公开日志、自己的真实位置与血量；初始位置按随机顺序秘密选择（AI 自动选位）。</span></p>`
                : isSchro
                  ? `<p class="setup-note">${icon('info')}<span>薛定谔模式：没有初始坐标，只有公开报告约束下的可能位置集合；所有玩家同屏操作，没有热座交接。每人 3 个不同技能（可多被动，眩晕仅双人）；无领域、无击杀奖励。报告不自洽扣 0.5 血并重报；第 9 轮开始前首次缩圈，提前两轮预警，最终安全区 2×2。</span></p>
                     <p class="setup-note setup-note--ai">${icon('users')}<span>AI 固定为困难难度，所有玩家信息完全相同；AI 填写 3 个技能仍由你在这里选择。</span></p>`
                  : `<p class="setup-note">${icon('info')}<span>技能选择公开；初始位置按随机顺序秘密选择，可以重叠。选位顺序即行动顺序；「眩晕」仅双人局可选；棋盘大小可调（${MIN_BOARD_SIZE}~${MAX_BOARD_SIZE} 的偶数，默认 ${BOARD_SIZE}×${BOARD_SIZE}）。经典模式也会逐层缩圈到中央 2×2（首位存活玩家第 9 个自己的回合开始前首次缩圈，提前两轮预警）。</span></p>
                     <p class="setup-note setup-note--ai">${icon('users')}<span>AI 分为简单 / 普通 / 困难三档，均与人类信息对称：只读取公开日志、自己的位置与状态，不查看对手隐藏位置或裁判私记；轮到 AI 时会自动行动。</span></p>`
            }
            <button type="button" class="btn btn-primary btn-lg btn-block" data-action="start-game" data-focus-key="start-game">
              ${icon('play')} ${isStaff ? '开始制杖对局' : isSchro ? '开始薛定谔对局' : '开始对局'}
            </button>
          </div>
        </section>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// 隐私交接页
// ---------------------------------------------------------------------------

export function renderHandoffView(game: GameState, ui: UiState): string {
  if (!ui.handoff) return '';
  const player = getPlayer(game, ui.handoff.playerId);
  if (!player) return '';
  const seat = getPlayerIndex(game, ui.handoff.playerId);
  const isPick = ui.handoff.purpose === 'pick';
  const isDuelPick = isPick && game.phase === 'duel' && game.duel?.stage === 'picking';
  const isDuelTurn = !isPick && game.phase === 'duel' && !!game.duel;

  let eyebrow = '隐私交接 · 准备行动';
  let orderPosition = game.turnOrder.indexOf(player.id) + 1;
  let desc = `第 ${game.turnNumber} 回合，轮到你行动。点击按钮后才会显示你的位置与行动面板。`;
  let buttonText = '开始回合';
  let meta = `第 ${game.turnNumber} 回合 · 行动顺序第 ${orderPosition} 位`;

  if (isPick && isDuelPick && game.duel) {
    eyebrow = '隐私交接 · 死斗选位';
    orderPosition = game.duel.pickIndex + 1;
    desc = '轮到你秘密选择死斗初始站位（2×2 地图，可重叠）。请确认其他玩家看不到屏幕，再开始选位。';
    buttonText = '选择死斗站位';
    meta = `死斗选位第 ${orderPosition} 位 · 共 ${game.duel.order.length} 人`;
  } else if (isPick) {
    eyebrow = '隐私交接 · 秘密选位';
    orderPosition = game.pickIndex + 1;
    desc = '轮到你秘密选择初始位置。请确认其他玩家看不到屏幕，再开始选位。';
    buttonText = '开始选位';
    meta = `选位顺序第 ${orderPosition} 位 · 共 ${game.turnOrder.length} 人`;
  } else if (isDuelTurn && game.duel) {
    eyebrow = '隐私交接 · 死斗回合';
    orderPosition = game.duel.order.indexOf(player.id) + 1;
    desc = `死斗第 ${game.turnNumber} 回合，轮到你行动。点击按钮后才会显示你的死斗站位与行动面板；死斗中只能使用「了」「走 2 步」或普通攻击（不能进行搜区、查行列或呐喊）。`;
    buttonText = '开始死斗回合';
    meta = `死斗 · 第 ${game.turnNumber} 回合 · 行动顺序第 ${orderPosition} 位 / 共 ${game.duel.order.length} 人`;
  }

  return `
    <div class="handoff-screen" style="${colorVars(seat)}">
      <div class="handoff-bg" aria-hidden="true">
        <span class="handoff-orb handoff-orb--a"></span>
        <span class="handoff-orb handoff-orb--b"></span>
        <div class="handoff-grid"></div>
      </div>
      <div class="handoff-brand">
        ${brandSigil()}
        <span>雾里棋</span>
      </div>
      <section class="handoff-card" aria-labelledby="handoff-title">
        <div class="handoff-lock">${icon('lock')}</div>
        <span class="eyebrow">${eyebrow}</span>
        <h1 id="handoff-title">请将设备交给</h1>
        <div class="handoff-player">
          ${tokenMarkup(player.name, seat, { size: 'lg', title: player.name })}
          <span>${escapeHtml(player.name)}</span>
        </div>
        <p class="handoff-desc">${escapeHtml(desc)}</p>
        <div class="handoff-points">
          <span>${icon('eye')} 其他玩家请暂时移开视线</span>
          <span>${icon('lock')} 点击按钮前不显示任何私密信息</span>
        </div>
        <button
          type="button"
          class="btn btn-primary btn-lg btn-block"
          data-action="begin-handoff"
          data-focus-key="begin-handoff"
        >
          <span>我是 ${escapeHtml(player.name)} · ${buttonText}</span>${icon('arrowRight')}
        </button>
        <p class="handoff-meta">${meta}</p>
      </section>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// AI 自动行动遮罩（不显示任何私密信息）
// ---------------------------------------------------------------------------

export function renderAiView(game: GameState, ui: UiState): string {
  const step = ui.ai;
  if (!step) return '';
  const player = getPlayer(game, step.playerId);
  if (!player) return '';
  const seat = getPlayerIndex(game, step.playerId);
  const isDuelPick = game.phase === 'duel' && game.duel?.stage === 'picking';
  const isDuelTurn = game.phase === 'duel' && game.duel?.stage === 'active';

  let eyebrow = 'AI · 自动行动';
  let title = 'AI 正在思考行动…';
  let desc =
    'AI 只根据公开日志、自己的位置/技能/状态与公开揭示过的信息决策，不会读取对手隐藏位置或裁判私记。';
  let meta = `第 ${game.turnNumber} 回合`;

  if (step.purpose === 'pick') {
    if (isDuelPick && game.duel) {
      eyebrow = 'AI · 死斗秘密选位';
      title = 'AI 正在秘密选择死斗站位…';
      desc = '2×2 死斗站位不公开坐标；AI 只依据公开信息随机选择，不读取其他参与者的站位。';
      meta = `死斗选位第 ${game.duel.pickIndex + 1} 位 · 共 ${game.duel.order.length} 人`;
    } else {
      eyebrow = 'AI · 秘密选位';
      title = 'AI 正在秘密选择初始位置…';
      desc = '初始位置不会公开；AI 只根据自己的技能与公开信息随机选择，不读取其他玩家的位置。';
      meta = `选位顺序第 ${game.pickIndex + 1} 位 · 共 ${game.turnOrder.length} 人`;
    }
  } else if (isDuelTurn && game.duel) {
    eyebrow = 'AI · 死斗回合';
    title = 'AI 正在思考死斗行动…';
    desc =
      '死斗中只能使用「了」「走 2 步」或普通攻击（不能进行搜区、查行列或呐喊）；AI 只根据公开日志、自己的死斗位置与对对手位置的公开认知决策，不读取隐藏站位。';
    meta = `死斗 · 第 ${game.turnNumber} 回合 · 行动顺序 ${game.duel.currentIndex + 1}/${game.duel.order.length}`;
  } else {
    eyebrow = 'AI · 回合行动';
    title = 'AI 正在思考行动…';
    desc =
      'AI 只根据公开日志、自己的位置/技能/状态、公开揭示与公开推算出的信息决策，不会读取对手隐藏位置或裁判私记。';
    meta = `第 ${game.turnNumber} 回合 · 行动顺序 ${game.currentPlayerIndex + 1}/${game.turnOrder.length}`;
  }

  return `
    <div class="ai-screen" style="${colorVars(seat)}" role="status" aria-live="polite" aria-label="AI 玩家行动中">
      <div class="handoff-bg" aria-hidden="true">
        <span class="handoff-orb handoff-orb--a"></span>
        <span class="handoff-orb handoff-orb--b"></span>
        <div class="handoff-grid"></div>
      </div>
      <div class="handoff-brand">
        ${brandSigil()}
        <span>雾里棋</span>
      </div>
      <section class="ai-card">
        <div class="ai-avatar" aria-hidden="true">
          ${tokenMarkup(player.name, seat, { size: 'lg', title: player.name })}
        </div>
        <span class="eyebrow">${eyebrow}</span>
        <h1>${title}</h1>
        <div class="ai-player">
          ${tokenMarkup(player.name, seat, { size: 'sm', title: player.name })}
          <span>${escapeHtml(player.name)}</span>
          <em class="ai-chip">AI</em>
        </div>
        <p class="ai-desc">${desc}</p>
        <div class="ai-thinking" aria-hidden="true"><i></i><i></i><i></i></div>
        <p class="ai-meta">${meta}</p>
        <p class="ai-privacy">${icon('lock')} <span>不显示 AI 的私密状态；它只掌握与人类玩家相同的信息</span></p>
      </section>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// 秘密选位页
// ---------------------------------------------------------------------------

export function renderPickView(game: GameState, ui: UiState): string {
  const player = getCurrentPicker(game);
  if (!player) return '';
  const seat = getPlayerIndex(game, player.id);
  const selected = ui.pickCoord;
  const selectedKey = targetKey(selected);

  const isDuelPick = game.phase === 'duel' && game.duel?.stage === 'picking';
  const boardSize = isDuelPick ? DUEL_SIZE : game.boardSize;
  const publicMarks = boardMarksFor(game, isDuelPick ? 'duel' : 'main');
  const pickIndex = isDuelPick && game.duel ? game.duel.pickIndex : game.pickIndex;
  const total = isDuelPick && game.duel ? game.duel.order.length : game.turnOrder.length;
  const firstMover = isDuelPick
    ? getPlayerNameSafe(game, game.duel?.order[0])
    : getPlayerNameSafe(game, game.turnOrder[0]);

  const chip = isDuelPick ? '死斗选位' : '秘密选位';
  const pickLabel = isDuelPick ? '死斗站位' : '初始位置';
  const heading = isDuelPick ? '选择你的死斗初始站位' : '选择你的初始位置';
  const caption = isDuelPick
    ? '点击 2×2 地图任意一格作为死斗站位。四格对应左上（1a）、右上（1b）、左下（2a）、右下（2b）；可与其他参与者重叠。'
    : '点击任意一格。初始位置可以与其他玩家重叠，但不会公开给其他人。';
  const emptyHint = isDuelPick ? '请在 2×2 地图上选择一格' : '请在棋盘上选择一格';
  const confirmPrefix = isDuelPick ? '确认死斗站位' : '确认选择';
  const quickConfirm = isDuelPick ? '确认站位' : '确认选择';
  const singlePlayer = isSinglePlayerGame(game);
  const footnote = isDuelPick
    ? singlePlayer
      ? '确认后立即进入下一位死斗参与者；死斗站位不公开坐标。'
      : '确认后立即进入下一位死斗参与者的隐私交接；死斗站位不公开坐标。'
    : singlePlayer
      ? '确认后立即进入下一位玩家（AI 会自动行动）。'
      : '确认后立即进入下一位玩家的隐私交接。';

  const rulesHtml = isDuelPick
    ? `
      <ul class="rule-list">
        <li>${icon('lock')} <span>死斗站位不会公开，也不会在公开日志中写入坐标。</span></li>
        <li>${icon('users')} <span>可与其他死斗参与者选择同一格。2×2 四格对应：1a 左上、1b 右上、2a 左下、2b 右下。</span></li>
        <li>${icon('shield')} <span>死斗中只能使用「了」「走 2 步」或普通攻击，不能进行搜区、查行列或呐喊；所有技能（含被动与触发）不可用；死亡永久。</span></li>
        <li>${icon('eye')} <span>选位结束后由 ${escapeHtml(firstMover)}（领域发动者）先行动；唯一存活者回到进入死斗前的原位置。</span></li>
      </ul>
    `
    : `
      <ul class="rule-list">
        <li>${icon('lock')} <span>初始位置不会公开，也不会写入公开日志。</span></li>
        <li>${icon('users')} <span>可以和其他玩家选择同一格，之后移动也能穿过或停在同格。</span></li>
        <li>${icon('shield')} <span>初始血量为 1；被攻击命中通常会直接淘汰。</span></li>
        <li>${icon('eye')} <span>选位顺序就是行动顺序，选位结束后由 ${escapeHtml(firstMover)} 先行动。</span></li>
      </ul>
    `;

  return `
    <div class="page pick-page" style="${colorVars(seat)}">
      <div class="pick-grid">
        <section class="board-column">
          <div class="turn-heading">
            <div>
              <div class="eyebrow">
                <span class="turn-chip">${chip}</span>
                <span>${isDuelPick ? '死斗选位顺序' : '选位顺序'} ${pickIndex + 1}/${total}</span>
              </div>
              <h1><span class="name-accent">${escapeHtml(player.name)}</span>，${heading}</h1>
            </div>
            <span class="privacy-pill">${icon('lock')} 位置不公开</span>
          </div>
          <div class="panel board-panel">
            ${renderPickBoard(selected, { name: player.name, seatIndex: seat }, boardSize, publicMarks, ui.battleFx)}
            ${boardMarksLegendHtml(publicMarks)}
            <div class="board-caption">
              ${icon(isDuelPick ? 'domain' : 'grid')}
              <span>${caption}</span>
            </div>
          </div>
        </section>

        <aside class="pick-side">
          <div class="panel pick-card">
            <div class="my-head">
              ${tokenMarkup(player.name, seat, { size: 'lg', title: player.name })}
              <div>
                <span class="eyebrow">${chip}</span>
                <h2>${escapeHtml(player.name)}</h2>
              </div>
            </div>

            <div class="pick-selected${selected ? ' has-value' : ''}">
              <span class="pick-selected-label">已选${pickLabel}</span>
              <span class="pick-selected-coord">${selectedKey ?? '— —'}</span>
            </div>

            ${errorHtml(ui.error)}

            ${rulesHtml}

            <button
              type="button"
              class="btn btn-primary btn-lg btn-block"
              data-action="confirm-pick"
              data-focus-key="confirm-pick"
              ${selected ? '' : 'disabled'}
            >
              ${selected ? `${confirmPrefix} ${selectedKey}` : emptyHint}${icon('arrowRight')}
            </button>
            <p class="pick-footnote">${icon('info')} ${footnote}</p>
          </div>
        </aside>
      </div>

      ${
        selected
          ? `<div class="pick-quickbar" style="${colorVars(seat)}">
               <div class="pick-quickbar-info">
                 <span class="pick-quickbar-label">已选${pickLabel}</span>
                 <span class="coord-badge">${selectedKey}</span>
               </div>
               <button
                 type="button"
                 class="btn btn-primary"
                 data-action="confirm-pick"
                 data-focus-key="confirm-pick-quick"
               ><span>${quickConfirm}</span>${icon('check')}</button>
             </div>`
          : ''
      }
    </div>
  `;
}

function getPlayerNameSafe(game: GameState, playerId: string | undefined): string {
  if (!playerId) return '第一位玩家';
  return getPlayer(game, playerId)?.name ?? '第一位玩家';
}

// ---------------------------------------------------------------------------
// 回合页 — 侧栏
// ---------------------------------------------------------------------------

function personalNote(actor: PlayerState, inDuel: boolean, twoByTwo: boolean): string {
  const leLimit = maxConsecutiveLe(actor, twoByTwo);
  if (inDuel) {
    if (actor.consecutiveLeCount >= leLimit) {
      return '死斗中不能连续两次使用「了」，本回合只能选择「走 2 步」或普通攻击；死斗中没有被动技能可以绕过限制。';
    }
    return '死斗中只能使用「了」「走 2 步」或普通攻击（不能进行搜区、查行列或呐喊）；所有技能（含被动与触发技能）失效；击杀奖励会先秘密学习技能（叠加到技能库存），再继续行动；死斗中不能连续两次使用「了」。';
  }
  const notes: string[] = [];
  if (actor.normalAttacksPerformed < SHOUT_NORMAL_ATTACKS_REQUIRED) {
    notes.push(
      `还需进行 ${SHOUT_NORMAL_ATTACKS_REQUIRED - actor.normalAttacksPerformed} 次普通攻击才能「呐喊」（当前 ${actor.normalAttacksPerformed}/${SHOUT_NORMAL_ATTACKS_REQUIRED}；补刀不额外计数）。`,
    );
  }
  if (playerHasSkill(actor, 'stun')) {
    notes.push('拥有「眩晕」：需要 4 个胜利点数才能直接获胜。');
  }
  if (actor.consecutiveLeCount >= leLimit) {
    notes.push(
      leLimit === 1
        ? playerHasSkill(actor, 'footStrength')
          ? '已缩到 2×2：不能连续两次使用「了」，本回合必须选择其他行动，足力健也无法触发。'
          : '已缩到 2×2：不能连续两次使用「了」，本回合必须选择其他行动。'
        : playerHasSkill(actor, 'footStrength')
          ? '连续「了」已达上限（2 次），本回合必须选择其他行动，足力健也无法触发。'
          : '连续「了」已达上限（2 次），本回合必须选择其他行动。',
    );
  } else if (playerHasSkill(actor, 'footStrength')) {
    notes.push(
      actor.footStrengthUsedLastTurn
        ? '上一回合已触发足力健走 2 格；本回合不能再触发走 2 格。'
        : '本回合使用「了」时可以选择走 2 格（可拐弯，不能回到出发格）。',
    );
  }
  if (twoByTwo && actor.consecutiveLeCount === 0) {
    notes.push('棋盘已缩到 2×2：不能连续两次使用「了」。');
  }
  if (playerHasSkill(actor, 'finisher')) notes.push('普通攻击未命中时可触发「补刀」（只算一次普通攻击）。');
  if (playerHasSkill(actor, 'stealth')) notes.push('「隐秘」：不会被搜区/查行列指定为目标。');
  if (actor.invincibleTurns > 0) notes.push('无敌生效中：免疫所有伤害。');
  if (notes.length === 0) {
    notes.push(`技能库存：${ownedSkillNames(actor)}。`);
  }
  return notes.join(' ');
}

function skillBannerStatus(player: PlayerState, skillId: SkillId, inDuel: boolean, twoByTwo: boolean): string {
  if (inDuel) return '死斗中不可用';
  const skill = SKILLS[skillId];
  const uses = getPlayerSkillUses(player, skillId);
  if (skill.kind === 'active' || skill.kind === 'trigger') return formatSkillUses(uses ?? null);
  if (skillId === 'footStrength') {
    if (player.consecutiveLeCount >= maxConsecutiveLe(player, twoByTwo)) return '连续「了」已满';
    if (player.footStrengthUsedLastTurn) return '本回合不可触发';
    return canUseFootStrengthTwo(player, twoByTwo) ? '本回合可触发' : '常驻生效';
  }
  return '常驻生效';
}

function renderSideColumn(
  game: GameState,
  actor: PlayerState,
  seatIndex: number,
  inDuel: boolean,
): string {
  const pos = activePosition(actor);
  const position = pos ? formatCoord(pos) : '—';
  const invincibleActive = actor.invincibleTurns > 0;
  const victoryTarget = requiredVictoryPointsFor(actor);
  const twoByTwo = isClassicTwoByTwoBoard(game);
  const leLimit = maxConsecutiveLe(actor, twoByTwo);
  const lePips = Array.from({ length: leLimit })
    .map((_, index) => `<i class="${index < actor.consecutiveLeCount ? 'is-on' : ''}"></i>`)
    .join('');

  const orderPlayers = inDuel ? getDuelOrderedPlayers(game) : getTurnOrderedPlayers(game);
  const outsideAlive = inDuel
    ? game.players.filter((player) => player.alive && !player.inDuel).length
    : 0;

  const players = orderPlayers
    .map((player, orderIndex) => {
      const seat = getPlayerIndex(game, player.id);
      const isSelf = player.id === actor.id;
      const isCurrent = player.alive && player.id === actor.id;
      const statusText = player.alive ? (isCurrent ? '行动中' : '存活') : '淘汰';
      const visibleSkills = isSelf
        ? player.skills.map((entry) => SKILLS[entry.skillId].name).join(' / ')
        : publicSkillSummary(player);
      const hasUnknown = !isSelf && player.secretLearnCount > 0;
      const target = requiredVictoryPointsFor(player);
      return `
        <li class="${cx('player-row', !player.alive && 'is-dead', isSelf && 'is-self')}">
          <span class="order-index">${orderIndex + 1}</span>
          ${tokenMarkup(player.name, seat, { size: 'sm', self: isSelf, title: player.name })}
          <span class="player-main">
            <span class="player-name">${escapeHtml(player.name)}${isSelf ? '<em>你</em>' : ''}${player.isAi ? '<em class="player-ai-tag">AI</em>' : ''}</span>
            <span class="player-skill${hasUnknown ? ' player-skill--unknown' : ''}" title="${escapeHtml(isSelf ? ownedSkillNames(player) : publicSkillSummary(player))}">${icon('sparkles')} ${escapeHtml(visibleSkills)}</span>
          </span>
          <span class="player-side-stats">
            <span class="player-vp" title="胜利点数（${target} 点直接获胜）">${icon('crown')} ${player.victoryPoints}/${target}</span>
            ${player.shoutStreak >= 2 ? `<span class="player-shout-streak" title="连续呐喊次数">呐喊×${player.shoutStreak}</span>` : ''}
            <span class="player-status ${player.alive ? 'is-alive' : 'is-out'}">${statusText}</span>
          </span>
        </li>
      `;
    })
    .join('');

  const skillBanners = actor.skills
    .map((entry) => {
      const skill = SKILLS[entry.skillId];
      const status = skillBannerStatus(actor, entry.skillId, inDuel, twoByTwo);
      return `
        <div class="skill-banner${inDuel ? ' skill-banner--locked' : ''}" data-skill="${entry.skillId}">
          <span class="skill-glyph">${icon(SKILL_ICONS[entry.skillId])}</span>
          <div class="skill-banner-text">
            <div class="skill-line">
              <b>${skill.name}</b>
              <span class="skill-tag">${skill.tagline}</span>
            </div>
            <span class="skill-uses">${escapeHtml(status)}</span>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <aside class="side-column" style="${colorVars(seatIndex)}">
      <section class="panel my-card" aria-labelledby="my-card-title">
        <div class="my-head">
          ${tokenMarkup(actor.name, seatIndex, { size: 'lg', self: true, title: actor.name })}
          <div class="my-head-text">
            <span class="eyebrow">${inDuel ? '你的身份 · 死斗中' : '你的身份'}</span>
            <h2 id="my-card-title">${escapeHtml(actor.name)}</h2>
          </div>
          <span class="badge badge-live">行动中</span>
        </div>

        <div class="skill-banner-list" aria-label="已拥有技能">${skillBanners}</div>

        <dl class="stat-grid">
          <div class="stat-cell">
            <dt>${inDuel ? '死斗位置' : '你的位置'}</dt>
            <dd><span class="mono stat-coord">${position}</span><small>仅你可见</small></dd>
          </div>
          <div class="stat-cell">
            <dt>普通攻击（呐喊前置）</dt>
            <dd class="${actor.normalAttacksPerformed >= SHOUT_NORMAL_ATTACKS_REQUIRED ? 'stat-good' : ''}">
              ${actor.normalAttacksPerformed} / ${SHOUT_NORMAL_ATTACKS_REQUIRED} 次${actor.normalAttacksPerformed >= SHOUT_NORMAL_ATTACKS_REQUIRED ? ' · 可呐喊' : ''}
            </dd>
          </div>
          <div class="stat-cell">
            <dt>连续「了」</dt>
            <dd><span class="pip-row" aria-hidden="true">${lePips}</span><span>${actor.consecutiveLeCount} / ${leLimit}</span></dd>
          </div>
          <div class="stat-cell">
            <dt>无敌状态</dt>
            <dd class="${invincibleActive ? 'stat-good' : ''}">
              ${invincibleActive ? `${icon('shield')} 剩余 ${actor.invincibleTurns} 个自己的回合` : '未开启'}
            </dd>
          </div>
          <div class="stat-cell stat-cell--vp">
            <dt>胜利点数${playerHasSkill(actor, 'stun') ? '（眩晕需 4 点）' : ''}</dt>
            <dd class="${actor.victoryPoints > 0 ? 'stat-good' : ''}">
              ${Array.from({ length: victoryTarget }, (_, index) => `<i class="vp-pip${index < actor.victoryPoints ? ' is-on' : ''}"></i>`).join('')}
              <span>${actor.victoryPoints} / ${victoryTarget}</span>
            </dd>
          </div>
          <div class="stat-cell">
            <dt>连续「呐喊」</dt>
            <dd>${actor.shoutStreak > 0 ? `${actor.shoutStreak} 次（下一次${actor.shoutStreak >= 1 ? ' +1 点' : '不得分'}）` : '未开始'}</dd>
          </div>
        </dl>

        <p class="my-note">${icon('info')} <span>${escapeHtml(personalNote(actor, inDuel, twoByTwo))}</span></p>
      </section>

      <section class="panel players-card" aria-labelledby="players-title">
        <div class="panel-title-row">
          <h3 id="players-title">${icon('users')} ${inDuel ? '死斗参与者' : '场上玩家'}</h3>
          <span class="muted">${inDuel ? '按死斗行动顺序' : '按行动顺序'}</span>
        </div>
        <ol class="player-order">${players}</ol>
        ${
          inDuel && outsideAlive > 0
            ? `<p class="mini-note">${icon('info')} <span>场外仍有 ${outsideAlive} 名存活玩家等待死斗结束，不会受到死斗影响。</span></p>`
            : ''
        }
      </section>
    </aside>
  `;
}

// ---------------------------------------------------------------------------
// 回合页 — 棋盘高亮与提示
// ---------------------------------------------------------------------------

type TurnVisual = {
  highlights: Map<string, BoardHighlight>;
  previewKeys?: Set<string>;
  caption: string;
};

function buildTurnVisual(game: GameState, actor: PlayerState, ui: UiState): TurnVisual {
  const highlights = new Map<string, BoardHighlight>();
  let previewKeys: Set<string> | undefined;
  const inDuel = actor.inDuel;
  const size = inDuel ? DUEL_SIZE : game.boardSize;
  let caption = inDuel
    ? '死斗只显示你的位置；其他参与者的位置不会出现在棋盘上（被攻击格与阵亡位置会公开显示一轮）。'
    : '只显示你的位置；其他玩家的位置不会出现在棋盘上（被攻击格与阵亡位置会公开显示一轮）。';
  // 经典模式缩圈（v3.2）：已被缩掉的格子不可作为移动/攻击/诅咒目标。
  const removedKeySet =
    !inDuel && game.removedCells.length > 0 ? new Set(game.removedCells.map(coordKey)) : null;

  const add = (
    coords: Coord[],
    tone: HighlightTone,
    selectedKey: string | null,
    interactive = true,
  ): void => {
    for (const coord of coords) {
      const key = coordKey(coord);
      if (removedKeySet?.has(key)) continue;
      highlights.set(key, { tone, selected: key === selectedKey, interactive });
    }
  };

  const awaitingFinisher = game.pendingFinisher?.playerId === actor.id;
  if (awaitingFinisher) {
    add(getNormalAttackTargets(actor, size), 'attack', targetKey(ui.finisherTarget));
    return {
      highlights,
      caption: '补刀：在棋盘上选择自己所在格或上下左右相邻格作为追加攻击目标。',
    };
  }

  const awaitingKillReward = game.pendingKillReward?.playerId === actor.id;
  if (awaitingKillReward) {
    return {
      highlights,
      caption: '击杀奖励：先在行动面板秘密学习一个新技能（或放弃），随后立刻再行动一次；具体选择不会写入公开日志。',
    };
  }

  const selection = ui.selection;
  if (!selection) return { highlights, caption };

  const selectedKey = targetKey(ui.boardTarget);

  switch (selection.type) {
    case 'le': {
      const leOrigin = activePosition(actor);
      const twoStep = selection.footStrengthTwo && !inDuel;
      const destinations = getMoveDestinations(actor, twoStep ? 'leFootStrength' : 'le', {
        twoByTwoBoard: isClassicTwoByTwoBoard(game),
      }).filter(
        (coord) => (!twoStep || !leOrigin ? true : hasClassicWalkTwoPath(game, leOrigin, coord)),
      );
      add(destinations, 'move', selectedKey);
      caption = selection.footStrengthTwo
        ? '足力健「了」：选择恰好 2 步可达且不能回到出发格的落点；位置不会公开。'
        : '「了」：选择上下左右相邻的 1 格；位置不会公开。';
      break;
    }
    case 'walkTwo': {
      const walkOrigin = activePosition(actor);
      add(
        getMoveDestinations(actor, 'walkTwo').filter((coord) =>
          inDuel || !walkOrigin ? true : hasClassicWalkTwoPath(game, walkOrigin, coord),
        ),
        'move',
        selectedKey,
      );
      caption = inDuel
        ? '「走 2 步」：在 2×2 内选择恰好 2 步可达且不回到出发格的落点（只能到对角格）；公开出发位置，不公开落点。'
        : '「走 2 步」：选择恰好 2 步可达且不回到出发格的落点（可拐弯，不能原地折返）；执行后公开出发位置，不公开落点。';
      break;
    }
    case 'shout': {
      const pos = activePosition(actor);
      if (pos) add([pos], 'info', null, false);
      const target = requiredVictoryPointsFor(actor);
      caption = `呐喊（普通攻击 ${actor.normalAttacksPerformed}/${SHOUT_NORMAL_ATTACKS_REQUIRED}）：公开广播自己所在格 ${pos ? formatCoord(pos) : '—'}。连续使用从第 2 次起每次获得 1 个胜利点数，达到 ${target} 点直接获胜；中间使用其他行动会打断连续计数。`;
      break;
    }
    case 'normalAttack': {
      add(getNormalAttackTargets(actor, size), 'attack', selectedKey);
      caption = inDuel
        ? '普通攻击：选择自己所在格或上下左右相邻格；目标格与结果公开，死斗中不会触发补刀。'
        : '普通攻击：选择自己所在格或上下左右相邻格；目标格与结果将公开。';
      break;
    }
    case 'goldenBlade': {
      add(getGoldenBladeTargets(actor), 'attack', selectedKey);
      caption = '金刀：选择斜对角相邻的 1 格；公开日志显示「使用金刀攻击目标格」与结果。';
      break;
    }
    case 'bow': {
      add(getBowTargets(size), 'attack', selectedKey);
      caption = '弓箭：选择棋盘上任意一格作为目标。';
      break;
    }
    case 'heavyStrike': {
      add(getHeavyStrikeTargets(actor), 'attack', null, false);
      caption = '重击：攻击周围一圈 8 格（不含自己格）；确认后公开你的位置与结果。';
      break;
    }
    case 'spikes': {
      add(getSpikeTargets(actor), 'attack', null, false);
      caption = '尖刺：同时攻击上下左右距离 1 和 2 的十字 8 格（不含自己格）；确认后公开你的位置与结果。';
      break;
    }
    case 'crush': {
      if (ui.crushDirection) {
        const targets = getCrushTargets(actor, ui.crushDirection);
        add(targets, 'attack', null, false);
        caption = `大压（${directionText(ui.crushDirection)}）：${
          targets.length > 0
            ? `将攻击 ${targets.map(formatCoord).join('、')}；`
            : '该方向没有可攻击的格子；'
        }确认后公开攻击格与结果。`;
      } else {
        caption = '大压：在行动面板选择上下左右一个方向，攻击该方向距离 1~3 的格子。';
      }
      break;
    }
    case 'curse': {
      add(getBowTargets(size), 'curse', selectedKey);
      caption = '诅咒：选择主棋盘任意一格；确认后公开目标格与结果。';
      break;
    }
    case 'sprint': {
      add(getMoveDestinations(actor, 'sprint'), 'move', selectedKey);
      caption = '疾跑：选择至多 6 步可达的落点（可拐弯、可不走满）；不公开出发位置，也不公开落点。';
      break;
    }
    case 'searchArea': {
      caption =
        actor.searchUsesLeft > 0
          ? `搜区（每位玩家一局最多 ${SEARCH_AREA_LIMIT} 次，你本局剩余 ${actor.searchUsesLeft} 次）：在行动面板选择一名其他存活玩家（隐秘玩家不可指定；死斗中不可用）。`
          : `搜区：每位玩家一局最多 ${SEARCH_AREA_LIMIT} 次，你本局次数已用完，请选择其他行动。`;
      break;
    }
    case 'inspectLine': {
      caption =
        '查行列：选择目标玩家并询问其所在行或列；问行时同时公开自己所在列，问列时同时公开自己所在行（死斗中不可用）。';
      break;
    }
    case 'flashlight': {
      if (ui.lineIndex !== null) {
        const coords =
          ui.lineType === 'row'
            ? coordsInRow(ui.lineIndex + 1, size)
            : coordsInCol(ui.lineIndex, size);
        previewKeys = new Set(coords.map(coordKey));
        caption = `手电预览：${lineLabel(ui.lineType, ui.lineIndex)}；确认后公开该行/列上所有存活玩家（包括自己）。`;
      } else {
        caption = '手电：在行动面板选择要照射的行或列。';
      }
      break;
    }
    case 'stun': {
      caption = '眩晕：确认后对方接下来的 2 个回合被跳过，你立即获得 2 个额外行动回合；然后轮到对方正常行动。';
      break;
    }
    case 'domain': {
      caption = '领域：以自己为中心的 3×3 内所有存活玩家被拉入 2×2 死斗；若只有自己则自己扣 0.5 点血量。';
      break;
    }
    case 'invincible': {
      caption = '无敌：确认后本回合立即免疫伤害，并连续 5 个自己的回合生效。';
      break;
    }
  }

  return { highlights, previewKeys, caption };
}

// ---------------------------------------------------------------------------
// 回合页 — 行动面板
// ---------------------------------------------------------------------------

const NORMAL_OPS: Array<{
  op: 'le' | 'walkTwo' | 'searchArea' | 'inspectLine' | 'normalAttack' | 'shout';
  index: number;
  name: string;
  glyph: IconName;
}> = [
  { op: 'le', index: 1, name: '了', glyph: 'le' },
  { op: 'walkTwo', index: 2, name: '走 2 步', glyph: 'walkTwo' },
  { op: 'searchArea', index: 3, name: '搜区', glyph: 'searchArea' },
  { op: 'normalAttack', index: 4, name: '普通攻击', glyph: 'normalAttack' },
  { op: 'inspectLine', index: 5, name: '查行列', glyph: 'inspectLine' },
  { op: 'shout', index: 6, name: '呐喊', glyph: 'shout' },
];

function normalOpDescription(
  op: (typeof NORMAL_OPS)[number]['op'],
  actor: PlayerState,
  inDuel: boolean,
  twoByTwo: boolean,
): string {
  switch (op) {
    case 'le': {
      const leLimit = maxConsecutiveLe(actor, twoByTwo);
      if (actor.consecutiveLeCount >= leLimit) {
        if (inDuel) return '死斗中不能连续两次使用，本回合禁用';
        return leLimit === 1
          ? '已缩到 2×2，不能连续两次使用，本回合禁用'
          : '已连续 2 个回合，本回合禁用';
      }
      if (inDuel) return '上下左右走 1 格 · 不公开位置 · 死斗中被动失效 · 不能连续两次';
      if (twoByTwo) return '上下左右走 1 格 · 不公开位置 · 2×2 中不能连续两次使用';
      return playerHasSkill(actor, 'footStrength')
        ? '走 1 格，或触发足力健走 2 格（不可回原地）'
        : '上下左右走 1 格 · 不公开位置';
    }
    case 'walkTwo':
      return '恰好 2 步，可拐弯 · 不可回到出发格 · 公开出发位置';
    case 'shout': {
      const target = requiredVictoryPointsFor(actor);
      if (actor.normalAttacksPerformed < SHOUT_NORMAL_ATTACKS_REQUIRED) {
        return `需先进行 ${SHOUT_NORMAL_ATTACKS_REQUIRED} 次普通攻击（当前 ${actor.normalAttacksPerformed}/${SHOUT_NORMAL_ATTACKS_REQUIRED}，补刀不额外计数）`;
      }
      const nextGain = actor.shoutStreak >= 1 ? `本次 +1 点（${actor.victoryPoints}→${Math.min(target, actor.victoryPoints + 1)}）` : '连续第 2 次起得分';
      return `公开自己的位置 · ${nextGain} · ${target} 点直接获胜`;
    }
    case 'searchArea':
      return actor.searchUsesLeft > 0
        ? `公开目标所在分区 · 本局剩余 ${actor.searchUsesLeft}/${SEARCH_AREA_LIMIT} 次`
        : `本局 ${SEARCH_AREA_LIMIT} 次搜区已用完`;
    case 'inspectLine':
      return '问目标行/列 · 同时公开自己的列/行';
    case 'normalAttack':
      return '攻击自己所在格或上下左右相邻格';
  }
}

function isSelectionType(selection: UiState['selection'], type: string): boolean {
  return selection?.type === type;
}

function renderNormalOpButtons(actor: PlayerState, ui: UiState, inDuel: boolean, twoByTwo: boolean): string {
  // 规则更新：死斗中不能进行搜区（普通操作 3）、查行列（普通操作 5）与呐喊（普通操作 6），面板只列出可用的 1 / 2 / 4。
  const leLimit = maxConsecutiveLe(actor, twoByTwo);
  return NORMAL_OPS.filter(
    ({ op }) => !inDuel || (op !== 'searchArea' && op !== 'inspectLine' && op !== 'shout'),
  )
    .map(({ op, index, name, glyph }) => {
      const disabled =
        (op === 'le' && actor.consecutiveLeCount >= leLimit) ||
        (op === 'searchArea' && actor.searchUsesLeft <= 0) ||
        (op === 'shout' && actor.normalAttacksPerformed < SHOUT_NORMAL_ATTACKS_REQUIRED);
      const selected = isSelectionType(ui.selection, op);
      return `
      <button
        type="button"
        class="${cx('op-btn', 'op-btn--' + op, selected && 'is-selected', disabled && 'is-disabled')}"
        data-action="select-op"
        data-op="${op}"
        data-focus-key="op-${op}"
        aria-pressed="${selected}"
        ${disabled ? 'disabled' : ''}
      >
        <span class="op-icon">${icon(glyph)}</span>
        <span class="op-text">
          <span class="op-name">${name}</span>
          <span class="op-desc">${escapeHtml(normalOpDescription(op, actor, inDuel, twoByTwo))}</span>
        </span>
        <span class="op-index" aria-hidden="true">${index}</span>
      </button>
    `;
    })
    .join('');
}

function renderLockedSkillCard(): string {
  return `
    <div class="passive-card passive-card--locked" aria-label="死斗中技能不可用">
      <span class="op-icon op-icon--passive">${icon('lock')}</span>
      <div class="passive-text">
        <div class="passive-head">
          <b>技能已封锁</b>
          <span class="passive-status">死斗规则</span>
        </div>
        <p>死斗中所有技能不可用（包括被动与触发技能），也不能进行搜区、查行列或呐喊；只能使用「了」「走 2 步」或普通攻击，且不能连续两次使用「了」。已生效的无敌仍可挡伤害。</p>
      </div>
    </div>
  `;
}

function renderSkillArea(actor: PlayerState, ui: UiState, inDuel: boolean, twoByTwo: boolean): string {
  if (inDuel) return renderLockedSkillCard();
  const leLimit = maxConsecutiveLe(actor, twoByTwo);

  return actor.skills
    .map((entry) => {
      const skillId = entry.skillId;
      const skill = SKILLS[skillId];
      const glyph = SKILL_ICONS[skillId];
      const uses = entry.usesLeft;

      if (skill.kind === 'active') {
        const exhausted = uses !== null && uses <= 0;
        const selected = ui.selection?.type === skillId;
        const usesText = uses === null ? '∞ 无限制' : `剩余 ${uses} 次`;
        return `
          <button
            type="button"
            class="${cx('op-btn', 'op-btn--skill', selected && 'is-selected', exhausted && 'is-disabled')}"
            data-action="select-op"
            data-op="skill"
            data-skill="${skillId}"
            data-skill-id="${skillId}"
            data-focus-key="op-skill-${skillId}"
            aria-pressed="${selected}"
            ${exhausted ? 'disabled' : ''}
          >
            <span class="op-icon op-icon--skill">${icon(glyph)}</span>
            <span class="op-text">
              <span class="op-name">${skill.name} <span class="uses-pill">${exhausted ? '已用完' : usesText}</span></span>
              <span class="op-desc">${escapeHtml(activeSkillShortDesc(skillId))}</span>
            </span>
            <span class="op-index op-index--skill" aria-hidden="true">${icon('sparkles')}</span>
          </button>
        `;
      }

      let status = '常驻生效';
      let desc = skill.description;
      if (skillId === 'footStrength') {
        const twoAvailable = canUseFootStrengthTwo(actor, twoByTwo);
        if (actor.consecutiveLeCount >= leLimit) {
          status = '连续「了」已满';
        } else if (actor.footStrengthUsedLastTurn) {
          status = '本回合不可触发';
        } else {
          status = twoAvailable ? '本回合可触发' : '常驻生效';
        }
        desc = `「了」可走 1 格或 2 格（2 格不能回到出发格）；不能连续两个自己的回合走 2 格；死斗中无效；缩到 2×2 后不能连续两次使用「了」。`;
      } else if (skillId === 'finisher') {
        status = formatSkillUses(uses);
        desc = '普通攻击未命中时，可追加一次普通攻击；不可连锁、不占额外回合；补刀不额外计入呐喊所需的普通攻击次数；死斗中无效。';
      } else if (skillId === 'stealth') {
        status = '隐秘生效中';
        desc = '不能被搜区、查行列指定为目标；不免疫手电；死斗中无效。';
      } else if (skillId === 'returnSpear') {
        status = '常驻生效';
        desc = '普通操作「走 2 步」时攻击出发点上的其他玩家；不对足力健的「了」或疾跑生效；死斗中无效。';
      }

      return `
        <div class="passive-card" data-skill="${skillId}">
          <span class="op-icon op-icon--passive">${icon(glyph)}</span>
          <div class="passive-text">
            <div class="passive-head">
              <b>${skill.name}</b>
              <span class="skill-tag">${skill.tagline}</span>
              <span class="passive-status">${escapeHtml(status)}</span>
            </div>
            <p>${escapeHtml(desc)}</p>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderTargetChips(game: GameState, actor: PlayerState, ui: UiState): string {
  const orderPlayers = actor.inDuel ? getDuelOrderedPlayers(game) : getTurnOrderedPlayers(game);
  const candidates = orderPlayers.filter(
    (player) => player.id !== actor.id && player.alive,
  );
  if (candidates.length === 0) {
    return `<p class="muted-note">没有其他存活玩家可作为目标。</p>`;
  }
  return `
    <div class="target-list" role="group" aria-label="选择目标玩家">
      ${candidates
        .map((player) => {
          const seat = getPlayerIndex(game, player.id);
          // 只根据公开已知技能显示/禁用目标：秘密学习的新技能对其他人不可见。
          const blocked = !actor.inDuel && player.publicSkills.includes('stealth');
          const selected = ui.supportTargetId === player.id;
          const skillText = blocked ? '隐秘 · 不可指定' : publicSkillSummary(player);
          return `
            <button
              type="button"
              class="${cx('target-chip', selected && 'is-selected', blocked && 'is-blocked')}"
              data-action="select-support-target"
              data-player-id="${player.id}"
              data-focus-key="support-${player.id}"
              aria-pressed="${selected}"
              ${blocked ? 'disabled' : ''}
            >
              ${tokenMarkup(player.name, seat, { size: 'sm', title: player.name })}
              <span class="target-chip-text">
                <b>${escapeHtml(player.name)}</b>
                <small>${skillText}</small>
              </span>
              ${selected ? `<span class="target-check">${icon('check')}</span>` : ''}
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderLineTypeToggle(ui: UiState, rowLabel: string, colLabel: string): string {
  return `
    <div class="segmented segmented--wide" role="group" aria-label="选择行或列">
      <button
        type="button"
        class="${cx('seg-btn', ui.lineType === 'row' && 'is-active')}"
        data-action="set-line-type"
        data-line-type="row"
        data-focus-key="line-type-row"
        aria-pressed="${ui.lineType === 'row'}"
      >${rowLabel}</button>
      <button
        type="button"
        class="${cx('seg-btn', ui.lineType === 'col' && 'is-active')}"
        data-action="set-line-type"
        data-line-type="col"
        data-focus-key="line-type-col"
        aria-pressed="${ui.lineType === 'col'}"
      >${colLabel}</button>
    </div>
  `;
}

function renderOwnCellWarning(
  actor: PlayerState,
  target: Coord | null,
  prefix: string,
): string {
  const pos = activePosition(actor);
  if (!target || !pos || !coordsEqual(pos, target)) return '';
  return `
    <div class="callout callout-danger">
      ${icon('alert')}
      <span>${prefix}是你当前所在格：若格内没有其他玩家，<b>你会死亡</b>；若格内有其他玩家，则对方死亡、你存活。</span>
    </div>
  `;
}

function renderCurseOwnCellWarning(actor: PlayerState, target: Coord | null): string {
  const pos = activePosition(actor);
  if (!target || !pos || !coordsEqual(pos, target)) return '';
  return `
    <div class="callout callout-danger">
      ${icon('alert')}
      <span>目标是你当前所在格：若格内没有其他玩家，<b>你会扣除 0.5 点血量</b>；若格内有其他玩家，则其他玩家各扣 0.5，你不受影响。无敌可挡。</span>
    </div>
  `;
}

function renderSelectionDetail(
  game: GameState,
  actor: PlayerState,
  ui: UiState,
  selection: NonNullable<UiState['selection']>,
): string {
  let title = '';
  let glyph: IconName = 'normalAttack';
  let desc = '';
  let body = '';
  let confirmLabel = '';
  let confirmEnabled = false;

  const boardKey = targetKey(ui.boardTarget);
  const twoByTwoBoard = isClassicTwoByTwoBoard(game);

  switch (selection.type) {
    case 'le': {
      title = '了';
      glyph = 'le';
      desc = selection.footStrengthTwo
        ? '触发「足力健」：本次「了」走 2 格，可拐弯，但终点不能回到出发格；不公开位置，仍计入连续「了」。'
        : actor.inDuel
          ? '在 2×2 死斗地图中沿上下左右走 1 格；不公开位置。死斗中被动技能失效，且不能连续两次使用「了」。'
          : twoByTwoBoard
            ? '棋盘已缩到 2×2：沿上下左右走 1 格，不公开位置；不能连续两次使用「了」。'
            : '沿上下左右走 1 格；不公开位置。';
      if (playerHasSkill(actor, 'footStrength') && !actor.inDuel) {
        const twoAvailable = canUseFootStrengthTwo(actor, twoByTwoBoard);
        const note = actor.footStrengthUsedLastTurn
          ? '上一回合已触发走 2 格；本回合不能再走 2 格。'
          : '每连续两个自己的回合最多触发一次走 2 格。';
        body = `
          <div class="field-block">
            <span class="field-label">足力健模式</span>
            <div class="segmented segmented--wide" role="group" aria-label="足力健模式">
              <button
                type="button"
                class="${cx('seg-btn', !selection.footStrengthTwo && 'is-active')}"
                data-action="set-le-mode"
                data-mode="one"
                data-focus-key="le-mode-one"
                aria-pressed="${!selection.footStrengthTwo}"
              >走 1 格</button>
              <button
                type="button"
                class="${cx('seg-btn', selection.footStrengthTwo && 'is-active')}"
                data-action="set-le-mode"
                data-mode="two"
                data-focus-key="le-mode-two"
                aria-pressed="${selection.footStrengthTwo}"
                ${twoAvailable ? '' : 'disabled'}
              >足力健走 2 格</button>
            </div>
            <p class="mini-note">${escapeHtml(note)}</p>
          </div>
        `;
      }
      confirmLabel = selection.footStrengthTwo
        ? `确认以足力健走 2 格${boardKey ? `至 ${boardKey}` : ''}`
        : `确认移动${boardKey ? `至 ${boardKey}` : ''}`;
      confirmEnabled = ui.boardTarget !== null;
      break;
    }
    case 'walkTwo': {
      title = '走 2 步';
      glyph = 'walkTwo';
      desc = actor.inDuel
        ? '在 2×2 死斗地图中沿上下左右恰好走 2 步（可拐弯），但终点不能回到出发格（因此只能走到对角格）；可穿过或与其他参与者重叠。执行后公开出发位置，不公开落点。死斗中回马枪失效。'
        : `沿上下左右恰好走 2 步，可以拐弯，但终点不能是出发格（不能原地折返）；可穿过或与其他玩家重叠。执行后公开你的出发位置，不公开落点。${
            playerHasSkill(actor, 'returnSpear')
              ? ' 被动「回马枪」将同时攻击出发点上的其他玩家（不会伤害自己）。'
              : ''
          }`;
      confirmLabel = `确认走 2 步${boardKey ? `至 ${boardKey}` : ''}`;
      confirmEnabled = ui.boardTarget !== null;
      break;
    }
    case 'shout': {
      title = '呐喊';
      glyph = 'shout';
      const nextStreak = actor.shoutStreak + 1;
      const gains = nextStreak >= 2;
      const target = requiredVictoryPointsFor(actor);
      const afterPoints = Math.min(target, actor.victoryPoints + (gains ? 1 : 0));
      desc = `公开广播你的真实坐标。必须先进行过至少 ${SHOUT_NORMAL_ATTACKS_REQUIRED} 次普通攻击（补刀不额外计数；当前 ${actor.normalAttacksPerformed} 次）。连续使用「呐喊」（中间不能穿插其他行动）时，从第 2 次起每次获得 1 个胜利点数；胜利点数达到 ${target} 点立即直接获胜${playerHasSkill(actor, 'stun') ? '（拥有「眩晕」需要 4 点）' : ''}。使用其他行动会清零连续呐喊次数。死斗中不可用。`;
      body = `
        <div class="callout ${gains ? 'callout-info' : ''}">
          ${icon('shout')}
          <span>本次为连续第 <b>${nextStreak}</b> 次呐喊：${
            gains
              ? `将获得 1 个胜利点数（${actor.victoryPoints} → <b>${afterPoints}</b> / ${target}）${afterPoints >= target ? '，<b>立即获胜</b>' : ''}。`
              : '暂不得分；连续第 2 次起每次得分。'
          }</span>
        </div>
        <div class="callout callout-info">${icon('normalAttack')}<span>普通攻击进度：<b>${actor.normalAttacksPerformed} / ${SHOUT_NORMAL_ATTACKS_REQUIRED}</b> 次（补刀不额外计数，已满足呐喊条件）。</span></div>
      `;
      confirmLabel = `确认呐喊并公开位置（${actor.shoutStreak + 1 >= 2 ? '得分' : '开始连续'}）`;
      confirmEnabled = true;
      break;
    }
    case 'normalAttack': {
      title = '普通攻击';
      glyph = 'normalAttack';
      desc = `选择自己所在格或上下左右相邻格。目标格内的其他存活玩家全部受到致死伤害；目标格与结果将公开。${
        actor.inDuel ? ' 死斗中所有技能（含补刀）失效。' : ''
      }`;
      body = renderOwnCellWarning(actor, ui.boardTarget, '目标格');
      confirmLabel = `确认攻击${boardKey ? ` ${boardKey}` : ''}`;
      confirmEnabled = ui.boardTarget !== null;
      break;
    }
    case 'goldenBlade': {
      title = '金刀';
      glyph = 'goldenBlade';
      desc = '攻击斜对角相邻的 1 格。裁判内部扣除 1 次使用次数；公开日志显示「使用金刀攻击目标格」与结果。';
      const remaining = getPlayerSkillUses(actor, 'goldenBlade') ?? 0;
      body = `<div class="callout callout-info">${icon('goldenBlade')}<span>本次消耗 1 次：剩余 ${remaining} → ${Math.max(0, remaining - 1)} 次。</span></div>`;
      confirmLabel = `确认金刀攻击${boardKey ? ` ${boardKey}` : ''}`;
      confirmEnabled = ui.boardTarget !== null;
      break;
    }
    case 'bow': {
      title = '弓箭';
      glyph = 'bow';
      desc = '攻击棋盘上任意一格。若攻击自己所在格且格内没有其他玩家，你会死亡；若格内有其他玩家，则对方死亡、你存活。';
      const remaining = getPlayerSkillUses(actor, 'bow') ?? 0;
      body = `
        ${renderOwnCellWarning(actor, ui.boardTarget, '目标格')}
        <div class="callout callout-info">${icon('bow')}<span>本次消耗 1 次：剩余 ${remaining} → ${Math.max(0, remaining - 1)} 次。</span></div>
      `;
      confirmLabel = `确认弓箭攻击${boardKey ? ` ${boardKey}` : ''}`;
      confirmEnabled = ui.boardTarget !== null;
      break;
    }
    case 'heavyStrike': {
      title = '重击';
      glyph = 'heavyStrike';
      desc =
        '攻击以你为中心周围一圈 8 格（正交与斜角相邻格，不含自己所在格；棋盘边缘处只会覆盖界内格子）。确认后公开你的位置与结果；无敌可挡。';
      const remaining = getPlayerSkillUses(actor, 'heavyStrike') ?? 0;
      body = `<div class="callout callout-info">${icon('heavyStrike')}<span>本次消耗 1 次：剩余 ${remaining} → ${Math.max(0, remaining - 1)} 次；确认后将公开你的位置。</span></div>`;
      confirmLabel = '确认重击并公开位置';
      confirmEnabled = true;
      break;
    }
    case 'spikes': {
      title = '尖刺';
      glyph = 'spikes';
      desc =
        '同时攻击上下左右四个方向上距离 1 和 2 的十字 8 格（不含自己所在格；棋盘边缘处只会覆盖界内格子）。确认后公开你的位置与结果；无敌可挡。';
      const remaining = getPlayerSkillUses(actor, 'spikes') ?? 0;
      body = `<div class="callout callout-info">${icon('spikes')}<span>本次消耗 1 次：剩余 ${remaining} → ${Math.max(0, remaining - 1)} 次；确认后将公开你的位置。</span></div>`;
      confirmLabel = '确认尖刺并公开位置';
      confirmEnabled = true;
      break;
    }
    case 'crush': {
      title = '大压';
      glyph = 'crush';
      desc =
        '选择上下左右一个方向，攻击该方向上距离 1~3 的所有界内格子（不含自己所在格）。公开被攻击的格子与结果，不直接公开你的位置；无敌可挡。';
      const remaining = getPlayerSkillUses(actor, 'crush') ?? 0;
      const direction = ui.crushDirection;
      const targets = direction ? getCrushTargets(actor, direction) : [];
      const targetText = !direction
        ? '尚未选择方向。'
        : targets.length > 0
          ? `将攻击：${targets.map(formatCoord).join('、')}。`
          : '该方向没有可攻击的格子。';
      body = `
        <div class="field-block">
          <span class="field-label">攻击方向</span>
          <div class="direction-picker" role="group" aria-label="选择大压的攻击方向">
            ${DIRECTIONS.map((dir) => {
              const active = ui.crushDirection === dir;
              return `
                <button
                  type="button"
                  class="${cx('direction-btn', active && 'is-selected')}"
                  data-action="set-crush-direction"
                  data-direction="${dir}"
                  data-focus-key="crush-${dir}"
                  aria-pressed="${active}"
                  aria-label="攻击方向：${DIRECTION_META[dir].name}"
                >${DIRECTION_META[dir].arrow}<span>${DIRECTION_META[dir].name}</span></button>
              `;
            }).join('')}
          </div>
          <p class="mini-note">${icon('info')} <span>${escapeHtml(targetText)}</span></p>
        </div>
        <div class="callout callout-info">${icon('crush')}<span>本次消耗 1 次：剩余 ${remaining} → ${Math.max(0, remaining - 1)} 次；公开攻击格与结果。</span></div>
      `;
      confirmLabel = direction ? `确认大压（${directionText(direction)}）` : '请选择攻击方向';
      confirmEnabled = direction !== null;
      break;
    }
    case 'curse': {
      title = '诅咒';
      glyph = 'curse';
      desc =
        '对任意一格施放诅咒：目标格内有其他存活玩家时，所有其他玩家各扣 0.5 点血量；诅咒自己所在格且格内无其他玩家时，自己扣 0.5 点血量；自己与其他玩家同格时自己不受影响。扣半两次即死亡，无敌可挡。公开目标格与结果。';
      const remaining = getPlayerSkillUses(actor, 'curse') ?? 0;
      body = `
        ${renderCurseOwnCellWarning(actor, ui.boardTarget)}
        <div class="callout callout-info">${icon('curse')}<span>本次消耗 1 次：剩余 ${remaining} → ${Math.max(0, remaining - 1)} 次；扣血结果将公开。</span></div>
      `;
      confirmLabel = `确认诅咒${boardKey ? ` ${boardKey}` : ''}`;
      confirmEnabled = ui.boardTarget !== null;
      break;
    }
    case 'sprint': {
      title = '疾跑';
      glyph = 'sprint';
      desc =
        '本回合移动至多 6 格：可拐弯、可不走满、可穿过或与其他玩家重叠；原地折返也合法（终点与出发点曼哈顿距离 ≤6）。不公开出发位置与落点，并清空连续「了」计数。';
      const remaining = getPlayerSkillUses(actor, 'sprint') ?? 0;
      body = `<div class="callout callout-info">${icon('sprint')}<span>本次消耗 1 次：剩余 ${remaining} → ${Math.max(0, remaining - 1)} 次；公开日志只显示使用了「疾跑」。</span></div>`;
      confirmLabel = `确认疾跑${boardKey ? `至 ${boardKey}` : ''}`;
      confirmEnabled = ui.boardTarget !== null;
      break;
    }
    case 'stun': {
      title = '眩晕';
      glyph = 'stun';
      desc =
        '仅双人模式可用。使用后对方接下来的 2 个回合被跳过，你立即获得 2 个额外行动回合；然后轮到对方正常行动。';
      const remaining = getPlayerSkillUses(actor, 'stun') ?? 0;
      body = `<div class="callout callout-info">${icon('stun')}<span>本次消耗 1 次：剩余 ${remaining} → ${Math.max(0, remaining - 1)} 次。再次使用「眩晕」会刷新（而不是叠加延长）双方剩余眩晕回合；拥有「眩晕」的玩家需要 ${requiredVictoryPointsFor(actor)} 个胜利点数才能直接获胜。被跳过的回合不执行行动，也不改变对方的连续「了」与无敌剩余回合。</span></div>`;
      confirmLabel = '确认使用「眩晕」';
      confirmEnabled = true;
      break;
    }
    case 'domain': {
      title = '领域';
      glyph = 'domain';
      desc =
        '以自己为中心的 3×3 范围内所有存活玩家被拉入 2×2 死斗，你是死斗先手。若 3×3 内只有自己，则自己扣 0.5 点血量（无敌可挡），领域结束、不进入死斗。';
      body = `<div class="callout callout-info">${icon('domain')}<span>死斗中只能使用「了」「走 2 步」或普通攻击（不能进行搜区和查行列），所有技能（含被动与触发）不可用；死亡永久，唯一存活者回到进入死斗前的原位置。</span></div>`;
      confirmLabel = '确认发动「领域」';
      confirmEnabled = true;
      break;
    }
    case 'searchArea': {
      title = '搜区';
      glyph = 'searchArea';
      desc = `选择一名其他存活玩家，机器裁判会公开其当前所在四分区（左上 / 右上 / 左下 / 右下）。每位玩家一局最多进行 ${SEARCH_AREA_LIMIT} 次搜区，你本局剩余 ${actor.searchUsesLeft} 次。隐秘玩家不能被指定；死斗中不能进行搜区。`;
      const target = ui.supportTargetId ? getPlayer(game, ui.supportTargetId) : undefined;
      const validTarget =
        target &&
        target.alive &&
        target.id !== actor.id &&
        target.inDuel === actor.inDuel &&
        (actor.inDuel || !target.publicSkills.includes('stealth'));
      body = `
        <div class="callout callout-info">${icon('searchArea')}<span>本局搜区次数：剩余 <b>${actor.searchUsesLeft}</b> / ${SEARCH_AREA_LIMIT} 次（每成功搜区一次扣 1 次；非法目标不扣次数）。</span></div>
        <div class="field-block"><span class="field-label">选择目标玩家</span>${renderTargetChips(game, actor, ui)}</div>
      `;
      confirmLabel =
        actor.searchUsesLeft > 0
          ? validTarget
            ? `确认搜区 ${target.name}（剩余 ${actor.searchUsesLeft} 次）`
            : '请选择目标玩家'
          : `本局 ${SEARCH_AREA_LIMIT} 次搜区已用完`;
      confirmEnabled = !!validTarget && actor.searchUsesLeft > 0;
      break;
    }
    case 'inspectLine': {
      title = '查行列';
      glyph = 'inspectLine';
      desc = '选择一名其他存活玩家，指定询问其所在行或所在列，机器裁判会公开真实答案。规则更新：询问行时你必须同时公开自己所在列；询问列时你必须同时公开自己所在行。隐秘玩家不能被指定。死斗中不能进行查行列。';
      const target = ui.supportTargetId ? getPlayer(game, ui.supportTargetId) : undefined;
      const validTarget =
        target &&
        target.alive &&
        target.id !== actor.id &&
        target.inDuel === actor.inDuel &&
        (actor.inDuel || !target.publicSkills.includes('stealth'));
      const lineWord = ui.lineType === 'row' ? '所在行' : '所在列';
      const ownPos = activePosition(actor);
      const selfRevealHint =
        ui.lineType === 'row'
          ? `询问所在行：公开日志会同时公开你所在列${ownPos ? `（${COL_LETTERS[ownPos.col]} 列）` : ''}。`
          : `询问所在列：公开日志会同时公开你所在行${ownPos ? `（第 ${ownPos.row} 行）` : ''}。`;
      body = `
        <div class="callout callout-info">${icon('eye')}<span>${escapeHtml(selfRevealHint)}</span></div>
        <div class="field-block"><span class="field-label">选择目标玩家</span>${renderTargetChips(game, actor, ui)}</div>
        <div class="field-block">
          <span class="field-label">询问内容</span>
          ${renderLineTypeToggle(ui, '问所在行', '问所在列')}
        </div>
      `;
      confirmLabel = validTarget ? `确认询问 ${target.name} 的${lineWord}` : '请选择目标玩家';
      confirmEnabled = !!validTarget;
      break;
    }
    case 'flashlight': {
      title = '手电';
      glyph = 'flashlight';
      desc = '选择一行或一列，公开该行/列上全部存活玩家的真实位置，包括你自己。隐秘不能免疫手电；使用无次数限制。';
      body = `
        <div class="field-block">
          <span class="field-label">照射方向</span>
          ${renderLineTypeToggle(ui, '照一行', '照一列')}
        </div>
        <div class="field-block">
          <span class="field-label">${ui.lineType === 'row' ? '选择行' : '选择列'}</span>
          <div class="line-picker" role="group" aria-label="${ui.lineType === 'row' ? '选择行' : '选择列'}" style="--line-count:${game.boardSize}">
            ${Array.from({ length: game.boardSize }, (_, index) => index)
              .map((index) => {
                const label = ui.lineType === 'row' ? String(index + 1) : COL_LETTERS[index];
                const selected = ui.lineIndex === index;
                return `
                  <button
                    type="button"
                    class="${cx('line-btn', selected && 'is-selected')}"
                    data-action="select-line-index"
                    data-index="${index}"
                    data-focus-key="line-${ui.lineType}-${index}"
                    aria-pressed="${selected}"
                    aria-label="${lineLabel(ui.lineType, index)}"
                  >${label}</button>
                `;
              })
              .join('')}
          </div>
        </div>
      `;
      confirmLabel =
        ui.lineIndex !== null
          ? `确认照射${ui.lineType === 'col' ? ' ' : ''}${lineLabel(ui.lineType, ui.lineIndex)}`
          : '请选择要照射的行或列';
      confirmEnabled = ui.lineIndex !== null;
      break;
    }
    case 'invincible': {
      title = '无敌';
      glyph = 'invincible';
      desc = '使用当回合立即免疫所有伤害，并连续覆盖 5 个自己的回合（含当前回合）；第 6 个自己的回合开始前失效。';
      body = `<div class="callout callout-info">${icon('shield')}<span>无敌可挡下所有伤害（包括普通攻击、技能攻击、诅咒扣半、死斗伤害与领域单人扣 0.5）；不阻挡眩晕等非伤害效果。</span></div>`;
      confirmLabel = '确认使用「无敌」';
      confirmEnabled = true;
      break;
    }
  }

  return `
    <div class="action-detail" data-selection="${selection.type}">
      <div class="detail-head">
        <div class="detail-title">
          <span class="detail-glyph">${icon(glyph)}</span>
          <div>
            <span class="eyebrow">已选行动</span>
            <h3>${title}</h3>
          </div>
        </div>
        <button
          type="button"
          class="btn btn-ghost btn-sm detail-back"
          data-action="cancel-selection"
          data-focus-key="cancel-selection"
          aria-label="取消当前行动并重新选择"
          title="取消当前行动并重新选择"
        >${icon('restart')}<span>重选</span></button>
      </div>
      <p class="selection-desc">${desc}</p>
      ${body}
      ${
        boardKey &&
        ['le', 'walkTwo', 'normalAttack', 'goldenBlade', 'bow', 'curse', 'sprint'].includes(
          selection.type,
        )
          ? `<div class="target-readout"><span class="coord-badge">${boardKey}</span><span>已选择目标格；点击棋盘上其他高亮格可更改。</span></div>`
          : ''
      }
      <button
        type="button"
        class="btn btn-primary btn-block"
        data-action="confirm-action"
        data-focus-key="confirm-action"
        ${confirmEnabled ? '' : 'disabled'}
      ><span>${escapeHtml(confirmLabel)}</span>${icon('check')}</button>
    </div>
  `;
}

function renderKillRewardActionColumn(
  game: GameState,
  actor: PlayerState,
  seatIndex: number,
): string {
  const passiveBlocked = hasPassiveSkill(actor) || actor.passiveLearned;
  const options = SKILL_ORDER.map((skillId) => {
    const skill = SKILLS[skillId];
    const ownedUses = getPlayerSkillUses(actor, skillId);
    const owned = ownedUses !== undefined;
    const skillPassiveBlocked = isPassiveSkill(skillId) && passiveBlocked;
    const twoPlayerBlocked = skill.requiresTwoPlayers === true && game.players.length !== 2;
    const disabled = skillPassiveBlocked || twoPlayerBlocked;
    const reason = skillPassiveBlocked
      ? '已拥有/学习过被动技能，不能重复学习'
      : twoPlayerBlocked
        ? '仅双人模式可用'
        : owned
          ? `已拥有「${skill.name}」，再学将叠加次数：${skill.description}`
          : skill.description;
    let subLabel: string;
    if (skillPassiveBlocked) subLabel = '不可重复学';
    else if (twoPlayerBlocked) subLabel = '仅双人';
    else if (owned) subLabel = ownedUses === null ? '已拥有 · 无限制' : `已拥有 · 再学 +${skill.uses ?? 0} 次`;
    else subLabel = skill.kind === 'active' ? '主动 · 新增' : skill.kind === 'passive' ? '被动 · 新增' : '触发 · 新增';
    return `
      <button
        type="button"
        class="${cx('reward-skill-btn', owned && 'is-current', disabled && 'is-disabled')}"
        data-action="learn-skill"
        data-skill="${skillId}"
        data-focus-key="learn-${skillId}"
        title="${escapeHtml(reason)}"
        aria-label="秘密学习「${escapeHtml(skill.name)}」${disabled ? `（${escapeHtml(reason)}）` : ''}"
        ${disabled ? 'disabled' : ''}
      >
        <span class="reward-skill-icon" data-skill="${skillId}">${icon(SKILL_ICONS[skillId])}</span>
        <span class="reward-skill-text">
          <b>${skill.name}</b>
          <small>${subLabel}</small>
        </span>
      </button>
    `;
  }).join('');

  return `
    <aside class="action-column" style="${colorVars(seatIndex)}">
      <div class="panel action-panel reward-panel">
        <div class="panel-head action-head">
          <div>
            <span class="eyebrow">击杀奖励 · 秘密选择</span>
            <h2>新增一个技能 / 叠加次数</h2>
          </div>
          <span class="panel-kicker">其他人不可见</span>
        </div>
        <p class="selection-desc">
          你击杀了玩家！立刻秘密学习一个新技能：<b>原有技能全部保留</b>；若已拥有该主动/触发技能，
          则把其次数叠加（例如金刀剩 5 次时再学金刀 → 5 + 6 = 11 次）。随后<b>再行动一次</b>。
          其他玩家只知道你学习了新技能，<b>不知道具体是什么</b>；被动技能每名玩家整局最多拥有/学习一个。
        </p>
        <div class="callout callout-info">
          ${icon('sparkles')}
          <span>当前已拥有技能：<b>${escapeHtml(ownedSkillNames(actor))}</b>${
            passiveBlocked ? '；你已拥有/学习过被动技能，本次只能选择主动或触发技能。' : '。'
          }</span>
        </div>
        <div class="reward-skill-grid" role="group" aria-label="选择要秘密学习的技能">${options}</div>
        <button
          type="button"
          class="btn btn-secondary btn-block"
          data-action="skip-learn-skill"
          data-focus-key="skip-learn-skill"
        >${icon('arrowRight')}<span>不学习新技能，保留当前全部技能并继续行动</span></button>
        <p class="mini-note">${icon('lock')} 公开日志只会记录「秘密学习了新技能」，不会出现技能名；该选择仅你与结算后的裁判回放可见。</p>
      </div>
    </aside>
  `;
}

function renderFinisherActionColumn(
  ui: UiState,
  actor: PlayerState,
  seatIndex: number,
): string {
  const target = ui.finisherTarget;
  const key = targetKey(target);
  const remaining = getPlayerSkillUses(actor, 'finisher') ?? 0;
  return `
    <aside class="action-column" style="${colorVars(seatIndex)}">
      <div class="panel action-panel finisher-panel">
        ${errorHtml(ui.error)}
        <div class="finisher-banner">
          <span class="finisher-icon">${icon('finisher')}</span>
          <div>
            <span class="eyebrow">触发技能 · 补刀</span>
            <h2>普通攻击未命中，再攻击一次？</h2>
          </div>
        </div>
        <p class="selection-desc">
          你的普通攻击没有命中任何玩家。「补刀」剩余 <b>${remaining}</b> 次，可立即再普通攻击一次：
          仍限自己所在格或上下左右相邻格，<b>不占用额外回合</b>，且不会再次触发补刀。
        </p>
        <div class="field-block">
          <span class="field-label">追加攻击目标</span>
          ${
            key
              ? `<div class="target-readout"><span class="coord-badge">${key}</span><span>已选择目标；点击棋盘上其他高亮格可更改。</span></div>`
              : `<p class="muted-note">请在棋盘上选择自己所在格或上下左右相邻格。</p>`
          }
        </div>
        ${renderOwnCellWarning(actor, target, '目标格')}
        <div class="detail-actions">
          <button
            type="button"
            class="btn btn-danger btn-block"
            data-action="confirm-finisher"
            data-focus-key="confirm-finisher"
            ${target ? '' : 'disabled'}
          >${icon('finisher')}<span>${key ? `发动补刀攻击 ${key}` : '选择目标后发动补刀'}</span></button>
          <button
            type="button"
            class="btn btn-secondary btn-block"
            data-action="decline-finisher"
            data-focus-key="decline-finisher"
          >放弃补刀，结束回合</button>
        </div>
        <p class="mini-note">${icon('info')} 追加攻击的目标与结果会进入公开日志；「补刀」触发与次数只记入裁判侧。</p>
      </div>
    </aside>
  `;
}

function renderActionColumn(
  game: GameState,
  ui: UiState,
  actor: PlayerState,
  seatIndex: number,
  inDuel: boolean,
): string {
  if (game.pendingKillReward?.playerId === actor.id) {
    return renderKillRewardActionColumn(game, actor, seatIndex);
  }
  if (game.pendingFinisher?.playerId === actor.id) {
    return renderFinisherActionColumn(ui, actor, seatIndex);
  }
  if (game.pendingTurnEnd) {
    return `
      <aside class="action-column" style="${colorVars(seatIndex)}">
        <div class="panel action-panel turn-end-panel">
          <div class="panel-head action-head">
            <div>
              <span class="eyebrow">回合收尾</span>
              <h2>本回合行动已结束</h2>
            </div>
            <span class="panel-kicker">等待确认</span>
          </div>
          <div class="turn-end-art" aria-hidden="true">${icon('check')}</div>
          <p class="selection-desc">
            行动与动态效果已播放完毕。请点击棋盘上方的「<b>确认结束回合</b>」按钮，再结束本回合并交给下一位玩家。
          </p>
          <p class="mini-note">${icon('info')} 确认前不会扣除无敌 / 足力健计数，也不会切换玩家；额外回合、眩晕跳过与击杀奖励仍按正常规则结算。</p>
        </div>
      </aside>
    `;
  }

  // 选定行动后，右侧面板只保留目标选择与确认，避免重复信息并让确认按钮保持在视野内。
  if (ui.selection) {
    return `
      <aside class="action-column" style="${colorVars(seatIndex)}">
        <div class="panel action-panel action-panel--detail${inDuel ? ' action-panel--duel' : ''}">
          ${errorHtml(ui.error)}
          ${renderSelectionDetail(game, actor, ui, ui.selection)}
        </div>
      </aside>
    `;
  }

  const twoByTwo = isClassicTwoByTwoBoard(game);
  const kicker = inDuel ? '技能禁用' : '二选一';
  const heading = inDuel ? '选择普通操作' : '选择本回合行动';
  const eyebrow = inDuel ? '死斗行动面板' : '行动面板';
  const hasActive = actor.skills.some((entry) => SKILLS[entry.skillId].kind === 'active');
  const skillHint = inDuel
    ? '所有技能不可用'
    : hasActive
      ? '技能库存 · 每回合选一项'
      : '被动 / 触发，不单独占用行动';
  const placeholderText = inDuel
    ? '死斗中只能使用「了」「走 2 步」或普通攻击（搜区、查行列与呐喊不可用）：从上方选择一项普通操作，再在棋盘或本面板中指定目标。'
    : '从上方选择一项普通操作或技能，再在棋盘或本面板中指定目标。击杀玩家后可秘密新增技能/叠加次数并再行动一次。';

  return `
    <aside class="action-column" style="${colorVars(seatIndex)}">
      <div class="panel action-panel${inDuel ? ' action-panel--duel' : ''}">
        <div class="panel-head action-head">
          <div>
            <span class="eyebrow">${eyebrow}</span>
            <h2>${heading}</h2>
          </div>
          <span class="panel-kicker">${kicker}</span>
        </div>

        ${errorHtml(ui.error)}

        <div class="op-section">
          <div class="section-label"><span>普通操作</span><small>每回合选一项</small></div>
          <div class="op-list">${renderNormalOpButtons(actor, ui, inDuel, twoByTwo)}</div>
        </div>

        <div class="op-section">
          <div class="section-label">
            <span>技能${inDuel ? '（已封锁）' : ''}</span>
            <small>${skillHint}</small>
          </div>
          ${renderSkillArea(actor, ui, inDuel, twoByTwo)}
        </div>

        <div class="action-placeholder">
          <span class="placeholder-glyph">${icon(inDuel ? 'lock' : 'sparkles')}</span>
          <p>${placeholderText}</p>
        </div>
      </div>
    </aside>
  `;
}

// ---------------------------------------------------------------------------
// 回合页
// ---------------------------------------------------------------------------

/**
 * 经典模式缩圈预警条（v3.2）：与薛定谔模式相同的节奏——提前两轮提示下一次缩圈时点与即将缩掉的格子。
 * 死斗 2×2 棋盘不受缩圈影响，死斗期间不显示。
 */
function renderClassicShrinkBanner(game: GameState, inDuel: boolean): string {
  if (inDuel || game.shrinkBatches.length === 0) return '';
  const round = nextClassicShrinkRoundNumber(game);
  if (round === null) {
    if (game.shrinkBatchesApplied === 0) return '';
    return `<div class="shrink-banner shrink-banner--done shrink-banner--classic"><span class="shrink-badge">${icon('domain')} 安全区</span><span>所有缩圈已完成，剩余中央 2×2 安全区。</span></div>`;
  }
  if (!shouldWarnClassicShrink(game)) return '';
  const cells = nextClassicShrinkCells(game);
  if (cells.length === 0) return '';
  const leader = getClassicShrinkLeader(game);
  const leaderTurn = nextClassicShrinkLeaderTurnNumber(game) ?? round;
  const imminent = round - classicCurrentRoundNumber(game) <= 1;
  return `
    <div class="shrink-banner shrink-banner--warning shrink-banner--classic" role="status">
      <span class="shrink-badge">${icon('domain')} 缩圈预警</span>
      <span>下一次缩圈：<b>${leader ? `${escapeHtml(leader.name)} 的` : '首位存活玩家的'}第 ${leaderTurn} 回合开始前（第 ${round} 轮开始前）</b>${imminent ? ' · <b>本轮结束后立即缩圈</b>' : ''}；本批将缩掉：<b class="shrink-preview-cells">${escapeHtml(cells.map(formatCoord).join('、'))}</b>。棋盘上已用琥珀虚线标出即将缩掉的格子；缩圈时停留在这些格子的玩家会被直接淘汰。</span>
    </div>`;
}

/** 棋子棋盘上的缩圈图例（已缩掉 / 即将缩掉）。 */
function shrinkLegendHtml(
  removedCount: number,
  previewCount: number,
  extraClass = '',
): string {
  if (removedCount === 0 && previewCount === 0) return '';
  return `<div class="shrink-legend${extraClass ? ` ${extraClass}` : ''}">
    ${removedCount > 0 ? '<span><i class="lg-shrink-removed"></i> 已缩掉（不可进入）</span>' : ''}
    ${previewCount > 0 ? '<span><i class="lg-shrink-preview"></i> 即将缩掉（缩圈时停留在此会被淘汰）</span>' : ''}
  </div>`;
}

export function renderTurnView(game: GameState, ui: UiState): string {
  const current = getTurnPlayers(game);
  if (!current) return '';
  const actorState = current.player;
  const seat = current.seatIndex;
  const inDuel = actorState.inDuel;
  const duel = game.duel;
  const visual = buildTurnVisual(game, actorState, ui);
  const removedKeys = !inDuel && game.removedCells.length > 0 ? new Set(game.removedCells.map(coordKey)) : undefined;
  const shrinkPreviewKeys =
    !inDuel && shouldWarnClassicShrink(game)
      ? new Set(nextClassicShrinkCells(game).map(coordKey))
      : undefined;
  const shrinkBanner = renderClassicShrinkBanner(game, inDuel);
  const shrinkLegend = shrinkLegendHtml(
    removedKeys?.size ?? 0,
    shrinkPreviewKeys ? [...shrinkPreviewKeys].filter((key) => !removedKeys?.has(key)).length : 0,
  );

  const chip = inDuel ? `死斗 · 第 ${game.turnNumber} 回合` : `第 ${game.turnNumber} 回合`;
  const orderText =
    inDuel && duel
      ? `死斗行动顺序 ${duel.currentIndex + 1}/${duel.order.length}`
      : `行动顺序 ${game.currentPlayerIndex + 1}/${game.turnOrder.length}`;
  const headingTail = inDuel ? ' 的死斗回合' : ' 的回合';
  const boardSize = inDuel ? DUEL_SIZE : game.boardSize;
  const publicMarks = boardMarksFor(game, inDuel ? 'duel' : 'main');
  const debugBar =
    game.debugMode && !actorState.isAi
      ? (() => {
          const blocked = !!game.pendingFinisher || !!game.pendingKillReward;
          const blockedText = game.pendingKillReward
            ? '请先领取击杀奖励，再确认结束回合。'
            : game.pendingFinisher
              ? '请先完成补刀结算（发动或放弃），再确认结束回合。'
              : '调试模式：本次回合不会自动结束，可连续行动多次；完成后点击右侧按钮交给下一位玩家。';
          return `
            <div class="debug-turn-bar" role="status">
              <span class="debug-turn-badge">DEBUG</span>
              <span class="debug-turn-text">${escapeHtml(blockedText)}</span>
              <button
                type="button"
                class="btn btn-primary btn-sm debug-end-btn"
                data-action="debug-end-turn"
                data-focus-key="debug-end-turn"
                ${blocked ? 'disabled' : ''}
              >${icon('check')}<span>确认结束回合</span></button>
            </div>`;
        })()
      : '';
  const pendingEndBar = game.pendingTurnEnd
    ? `
            <div class="turn-end-bar" role="status">
              <span class="turn-end-badge">${icon('check')} 回合结束</span>
              <span class="turn-end-text">行动与动态效果已播放完毕：确认后结束本回合，再交给下一位玩家。</span>
              <button
                type="button"
                class="btn btn-primary btn-sm turn-end-btn"
                data-action="confirm-end-turn"
                data-focus-key="confirm-end-turn"
              >${icon('check')}<span>确认结束回合</span></button>
            </div>`
    : '';

  return `
    <div class="page turn-page${game.debugMode ? ' turn-page--debug' : ''}${game.pendingTurnEnd ? ' turn-page--pending-end' : ''}" style="${colorVars(seat)}">
      <div class="turn-grid">
        ${renderSideColumn(game, actorState, seat, inDuel)}
        <section class="board-column">
          <div class="turn-heading">
            <div>
              <div class="eyebrow">
                <span class="turn-chip${inDuel ? ' turn-chip--duel' : ''}">${chip}</span>
                <span>${orderText}</span>
                ${game.debugMode ? '<span class="debug-chip">DEBUG</span>' : ''}
              </div>
              <h1><span class="name-accent">${escapeHtml(actorState.name)}</span>${headingTail}</h1>
            </div>
            <span class="privacy-pill">${icon('lock')} 只显示你的位置</span>
          </div>
          ${pendingEndBar}${debugBar}
          <div class="panel board-panel${inDuel ? ' board-panel--duel' : ''}">
            ${renderTurnBoard(actorState, seat, visual.highlights, visual.previewKeys, boardSize, publicMarks, ui.battleFx, {
              removedKeys,
              shrinkPreviewKeys,
            })}
            ${boardMarksLegendHtml(publicMarks)}
            ${shrinkLegend}
            <div class="board-caption">
              ${icon(inDuel ? 'domain' : 'info')}
              <span>${escapeHtml(visual.caption)}</span>
            </div>
          </div>
          ${shrinkBanner}
        </section>
        ${renderActionColumn(game, ui, actorState, seat, inDuel)}
        ${renderLogCard(game, 'turn')}
      </div>
    </div>
  `;
}

function getTurnPlayers(game: GameState): { player: PlayerState; seatIndex: number } | null {
  let player: PlayerState;
  try {
    player = getCurrentPlayer(game);
  } catch {
    return null;
  }
  return { player, seatIndex: getPlayerIndex(game, player.id) };
}

// ---------------------------------------------------------------------------
// 对局结束 · 雾散公开全部位置（赢家确认后进入结算）
// ---------------------------------------------------------------------------

export function renderRevealView(game: GameState): string {
  const winner = game.result === 'winner' ? getPlayer(game, game.winnerIds[0] ?? '') : undefined;
  const seat = winner ? getPlayerIndex(game, winner.id) : 0;
  const isDraw = game.result === 'draw' || !winner;
  const winByPoints = !isDraw && game.winReason === 'victoryPoints';
  const winnerTarget = winner ? requiredVictoryPointsFor(winner) : VICTORY_POINTS_TO_WIN;
  const aliveCount = game.players.filter((player) => player.alive).length;

  const titleHtml = isDraw
    ? `<h1 class="result-title result-title--draw"><span class="result-icon">${icon('users')}</span><span>平局</span></h1>`
    : `<h1 class="result-title" style="${colorVars(seat)}">
         <span class="result-icon result-icon--winner" style="${colorVars(seat)}">${icon(winByPoints ? 'shout' : 'crown')}</span>
         <span class="result-winner">${tokenMarkup(winner.name, seat, { size: 'xl', title: winner.name })}<span>${escapeHtml(winner.name)}</span></span>
         <span class="result-win-word">获胜</span>
       </h1>`;

  const playerList = getTurnOrderedPlayers(game)
    .map((player) => {
      const playerSeat = getPlayerIndex(game, player.id);
      const status = player.alive ? '存活' : '已淘汰';
      const positionText = player.position ? formatCoord(player.position) : '未知';
      return `
        <li class="${cx('reveal-player', !player.alive && 'is-dead', player.id === winner?.id && 'is-winner')}">
          ${tokenMarkup(player.name, playerSeat, {
            size: 'sm',
            title: player.name,
            extraClass: player.alive ? '' : 'token--fallen',
          })}
          <span class="reveal-player-main">
            <b>${escapeHtml(player.name)}</b>
            <small>${escapeHtml(ownedSkillNames(player))} · ${status} · 胜利点数 ${player.victoryPoints}/${requiredVictoryPointsFor(player)}</small>
          </span>
          <span class="coord-badge">${positionText}</span>
        </li>
      `;
    })
    .join('');

  const confirmLabel = isDraw ? '确认并进入结算' : `${winner ? winner.name : '赢家'} 确认 · 进入结算`;

  return `
    <div class="page reveal-page" style="${colorVars(seat)}">
      <section class="panel reveal-hero" aria-labelledby="reveal-heading">
        <span class="eyebrow" id="reveal-heading">${icon('eye')} 对局结束 · 雾散</span>
        ${titleHtml}
        <p class="result-sub">
          ${
            isDraw
              ? '本次结算后无存活者，本局判为平局。'
              : winByPoints
                ? `${escapeHtml(winner?.name ?? '赢家')} 通过连续「呐喊」获得 ${winnerTarget} 个胜利点数，直接获胜！`
                : '雾已散去，最后一名存活者已经诞生。'
          }
          以下是全部玩家（包括已淘汰者）最后所在的位置，确认后进入结算页。
        </p>
        <div class="result-meta">
          <span class="meta-chip">${icon('grid')} ${game.boardSize}×${game.boardSize} 棋盘</span>
          <span class="meta-chip">${icon('users')} ${game.players.length} 人局</span>
          <span class="meta-chip">${icon('normalAttack')} 进行到第 ${game.turnNumber} 回合</span>
          <span class="meta-chip">${icon('shield')} 存活者 ${aliveCount} 人</span>
        </div>
      </section>

      <div class="reveal-layout">
        <section class="panel reveal-board-panel" aria-label="对局结束时全部玩家位置">
          <div class="panel-title-row">
            <h3>${icon('grid')} 全部玩家位置 · ${game.boardSize}×${game.boardSize}</h3>
            <span class="log-count">雾散公开 · 包含已淘汰玩家</span>
          </div>
          ${renderFinalRevealBoard(game)}
        </section>
        <aside class="panel reveal-side">
          <div class="panel-title-row">
            <h3>${icon('users')} 最终名单与位置</h3>
            <span class="log-count">按行动顺序</span>
          </div>
          <ol class="reveal-player-list">${playerList}</ol>
          <div class="reveal-confirm">
            <p class="mini-note">${icon('info')} <span>确认后进入结算页；结算页可查看完整「对局回放」与「裁判面板（公开复盘）」。</span></p>
            <button
              type="button"
              class="btn btn-primary btn-lg btn-block"
              data-action="confirm-result"
              data-focus-key="confirm-result"
            >${icon('check')}<span>${escapeHtml(confirmLabel)}</span></button>
          </div>
        </aside>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// 结算页
// ---------------------------------------------------------------------------

export function renderResultView(game: GameState): string {
  const winner = game.result === 'winner' ? getPlayer(game, game.winnerIds[0] ?? '') : undefined;
  const seat = winner ? getPlayerIndex(game, winner.id) : 0;
  const aliveCount = game.players.filter((player) => player.alive).length;
  const isDraw = game.result === 'draw' || !winner;
  const winByPoints = !isDraw && game.winReason === 'victoryPoints';
  const winnerTarget = winner ? requiredVictoryPointsFor(winner) : VICTORY_POINTS_TO_WIN;

  const titleHtml = isDraw
    ? `<h1 class="result-title result-title--draw"><span class="result-icon">${icon('users')}</span><span>平局</span></h1>`
    : `<h1 class="result-title" style="${colorVars(seat)}">
         <span class="result-icon result-icon--winner" style="${colorVars(seat)}">${icon(winByPoints ? 'shout' : 'crown')}</span>
         <span class="result-winner">${tokenMarkup(winner.name, seat, { size: 'xl', title: winner.name })}<span>${escapeHtml(winner.name)}</span></span>
         <span class="result-win-word">获胜</span>
       </h1>`;

  return `
    <div class="page result-page">
      <section class="panel result-hero" aria-labelledby="result-heading">
        <span class="eyebrow" id="result-heading">对局结束</span>
        ${titleHtml}
        <p class="result-sub">
          ${
            isDraw
              ? '本次结算后无存活者，本局判为平局。'
              : winByPoints
                ? `${escapeHtml(winner?.name ?? '赢家')} 通过连续「呐喊」获得 ${winnerTarget} 个胜利点数，直接获胜！`
                : '最后的存活者已经诞生，其他玩家均已淘汰。'
          }
        </p>
        <div class="result-meta">
          <span class="meta-chip">${icon('grid')} ${game.boardSize}×${game.boardSize} 棋盘</span>
          <span class="meta-chip">${icon('users')} ${game.players.length} 人局</span>
          <span class="meta-chip">${icon('normalAttack')} 进行到第 ${game.turnNumber} 回合</span>
          <span class="meta-chip">${icon('shield')} 存活者 ${aliveCount} 人</span>
        </div>
        <div class="result-actions">
          <button type="button" class="btn btn-primary" data-action="play-again" data-focus-key="play-again">
            ${icon('restart')}<span>再来一局（相同配置）</span>
          </button>
          <button type="button" class="btn btn-secondary" data-action="back-to-setup" data-focus-key="back-to-setup">
            ${icon('users')}<span>返回设置</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary"
            data-action="open-replay"
            data-focus-key="result-replay"
            title="对局结束 · 查看完整对局回放（含全部选位、行动与死斗）"
          >
            ${icon('play')}<span>对局回放</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary"
            data-action="share-replay"
            data-focus-key="result-share"
            title="对局结束 · 生成回放分享链接"
          >
            ${icon('arrowRight')}<span>分享回放链接</span>
          </button>
          <button
            type="button"
            class="btn btn-ghost"
            data-action="open-referee"
            data-focus-key="result-referee"
            title="对局结束 · 公开查看机器裁判记录"
          >
            ${icon('referee')}<span>裁判面板（公开复盘）</span>
          </button>
        </div>
      </section>
      ${renderLogCard(game, 'result')}
    </div>
  `;
}

// ---------------------------------------------------------------------------
// 裁判面板（仅在打开时渲染进 DOM）
// ---------------------------------------------------------------------------

function renderRefereeTable(game: GameState): string {
  const rows = getTurnOrderedPlayers(game)
    .map((player) => {
      const seat = getPlayerIndex(game, player.id);
      let position = player.position ? formatCoord(player.position) : '未选位';
      if (player.inDuel) {
        position = `主 ${player.position ? formatCoord(player.position) : '?'} / 斗 ${
          player.duelPosition ? formatCoord(player.duelPosition) : '未选'
        }`;
      }
      const notes: string[] = [];
      if (player.footStrengthUsedLastTurn) notes.push('足力健：上回合已触发');
      if (player.invincibleTurns > 0) notes.push(`无敌剩余 ${player.invincibleTurns} 回合`);
      if (player.extraTurns > 0) notes.push(`额外行动回合 ${player.extraTurns}`);
      if (player.stunSkipTurns > 0) notes.push(`待跳过回合 ${player.stunSkipTurns}`);
      if (game.pendingFinisher?.playerId === player.id) notes.push('等待补刀结算');
      if (game.pendingKillReward?.playerId === player.id) notes.push('击杀奖励待领取（秘密学习技能）');
      if (player.victoryPoints > 0) notes.push(`胜利点数 ${player.victoryPoints}/${requiredVictoryPointsFor(player)}`);
      if (player.shoutStreak > 0) notes.push(`连续呐喊 ${player.shoutStreak}`);
      notes.push(`已普通攻击 ${player.normalAttacksPerformed} 次`);
      const publicSkill = publicSkillSummary(player);
      const noteText = notes.length ? notes.join('；') : '—';
      return `
        <tr class="${cx(!player.alive && 'is-dead')}">
          <td>
            <span class="ref-player">
              ${tokenMarkup(player.name, seat, { size: 'sm', title: player.name })}
              <span><b>${escapeHtml(player.name)}</b><small>${player.id}</small></span>
            </span>
          </td>
          <td>${player.alive ? `<span class="ref-status ref-status--alive">存活</span>` : `<span class="ref-status ref-status--dead">淘汰</span>`}</td>
          <td><span class="hp-badge${player.hp <= 0 ? ' is-zero' : ''}">${player.hp}</span></td>
          <td class="mono nowrap">${position}</td>
          <td class="nowrap">${icon(SKILL_ICONS[player.skillId])} ${escapeHtml(ownedSkillNames(player))} <small class="muted">· 公开：${escapeHtml(publicSkill)} · 剩 ${player.skillUsesLeft === null ? '∞' : (player.skillUsesLeft ?? 0)} 主技能次数</small></td>
          <td class="num">${player.consecutiveLeCount}</td>
          <td class="num">${player.invincibleTurns}</td>
          <td><small>${escapeHtml(noteText)}</small></td>
        </tr>
      `;
    })
    .join('');

  return `
    <div class="table-scroll">
      <table class="ref-table">
        <thead>
          <tr>
            <th>玩家</th>
            <th>状态</th>
            <th>血量</th>
            <th>真实位置</th>
            <th>技能（剩余）</th>
            <th>连续了</th>
            <th>无敌</th>
            <th>裁判备注</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderRefereeLogs(game: GameState): string {
  const combined = Object.entries(game.privateLogs)
    .flatMap(([playerId, entries]) => entries.map((entry) => ({ ...entry, playerId })))
    .sort((a, b) => a.id - b.id);

  if (combined.length === 0) {
    return `<p class="empty-note">暂无裁判私密记录。</p>`;
  }

  return `
    <ol class="ref-log-list">
      ${combined
        .map((entry) => {
          const player = getPlayer(game, entry.playerId);
          const seat = getPlayerIndex(game, entry.playerId);
          const turnLabel = entry.turn === 0 ? '选位' : `T${entry.turn}`;
          return `
            <li class="ref-log-item">
              <span class="log-turn">${turnLabel}</span>
              <span class="ref-log-player">${player ? tokenMarkup(player.name, seat, { size: 'xs', title: player.name }) : ''}${player ? escapeHtml(player.name) : entry.playerId}</span>
              <p>${escapeHtml(entry.text)}</p>
            </li>
          `;
        })
        .join('')}
    </ol>
  `;
}

// ---------------------------------------------------------------------------
// 规则介绍（雾中手札）——设置页大标题右上方的「?」
// ---------------------------------------------------------------------------

const RULES_OPS: Array<{ index: string; name: string; text: string }> = [
  { index: '1', name: '了', text: '上下左右走 1 格，不公开位置；通常最多连续使用 2 个自己的回合；缩到 2×2 后与死斗相同，不能连续两次使用（最多 1 次）。' },
  { index: '2', name: '走 2 步', text: '恰好 2 步、可拐弯，但终点不能回到出发格（足力健的「了」走 2 格同样不能回原地）；公开出发位置，不公开落点。' },
  { index: '3', name: '搜区', text: '让一名其他存活玩家公开所在 3×3 分区；每位玩家一局最多进行 5 次搜区；隐秘玩家不可指定，死斗中不可用。' },
  { index: '4', name: '普通攻击', text: '攻击自己所在格或上下左右相邻格；公开目标与结果，攻击自己所在空格会自杀。' },
  {
    index: '5',
    name: '查行列',
    text: '询问目标所在行或列；问行时你公开自己所在列，问列时你同时公开自己所在行；隐秘玩家不可指定，死斗中不可用。',
  },
  {
    index: '6',
    name: '呐喊',
    text: `进行过至少 1 次普通攻击（补刀不额外计数）即可使用；公开广播自己的真实坐标；连续使用（中间不能穿插其他行动）从第 2 次起每次获得 1 个胜利点数，达到 ${VICTORY_POINTS_TO_WIN} 点立即直接获胜（选/拥有「眩晕」者需 4 点）；死斗中不可用。`,
  },
];

const RULES_SKILLS: Array<{ id: SkillId; uses: string; text: string }> = [
  { id: 'flashlight', uses: '无限制', text: '公开一行或一列上所有存活玩家的位置（包括自己）；隐秘无法免疫。' },
  { id: 'heavyStrike', uses: '1 次', text: '攻击周围一圈 8 格（不含自己格），并公开自己的位置；无敌可挡。' },
  { id: 'goldenBlade', uses: '6 次', text: '攻击斜对角相邻 1 格；公开日志显示「使用金刀攻击目标格」与结果。' },
  { id: 'bow', uses: '1 次', text: '攻击场上任意一格；射击自己所在格按普通攻击规则结算。' },
  { id: 'curse', uses: '4 次', text: '目标格内其他存活玩家各扣 0.5；若目标是自己所在格且没有别人，则自己扣 0.5。' },
  { id: 'footStrength', uses: '被动', text: '使用「了」时可选择走 1 格或 2 格（2 格不能回到出发格；不能连续两回合走 2 格），仍计入连续「了」。' },
  { id: 'sprint', uses: '2 次', text: '移动到曼哈顿距离 ≤6 的任意格子；不公开出发位置与落点，并清空连续「了」计数。' },
  { id: 'stun', uses: '2 次 · 仅双人', text: '刷新双方眩晕额度为 2（不叠加延长）：对方接下来 2 个回合被跳过，你立即获得 2 个额外行动回合；拥有眩晕者需 4 个胜利点数才能直接获胜。' },
  { id: 'spikes', uses: '1 次', text: '同时攻击上下左右距离 1、2 的十字 8 格，并公开自己的位置。' },
  { id: 'crush', uses: '2 次', text: '选择上下左右一个方向，攻击该方向距离 1~3 的格子，并公开被攻击的格子。' },
  { id: 'finisher', uses: '4 次 · 触发', text: '普通攻击未命中任何其他玩家时，可立即追加一次普通攻击；不可连锁、不占额外回合。' },
  { id: 'invincible', uses: '1 次', text: '使用当回合立即免疫伤害，并连续 5 个自己的回合免疫伤害。' },
  { id: 'domain', uses: '无限制', text: '以自己为中心的 3×3 内所有存活玩家进入 2×2 死斗，自己先手；只有自己时自己扣 0.5。' },
  { id: 'returnSpear', uses: '被动', text: '使用「走 2 步」时同时攻击出发点上的其他玩家，不会伤害自己。' },
  { id: 'stealth', uses: '被动', text: '不能被「搜区」与「查行列」指定为目标；不免疫「手电」；死斗中失效。' },
];

export function renderRulesModal(skillId?: SkillId | null, mode: GameMode = 'classic'): string {
  if (mode === 'schrodinger') return renderSchrodingerRulesModal();
  if (mode === 'staff') return renderStaffRulesModal();
  if (skillId) return renderSkillGuideModal(skillId);

  const opsHtml = RULES_OPS.map(
    (op) => `
      <li class="rules-op">
        <span class="rules-op-num" aria-hidden="true">${op.index}</span>
        <div>
          <b>${op.name}</b>
          <p>${op.text}</p>
        </div>
      </li>`,
  ).join('');

  const skillsHtml = RULES_SKILLS.map(
    (skill) => `
      <li class="rules-skill-item" data-skill="${skill.id}">
        <button
          type="button"
          class="rules-skill"
          data-action="open-skill-detail"
          data-skill="${skill.id}"
          data-focus-key="rules-skill-${skill.id}"
          aria-label="查看「${SKILLS[skill.id].name}」技能详情与动态演示"
        >
          <span class="rules-skill-glyph" aria-hidden="true">${icon(SKILL_ICONS[skill.id])}</span>
          <span class="rules-skill-text">
            <b>${SKILLS[skill.id].name}<em>${skill.uses}</em></b>
            <span class="rules-skill-desc">${skill.text}</span>
          </span>
          <span class="rules-skill-more">演示 ${icon('chevronRight')}</span>
        </button>
      </li>`,
  ).join('');

  return `
    <div class="modal-backdrop rules-backdrop" data-action="rules-backdrop">
      <div class="modal rules-modal" role="dialog" aria-modal="true" aria-labelledby="rules-title">
        <header class="rules-head">
          <div class="rules-head-main">
            <span class="eyebrow">${icon('sparkles')} 雾中手札 · 规则速览</span>
            <h2 id="rules-title">《雾里棋》怎么玩</h2>
            <p class="rules-lead">在 N×N（默认 6×6，可在主界面定制，仅支持 4~10 的偶数）的雾中棋盘上，只有你知道自己在哪里。试探、推断、出手——活到最后，或连续呐喊攒满 3 个胜利点数（选/拥有「眩晕」者需 4 个）的人获胜。</p>
          </div>
          <button
            type="button"
            class="icon-btn rules-close"
            data-action="close-rules"
            data-focus-key="rules-close"
            aria-label="关闭规则介绍"
            title="关闭（Esc）"
          >${icon('close')}</button>
        </header>

        <div class="rules-body">
          <div class="rules-flow" aria-label="游戏流程速览">
            <div class="rules-flow-step">
              <span aria-hidden="true">壹</span>
              <b>秘密选位</b>
              <p>主棋盘任选一格，位置可以重叠。</p>
            </div>
            <div class="rules-flow-arrow" aria-hidden="true">${icon('chevronRight')}</div>
            <div class="rules-flow-step">
              <span aria-hidden="true">贰</span>
              <b>每回合一次行动</b>
              <p>普通操作或技能二选一，公开日志同步更新。</p>
            </div>
            <div class="rules-flow-arrow" aria-hidden="true">${icon('chevronRight')}</div>
            <div class="rules-flow-step">
              <span aria-hidden="true">叁</span>
              <b>活到最后或胜利点数达标</b>
              <p>淘汰所有对手，或连续「呐喊」累计 3 个胜利点数（选/拥有「眩晕」者需 4 个）即直接获胜；无人生还则平局。</p>
            </div>
          </div>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">01</span>
              <h3>雾中的信息</h3>
            </div>
            <ul class="rules-list">
              <li><b>位置私密</b>：你只能看到自己的位置；选位与移动默认不公开。</li>
              <li><b>日志公开</b>：搜区、查行列、手电、攻击目标与结果等按规则写入公开日志，所有人可见；桌面端公开日志固定在棋盘左上侧。</li>
              <li><b>攻击与阵亡提示</b>：发生攻击时，被攻击的格子在所有棋盘上显示「×」；若有玩家阵亡，直接公开显示该玩家的棋子位置；两者都只显示一轮。</li>
              <li><b>最后一击与结算</b>：对局结束时不再停留在确认页，而是先在棋盘上播放最后一步（含击杀最后对手的攻击）动画，随后直接进入结算并公开全部玩家（含已淘汰者）的最后位置；结算页可查看完整对局回放与裁判面板。</li>
              <li><b>机器裁判</b>：所有结算由机器自动完成；对局进行中不显示裁判面板，对局结束后可在结算页公开查看全部真实状态与裁判记录。</li>
              <li><b>秘密学习技能</b>：击杀玩家后可以秘密学习一个新技能并<b>新增到技能库存</b>（原有技能全部保留；若已拥有该主动/触发技能则叠加次数，如金刀剩 5 次时再学金刀 → 11 次），其他玩家只知道你学习了新技能、不知道具体内容；被动技能每名玩家整局最多拥有/学习一个。</li>
              <li><b>隐秘</b>：拥有「隐秘」的玩家不能被搜区或查行列指定为目标，但不免疫手电；死斗中失效。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">02</span>
              <h3>每回合二选一：普通操作 或 技能</h3>
            </div>
            <p class="rules-p">每回合只能执行一种行动；技能次数用完后，仍可继续使用普通操作。普通操作「走 2 步」与足力健的 2 格「了」都不能回到出发格；进行 1 次普通攻击（补刀不额外计数）后即可「呐喊」攒胜利点数直接获胜。</p>
            <ul class="rules-ops">${opsHtml}</ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">03</span>
              <h3>15 种技能（每人开局选 1 个）</h3>
            </div>
            <p class="rules-p">技能选择公开且允许重复；主动技能消耗一个回合，被动与触发技能在满足条件时自动生效。<b>点击任意技能卡片</b>可进入技能详情页，查看使用案例与动态演示。</p>
            <ul class="rules-skills">${skillsHtml}</ul>
          </section>

          <section class="rules-section rules-section--duel">
            <div class="rules-section-head">
              <span class="rules-num">04</span>
              <h3>领域与 2×2 死斗</h3>
            </div>
            <ul class="rules-list">
              <li>发动「领域」：以你为中心的 3×3 内所有存活玩家被拉入 2×2 死斗；范围内只有自己时自己扣 0.5。</li>
              <li><b>死斗中只能使用「了」「走 2 步」「普通攻击」</b>；所有技能（含被动）以及搜区、查行列、呐喊都不可用。</li>
              <li>已生效的无敌仍可挡伤害；连续「了」计数重置；死亡永久。</li>
              <li>只剩一人时死斗结束，存活者回到进入死斗前的原位置；若死斗中无人生还则直接平局。死斗中击杀同样会获得「秘密学习技能（新增/叠加）并再行动一次」的奖励（技能在死斗中仍不可用，回到主棋盘后生效）；死斗中的普通攻击也计入「呐喊」所需的 1 次普通攻击。</li>
            </ul>
          </section>

          <section class="rules-section rules-section--shrink">
            <div class="rules-section-head">
              <span class="rules-num">05</span>
              <h3>缩圈：战场逐层缩到中央 2×2</h3>
            </div>
            <ul class="rules-list">
              <li><b>时点</b>：按行动顺序首位存活玩家的第 <b>9</b> 个自己的回合开始前首次缩圈，之后每 2 轮（第 11、13… 个自己的回合开始前）一批；眩晕跳过与额外回合都计入该玩家的回合数；提前两轮预警并在棋盘上标出下一批将缩掉的格子；死斗期间不缩圈。</li>
              <li><b>顺序</b>：逐层由外向内：先缩 4 个角 → 再缩与角正交相邻的 8 格 → 再按中心对称每批缩 8 格，缩完一层再进入下一层；4×4 也会先缩 4 个角再缩剩余 8 格，最终保留中央 <b>2×2</b> 安全区（${BOARD_SIZE}×${BOARD_SIZE} 共 5 批；8×8/10×10 逐层缩到 2×2）。</li>
              <li><b>淘汰</b>：缩圈时停留在被缩掉格子上的玩家直接淘汰（血量归零并公开其位置一轮）；其余玩家不受影响。</li>
              <li><b>限制</b>：已被缩掉的格子不可进入、不可停留，也不能作为普通攻击、金刀、弓箭、补刀、诅咒的目标；「走 2 步」的路径不能经过已缩掉的格子；范围技能只覆盖仍可活动的格子。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">06</span>
              <h3>伤害、无敌、补刀与击杀奖励</h3>
            </div>
            <ul class="rules-list">
              <li>初始血量 1，可为 0.5；血量 ≤ 0 即永久出局。</li>
              <li>格攻击（普通攻击 / 金刀 / 弓箭 / 补刀）命中格内其他存活玩家时将其击杀；无敌可以挡下所有伤害。</li>
              <li>「补刀」：普通攻击未命中时可追加一次普通攻击，不占额外回合、不可连锁；死斗中不触发。</li>
              <li>「无敌」：使用当回合立即免疫，并连续覆盖 5 个自己的回合。</li>
              <li><b>击杀奖励</b>：当你击杀一名或多名玩家时，立刻秘密学习一个新技能并<b>新增/叠加到技能库存</b>（不替换原有技能；例如金刀用掉 1 次剩 5 次，击杀后学弓箭 → 仍有 5 次金刀与 1 次弓箭；再学金刀 → 11 次金刀），并再行动一次；同一次行动击杀多名玩家也只发放一次奖励。学习是可选的（也可以放弃学习、保留当前全部技能）；被动技能不能重复学习；「眩晕」仍仅双人模式可学。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">07</span>
              <h3>呐喊与胜利点数</h3>
            </div>
            <ul class="rules-list">
              <li><b>前置条件</b>：进行过至少 <b>1 次普通攻击</b>即可「呐喊」（普通攻击未命中后的「补刀」只算一次普通攻击，不额外计数；死斗中的普通攻击也计入）。</li>
              <li>「呐喊」是普通操作：公开广播自己的真实坐标，不造成伤害。</li>
              <li><b>连续使用</b>「呐喊」（中间不能穿插任何其他自己的行动）时，从第 2 次起每次获得 1 个胜利点数；第 1 次不得分。</li>
              <li>胜利点数达到 <b>${VICTORY_POINTS_TO_WIN} 点</b>立即直接获胜（选/拥有「眩晕」的玩家需要 <b>4 点</b>），即使场上仍有多名存活者；使用其他行动会打断连续计数，但已获得的胜利点数保留。</li>
              <li>面对没有攻击性技能的对手且判断其距离 ≥ 4 格时，可以尝试连续呐喊；若有弓箭、诅咒、大压、领域等威胁存活，公开位置往往非常危险。</li>
            </ul>
          </section>

          <section class="rules-section rules-tips">
            <div class="rules-section-head">
              <span class="rules-num">08</span>
              <h3>${icon('sparkles')} 雾中诀窍</h3>
            </div>
            <ul class="rules-list">
              <li>连续「了」通常最多 2 次；缩到 2×2 后与死斗相同，不能连续两次使用「了」（最多 1 次）。每位玩家一局最多进行 5 次搜区，用完后仍可用查行列。</li>
              <li>「走 2 步」只公开出发位置、不能回到出发格，落点仍然保密；「查行列」问行会公开自己的列，问列会公开自己的行。</li>
              <li>攻击自己所在空格会自杀——脚下没把握时别乱出手。</li>
              <li>击杀对手不只是淘汰一人：还能秘密新增一个技能或叠加已有技能次数，并立刻再动一次；用一次性技能击杀后不会变成白板。</li>
              <li>「眩晕」的额外回合与对方跳过回合都是刷新为 2 而非叠加延长：连续「晕晕」不会得到三连动，等效三连动只能「晕动晕动动」；选/拥有「眩晕」者需 4 个胜利点数才能直接获胜。</li>
              <li>AI 分为简单 / 普通 / 困难三档，均只掌握与人类相同的信息，不会偷看你的隐藏位置；三档都会使用呐喊、领取击杀奖励并考虑秘密技能的不确定性；单人模式下 AI 行动结束后会提示「AI 已全部行动完毕」。</li>
            </ul>
          </section>
        </div>

        <footer class="rules-foot">
          <span class="rules-foot-note">${icon('lock')} 位置私密 · 日志公开 · 机器裁判</span>
          <button
            type="button"
            class="btn btn-primary"
            data-action="close-rules"
            data-focus-key="rules-close-primary"
          >知道了，雾起开局 ${icon('arrowRight')}</button>
        </footer>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// 版本更新日志（主界面顶栏小图标）
// ---------------------------------------------------------------------------

export function renderChangelogModal(): string {
  const entriesHtml = CHANGELOG.map((entry, index) => {
    const isCurrent = index === 0;
    const changesHtml = entry.changes
      .map(
        (change) => `
          <li class="release-change">
            <span class="change-tag change-tag--${change.category}" data-category="${change.category}">${change.category}</span>
            <p>${escapeHtml(change.text)}</p>
          </li>`,
      )
      .join('');
    return `
      <article class="release${isCurrent ? ' release--current' : ''}" data-version="${escapeHtml(entry.version)}">
        <div class="release-rail" aria-hidden="true">
          <span class="release-dot"></span>
          <span class="release-line"></span>
        </div>
        <div class="release-card">
          <header class="release-head">
            <div class="release-meta">
              <span class="release-version">${escapeHtml(entry.version)}</span>
              <span class="release-badge">${escapeHtml(entry.tag)}</span>
              <span class="release-date">${icon('history')} ${escapeHtml(entry.date)}</span>
            </div>
            <h3 class="release-title">${escapeHtml(entry.title)}</h3>
            <p class="release-summary">${escapeHtml(entry.summary)}</p>
          </header>
          <ul class="release-changes">${changesHtml}</ul>
        </div>
      </article>`;
  }).join('');

  return `
    <div class="modal-backdrop changelog-backdrop" data-action="changelog-backdrop">
      <div class="modal changelog-modal" role="dialog" aria-modal="true" aria-labelledby="changelog-title">
        <header class="changelog-head">
          <div class="changelog-head-main">
            <span class="eyebrow">${icon('history')} 版本手札 · 更新记录</span>
            <h2 id="changelog-title">《雾里棋》版本更新日志</h2>
            <p class="changelog-lead">每一次雾起与改动都记录在这里。当前版本 <b>${CURRENT_VERSION}</b>（规则版本 ${RULES_VERSION}）。</p>
          </div>
          <button
            type="button"
            class="icon-btn changelog-close"
            data-action="close-changelog"
            data-focus-key="changelog-close"
            aria-label="关闭版本更新日志"
            title="关闭（Esc）"
          >${icon('close')}</button>
        </header>

        <div class="changelog-body">
          <ol class="release-list">${entriesHtml}</ol>
        </div>

        <footer class="changelog-foot">
          <span class="changelog-foot-note">${icon('lock')} 更新日志已整合为 ${CHANGELOG.length} 个里程碑 · 新版本始终显示在最上方</span>
          <button
            type="button"
            class="btn btn-primary"
            data-action="close-changelog"
            data-focus-key="changelog-close-primary"
          >收下更新 ${icon('check')}</button>
        </footer>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// 仅剩 AI 玩家时的自动对局观战视图（不遮挡棋盘，显示全部 AI 位置与行动动画）
// ---------------------------------------------------------------------------

function classicSnapshotFromState(game: GameState): ReplaySnapshot {
  return {
    phase: game.phase,
    turnNumber: game.turnNumber,
    boardSize: game.boardSize,
    turnOrder: [...game.turnOrder],
    currentPlayerIndex: game.currentPlayerIndex,
    players: game.players.map((player) => ({
      id: player.id,
      name: player.name,
      isAi: player.isAi,
      aiDifficulty: player.aiDifficulty,
      skillId: player.skillId,
      skills: player.skills.map((entry) => ({ ...entry })),
      alive: player.alive,
      hp: player.hp,
      position: player.position ? { ...player.position } : null,
      ...(player.duelPosition ? { duelPosition: { ...player.duelPosition } } : {}),
      inDuel: player.inDuel,
      skillUsesLeft: player.skillUsesLeft,
      consecutiveLeCount: player.consecutiveLeCount,
      shoutStreak: player.shoutStreak,
      victoryPoints: player.victoryPoints,
      normalAttacksPerformed: player.normalAttacksPerformed,
      invincibleTurns: player.invincibleTurns,
    })),
    duel: game.duel
      ? {
          participants: [...game.duel.participants],
          order: [...game.duel.order],
          currentIndex: game.duel.currentIndex,
          activatorId: game.duel.activatorId,
          stage: game.duel.stage,
        }
      : null,
    boardMarks: [],
  };
}

function classicReplayInfoHighlights(
  step: GameState['replay'][number] | null,
  snapshot: ReplaySnapshot,
): InfoBoardHighlight[] {
  const action = step?.action;
  if (!action) return [];
  const size = snapshot.boardSize;
  if (action.type === 'searchArea') {
    const target = snapshot.players.find((player) => player.id === action.targetId);
    if (!target?.alive || !target.position) return [];
    const quadrant = quadrantOf(target.position, size);
    return [{ kind: 'quadrant', quadrant, label: `${target.name} · ${quadrant}`, tone: 'target' }];
  }
  if (action.type === 'inspectLine') {
    const target = snapshot.players.find((player) => player.id === action.targetId);
    const actor = snapshot.players.find((player) => player.id === step.actorId);
    const highlights: InfoBoardHighlight[] = [];
    if (target?.alive && target.position) {
      const index = action.lineType === 'row' ? target.position.row - 1 : target.position.col;
      highlights.push({
        kind: 'line',
        lineType: action.lineType,
        index,
        label: `${target.name} · ${lineLabel(action.lineType, index)}`,
        tone: 'target',
      });
    }
    if (actor?.alive && actor.position) {
      const actorLineType: LineType = action.lineType === 'row' ? 'col' : 'row';
      const index = actorLineType === 'row' ? actor.position.row - 1 : actor.position.col;
      highlights.push({
        kind: 'line',
        lineType: actorLineType,
        index,
        label: `${actor.name} · ${lineLabel(actorLineType, index)}`,
        tone: 'actor',
      });
    }
    return highlights;
  }
  return [];
}

type ClassicReplayPlayerFallback = {
  id: string;
  name: string;
  isAi?: boolean;
  aiDifficulty?: AiDifficulty;
};

function renderClassicReplayPlayersTable(
  snapshot: ReplaySnapshot,
  fallbackPlayers: ClassicReplayPlayerFallback[] = [],
): string {
  const rows = snapshot.players
    .map((player, seatIndex) => {
      const fallback = fallbackPlayers.find((item) => item.id === player.id);
      const isAi = player.isAi ?? fallback?.isAi;
      const difficulty = player.aiDifficulty ?? fallback?.aiDifficulty;
      const typeLabel = replayPlayerTypeLabel(isAi, difficulty);
      const skillsText = player.skills
        .map(
          (entry) =>
            `${SKILLS[entry.skillId].name}${entry.usesLeft === null ? '∞' : `×${entry.usesLeft}`}`,
        )
        .join(' / ');
      return `
        <tr class="${player.alive ? '' : 'is-dead'}">
          <td>
            <span class="replay-player-cell">
              ${tokenMarkup(player.name, seatIndex, { size: 'xs', title: player.name, extraClass: player.alive ? '' : 'token--fallen' })}
              <span>
                <b>${escapeHtml(player.name)}</b>
                <small class="replay-player-meta"><em class="replay-player-type ${isAi === true ? 'is-ai' : isAi === false ? 'is-human' : 'is-unknown'}">${escapeHtml(typeLabel)}</em><span>${escapeHtml(skillsText)}</span></small>
                <small class="replay-player-stats">普攻 ${player.normalAttacksPerformed} · 无敌 ${player.invincibleTurns} · 胜点 ${player.victoryPoints}</small>
              </span>
            </span>
          </td>
          <td><span class="ref-status ${player.alive ? 'ref-status--alive' : 'ref-status--dead'}">${player.alive ? '存活' : '淘汰'}</span></td>
          <td><span class="hp-badge${player.hp <= 0 ? ' is-zero' : ''}">${player.hp}</span></td>
          <td class="mono">${escapeHtml(replayPositionText(player, snapshot))}</td>
          <td><span class="replay-stat-line">${player.skills.length > 0 ? escapeHtml(player.skills.map((entry) => `${SKILLS[entry.skillId].name}${entry.usesLeft === null ? '∞' : `×${entry.usesLeft}`}`).join(' / ')) : '—'}</span></td>
        </tr>`;
    })
    .join('');
  return `<table class="ref-table replay-table classic-replay-table">
    <thead>
      <tr><th>玩家 / 类型 / 战绩</th><th>状态</th><th>血量</th><th>位置</th><th>技能（剩余次数）</th></tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

export function renderClassicSpectateView(game: GameState, _ui: UiState): string {
  const steps = game.replay;
  const latest = steps.length > 0 ? steps[steps.length - 1] : null;
  const prev = steps.length > 1 ? steps[steps.length - 2] : null;
  const snapshot = latest ? latest.snapshot : classicSnapshotFromState(game);
  const isDuelBoard = isReplayDuelSnapshot(snapshot);
  const marks = replayMarksForSnapshot(snapshot, isDuelBoard);
  const fx = latest ? buildReplayBattleFx(latest, prev?.snapshot ?? null) : null;
  const infoHtml = renderInfoHighlightLayer(
    isDuelBoard ? [] : classicReplayInfoHighlights(latest, snapshot),
    snapshot.boardSize,
  );
  const currentName = latest?.actorName ?? 'AI';
  const stepLabel = latest?.label ?? '准备开始';
  const stepDetail = latest?.detail ?? '仅剩 AI 玩家：棋盘保持可见，AI 将自动完成选位与行动。';
  const timelineHtml = steps
    .slice(-8)
    .map((item, index, arr) => {
      const stepIndex = steps.length - arr.length + index;
      const isCurrent = stepIndex === steps.length - 1;
      return `<li class="spectate-timeline-item${isCurrent ? ' is-current' : ''}">
        <span class="replay-step-no">${String(stepIndex + 1).padStart(2, '0')}</span>
        <span class="spectate-timeline-main">
          <b>${escapeHtml(item.actorName)} · ${escapeHtml(item.label)}</b>
          <small>${escapeHtml(item.detail)}</small>
        </span>
      </li>`;
    })
    .join('');
  const playersTableHtml = renderClassicReplayPlayersTable(snapshot, game.players);

  return `
    <div class="page turn-page ai-spectate-page">
      <div class="turn-heading schro-heading ai-spectate-heading">
        <div>
          <div class="eyebrow">
            <span class="turn-chip">${icon('eye')} AI 观战</span>
            <span>仅剩 AI 玩家 · 自动对局进行中</span>
          </div>
          <h1><span class="name-accent">${escapeHtml(currentName)}</span> 正在行动…</h1>
        </div>
        <span class="privacy-pill">${icon('eye')} 棋盘保持可见 · 不遮挡</span>
      </div>
      <div class="ai-spectate-lead">
        <span>${icon('info')}</span>
        <p>仅剩 AI 玩家：不再显示全屏 AI 遮罩，棋盘持续可见，并像回放一样播放每一步操作动画、显示所有 AI 玩家的真实位置与操作结果。</p>
      </div>
      <div class="ai-spectate-grid">
        <section class="panel board-panel ai-spectate-board-panel">
          <div class="replay-board-head">
            <div class="replay-board-chips">
              <span class="turn-chip${isDuelBoard ? ' turn-chip--duel' : ''}">${isDuelBoard ? '死斗 2×2' : `主棋盘 ${snapshot.boardSize}×${snapshot.boardSize}`}</span>
              <span class="meta-chip">${escapeHtml(replayPhaseLabel(snapshot))}</span>
              <span class="meta-chip">第 ${steps.length} 步</span>
            </div>
          </div>
          ${renderReplayBoard(snapshot, marks, fx, infoHtml)}
          ${marks ? boardMarksLegendHtml(marks) : ''}
          ${shrinkLegendHtml(
            isDuelBoard ? 0 : (snapshot.removedCells?.length ?? 0),
            isDuelBoard
              ? 0
              : (snapshot.nextShrinkCells ?? []).filter(
                  (cell) =>
                    !(snapshot.removedCells ?? []).some((gone) => gone.row === cell.row && gone.col === cell.col),
                ).length,
          )}
          <div class="board-caption">${icon('eye')}<span>与回放信息相同：显示所有存活 AI 的真实位置、阵亡公开标记与操作动态效果。</span></div>
        </section>
        <aside class="ai-spectate-side">
          <section class="panel replay-step-card replay-step-card--${latest?.kind ?? 'action'}">
            <div class="replay-step-card-head">
              <em class="replay-kind replay-kind--${latest?.kind ?? 'action'}">${latest ? REPLAY_KIND_LABEL[latest.kind] : '准备'}</em>
              <b>${escapeHtml(currentName)}</b>
              <span class="replay-step-card-label">${escapeHtml(stepLabel)}</span>
            </div>
            <p>${escapeHtml(stepDetail)}</p>
          </section>
          <section class="panel replay-players">
            <div class="panel-title-row">
              <h3>${icon('users')} 全部 AI 信息（与回放一致）</h3>
              <span class="muted">${escapeHtml(replayPhaseLabel(snapshot))}</span>
            </div>
            <div class="table-scroll replay-table-scroll">
              ${playersTableHtml}
            </div>
          </section>
          <section class="panel replay-timeline-card ai-spectate-timeline">
            <div class="panel-title-row">
              <h3>${icon('history')} 最近操作</h3>
              <span class="muted">与回放一致</span>
            </div>
            <ol class="replay-timeline">${timelineHtml}</ol>
          </section>
        </aside>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// 对局回放（对局结束后公开的完整逐步回放，含选位/行动/技能/死斗）
// ---------------------------------------------------------------------------

const REPLAY_KIND_LABEL: Record<ReplayStepKind, string> = {
  pick: '秘密选位',
  duelPick: '死斗选位',
  action: '回合行动',
  duelAction: '死斗回合',
};

function replayPositionText(player: ReplayPlayerSnapshot, snapshot: ReplaySnapshot): string {
  if (!player.alive) return '—';
  if (snapshot.duel) {
    if (player.inDuel) {
      return player.duelPosition ? `斗 ${formatCoord(player.duelPosition)}` : '斗 未选位';
    }
    return player.position ? `主 ${formatCoord(player.position)}` : '—';
  }
  return player.position ? formatCoord(player.position) : '未选位';
}

function replayPhaseLabel(snapshot: ReplaySnapshot): string {
  if (snapshot.phase === 'gameOver') return '对局结束';
  if (snapshot.phase === 'picking') return '秘密选位';
  if (snapshot.phase === 'duel') {
    return snapshot.duel?.stage === 'picking' ? '死斗选位中' : '死斗进行中';
  }
  return snapshot.turnNumber > 0 ? `第 ${snapshot.turnNumber} 回合` : '正常回合';
}

export type ClassicReplayView = {
  replay: GameState['replay'];
  result: GameState['result'];
  winnerIds: string[];
  players: Array<{ id: string; name: string; isAi?: boolean; aiDifficulty?: AiDifficulty }>;
};

export function renderReplayModal(game: ClassicReplayView, ui: UiState): string {
  if (!ui.replayOpen) return '';
  const steps = game.replay;
  if (steps.length === 0) return '';

  const total = steps.length;
  const index = Math.min(Math.max(0, ui.replayStep), total - 1);
  const step = steps[index];
  const snapshot = step.snapshot;
  const winner =
    game.result === 'winner'
      ? game.players.find((player) => player.id === (game.winnerIds[0] ?? ''))
      : undefined;
  const resultText = game.result === 'winner' && winner ? `${winner.name} 获胜` : '平局';
  const atStart = index <= 0;
  const atEnd = index >= total - 1;
  const isDuelBoard = isReplayDuelSnapshot(snapshot);
  const replayMarks = replayMarksForSnapshot(snapshot, isDuelBoard);
  // 经典模式缩圈（v3.2）：回放同样显示已缩掉与即将缩掉的格子图例（死斗 2×2 棋盘除外）。
  const replayRemovedCount = isDuelBoard ? 0 : (snapshot.removedCells?.length ?? 0);
  const replayPreviewCount = isDuelBoard
    ? 0
    : (snapshot.nextShrinkCells ?? []).filter(
        (cell) =>
          !(snapshot.removedCells ?? []).some((gone) => gone.row === cell.row && gone.col === cell.col),
      ).length;
  const replayShrinkLegend = shrinkLegendHtml(replayRemovedCount, replayPreviewCount);
  const prevSnapshot = index > 0 ? steps[index - 1].snapshot : null;
  const replayFx = buildReplayBattleFx(step, prevSnapshot);
  const infoHtml = renderInfoHighlightLayer(
    isDuelBoard ? [] : classicReplayInfoHighlights(step, snapshot),
    snapshot.boardSize,
  );

  const playersTableHtml = renderClassicReplayPlayersTable(snapshot, game.players);

  const timelineHtml = steps
    .map(
      (item, stepIndex) => `
        <li class="replay-timeline-item">
          <button
            type="button"
            class="replay-step${stepIndex === index ? ' is-current' : ''}"
            data-action="replay-step"
            data-step="${stepIndex}"
            data-focus-key="replay-step-${stepIndex}"
            ${stepIndex === index ? 'aria-current="step"' : ''}
          >
            <span class="replay-step-no">${String(stepIndex + 1).padStart(2, '0')}</span>
            <span class="replay-step-main">
              <span class="replay-step-top">
                <b>${escapeHtml(item.actorName)}</b>
                <em class="replay-kind replay-kind--${item.kind}">${REPLAY_KIND_LABEL[item.kind]}</em>
              </span>
              <span class="replay-step-label">${escapeHtml(item.label)}</span>
              <span class="replay-step-result">${escapeHtml(item.detail)}</span>
            </span>
          </button>
          <button
            type="button"
            class="replay-step-detail-btn"
            data-action="replay-step-detail"
            data-step="${stepIndex}"
            data-focus-key="replay-step-detail-${stepIndex}"
            aria-label="查看第 ${stepIndex + 1} 步详细操作"
            title="详细查看"
          >${icon('eye')}<span>详情</span></button>
        </li>`,
    )
    .join('');

  const detailStepIndex =
    ui.replayDetailStep !== null &&
    ui.replayDetailStep >= 0 &&
    ui.replayDetailStep < total
      ? ui.replayDetailStep
      : null;
  const detailStep = detailStepIndex !== null ? steps[detailStepIndex] : null;
  const detailSnapshotPlayer = detailStep?.snapshot.players.find(
    (player) => player.id === detailStep.actorId,
  );
  const detailFallbackPlayer = detailStep
    ? game.players.find((player) => player.id === detailStep.actorId)
    : undefined;
  const detailHtml =
    detailStep && detailStepIndex !== null
      ? renderReplayDetailModal({
          stepIndex: detailStepIndex,
          total,
          kindLabel: REPLAY_KIND_LABEL[detailStep.kind],
          kindClass: detailStep.kind,
          actorName: detailStep.actorName,
          actorType: replayPlayerTypeLabel(
            detailSnapshotPlayer?.isAi ?? detailFallbackPlayer?.isAi,
            detailSnapshotPlayer?.aiDifficulty ?? detailFallbackPlayer?.aiDifficulty,
          ),
          label: detailStep.label,
          detail: detailStep.detail,
          snapshotHtml: renderClassicReplayPlayersTable(detailStep.snapshot, game.players),
        })
      : '';

  const duelOrderHtml = snapshot.duel
    ? `<span class="replay-duel-order">${icon('domain')} 死斗顺序：${snapshot.duel.order
        .map((id) => escapeHtml(snapshot.players.find((player) => player.id === id)?.name ?? id))
        .join(' → ')}</span>`
    : '';

  return `
    <div class="modal-backdrop replay-backdrop" data-action="replay-backdrop">
      <div class="modal replay-modal" role="dialog" aria-modal="true" aria-labelledby="replay-title">
        <header class="replay-head">
          <div class="replay-head-main">
            <span class="eyebrow">${icon('history')} 对局回放 · ${ui.sharedReplay ? '分享链接' : '完整复盘'}</span>
            <h2 id="replay-title">《雾里棋》对局回放</h2>
            <p class="replay-lead">${escapeHtml(resultText)} · 共 ${total} 步。对局已经结束，回放公开显示每一步的真实操作、位置与死斗过程，并以动态效果逐步还原。</p>
          </div>
          <button
            type="button"
            class="icon-btn replay-close"
            data-action="close-replay"
            data-focus-key="replay-close"
            aria-label="关闭对局回放"
            title="关闭（Esc）"
          >${icon('close')}</button>
        </header>

        <div class="replay-body">
          <div class="replay-main">
            <div class="panel replay-board-panel">
              <div class="replay-board-head">
                <div class="replay-board-chips">
                  <span class="turn-chip${isDuelBoard ? ' turn-chip--duel' : ''}">${isDuelBoard ? '死斗 2×2' : `主棋盘 ${snapshot.boardSize}×${snapshot.boardSize}`}</span>
                  <span class="meta-chip">${escapeHtml(replayPhaseLabel(snapshot))}</span>
                  <span class="meta-chip">第 ${index + 1} / ${total} 步</span>
                </div>
                ${duelOrderHtml}
              </div>
              ${renderReplayBoard(snapshot, replayMarks, replayFx, infoHtml)}
              ${boardMarksLegendHtml(replayMarks)}
              ${replayShrinkLegend}
            </div>

            <div class="panel replay-controls">
              <div class="replay-progress">
                <span>回放进度</span>
                <b>${index + 1} / ${total}</b>
              </div>
              <div class="replay-progress-bar" aria-hidden="true">
                <i style="width:${total > 1 ? (index / (total - 1)) * 100 : 100}%"></i>
              </div>
              <div class="replay-control-buttons">
                <button type="button" class="icon-btn" data-action="replay-first" data-focus-key="replay-first" aria-label="第一步" title="第一步" ${atStart ? 'disabled' : ''}>«</button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="replay-prev" data-focus-key="replay-prev" ${atStart ? 'disabled' : ''}>‹ 上一步</button>
                <button type="button" class="btn btn-primary btn-sm replay-play-btn" data-action="replay-toggle" data-focus-key="replay-toggle" aria-pressed="${ui.replayPlaying}">
                  ${ui.replayPlaying ? `${icon('pause')}<span>暂停</span>` : `${icon('play')}<span>${atEnd ? '重新播放' : '播放'}</span>`}
                </button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="replay-next" data-focus-key="replay-next" ${atEnd ? 'disabled' : ''}>下一步 ›</button>
                <button type="button" class="icon-btn" data-action="replay-last" data-focus-key="replay-last" aria-label="最后一步" title="最后一步" ${atEnd ? 'disabled' : ''}>»</button>
              </div>
              <p class="replay-shortcut-hint">${icon('info')} 键盘 ← / → 切换步骤，空格播放或暂停</p>
            </div>

            <div class="panel replay-step-card replay-step-card--${step.kind}">
              <div class="replay-step-card-head">
                <em class="replay-kind replay-kind--${step.kind}">${REPLAY_KIND_LABEL[step.kind]}</em>
                <b>${escapeHtml(step.actorName)}</b>
                <span class="replay-step-card-label">${escapeHtml(step.label)}</span>
              </div>
              <p>${escapeHtml(step.detail)}</p>
            </div>
          </div>

          <aside class="replay-side">
            <div class="panel replay-players">
              <div class="panel-title-row">
                <h3>${icon('users')} 当前步骤状态</h3>
                <span class="muted">${escapeHtml(replayPhaseLabel(snapshot))}</span>
              </div>
              <div class="table-scroll replay-table-scroll">
                ${playersTableHtml}
              </div>
            </div>

            <div class="panel replay-timeline-card">
              <div class="panel-title-row">
                <h3>${icon('history')} 操作时间线</h3>
                <span class="muted">共 ${total} 步 · 含全部选位与死斗</span>
              </div>
              <ol class="replay-timeline">${timelineHtml}</ol>
            </div>
          </aside>
        </div>

        <footer class="replay-foot">
          <span class="replay-foot-note">${icon('eye')} 对局结束后的完整公开复盘：包含每个人的选位、普通操作、技能与死斗行动</span>
          <span class="replay-foot-actions">
            <button type="button" class="btn btn-secondary" data-action="share-replay" data-focus-key="replay-share">${icon('arrowRight')}<span>分享回放链接</span></button>
            <button type="button" class="btn btn-ghost" data-action="close-replay" data-focus-key="replay-close-primary">关闭回放 ${icon('close')}</button>
          </span>
        </footer>
      </div>
    </div>
    ${detailHtml}
  `;
}

export function renderRefereeModal(game: GameState, ui: UiState): string {
  if (!ui.refereeOpen) return '';

  const actor =
    game.phase === 'picking' || (game.phase === 'duel' && game.duel?.stage === 'picking')
      ? getCurrentPicker(game)
      : game.phase === 'normal' || game.phase === 'duel'
        ? (() => {
            try {
              return getCurrentPlayer(game);
            } catch {
              return undefined;
            }
          })()
        : undefined;
  const resultText =
    game.result === 'winner'
      ? `${getPlayer(game, game.winnerIds[0] ?? '')?.name ?? '未知'} 获胜`
      : game.result === 'draw'
        ? '平局'
        : '进行中';
  const duelOrderText = getDuelOrderedPlayers(game)
    .map((player) => player.name)
    .join(' → ');
  const isDuel = game.phase === 'duel' && !!game.duel;
  const debugPublic = game.debugMode && game.phase !== 'gameOver';

  return `
    <div class="modal-backdrop${debugPublic ? ' referee-backdrop--debug' : ''}" data-action="referee-backdrop">
      <div class="modal referee-modal${debugPublic ? ' referee-modal--debug' : ''}" role="dialog" aria-modal="true" aria-labelledby="referee-title">
        <header class="modal-head">
          <div>
            <span class="eyebrow">${icon('referee')} ${debugPublic ? '调试模式 · 对局中公开' : '对局结束 · 可公开查看'}</span>
            <h2 id="referee-title">机器裁判面板</h2>
          </div>
          <button
            type="button"
            class="icon-btn"
            data-action="close-referee"
            data-focus-key="referee-close"
            aria-label="关闭裁判面板"
            title="关闭（Esc）"
          >${icon('close')}</button>
        </header>

        <div class="modal-body">
          <div class="referee-warning ${debugPublic ? 'referee-warning--debug' : 'referee-warning--public'}">
            ${icon(debugPublic ? 'sparkles' : 'eye')}
            <span>${
              debugPublic
                ? '调试模式已开启：对局尚未结束，以下完整真实位置、玩家状态、秘密技能次数与机器裁判记录均对当前设备公开（仅用于调试）。'
                : '对局已经结束，以下为可公开查看的完整复盘信息：全部真实位置、玩家完整状态与机器裁判记录。'
            }</span>
          </div>

          <div class="referee-meta">
            ${game.debugMode ? '<span class="meta-chip meta-chip--debug">调试模式：开启</span>' : ''}
            <span class="meta-chip">阶段：${phaseLabel(game)}</span>
            <span class="meta-chip">回合：${game.turnNumber}</span>
            <span class="meta-chip">当前：${actor ? escapeHtml(actor.name) : '—'}</span>
            <span class="meta-chip">补刀待结算：${game.pendingFinisher ? escapeHtml(getPlayer(game, game.pendingFinisher.playerId)?.name ?? '是') : '否'}</span>
            <span class="meta-chip">击杀奖励待领取：${game.pendingKillReward ? escapeHtml(getPlayer(game, game.pendingKillReward.playerId)?.name ?? '是') : '否'}</span>
            <span class="meta-chip">结果：${escapeHtml(resultText)}${
              game.winReason === 'victoryPoints'
                ? `（${(() => {
                    const w = getPlayer(game, game.winnerIds[0] ?? '');
                    return w ? requiredVictoryPointsFor(w) : VICTORY_POINTS_TO_WIN;
                  })()} 个胜利点数）`
                : ''
            }</span>
            ${
              game.duel
                ? `<span class="meta-chip">死斗顺序：${escapeHtml(duelOrderText)}</span>
                   <span class="meta-chip">死斗阶段：${game.duel.stage === 'picking' ? '秘密选位' : '进行中'}</span>`
                : ''
            }
          </div>

          <div class="referee-main">
            <section class="referee-board-panel" aria-label="真实位置棋盘">
              <div class="section-label">
                <span>${isDuel ? '死斗参与者真实站位（2×2）' : '全部存活玩家真实位置'}</span>
                <small>${isDuel ? '主棋盘原位置见右侧表格' : '棋盘'}</small>
              </div>
              ${renderRefereeBoard(game)}
            </section>
            <section class="referee-data" aria-label="玩家完整状态">
              <div class="section-label"><span>玩家完整状态</span><small>按行动顺序</small></div>
              ${renderRefereeTable(game)}
            </section>
          </div>

          <section class="referee-logs" aria-label="裁判私密记录">
            <div class="section-label">
              <span>裁判私密记录</span>
              <small>初始位置 · 技能内部记录 · 疾跑起止点 · 死斗原位置与站位 · 眩晕额外/跳过回合等</small>
            </div>
            <div class="ref-log-scroll" data-log-scroll tabindex="0" aria-label="裁判私密记录">${renderRefereeLogs(game)}</div>
          </section>
        </div>
      </div>
    </div>
  `;
}
