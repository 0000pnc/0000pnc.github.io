/** 制杖模式界面（v3.1）：3×3 高度棋盘、秘密选位、强制「了」、回放与裁判面板。 */

import {
  BoardMark,
  Coord,
  SkillId,
  allCoords,
  coordKey,
  formatCoord,
} from '../engine/state';
import { SKILLS } from '../engine/skillRules';
import {
  STAFF_SKILL_IDS,
  StaffActionType,
  StaffPlayer,
  StaffReplaySnapshot,
  StaffReplayStep,
  StaffState,
  formatStaffCurseDamage,
  formatStaffHp,
  getStaffCraftTargets,
  getStaffCurrentPicker,
  getStaffCurrentPlayer,
  getStaffCurseTargets,
  getStaffDismantleTargets,
  getStaffForcedLeDestinations,
  getStaffLeDestinations,
  getStaffNormalAttackTargets,
  getStaffOrderedPlayers,
  getStaffPendingForcedLePlayer,
  getStaffPlayerSafe,
  getStaffWalkTwoDestinations,
  isStaffAiOnly,
  staffCellOwners,
} from '../engine/staff';
import type { SharedReplay } from '../share/replayLink';
import { escapeHtml, cx } from './dom';
import { buildStaffReplayBattleFx } from './modeFx';
import { renderStaffFxLayer } from './staffFx';
import { renderReplayDetailModal, replayPlayerTypeLabel } from './replayDetail';
import { icon, SKILL_ICONS, type IconName } from './icons';
import { colorVars, stackGridStyle, tokenMarkup } from './theme';
import type { UiState } from './types';

// ---------------------------------------------------------------------------
// 公共小工具
// ---------------------------------------------------------------------------

type StaffBoardTargetTone = 'move' | 'attack' | 'curse' | 'craft' | 'dismantle' | 'forced';

type StaffBoardTarget = {
  tone: StaffBoardTargetTone;
  selected?: boolean;
  action?: string;
};

type StaffBoardPlayer = {
  id: string;
  name: string;
  seat: number;
  alive: boolean;
  position: Coord | null;
};

type StaffBoardSource = {
  staff: Record<string, string[]>;
  boardMarks: BoardMark[];
  players: StaffBoardPlayer[];
};

function brandMarkup(): string {
  return `
    <span class="brand-mark" aria-hidden="true">
      <svg class="brand-sigil" viewBox="0 0 44 44" focusable="false">
        <rect x="1.5" y="1.5" width="41" height="41" rx="12.5" fill="#0a2429" stroke="rgba(159,216,207,.34)" stroke-width="1" />
        <g stroke="rgba(159,216,207,.26)" stroke-width="1" stroke-linecap="round" opacity=".8">
          <path d="M13 14.5h18M13 21h18M13 27.5h18M18.5 11v20M25.5 11v20" />
        </g>
        <path d="M22 12v20" stroke="#f2c879" stroke-width="2.4" stroke-linecap="round" />
        <path d="M17 17h10M22 12l-3 3M22 12l3 3" fill="none" stroke="#f2c879" stroke-width="1.8" stroke-linecap="round" />
      </svg>
    </span>`;
}

function errorHtml(error: string | null): string {
  return error ? `<p class="inline-error" role="alert">${icon('alert')}<span>${escapeHtml(error)}</span></p>` : '';
}

const SKILL_USES_LABEL = '∞ 无限制';

function staffSkillChipsHtml(): string {
  return STAFF_SKILL_IDS.map((skillId) => {
    const skill = SKILLS[skillId];
    return `<span class="schro-skill-chip staff-skill-chip" title="${escapeHtml(skill.description)}">${escapeHtml(skill.name)} <i>∞</i></span>`;
  }).join('');
}

function logListHtml(state: StaffState, limit = 120): string {
  return state.publicLog
    .slice(-limit)
    .map(
      (entry, index, arr) =>
        `<li class="log-item log-item--${entry.kind}${index === arr.length - 1 ? ' is-latest' : ''}"><span class="log-turn">${entry.turn === 0 ? '选位' : `T${entry.turn}`}</span><p>${escapeHtml(entry.text)}</p></li>`,
    )
    .join('');
}

// ---------------------------------------------------------------------------
// 3×3 高度棋盘（局内 / 回放 / 雾散 / 裁判共用）
// ---------------------------------------------------------------------------

function liveBoardSource(state: StaffState): StaffBoardSource {
  return {
    staff: state.staff,
    boardMarks: state.boardMarks.filter((mark) => state.turnNumber < mark.expiresAtTurn),
    players: state.players,
  };
}

function renderStaffBoard(
  source: StaffBoardSource,
  options: {
    /** 需要显示棋子的玩家（局内只显示自己/当前被强制「了」的玩家；回放显示所有存活玩家）。 */
    tokens?: Array<{ playerId: string; fallen?: boolean }>;
    targets?: Map<string, StaffBoardTarget>;
    /** 观战/自动对局动态效果层（绝对定位覆盖在棋盘格上）。 */
    fxHtml?: string;
  } = {},
): string {
  const playerById = new Map(source.players.map((player) => [player.id, player]));
  const attacks = new Set(
    source.boardMarks.filter((mark) => mark.kind === 'attack').map((mark) => coordKey(mark.coord)),
  );
  const curses = new Set(
    source.boardMarks.filter((mark) => mark.kind === 'curse').map((mark) => coordKey(mark.coord)),
  );
  const deaths = new Map<string, string[]>();
  for (const mark of source.boardMarks) {
    if (mark.kind !== 'death') continue;
    const key = coordKey(mark.coord);
    const name = (mark.playerId && playerById.get(mark.playerId)?.name) || '阵亡';
    deaths.set(key, [...(deaths.get(key) ?? []), name]);
  }
  const tokensByKey = new Map<string, Array<{ player: StaffBoardPlayer; fallen: boolean }>>();
  for (const token of options.tokens ?? []) {
    const player = playerById.get(token.playerId);
    if (!player || !player.position) continue;
    const key = coordKey(player.position);
    tokensByKey.set(key, [
      ...(tokensByKey.get(key) ?? []),
      { player, fallen: token.fallen === true || !player.alive },
    ]);
  }

  const toneLabel: Record<StaffBoardTargetTone, string> = {
    move: '移动',
    attack: '攻击',
    curse: '诅咒',
    craft: '制杖',
    dismantle: '拆杖',
    forced: '强制「了」',
  };

  const cells = allCoords(3)
    .map((coord) => {
      const key = coordKey(coord);
      const owners = source.staff[key] ?? [];
      const height = owners.length;
      const pips = owners
        .map((ownerId) => {
          const owner = playerById.get(ownerId);
          return `<i class="staff-pip" style="${colorVars(owner?.seat ?? 0)}" title="${escapeHtml(owner?.name ?? ownerId)} 的杖"></i>`;
        })
        .join('');
      const occupantTokens = tokensByKey.get(key) ?? [];
      const tokens = occupantTokens
        .map(({ player, fallen }) =>
          tokenMarkup(player.name, player.seat, {
            size: 'sm',
            title: `${player.name}${fallen ? '（已淘汰）' : ''}：${key}`,
            extraClass: fallen ? 'token--fallen' : '',
          }),
        )
        .join('');
      // 同格多名玩家时按人数缩小棋子，避免把棋子挤出格子（同时给下方杖/高度文字留出空间）。
      const tokenCount = occupantTokens.length;
      const staffTokenMax = tokenCount <= 1 ? 26 : tokenCount === 2 ? 21 : tokenCount === 3 ? 17 : 14;
      const staffFontMax = Math.max(7, Math.round(staffTokenMax * 0.46));
      const deathNames = deaths.get(key) ?? [];
      const target = options.targets?.get(key);
      const hasAttack = attacks.has(key);
      const hasCurse = curses.has(key);
      const classes = cx(
        'staff-cell',
        height === 0 && 'staff-cell--empty',
        hasAttack && 'staff-cell--attacked',
        hasCurse && 'staff-cell--cursed',
        deathNames.length > 0 && 'staff-cell--death',
        target && `staff-cell--target staff-cell--tone-${target.tone}`,
        target?.selected && 'is-selected',
      );
      // 玩家棋子在上，杖在玩家下方，并排成一条首尾相连的竖线
      const content = `
        <span class="staff-cell-coord">${key}</span>
        ${hasAttack && !hasCurse ? '<span class="staff-cell-attack" title="被攻击的格子">×</span>' : ''}
        ${
          tokens
            ? `<span class="staff-cell-tokens" style="${stackGridStyle(tokenCount, {
                maxTokenPx: staffTokenMax,
                maxFontPx: staffFontMax,
              })}">${tokens}</span>`
            : ''
        }
        <span class="staff-stack${height === 0 ? ' is-empty' : ''}">
          ${pips ? `<span class="staff-pips" aria-label="该格杖的归属（自上而下，共 ${height} 根）">${pips}</span>` : ''}
          <span class="staff-height">${height > 0 ? `高度 ${height}` : '空地'}</span>
        </span>
        ${
          deathNames.length > 0
            ? `<span class="staff-cell-death" title="阵亡公开位置：${escapeHtml(deathNames.join('、'))}">${icon('close')}<b>${escapeHtml(deathNames.join('、'))}</b></span>`
            : ''
        }`;
      if (target) {
        return `
          <button
            type="button"
            class="${classes}"
            data-action="${target.action ?? 'staff-board-target'}"
            data-coord="${key}"
            data-focus-key="staff-cell-${key}"
            aria-label="${toneLabel[target.tone]}目标格 ${key}（高度 ${height}）"
            aria-pressed="${target.selected === true}"
          >${content}</button>`;
      }
      return `<div class="${classes}" data-coord="${key}" aria-label="${key}（${height > 0 ? `高度 ${height}` : '空地'}）">${content}</div>`;
    })
    .join('');

  return `
    <div class="staff-board-wrap">
      <div class="staff-board-top">
        <span></span>
        <div class="staff-col-labels"><span>a</span><span>b</span><span>c</span></div>
      </div>
      <div class="staff-board-main">
        <div class="staff-row-labels"><span>1</span><span>2</span><span>3</span></div>
        <div class="staff-board">${cells}${options.fxHtml ?? ''}</div>
      </div>
    </div>`;
}

function staffBoardLegendHtml(): string {
  return `
    <div class="schro-board-legend staff-board-legend">
      <span><i class="staff-legend-pip" style="${colorVars(0)}"></i><i class="staff-legend-pip" style="${colorVars(1)}"></i> 杖（颜色=归属，数量=高度）</span>
      <span><i class="staff-legend-empty"></i> 空地</span>
      <span><i class="lg-attack">×</i> 被攻击格</span>
      <span><i class="lg-curse"></i> 被诅咒格</span>
      <span><i class="lg-death">×</i> 阵亡公开位置</span>
    </div>`;
}

// ---------------------------------------------------------------------------
// 隐私交接页（秘密选位 / 回合 / 强制「了」）
// ---------------------------------------------------------------------------

export function renderStaffHandoffView(state: StaffState, ui: UiState): string {
  if (!ui.handoff) return '';
  const player = getStaffPlayerSafe(state, ui.handoff.playerId);
  if (!player) return '';
  const purpose = ui.handoff.purpose;
  let eyebrow = '隐私交接 · 准备行动';
  let desc = `第 ${state.turnNumber} 回合，轮到你行动。点击按钮后才会显示你的位置与行动面板。`;
  let buttonText = '开始回合';
  let meta = `第 ${state.turnNumber} 回合 · 行动顺序第 ${state.turnOrder.indexOf(player.id) + 1} 位`;

  if (purpose === 'pick') {
    eyebrow = '隐私交接 · 秘密选位';
    desc = '轮到你秘密选择初始位置（3×3 棋盘，可与其他玩家重叠）。请确认其他玩家看不到屏幕，再开始选位。';
    buttonText = '开始选位';
    meta = `选位顺序第 ${state.pickIndex + 1} 位 · 共 ${state.turnOrder.length} 人`;
  } else if (purpose === 'forcedLe') {
    const pending = state.pendingForcedLe[0];
    const coordText = pending ? formatCoord(pending.coord) : '该格';
    eyebrow = '隐私交接 · 强制「了」';
    desc = `你站在 ${coordText} 的空地上，对手在此制杖：你的坐标已公开，需要立刻暗中「了」一次（不计入连续「了」，也不占用你的回合）。请确认其他玩家看不到屏幕，再选择落点。`;
    buttonText = '选择强制「了」落点';
    meta = `强制「了」· 3×3 棋盘 · 落点不公开`;
  }

  return `
    <div class="handoff-screen" style="${colorVars(player.seat)}">
      <div class="handoff-bg" aria-hidden="true">
        <span class="handoff-orb handoff-orb--a"></span>
        <span class="handoff-orb handoff-orb--b"></span>
        <div class="handoff-grid"></div>
      </div>
      <div class="handoff-brand">
        ${brandMarkup()}
        <span>雾里棋</span>
      </div>
      <section class="handoff-card" aria-labelledby="handoff-title">
        <div class="handoff-lock">${icon('lock')}</div>
        <span class="eyebrow">${eyebrow}</span>
        <h1 id="handoff-title">请将设备交给</h1>
        <div class="handoff-player">
          ${tokenMarkup(player.name, player.seat, { size: 'lg', title: player.name })}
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
    </div>`;
}

// ---------------------------------------------------------------------------
// 秘密选位页
// ---------------------------------------------------------------------------

export function renderStaffPickView(state: StaffState, ui: UiState): string {
  const player = getStaffCurrentPicker(state);
  if (!player) return '';
  const selected = ui.pickCoord;
  const selectedKey = selected ? formatCoord(selected) : null;
  const targets = new Map<string, StaffBoardTarget>();
  for (const coord of allCoords(3)) {
    const key = coordKey(coord);
    targets.set(key, {
      tone: 'move',
      selected: selectedKey === key,
      action: 'staff-pick-cell',
    });
  }
  const boardHtml = renderStaffBoard(liveBoardSource(state), { targets });
  const pickIndex = state.pickIndex;
  const total = state.turnOrder.length;

  return `
    <div class="page pick-page" style="${colorVars(player.seat)}">
      <div class="pick-grid">
        <section class="board-column">
          <div class="turn-heading">
            <div>
              <div class="eyebrow">
                <span class="turn-chip">制杖模式 · 秘密选位</span>
                <span>选位顺序 ${pickIndex + 1}/${total}</span>
              </div>
              <h1><span class="name-accent">${escapeHtml(player.name)}</span>，选择你的初始位置</h1>
            </div>
            <span class="privacy-pill">${icon('lock')} 位置不公开</span>
          </div>
          <div class="panel board-panel staff-board-panel">
            ${boardHtml}
            <div class="board-caption">
              ${icon('grid')}
              <span>点击 3×3 棋盘任意一格作为初始位置。初始位置可以与其他玩家重叠，但不会公开给其他人；选位顺序即行动顺序。</span>
            </div>
          </div>
        </section>

        <aside class="pick-side">
          <div class="panel pick-card">
            <div class="my-head">
              ${tokenMarkup(player.name, player.seat, { size: 'lg', title: player.name })}
              <div>
                <span class="eyebrow">制杖模式 · 秘密选位</span>
                <h2>${escapeHtml(player.name)}</h2>
              </div>
            </div>
            <div class="pick-selected${selected ? ' has-value' : ''}">
              <span class="pick-selected-label">已选初始位置</span>
              <span class="pick-selected-coord">${selectedKey ?? '— —'}</span>
            </div>
            ${errorHtml(ui.error)}
            <ul class="rule-list">
              <li>${icon('lock')} <span>初始位置不会公开，也不会写入公开日志。</span></li>
              <li>${icon('users')} <span>可以和其他玩家选择同一格。棋盘固定 3×3（1a ~ 3c）。</span></li>
              <li>${icon('craftStaff')} <span>每人固定拥有「诅咒」「制杖」「拆杖」，全部无限制使用。</span></li>
              <li>${icon('eye')} <span>每格的杖数与归属公开；只能停留在空地或拥有自己杖的格子上，每步至多把高度提升 1 格。</span></li>
              <li>${icon('lock')} <span>选位结束后由第一位玩家先行动；决定顺序与行动顺序一致。</span></li>
            </ul>
            <button
              type="button"
              class="btn btn-primary btn-lg btn-block"
              data-action="confirm-pick"
              data-focus-key="confirm-pick"
              ${selected ? '' : 'disabled'}
            >
              ${selected ? `确认选择 ${selectedKey}` : '请在棋盘上选择一格'}${icon('arrowRight')}
            </button>
            <p class="pick-footnote">${icon('info')} 确认后进入下一位玩家的隐私交接（AI 自动秘密选位）。</p>
          </div>
        </aside>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// 回合页
// ---------------------------------------------------------------------------

const STAFF_ACTION_ORDER: StaffActionType[] = [
  'le',
  'walkTwo',
  'normalAttack',
  'curse',
  'craftStaff',
  'dismantleStaff',
];

const STAFF_ACTION_META: Record<
  StaffActionType,
  { name: string; glyph: IconName; desc: string; prompt: string; tone: StaffBoardTargetTone }
> = {
  le: {
    name: '了',
    glyph: 'le',
    desc: '走上下左右相邻的 1 格；每步至多把高度提升 1 格；连续最多 2 次。',
    prompt: '在棋盘上选择相邻落点（仅高亮合法格）。',
    tone: 'move',
  },
  walkTwo: {
    name: '走 2 步',
    glyph: 'walkTwo',
    desc: '连续走两次方向不相反的单位步；公开出发位置，落点不公开。',
    prompt: '选择落点（中间格与落点都须满足停留条件与高度限制）。',
    tone: 'move',
  },
  normalAttack: {
    name: '普通攻击',
    glyph: 'normalAttack',
    desc: '攻击自己所在格或上下左右相邻格；目标高度须不高于自己所在格。',
    prompt: '选择自己所在格或相邻且高度不高于自己的格子。',
    tone: 'attack',
  },
  curse: {
    name: '诅咒',
    glyph: 'curse',
    desc: '任意格：格内其他存活玩家各扣 1/初始人数 血（2 人 0.5、3 人 1/3、4 人 0.25）；只有自己时自扣同等血量；无限制。',
    prompt: '选择任意一格作为诅咒目标。',
    tone: 'curse',
  },
  craftStaff: {
    name: '制杖',
    glyph: 'craftStaff',
    desc: '脚下或周围 8 格制 1 根自己的杖（高度 +1）；空地上的其他玩家被暴露并强制「了」。',
    prompt: '选择自己脚下或周围 8 格中的一格。',
    tone: 'craft',
  },
  dismantleStaff: {
    name: '拆杖',
    glyph: 'dismantleStaff',
    desc: '任意高度 ≥ 2 的格子：清除全部杖并杀死站在其上的所有人（包括自己）。',
    prompt: '选择高度至少为 2 的格子。',
    tone: 'dismantle',
  },
};

/** 制杖模式诅咒伤害的展示文本：2 人「1/2（即 0.5）点」、3 人「1/3 点」、4 人「1/4（即 0.25）点」。 */
function staffCurseDamagePhrase(totalPlayers: number): string {
  const total = Math.max(2, Math.round(totalPlayers));
  const decimal = formatStaffCurseDamage(total);
  const fraction = `1/${total}`;
  return decimal === fraction ? `${fraction} 点` : `${fraction}（即 ${decimal}）点`;
}

/** 当前对局下某个行动按钮的说明（诅咒的伤害随初始人数变化）。 */
function staffActionDesc(state: StaffState, op: StaffActionType): string {
  if (op === 'curse') {
    const total = state.turnOrder.length;
    return `任意格：格内其他存活玩家各扣 ${staffCurseDamagePhrase(total)}血；只有自己时自扣同等血量；无限制。`;
  }
  return STAFF_ACTION_META[op].desc;
}

function actionDisabledReason(state: StaffState, actor: StaffPlayer, op: StaffActionType): string | null {
  if (op === 'le') {
    if (actor.consecutiveLeCount >= 2) return '连续「了」已达上限（2 次），本回合请选择其他行动。';
    if (getStaffLeDestinations(state, actor.id).length === 0) return '当前没有合法的「了」落点。';
  }
  if (op === 'walkTwo' && getStaffWalkTwoDestinations(state, actor.id).length === 0) {
    return '当前没有合法的「走 2 步」落点。';
  }
  if (op === 'dismantleStaff' && getStaffDismantleTargets(state).length === 0) {
    return '当前没有高度至少为 2 的格子，不能选择拆杖。';
  }
  return null;
}

function targetCoordsForAction(state: StaffState, actor: StaffPlayer, op: StaffActionType): Coord[] {
  switch (op) {
    case 'le':
      return getStaffLeDestinations(state, actor.id);
    case 'walkTwo':
      return getStaffWalkTwoDestinations(state, actor.id);
    case 'normalAttack':
      return getStaffNormalAttackTargets(state, actor.id);
    case 'curse':
      return getStaffCurseTargets();
    case 'craftStaff':
      return getStaffCraftTargets(state, actor.id);
    case 'dismantleStaff':
      return getStaffDismantleTargets(state);
  }
}

function targetsForSelection(
  state: StaffState,
  actor: StaffPlayer,
  op: StaffActionType,
  selected: Coord | null,
): Map<string, StaffBoardTarget> {
  const selectedKey = selected ? coordKey(selected) : null;
  const map = new Map<string, StaffBoardTarget>();
  for (const coord of targetCoordsForAction(state, actor, op)) {
    const key = coordKey(coord);
    map.set(key, {
      tone: STAFF_ACTION_META[op].tone,
      selected: selectedKey === key,
      action: 'staff-board-target',
    });
  }
  return map;
}

function renderStaffActionPanel(
  state: StaffState,
  ui: UiState,
  actor: StaffPlayer,
  boardTargets: Map<string, StaffBoardTarget>,
): string {
  void boardTargets;
  if (state.pendingTurnEnd && !state.debugMode) {
    return `
      <aside class="schro-action-column" style="${colorVars(actor.seat)}">
        <div class="panel action-panel turn-end-panel">
          <div class="panel-head action-head">
            <div><span class="eyebrow">回合收尾</span><h2>本回合行动已结束</h2></div>
            <span class="panel-kicker">等待确认</span>
          </div>
          <div class="turn-end-art" aria-hidden="true">${icon('check')}</div>
          <p class="selection-desc">请点击棋盘上方的「<b>确认结束回合</b>」按钮，结算并交给下一位玩家。</p>
        </div>
      </aside>`;
  }
  if (actor.isAi) {
    return `
      <aside class="schro-action-column" style="${colorVars(actor.seat)}">
        <div class="panel action-panel schro-action-panel">
          <div class="panel-head action-head">
            <div><span class="eyebrow">AI 回合</span><h2>${escapeHtml(actor.name)} 正在行动</h2></div>
            <span class="panel-kicker">困难 AI</span>
          </div>
          <p class="selection-desc">困难 AI 只依据公开的杖与归属、公开日志与公开事件维护的对手可能位置集合，以及自己的真实位置与血量来选择行动，不读取对手的隐藏位置。</p>
        </div>
      </aside>`;
  }

  const selected = ui.staffSelection;
  const isDebugHuman = state.debugMode;
  const actionButtons = STAFF_ACTION_ORDER.map((op) => {
    const meta = STAFF_ACTION_META[op];
    const desc = staffActionDesc(state, op);
    const disabled = actionDisabledReason(state, actor, op);
    const isSkill = op === 'curse' || op === 'craftStaff' || op === 'dismantleStaff';
    return `
      <button
        type="button"
        class="${cx('schro-action-btn', 'staff-action-btn', selected === op && 'is-selected', disabled && 'is-disabled')}"
        data-action="staff-select-op"
        data-op="${op}"
        data-focus-key="staff-op-${op}"
        title="${escapeHtml(disabled ?? desc)}"
        aria-pressed="${selected === op}"
        ${disabled ? 'disabled' : ''}
      >
        <span class="schro-action-icon">${icon(meta.glyph)}</span>
        <span class="schro-action-text">
          <b>${escapeHtml(meta.name)}${isSkill ? ` <small>${SKILL_USES_LABEL}</small>` : ''}</b>
          <em>${escapeHtml(desc)}</em>
        </span>
      </button>`;
  }).join('');

  const selectionHtml = selected
    ? (() => {
        const meta = STAFF_ACTION_META[selected];
        const targetKey = ui.staffTarget ? formatCoord(ui.staffTarget) : null;
        return `
          <div class="staff-selection-box">
            <div class="section-label"><span>${escapeHtml(meta.name)} · 选择目标</span><small>${targetKey ? `已选 ${targetKey}` : '尚未选择'}</small></div>
            <p class="selection-desc">${escapeHtml(meta.prompt)}</p>
            <div class="staff-selection-actions">
              <button
                type="button"
                class="btn btn-primary btn-sm"
                data-action="staff-confirm-action"
                data-focus-key="staff-confirm-action"
                ${targetKey ? '' : 'disabled'}
              >${icon('check')}<span>${targetKey ? `确认行动（${targetKey}）` : '请先在棋盘上选择目标'}</span></button>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="staff-cancel-selection"
                data-focus-key="staff-cancel-selection"
              >重选</button>
            </div>
          </div>`;
      })()
    : '';

  return `
    <aside class="schro-action-column" style="${colorVars(actor.seat)}">
      <div class="panel action-panel schro-action-panel staff-action-panel">
        <div class="panel-head action-head">
          <div>
            <span class="eyebrow">${isDebugHuman ? '调试连续行动' : '选择本回合行动'}</span>
            <h2>${escapeHtml(actor.name)} 的行动</h2>
          </div>
          <span class="panel-kicker">${isDebugHuman ? '不自动结束' : '每次行动后手动确认'}</span>
        </div>
        ${ui.error ? `<p class="schro-report-error">${escapeHtml(ui.error)}</p>` : ''}
        <div class="schro-action-section">
          <div class="section-label"><span>普通操作与固定技能</span><small>无次数限制</small></div>
          <div class="schro-action-grid">${actionButtons}</div>
        </div>
        ${selectionHtml}
      </div>
    </aside>`;
}

function renderPlayerCard(state: StaffState, player: StaffPlayer, highlightId: string): string {
  const status = !player.alive
    ? '已淘汰'
    : player.id === highlightId
      ? '当前回合'
      : '存活';
  return `
    <li class="${cx('schro-player-row', !player.alive && 'is-dead', player.id === highlightId && player.alive && 'is-current')}" style="${colorVars(player.seat)}">
      ${tokenMarkup(player.name, player.seat, { size: 'sm', self: player.id === highlightId, title: player.name })}
      <span class="schro-player-main">
        <span class="schro-player-name">${escapeHtml(player.name)}${player.isAi ? '<em class="player-ai-tag">AI · 困难</em>' : ''}${player.id === highlightId && state.pendingForcedLe.length > 0 ? '<em class="staff-forced-tag">强制「了」</em>' : ''}</span>
        <span class="schro-player-skills">${staffSkillChipsHtml()}</span>
      </span>
      <span class="schro-player-stats">
        <span class="schro-hp${player.hp <= 0 ? ' is-zero' : ''}">${icon('shield')} ${formatStaffHp(player.hp, state.turnOrder.length)}</span>
        <span class="staff-le-stat" title="连续「了」次数">${icon('le')} ${player.consecutiveLeCount}/2</span>
        <span class="schro-status ${player.alive ? (player.id === highlightId ? 'is-current' : 'is-alive') : 'is-out'}">${status}</span>
      </span>
    </li>`;
}

function staffSnapshotFromState(state: StaffState): StaffReplaySnapshot {
  return {
    phase: state.phase,
    turnNumber: state.turnNumber,
    turnOrder: [...state.turnOrder],
    currentPlayerIndex: state.currentPlayerIndex,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      seat: player.seat,
      isAi: player.isAi,
      alive: player.alive,
      hp: player.hp,
      position: player.position ? { ...player.position } : null,
      consecutiveLeCount: player.consecutiveLeCount,
    })),
    staff: Object.fromEntries(
      Object.entries(state.staff).map(([key, owners]) => [key, [...owners]]),
    ),
    boardMarks: state.boardMarks
      .filter((mark) => state.turnNumber < mark.expiresAtTurn)
      .map((mark) => ({ ...mark, coord: { ...mark.coord } })),
  };
}

/** 仅剩 AI 玩家时的自动对局观战视图：棋盘不遮挡，显示所有 AI 位置并播放每步操作动画。 */
const STAFF_REPLAY_SKILLS_TEXT = STAFF_SKILL_IDS.map(
  (skillId) => `${SKILLS[skillId].name}∞`,
).join(' / ');

function renderStaffReplayPlayersTable(
  snapshot: StaffReplaySnapshot,
  options: { highlightCurrent?: boolean } = {},
): string {
  const rows = snapshot.players
    .map((player) => {
      const isCurrent =
        options.highlightCurrent === true &&
        snapshot.phase !== 'picking' &&
        snapshot.phase !== 'gameOver' &&
        snapshot.turnOrder[snapshot.currentPlayerIndex] === player.id;
      return `
        <tr class="${cx(!player.alive && 'is-dead', isCurrent && 'is-current')}">
          <td>
            <span class="replay-player-cell">
              ${tokenMarkup(player.name, player.seat, { size: 'xs', title: player.name, extraClass: player.alive ? '' : 'token--fallen' })}
              <span>
                <b>${escapeHtml(player.name)}</b>
                <small class="replay-player-meta"><em class="replay-player-type ${player.isAi ? 'is-ai' : 'is-human'}">${escapeHtml(replayPlayerTypeLabel(player.isAi, player.isAi ? 'hard' : undefined))}</em><span>${escapeHtml(STAFF_REPLAY_SKILLS_TEXT)}</span></small>
                <small class="replay-player-stats">连续「了」 ${player.consecutiveLeCount}/2</small>
              </span>
            </span>
          </td>
          <td><span class="ref-status ${player.alive ? 'ref-status--alive' : 'ref-status--dead'}">${player.alive ? '存活' : '已淘汰'}</span></td>
          <td><span class="hp-badge${player.hp <= 0 ? ' is-zero' : ''}">${formatStaffHp(player.hp, snapshot.turnOrder.length)}</span></td>
          <td><span class="coord-badge">${player.position ? formatCoord(player.position) : '—'}</span></td>
        </tr>`;
    })
    .join('');
  return `<table class="ref-table replay-table staff-replay-table">
    <thead><tr><th>玩家 / 类型 / 连续「了」</th><th>状态</th><th>血量</th><th>位置</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

export function renderStaffSpectateView(state: StaffState, _ui: UiState): string {
  const steps = state.replay;
  const latest = steps.length > 0 ? steps[steps.length - 1] : null;
  const prev = steps.length > 1 ? steps[steps.length - 2] : null;
  const snapshot = latest ? latest.snapshot : staffSnapshotFromState(state);
  // 观战与回放共用同一套与 3×3 格位对齐的专属动态效果（选位 / 制杖 / 拆杖 / 攻击 / 诅咒 / 移动）。
  const spectateFx = latest
    ? buildStaffReplayBattleFx(latest, prev?.snapshot ?? null, { publicAll: true })
    : null;
  const fxHtml = renderStaffFxLayer(spectateFx);
  const boardHtml = renderStaffBoard(
    { staff: snapshot.staff, boardMarks: snapshot.boardMarks, players: snapshot.players },
    {
      tokens: snapshot.players
        .filter((player) => player.alive && player.position)
        .map((player) => ({ playerId: player.id })),
      fxHtml,
    },
  );
  const actor = state.phase === 'picking' ? getStaffCurrentPicker(state) : null;
  const currentName = latest?.actorName ?? actor?.name ?? 'AI';
  const stepLabel = latest?.label ?? '准备开始';
  const stepDetail = latest?.detail ?? '仅剩 AI 玩家：棋盘保持可见，AI 将自动完成选位与行动。';
  const playersTableHtml = renderStaffReplayPlayersTable(snapshot);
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

  return `
    <div class="page turn-page ai-spectate-page staff-spectate-page">
      <div class="turn-heading schro-heading ai-spectate-heading">
        <div>
          <div class="eyebrow">
            <span class="turn-chip">${icon('eye')} AI 观战</span>
            <span>制杖模式 · 仅剩 AI 玩家 · 自动对局进行中</span>
          </div>
          <h1><span class="name-accent">${escapeHtml(currentName)}</span> 正在行动…</h1>
        </div>
        <span class="privacy-pill">${icon('eye')} 棋盘保持可见 · 不遮挡</span>
      </div>
      <div class="ai-spectate-lead">
        <span>${icon('info')}</span>
        <p>仅剩 AI 玩家：不显示隐私交接或等待遮挡，棋盘持续可见，并像回放一样播放每一步操作动画、显示所有 AI 玩家的位置与操作结果。</p>
      </div>
      <div class="ai-spectate-grid">
        <section class="panel board-panel staff-board-panel ai-spectate-board-panel">
          <div class="replay-board-head">
            <div class="replay-board-chips">
              <span class="turn-chip">主棋盘 3×3</span>
              <span class="meta-chip">第 ${snapshot.turnNumber} 回合</span>
              <span class="meta-chip">${snapshot.phase === 'picking' ? '选位阶段' : snapshot.phase === 'gameOver' ? '对局结束' : '对局中'}</span>
              <span class="meta-chip">第 ${steps.length} 步</span>
            </div>
          </div>
          ${boardHtml}
          ${staffBoardLegendHtml()}
          <div class="board-caption">${icon('eye')}<span>与回放信息相同：显示棋盘上的杖（高度与归属）与所有存活 AI 的位置。</span></div>
        </section>
        <aside class="ai-spectate-side">
          <section class="panel replay-step-card replay-step-card--${latest?.kind === 'forcedLe' ? 'duelAction' : 'action'}">
            <div class="replay-step-card-head">
              <em class="replay-kind replay-kind--${latest?.kind === 'forcedLe' ? 'duelAction' : 'action'}">${latest ? replayStepKindLabel(latest.kind) : '准备'}</em>
              <b>${escapeHtml(currentName)}</b>
              <span class="replay-step-card-label">${escapeHtml(stepLabel)}</span>
            </div>
            <p>${escapeHtml(stepDetail)}</p>
          </section>
          <section class="panel replay-players">
            <div class="panel-title-row">
              <h3>${icon('users')} 全部 AI 信息（与回放一致）</h3>
              <span class="muted">与回放一致</span>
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

export function renderStaffTurnView(state: StaffState, ui: UiState): string {
  if (isStaffAiOnly(state)) return renderStaffSpectateView(state, ui);
  const ordered = getStaffOrderedPlayers(state);
  const pendingForced = getStaffPendingForcedLePlayer(state);
  const isForcedPhase = state.pendingForcedLe.length > 0;
  const isAiPickPhase = state.phase === 'picking';
  const actor = state.phase === 'normal' ? getStaffCurrentPlayer(state) : null;
  const picker = isAiPickPhase ? getStaffCurrentPicker(state) : null;
  const highlightId = isForcedPhase
    ? pendingForced?.id ?? ''
    : isAiPickPhase
      ? picker?.id ?? ''
      : actor?.id ?? '';

  // 棋盘与操作面板
  let boardHtml = '';
  let headingHtml = '';
  let barsHtml = '';
  let actionPanelHtml = '';
  let viewerId: string | null = null;
  // 刚结算的行动播放一次公开动态效果（制杖/拆杖/攻击/诅咒/击杀）；只含公开信息，不暴露隐藏位置。
  const fxHtml = renderStaffFxLayer(ui.battleFx);

  if (isForcedPhase) {
    const pending = state.pendingForcedLe[0];
    const player = pendingForced ?? getStaffPlayerSafe(state, pending.playerId);
    const isAi = player?.isAi === true;
    const legal = player && !isAi ? getStaffForcedLeDestinations(state, player.id) : [];
    const targets = new Map<string, StaffBoardTarget>();
    if (player && !isAi) {
      for (const coord of legal) {
        targets.set(coordKey(coord), { tone: 'forced', action: 'staff-forced-le' });
      }
    }
    // 被强制「了」的坐标已被公开，显示该玩家的棋子在公开坐标上（落点选择不公开）。
    boardHtml = renderStaffBoard(liveBoardSource(state), {
      tokens: player?.alive ? [{ playerId: player.id }] : [],
      targets,
      fxHtml,
    });
    headingHtml = `
      <div class="turn-heading schro-heading">
        <div>
          <div class="eyebrow">
            <span class="turn-chip">制杖模式 · 第 ${state.turnNumber} 回合</span>
            <span>制杖触发 · 强制「了」</span>
            ${state.debugMode ? '<span class="debug-chip">DEBUG</span>' : ''}
          </div>
          <h1>强制「了」结算</h1>
        </div>
        <span class="privacy-pill">${icon('lock')} 落点不公开</span>
      </div>`;
    actionPanelHtml = `
      <aside class="schro-action-column" style="${colorVars(player?.seat ?? 0)}">
        <div class="panel action-panel schro-action-panel">
          <div class="panel-head action-head">
            <div>
              <span class="eyebrow">制杖触发 · 强制「了」</span>
              <h2>${player ? `${escapeHtml(player.name)} 请选择落点` : '等待选择落点'}</h2>
            </div>
            <span class="panel-kicker">暗中选择</span>
          </div>
          ${
            isAi
              ? `<p class="selection-desc">困难 AI 正在为 ${escapeHtml(player?.name ?? 'AI')} 选择强制「了」的合法落点（不公开）。</p>`
              : `<p class="selection-desc">你站在 <b>${escapeHtml(formatCoord(pending.coord))}</b> 的空地上，对手在此制杖：坐标已公开，需要立刻暗中「了」一次（不计入连续「了」，也不占用你的回合）。请点击棋盘上高亮的合法落点；落点不会公开。</p>
                 <div class="callout callout-info">${icon('info')}<span>仅可选择上下左右相邻 1 格，且目标格必须是空地或拥有自己杖的格子，同时目标高度 ≤ 当前高度 + 1。没有合法落点时该玩家会当场死亡。</span></div>`
          }
        </div>
      </aside>`;
  } else if (isAiPickPhase) {
    boardHtml = renderStaffBoard(liveBoardSource(state), { tokens: [], fxHtml });
    headingHtml = `
      <div class="turn-heading schro-heading">
        <div>
          <div class="eyebrow">
            <span class="turn-chip">制杖模式 · 秘密选位</span>
            <span>选位顺序 ${state.pickIndex + 1}/${state.turnOrder.length}</span>
            ${state.debugMode ? '<span class="debug-chip">DEBUG</span>' : ''}
          </div>
          <h1>${picker ? `${escapeHtml(picker.name)} 正在秘密选位` : '秘密选位中'}</h1>
        </div>
        <span class="privacy-pill">${icon('lock')} 位置不公开</span>
      </div>`;
    actionPanelHtml = `
      <aside class="schro-action-column" style="${colorVars(picker?.seat ?? 0)}">
        <div class="panel action-panel schro-action-panel">
          <div class="panel-head action-head">
            <div><span class="eyebrow">AI 选位</span><h2>困难 AI 正在秘密选择初始位置…</h2></div>
            <span class="panel-kicker">隐私交接</span>
          </div>
          <p class="selection-desc">AI 的初始位置不会公开；选择完成后自动进入下一位玩家的隐私交接。</p>
        </div>
      </aside>`;
  } else if (actor) {
    viewerId = actor.isAi ? null : actor.id;
    const isHumanTurn = !actor.isAi;
    const showTargets = isHumanTurn && !state.pendingTurnEnd && !!ui.staffSelection;
    const targets = showTargets && ui.staffSelection
      ? targetsForSelection(state, actor, ui.staffSelection, ui.staffTarget)
      : undefined;
    boardHtml = renderStaffBoard(liveBoardSource(state), {
      tokens: isHumanTurn ? [{ playerId: actor.id }] : [],
      targets,
      fxHtml,
    });
    headingHtml = `
      <div class="turn-heading schro-heading">
        <div>
          <div class="eyebrow">
            <span class="turn-chip">制杖模式 · 第 ${state.turnNumber} 回合</span>
            <span>行动顺序 ${state.currentPlayerIndex + 1}/${state.players.length}</span>
            ${state.debugMode ? '<span class="debug-chip">DEBUG</span>' : ''}
          </div>
          <h1><span class="name-accent">${escapeHtml(actor.name)}</span> 的回合</h1>
        </div>
        <span class="privacy-pill">${icon('grid')} 3×3 · 高度与归属公开</span>
      </div>`;
    barsHtml = state.pendingTurnEnd
      ? `
        <div class="turn-end-bar" role="status">
          <span class="turn-end-badge">${icon('check')} 回合结束</span>
          <span class="turn-end-text">行动已结算：确认后结束本回合，再交给下一位玩家。</span>
          <button type="button" class="btn btn-primary btn-sm turn-end-btn" data-action="staff-confirm-end-turn" data-focus-key="staff-confirm-end-turn">${icon('check')}<span>确认结束回合</span></button>
        </div>`
      : state.debugMode && !actor.isAi
        ? `
          <div class="debug-turn-bar" role="status">
            <span class="debug-turn-badge">DEBUG</span>
            <span class="debug-turn-text">调试模式：本次回合不会自动结束，可连续行动多次；完成后点击右侧按钮交给下一位玩家。</span>
            <button type="button" class="btn btn-primary btn-sm debug-end-btn" data-action="staff-debug-end-turn" data-focus-key="staff-debug-end-turn">${icon('check')}<span>确认结束回合</span></button>
          </div>`
        : '';
    actionPanelHtml = renderStaffActionPanel(state, ui, actor, targets ?? new Map());
  }

  void viewerId;
  const caption = isForcedPhase
    ? '强制「了」：只有被公开坐标的玩家需要暗中选择落点；棋盘仅高亮合法落点，不显示其他内容。'
    : '棋盘显示每格的杖数、归属与高度（公开），以及你的位置、被攻击格与阵亡公开位置；其他玩家位置隐藏。';

  return `
    <div class="page schro-page staff-page" style="${colorVars(actor?.seat ?? pendingForced?.seat ?? picker?.seat ?? 0)}">
      <div class="schro-grid">
        <aside class="schro-side">
          <section class="panel schro-players-card">
            <div class="panel-title-row">
              <h3>${icon('users')} 场上玩家</h3>
              <span class="muted">位置隐藏 · 杖公开</span>
            </div>
            <ol class="schro-player-list">${ordered
              .map((player) => renderPlayerCard(state, player, highlightId))
              .join('')}</ol>
          </section>
          <section class="panel log-card schro-log-card">
            <div class="panel-title-row">
              <h3>${icon('eye')} 公开记录</h3>
              <span class="log-count">${state.publicLog.length} 条</span>
            </div>
            <div class="log-scroll schro-log-scroll" data-log-scroll tabindex="0">
              ${state.publicLog.length > 0 ? `<ol class="log-list">${logListHtml(state)}</ol>` : '<p class="empty-note">暂无公开记录。</p>'}
            </div>
          </section>
        </aside>

        <section class="schro-main">
          ${headingHtml}
          ${barsHtml}
          <div class="panel board-panel schro-board-panel staff-board-panel">
            ${boardHtml}
            ${staffBoardLegendHtml()}
            <div class="board-caption">
              ${icon('info')}
              <span>${caption}</span>
            </div>
          </div>
        </section>

        ${actionPanelHtml}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// 雾散与结算
// ---------------------------------------------------------------------------

export function renderStaffRevealView(state: StaffState): string {
  const winner = state.result === 'winner' ? getStaffPlayerSafe(state, state.winnerIds[0] ?? '') : undefined;
  const seat = winner?.seat ?? 0;
  const isDraw = state.result === 'draw' || !winner;
  const source = liveBoardSource(state);
  const boardHtml = renderStaffBoard(source, {
    tokens: state.players
      .filter((player) => player.position)
      .map((player) => ({ playerId: player.id, fallen: !player.alive })),
  });
  const playerList = getStaffOrderedPlayers(state)
    .map(
      (player) => `
        <li class="${cx('reveal-player', !player.alive && 'is-dead', player.id === winner?.id && 'is-winner')}" style="${colorVars(player.seat)}">
          ${tokenMarkup(player.name, player.seat, { size: 'sm', title: player.name, extraClass: player.alive ? '' : 'token--fallen' })}
          <span class="reveal-player-main">
            <b>${escapeHtml(player.name)}${player.isAi ? ' <small>AI · 困难</small>' : ''}</b>
            <small>${player.alive ? '存活' : '已淘汰'} · 血量 ${formatStaffHp(player.hp, state.turnOrder.length)} · 连续「了」${player.consecutiveLeCount}/2</small>
          </span>
          <span class="coord-badge">${player.position ? formatCoord(player.position) : '—'}</span>
        </li>`,
    )
    .join('');

  return `
    <div class="page reveal-page staff-reveal-page" style="${colorVars(seat)}">
      <section class="panel reveal-hero">
        <span class="eyebrow">${icon('eye')} 对局结束 · 雾散 · 制杖模式</span>
        ${
          isDraw
            ? `<h1 class="result-title result-title--draw"><span class="result-icon">${icon('users')}</span><span>平局</span></h1>`
            : `<h1 class="result-title" style="${colorVars(seat)}">
                <span class="result-icon result-icon--winner">${icon('crown')}</span>
                <span class="result-winner">${tokenMarkup(winner!.name, seat, { size: 'xl', title: winner!.name })}<span>${escapeHtml(winner!.name)}</span></span>
                <span class="result-win-word">获胜</span>
              </h1>`
        }
        <p class="result-sub">${
          isDraw ? '本次结算后场上已无存活者，本局平局。' : '所有对手均已淘汰，最后的存活者已经诞生。'
        } 以下是全部玩家（包括已淘汰者）的最后位置与完整杖分布，确认后进入结算页。</p>
        <div class="result-meta">
          <span class="meta-chip">${icon('grid')} 3×3 棋盘</span>
          <span class="meta-chip">${icon('users')} ${state.players.length} 人局 · 制杖模式</span>
          <span class="meta-chip">${icon('history')} 共 ${state.replay.length} 步回放</span>
        </div>
      </section>
      <div class="reveal-layout">
        <section class="panel reveal-board-panel staff-board-panel">
          <div class="panel-title-row"><h3>${icon('grid')} 最终杖分布与全部玩家位置 · 3×3</h3><span class="log-count">雾散公开</span></div>
          ${boardHtml}
          ${staffBoardLegendHtml()}
          <div class="board-caption">${icon('info')}<span>棋盘上的杖与局内完全一致；雾散后公开所有玩家的最后位置。</span></div>
        </section>
        <aside class="panel reveal-side">
          <div class="panel-title-row"><h3>${icon('users')} 最终名单与位置</h3><span class="log-count">按行动顺序</span></div>
          <ol class="reveal-player-list">${playerList}</ol>
          <div class="reveal-confirm">
            <button type="button" class="btn btn-primary btn-lg btn-block" data-action="confirm-result" data-focus-key="confirm-result">${icon('check')}<span>确认并进入结算</span></button>
          </div>
        </aside>
      </div>
    </div>`;
}

export function renderStaffResultView(state: StaffState): string {
  const winner = state.result === 'winner' ? getStaffPlayerSafe(state, state.winnerIds[0] ?? '') : undefined;
  const seat = winner?.seat ?? 0;
  const isDraw = state.result === 'draw' || !winner;
  const logHtml = state.publicLog
    .map(
      (entry, index, arr) =>
        `<li class="log-item log-item--${entry.kind}${index === arr.length - 1 ? ' is-latest' : ''}"><span class="log-turn">${entry.turn === 0 ? '选位' : `T${entry.turn}`}</span><p>${escapeHtml(entry.text)}</p></li>`,
    )
    .join('');
  return `
    <div class="page result-page staff-result-page" style="${colorVars(seat)}">
      <section class="panel result-hero">
        <span class="eyebrow">对局结束 · 制杖模式</span>
        ${
          isDraw
            ? `<h1 class="result-title result-title--draw"><span class="result-icon">${icon('users')}</span><span>平局</span></h1>`
            : `<h1 class="result-title" style="${colorVars(seat)}">
                <span class="result-icon result-icon--winner">${icon('crown')}</span>
                <span class="result-winner">${tokenMarkup(winner!.name, seat, { size: 'xl', title: winner!.name })}<span>${escapeHtml(winner!.name)}</span></span>
                <span class="result-win-word">获胜</span>
              </h1>`
        }
        <p class="result-sub">${isDraw ? '本次结算后场上已无存活者，本局平局。' : '所有对手均已淘汰，最后的存活者已经诞生。'}</p>
        <div class="result-meta">
          <span class="meta-chip">${icon('grid')} 3×3 棋盘</span>
          <span class="meta-chip">${icon('users')} ${state.players.length} 人局</span>
          <span class="meta-chip">${icon('history')} 共 ${state.replay.length} 步回放</span>
          <span class="meta-chip">${icon('shield')} 存活者 ${state.players.filter((p) => p.alive).length} 人</span>
        </div>
        <div class="result-actions">
          <button type="button" class="btn btn-primary" data-action="play-again" data-focus-key="play-again">${icon('restart')}<span>再来一局（相同配置）</span></button>
          <button type="button" class="btn btn-secondary" data-action="back-to-setup" data-focus-key="back-to-setup">${icon('users')}<span>返回设置</span></button>
          <button type="button" class="btn btn-secondary" data-action="open-replay" data-focus-key="result-replay">${icon('play')}<span>对局回放</span></button>
          <button type="button" class="btn btn-secondary" data-action="share-replay" data-focus-key="result-share">${icon('arrowRight')}<span>分享回放链接</span></button>
          <button type="button" class="btn btn-ghost" data-action="open-referee" data-focus-key="result-referee">${icon('referee')}<span>裁判面板（公开复盘）</span></button>
        </div>
      </section>
      <section class="log-column">
        <div class="panel log-card log-card--result">
          <div class="panel-title-row"><h3>${icon('eye')} 公开记录</h3><span class="log-count">${state.publicLog.length} 条</span></div>
          <div class="log-scroll staff-result-log" data-log-scroll tabindex="0"><ol class="log-list">${logHtml}</ol></div>
        </div>
      </section>
    </div>`;
}

// ---------------------------------------------------------------------------
// 裁判面板
// ---------------------------------------------------------------------------

export function renderStaffRefereeModal(state: StaffState, ui: UiState): string {
  if (!ui.refereeOpen) return '';
  const debugPublic = state.phase !== 'gameOver';
  const source = liveBoardSource(state);
  const boardHtml = renderStaffBoard(source, {
    tokens: state.players
      .filter((player) => player.alive && player.position)
      .map((player) => ({ playerId: player.id })),
  });
  const rows = getStaffOrderedPlayers(state)
    .map((player) => {
      const ownersHere = state.staff;
      void ownersHere;
      return `
        <tr class="${cx(!player.alive && 'is-dead')}">
          <td><span class="ref-player">${tokenMarkup(player.name, player.seat, { size: 'sm' })}<span><b>${escapeHtml(player.name)}</b><small>${player.id}${player.isAi ? ' · AI · 困难' : ''}</small></span></span></td>
          <td>${player.alive ? '存活' : '淘汰'}</td>
          <td>${formatStaffHp(player.hp, state.turnOrder.length)}</td>
          <td>${player.consecutiveLeCount}/2</td>
          <td><span class="coord-badge">${player.position ? formatCoord(player.position) : '—'}</span></td>
          <td><small>诅咒 ∞ / 制杖 ∞ / 拆杖 ∞</small></td>
        </tr>`;
    })
    .join('');
  const staffRows = allCoords(3)
    .map((coord) => {
      const key = coordKey(coord);
      const owners = staffCellOwners(state, coord);
      if (owners.length === 0) return '';
      const names = owners
        .map((id) => getStaffPlayerSafe(state, id)?.name ?? id)
        .join('、');
      return `<tr><td><span class="coord-badge">${key}</span></td><td>${owners.length}</td><td>${escapeHtml(names)}</td></tr>`;
    })
    .filter(Boolean)
    .join('');
  const logHtml = state.publicLog
    .map(
      (entry) =>
        `<li class="ref-log-item"><span class="log-turn">${entry.turn === 0 ? '选位' : `T${entry.turn}`}</span><p>${escapeHtml(entry.text)}</p></li>`,
    )
    .join('');

  return `
    <div class="modal-backdrop${debugPublic ? ' referee-backdrop--debug' : ''}" data-action="referee-backdrop">
      <div class="modal referee-modal${debugPublic ? ' referee-modal--debug' : ''} schro-referee-modal staff-referee-modal" role="dialog" aria-modal="true" aria-labelledby="staff-referee-title">
        <header class="modal-head">
          <div>
            <span class="eyebrow">${icon('referee')} ${debugPublic ? '调试模式 · 对局中公开' : '对局结束 · 可公开查看'} · 制杖模式</span>
            <h2 id="staff-referee-title">机器裁判面板 · 真实位置与杖分布</h2>
          </div>
          <button type="button" class="icon-btn" data-action="close-referee" data-focus-key="referee-close" aria-label="关闭裁判面板">${icon('close')}</button>
        </header>
        <div class="modal-body">
          <div class="referee-warning ${debugPublic ? 'referee-warning--debug' : 'referee-warning--public'}">
            ${icon('eye')}
            <span>裁判视角显示全部存活玩家的真实位置与每格杖的归属；这些信息在正常对局中只有各玩家自己的位置、公开的杖与公开日志可见。</span>
          </div>
          <div class="referee-meta">
            ${state.debugMode ? '<span class="meta-chip meta-chip--debug">调试模式：开启</span>' : ''}
            <span class="meta-chip">回合：${state.turnNumber}</span>
            <span class="meta-chip">阶段：${state.phase === 'picking' ? '选位' : state.phase === 'gameOver' ? '已结束' : '对局中'}</span>
            <span class="meta-chip">强制「了」队列：${state.pendingForcedLe.length}</span>
          </div>
          <div class="referee-logs" style="margin-top:14px">
            <div class="section-label"><span>裁判全知棋盘（真实位置 + 杖）</span><small>仅裁判/调试面板显示</small></div>
            ${boardHtml}
          </div>
          <div class="referee-logs" style="margin-top:14px">
            <div class="section-label"><span>玩家完整状态</span><small>仅裁判/调试面板显示</small></div>
            <div class="table-scroll">
              <table class="ref-table">
                <thead><tr><th>玩家</th><th>状态</th><th>血量</th><th>连续「了」</th><th>真实位置</th><th>技能</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>
          <div class="referee-logs" style="margin-top:14px">
            <div class="section-label"><span>杖分布（高度与归属）</span><small>公开信息</small></div>
            ${staffRows ? `<div class="table-scroll"><table class="ref-table"><thead><tr><th>格子</th><th>高度</th><th>杖的归属（按制杖顺序）</th></tr></thead><tbody>${staffRows}</tbody></table></div>` : '<p class="empty-note">棋盘上还没有杖。</p>'}
          </div>
          <section class="referee-logs" aria-label="公开记录">
            <div class="section-label"><span>公开行动记录</span><small>与主界面公开记录相同</small></div>
            <div class="ref-log-scroll" data-log-scroll tabindex="0">${logHtml ? `<ol class="ref-log-list">${logHtml}</ol>` : '<p class="empty-note">暂无记录。</p>'}</div>
          </section>
        </div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// 回放弹窗（制杖模式）
// ---------------------------------------------------------------------------

export type StaffReplayView = {
  replay: StaffReplayStep[];
  result: 'winner' | 'draw';
  winnerIds: string[];
  players: Array<{ id: string; name: string; isAi?: boolean; aiDifficulty?: 'easy' | 'normal' | 'hard' }>;
  createdAt?: string;
};

export function buildStaffReplayViewFromState(state: StaffState): StaffReplayView {
  return {
    replay: state.replay,
    result: state.result === 'winner' ? 'winner' : 'draw',
    winnerIds: [...state.winnerIds],
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      isAi: player.isAi,
      ...(player.isAi ? { aiDifficulty: 'hard' as const } : {}),
    })),
  };
}

export function buildStaffReplayViewFromShared(shared: SharedReplay): StaffReplayView | null {
  if (shared.mode !== 'staff' || !shared.staff) return null;
  return {
    replay: shared.staff.replay,
    result: shared.result,
    winnerIds: shared.winnerIds,
    players: shared.players,
    createdAt: shared.createdAt,
  };
}

function replayStepKindLabel(kind: StaffReplayStep['kind']): string {
  if (kind === 'pick') return '秘密选位';
  if (kind === 'forcedLe') return '强制「了」';
  return '回合行动';
}

export function renderStaffReplayModal(data: StaffReplayView, ui: UiState): string {
  if (!ui.replayOpen) return '';
  const steps = data.replay;
  if (steps.length === 0) return '';
  const total = steps.length;
  const index = Math.min(Math.max(0, ui.replayStep), total - 1);
  const step = steps[index];
  const snapshot: StaffReplaySnapshot = step.snapshot;
  const winner = data.result === 'winner' ? data.players.find((player) => player.id === data.winnerIds[0]) : undefined;
  const resultText = data.result === 'winner' && winner ? `${winner.name} 获胜` : '平局';
  const atStart = index <= 0;
  const atEnd = index >= total - 1;

  // 回放以与经典模式一致的动态效果逐步还原制杖 / 拆杖 / 攻击 / 诅咒 / 移动等操作。
  const replayFx = buildStaffReplayBattleFx(
    step,
    index > 0 ? steps[index - 1].snapshot : null,
    { publicAll: true },
  );
  const boardHtml = renderStaffBoard(
    { staff: snapshot.staff, boardMarks: snapshot.boardMarks, players: snapshot.players },
    {
      // 回放额外显示所有存活玩家的真实位置（棋盘上的杖与其余显示均与局内一致）。
      tokens: snapshot.players
        .filter((player) => player.alive && player.position)
        .map((player) => ({ playerId: player.id })),
      fxHtml: renderStaffFxLayer(replayFx),
    },
  );

  const playersTableHtml = renderStaffReplayPlayersTable(snapshot, { highlightCurrent: true });

  const timelineHtml = steps
    .map(
      (item, stepIndex) => `
        <li class="replay-timeline-item">
          <button type="button"
            class="replay-step${stepIndex === index ? ' is-current' : ''}"
            data-action="replay-step"
            data-step="${stepIndex}"
            data-focus-key="replay-step-${stepIndex}"
            ${stepIndex === index ? 'aria-current="step"' : ''}
          >
            <span class="replay-step-no">${String(stepIndex + 1).padStart(2, '0')}</span>
            <span class="replay-step-main">
              <span class="replay-step-top">
                <b>${escapeHtml(item.actorName ?? '系统')}</b>
                <em class="replay-kind replay-kind--${item.kind === 'forcedLe' ? 'duelAction' : 'action'}">${replayStepKindLabel(item.kind)}</em>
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
    ? data.players.find((player) => player.id === detailStep.actorId)
    : undefined;
  const detailHtml =
    detailStep && detailStepIndex !== null
      ? renderReplayDetailModal({
          stepIndex: detailStepIndex,
          total,
          kindLabel: replayStepKindLabel(detailStep.kind),
          kindClass: detailStep.kind === 'forcedLe' ? 'duelAction' : 'action',
          actorName: detailStep.actorName,
          actorType: replayPlayerTypeLabel(
            detailSnapshotPlayer?.isAi ?? detailFallbackPlayer?.isAi,
            (detailSnapshotPlayer?.isAi ?? detailFallbackPlayer?.isAi) ? 'hard' : undefined,
          ),
          label: detailStep.label,
          detail: detailStep.detail,
          snapshotHtml: renderStaffReplayPlayersTable(detailStep.snapshot, { highlightCurrent: true }),
        })
      : '';

  return `
    <div class="modal-backdrop replay-backdrop" data-action="replay-backdrop">
      <div class="modal replay-modal schro-replay-modal staff-replay-modal" role="dialog" aria-modal="true" aria-labelledby="replay-title">
        <header class="replay-head">
          <div class="replay-head-main">
            <span class="eyebrow">${icon('history')} 制杖模式 · 对局回放${ui.sharedReplay ? '（分享链接）' : ''}</span>
            <h2 id="replay-title">《雾里棋》对局回放</h2>
            <p class="replay-lead">${escapeHtml(resultText)} · 共 ${total} 步。回放显示棋盘上的杖（与局内一致）和所有存活玩家的位置；其余显示（被攻击格、阵亡公开位置、攻击「×」、高度与归属等）与局内棋盘一致。</p>
          </div>
          <button type="button" class="icon-btn replay-close" data-action="close-replay" data-focus-key="replay-close" aria-label="关闭对局回放" title="关闭（Esc）">${icon('close')}</button>
        </header>

        <div class="replay-body">
          <div class="replay-main">
            <div class="panel replay-board-panel staff-board-panel">
              <div class="replay-board-head">
                <div class="replay-board-chips">
                  <span class="turn-chip">主棋盘 3×3</span>
                  <span class="meta-chip">第 ${snapshot.turnNumber} 回合</span>
                  <span class="meta-chip">${snapshot.phase === 'picking' ? '选位阶段' : snapshot.phase === 'gameOver' ? '对局结束' : '对局中'}</span>
                  <span class="meta-chip">第 ${index + 1} / ${total} 步</span>
                </div>
              </div>
              ${boardHtml}
              ${staffBoardLegendHtml()}
              <div class="board-caption">${icon('info')}<span>棋盘上的杖（高度与归属）与局内完全一致；回放额外显示所有存活玩家的位置。</span></div>
            </div>
            <div class="panel replay-controls">
              <div class="replay-progress"><span>回放进度</span><b>${index + 1} / ${total}</b></div>
              <div class="replay-progress-bar" aria-hidden="true"><i style="width:${total > 1 ? (index / (total - 1)) * 100 : 100}%"></i></div>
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

            <div class="panel replay-step-card replay-step-card--${step.kind === 'forcedLe' ? 'duelAction' : 'action'}">
              <div class="replay-step-card-head">
                <em class="replay-kind replay-kind--${step.kind === 'forcedLe' ? 'duelAction' : 'action'}">${replayStepKindLabel(step.kind)}</em>
                <b>${escapeHtml(step.actorName)}</b>
                <span class="replay-step-card-label">${escapeHtml(step.label)}</span>
              </div>
              <p>${escapeHtml(step.detail)}</p>
            </div>
          </div>

          <aside class="replay-side">
            <div class="panel replay-players">
              <div class="panel-title-row">
                <h3>${icon('users')} 当前步骤状态与位置</h3>
                <span class="muted">回放公开全部位置</span>
              </div>
              <div class="table-scroll replay-table-scroll">
                ${playersTableHtml}
              </div>
            </div>

            <div class="panel replay-timeline-card">
              <div class="panel-title-row">
                <h3>${icon('history')} 操作时间线</h3>
                <span class="muted">共 ${total} 步</span>
              </div>
              <ol class="replay-timeline">${timelineHtml}</ol>
            </div>
          </aside>
        </div>

        <footer class="replay-foot">
          <span class="replay-foot-note">${icon('eye')} 制杖模式回放：棋盘上的杖与局内一致，并显示所有存活玩家的位置</span>
          <span class="replay-foot-actions">
            <button type="button" class="btn btn-secondary" data-action="share-replay" data-focus-key="replay-share">${icon('arrowRight')}<span>分享回放链接</span></button>
            <button type="button" class="btn btn-ghost" data-action="close-replay" data-focus-key="replay-close-primary">关闭回放 ${icon('close')}</button>
          </span>
        </footer>
      </div>
    </div>
    ${detailHtml}`;
}

// ---------------------------------------------------------------------------
// 制杖模式规则手札（主界面 ? 按钮，选择制杖模式时完全替换）
// ---------------------------------------------------------------------------

/** 制杖模式下的技能说明（诅咒在制杖模式中不存在无敌，不显示「无敌可挡」）。 */
export function staffSkillDescription(skillId: SkillId): string {
  if (skillId === 'curse') {
    return '对任意一格施放诅咒：格内有其他存活玩家时，他们各扣 1/初始人数 点血量（2 人 0.5、3 人 1/3、4 人 0.25）；诅咒自己所在格且格内无其他玩家时，自己扣同等血量；空格无事发生。公开目标格与结果。';
  }
  return SKILLS[skillId].description;
}

export function renderStaffRulesModal(): string {
  const skillCards = STAFF_SKILL_IDS.map((skillId) => {
    const skill = SKILLS[skillId];
    return `
      <li class="rules-skill-item" data-skill="${skillId}">
        <div class="rules-skill rules-skill--static">
          <span class="rules-skill-glyph" aria-hidden="true">${icon(SKILL_ICONS[skillId])}</span>
          <span class="rules-skill-text">
            <b>${escapeHtml(skill.name)}<em>无限制</em></b>
            <span class="rules-skill-desc">${escapeHtml(staffSkillDescription(skillId))}</span>
          </span>
        </div>
      </li>`;
  }).join('');

  return `
    <div class="modal-backdrop rules-backdrop" data-action="rules-backdrop">
      <div class="modal rules-modal rules-modal--schro rules-modal--staff" role="dialog" aria-modal="true" aria-labelledby="rules-title">
        <header class="rules-head">
          <div class="rules-head-main">
            <span class="eyebrow">${icon('craftStaff')} 雾中手札 · 制杖模式规则</span>
            <h2 id="rules-title">《雾里棋》制杖模式怎么玩</h2>
            <p class="rules-lead">3×3 的高度棋盘：每人固定拥有「诅咒」「制杖」「拆杖」三个无限制技能；在雾中制杖堆高、拆杖清场，成为最后的存活者。</p>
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
          <div class="callout callout-info schro-rules-advice staff-rules-advice" role="note">
            ${icon('sparkles')}
            <span><b>制杖模式使用全新的 3×3 高度棋盘与固定 3 技能。</b> 每格的杖数与归属公开，位置仍然隐藏；普通操作为「了」「走 2 步」「普通攻击」。</span>
          </div>

          <div class="rules-flow" aria-label="制杖模式流程速览">
            <div class="rules-flow-step">
              <span aria-hidden="true">壹</span>
              <b>秘密选位 · 2~4 人</b>
              <p>3×3 棋盘上按随机顺序秘密选位（可重叠、隐私交接）；选位顺序即行动顺序。</p>
            </div>
            <div class="rules-flow-arrow" aria-hidden="true">${icon('chevronRight')}</div>
            <div class="rules-flow-step">
              <span aria-hidden="true">贰</span>
              <b>制杖与拆杖</b>
              <p>每格高度 = 杖数（归属公开、可叠加）；制杖 +1 并可能逼出空地上的玩家；拆杖清空高度 ≥ 2 的格子并杀死站在上面的人。</p>
            </div>
            <div class="rules-flow-arrow" aria-hidden="true">${icon('chevronRight')}</div>
            <div class="rules-flow-step">
              <span aria-hidden="true">叁</span>
              <b>高度限制与胜负</b>
              <p>只能停在空地或自己的杖格；每步至多 +1 高度；普通攻击只能打不高于自己的相邻格；活到最后者获胜（无人生还则平局）。</p>
            </div>
          </div>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">01</span>
              <h3>基础设置与行动</h3>
            </div>
            <ul class="rules-list">
              <li><b>人数与棋盘</b>：支持 2~4 人，棋盘固定为 <b>3×3</b>（1a ~ 3c）。开局按随机顺序秘密选位，初始位置可以重叠，轮到你时通过隐私交接在 3×3 棋盘上选择；选位顺序即行动顺序。</li>
              <li><b>固定三个技能</b>：每名玩家从开局起同时拥有「<b>诅咒</b>」「<b>制杖</b>」「<b>拆杖</b>」，三者均<b>没有使用次数限制</b>。</li>
              <li><b>可用行动</b>：每回合从以下六项中选择一项：普通操作「了」「走 2 步」「普通攻击」，以及技能「诅咒」「制杖」「拆杖」。</li>
              <li><b>高度与归属公开</b>：每格上杖的<b>数量（高度）</b>与<b>每根杖属于谁</b>都公开显示；同一格可以叠放任意数量、任意玩家的杖，该格高度就是杖的总数。</li>
              <li><b>停留条件</b>：你只能停留在<b>空地（高度 0）</b>或<b>拥有至少 1 根自己杖</b>的格子上；只有对手的杖的格子（高度 &gt; 0 且没有你的杖）既不能停留，也不能作为「走 2 步」的中间格或落点。</li>
              <li><b>高度变化限制</b>：每移动一步，目标格高度至多比当前格高 <b>1</b>（下降或同高不限）；例如从高度 0 不能一步走到高度 2 的格子。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">02</span>
              <h3>普通操作：了 / 走 2 步 / 普通攻击</h3>
            </div>
            <ul class="rules-list">
              <li><b>了</b>：走到上下左右相邻的 1 格。必须满足停留条件与「目标高度 ≤ 当前高度 + 1」；不公开位置。与普通模式一样，<b>不能连续三个自己的回合使用「了」</b>（连续 2 次后下个自己的回合必须使用其他行动）。</li>
              <li><b>走 2 步</b>：连续走两次方向不相反的单位步（可以直走 2 格或转弯，不能折返回出发格）；<b>中间格与落点</b>都必须满足停留条件，每一步都须满足「目标高度 ≤ 当前高度 + 1」。公开日志只公开<b>出发位置</b>，落点不公开；走 2 步后连续「了」计数清零。</li>
              <li><b>普通攻击</b>：目标必须是<b>自己所在格或上下左右相邻格</b>（雾里棋基础攻击范围），且<b>目标格高度 ≤ 自己所在格高度</b>。结算规则与普通模式一致：目标格内其他存活玩家全部死亡；若攻击自己所在格且格内没有其他存活玩家，则自己死亡。不公开攻击者的出发位置。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">03</span>
              <h3>制杖与强制「了」</h3>
            </div>
            <ul class="rules-list">
              <li><b>制杖</b>：选择<b>自己脚下或周围 8 格中的一格</b>（3×3 内的九宫范围），在该格制 1 根<b>属于自己的杖</b>，该格高度 +1，没有高度上限，也没有次数限制。</li>
              <li><b>空地触发</b>：如果制杖的目标格在制杖前是<b>空地（高度 0）</b>，所有<b>其他</b>站在该格上的存活玩家都会：① <b>公开当前坐标</b>；② 立刻暗中「<b>了</b>」一次（上下左右相邻 1 格，同样须满足停留条件与高度限制）。</li>
              <li><b>制杖者自己不会触发</b>：你在自己脚下的空地制杖时，这根杖属于你，你不会被暴露也不会强制「了」。若目标格原本已有杖（高度 ≥ 1），则<b>不会</b>触发任何人的强制「了」。</li>
              <li><b>强制「了」的隐藏与交接</b>：被影响的玩家公开坐标后，轮流通过隐私交接（或单人模式直接操作）秘密选择合法落点，<b>落点不公开</b>；多名受影响玩家按行动顺序依次公开并轮流选择。</li>
              <li><b>没有合法落点</b>：如果被强制「了」的玩家没有任何合法落点，该玩家<b>当场死亡</b>，死亡位置就是刚刚公开的坐标。</li>
              <li><b>不占回合、不计连续</b>：强制「了」<b>不计入</b>连续「了」次数，也<b>不占用</b>该玩家的回合，不触发其他效果；全部受影响玩家结算完毕后，才轮到制杖者本回合的收尾（或下一位玩家）。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">04</span>
              <h3>拆杖与诅咒</h3>
            </div>
            <ul class="rules-list">
              <li><b>拆杖</b>：选择<b>任意一格高度至少为 2</b> 的格子：清除该格<b>全部</b>的杖（不论属于谁，高度归 0），并且站在那一格上的<b>所有玩家</b>（包括施放者自己）<b>全部死亡</b>。没有次数限制，也不受距离限制。</li>
              <li><b>高度不足 2 不能选择</b>：高度为 0 或 1 的格子不能作为拆杖目标。</li>
              <li><b>诅咒</b>：选择<b>任意一格</b>（不受高度、距离与自己的位置限制，无次数限制）。目标格内有其他存活玩家时，他们<b>各扣 1/初始人数 点血量</b>（2 人局 0.5、3 人局 1/3、4 人局 0.25；即 N 人局需中 N 次诅咒才淘汰）（自己不受影响，即使同格）；若诅咒的是自己所在格且格内没有其他存活玩家，则<b>自己扣同等血量</b>；空格无事发生。血量 ≤ 0 即死亡。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">05</span>
              <h3>死亡、胜负与信息</h3>
            </div>
            <ul class="rules-list">
              <li><b>初始血量</b>：每人 1 点血量，每次受到诅咒扣 <b>1/初始人数</b>（2 人局 0.5、3 人局 1/3、4 人局 0.25，按开局人数固定，不随淘汰减少），中 N 次诅咒后死亡并永久淘汰。</li>
              <li><b>胜负</b>：只剩 1 名存活者时该玩家立即获胜；若一次结算后无存活者，则本局平局。</li>
              <li><b>公开信息</b>：每格的杖数、每根杖的归属、被攻击格「×」、阵亡玩家的公开位置、公开日志（包括被强制「了」时公开的坐标）对所有玩家可见；玩家自己的位置只有自己知道，其他玩家的当前位置隐藏。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">06</span>
              <h3>AI、调试模式与回放分享</h3>
            </div>
            <ul class="rules-list">
              <li><b>困难 AI</b>：机器对手固定为最高难度（困难）。AI 与人类信息对称：只读取公开的杖与归属、公开日志与公开事件（据此维护对手的可能位置集合），以及自己的真实位置与血量。</li>
              <li><b>调试模式</b>：开启后对局中可随时打开<b>裁判面板</b>（查看所有玩家的真实位置与杖分布）；人类玩家每次行动后不会自动结束回合，可连续行动多次，直到点击「<b>确认结束回合</b>」才交给下一位玩家（AI 仍按正常单步行动）。</li>
              <li><b>确认结束回合</b>：非调试模式下，人类玩家的行动与强制「了」结算结束后也需要点击「<b>确认结束回合</b>」才进入下一位玩家。</li>
              <li><b>对局回放</b>：回放棋盘显示<b>棋盘上的杖（与局内完全一致）和所有存活玩家的位置</b>，其余显示（高度与归属、被攻击格「×」、阵亡公开位置等）与局内棋盘一致；并以与经典模式一致的动态效果还原制杖、拆杖、攻击、诅咒与移动等操作。结算页与回放弹窗可生成回放分享链接（紧凑压缩，旧链接仍可打开），打开链接即可只读回放。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">07</span>
              <h3>${icon('sparkles')} 固定技能一览（全部无限制）</h3>
            </div>
            <p class="rules-p">每名玩家固定同时拥有以下 3 个技能，不需要也不能更换。</p>
            <ul class="rules-skills schro-rules-skills staff-rules-skills">${skillCards}</ul>
          </section>
        </div>

        <footer class="rules-foot">
          <span class="rules-foot-note">${icon('craftStaff')} 3×3 · 高度公开 · 制杖 / 拆杖 / 诅咒</span>
          <button
            type="button"
            class="btn btn-primary"
            data-action="close-rules"
            data-focus-key="rules-close-primary"
          >知道了，开始制杖模式 ${icon('arrowRight')}</button>
        </footer>
      </div>
    </div>`;
}
