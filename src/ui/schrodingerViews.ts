/** 薛定谔模式界面（v3.0）：单屏共享、手动报告框、缩圈提示、回放与裁判面板。 */

import {
  COL_LETTERS,
  Coord,
  Quadrant,
  SkillId,
  allCoords,
  coordKey,
  formatCoord,
} from '../engine/state';
import {
  SCHRODINGER_SKILL_POOL,
  SchrodingerPlayer,
  SchrodingerInfoHighlight,
  SchrodingerPrompt,
  SchrodingerReplaySnapshot,
  SchrodingerReplayStep,
  SchrodingerState,
  canStartSchrodingerAction,
  getSchrodingerCurrentPlayer,
  getSchrodingerOrderedPlayers,
  getSchrodingerPrompt,
  getSchrodingerPlayer,
  nextShrinkCells,
  nextShrinkLeaderTurnNumber,
  nextShrinkRoundNumber,
  playableCells,
  schrodingerRequiredVictoryPoints,
  schrodingerSkillUses,
  shouldWarnShrink,
  type SchrodingerActionType,
} from '../engine/schrodinger';
import { SKILLS, SKILL_ORDER } from '../engine/skillRules';
import type { SharedReplay } from '../share/replayLink';
import { lineLabel } from '../engine/infoRules';
import {
  renderBattleFxLayer,
  renderInfoHighlightLayer,
  renderSpectateFxLayer,
  type InfoBoardHighlight,
  type SpectateFxMark,
} from './board';
import { escapeHtml, cx } from './dom';
import { buildSchroReplayBattleFx } from './modeFx';
import { renderReplayDetailModal, replayPlayerTypeLabel } from './replayDetail';
import { icon, SKILL_ICONS, type IconName } from './icons';
import { colorVars, stackGridStyle, tokenMarkup } from './theme';
import type { UiState } from './types';

const REPORT_HINT = '每个玩家分别报信息，其他玩家最好不要看（非强制遮挡）——一个玩家报的信息可能影响后续玩家报信息的决策。';

const ACTION_META: Partial<Record<SchrodingerActionType, { name: string; glyph: IconName; desc: string }>> = {
  le: { name: '了', glyph: 'le', desc: '走上下左右相邻的 1 格；不公开位置，仅按可能集合拓展（缩到 2×2 后不能连续两次使用）。' },
  walkTwo: { name: '走 2 步', glyph: 'walkTwo', desc: '报告出发位置；新可能集合为从该格出发的走 2 步落点（不含原点）。' },
  searchArea: { name: '搜区', glyph: 'searchArea', desc: '目标玩家自己报告所在四分区；每局最多 5 次。' },
  normalAttack: { name: '普通攻击', glyph: 'normalAttack', desc: '报告目标格；所有玩家依次报告自己是否在该格。' },
  inspectLine: { name: '查行列', glyph: 'inspectLine', desc: '目标玩家报告所在行/列；询问者同时报告自己所在列/行。' },
  shout: { name: '呐喊', glyph: 'shout', desc: '报告公开坐标；连续第 2 次起得分（眩晕者需 4 点）。' },
};

const SKILL_ACTION_TYPE: Partial<Record<SkillId, SchrodingerActionType>> = {
  flashlight: 'flashlight',
  heavyStrike: 'heavyStrike',
  goldenBlade: 'goldenBlade',
  bow: 'bow',
  curse: 'curse',
  sprint: 'sprint',
  stun: 'stun',
  spikes: 'spikes',
  crush: 'crush',
  invincible: 'invincible',
};

function coordText(cells: Coord[]): string {
  return cells.map(formatCoord).join('、');
}

function skillNameOf(skillId: SkillId): string {
  return SKILLS[skillId]?.name ?? skillId;
}

/** 单屏模式：给每位玩家一个固定友好的颜色（按初始座位索引）。 */
function seatIndex(state: SchrodingerState, playerId: string): number {
  return state.players.findIndex((p) => p.id === playerId);
}

function playerCard(state: SchrodingerState, player: SchrodingerPlayer, currentId: string): string {
  const seat = seatIndex(state, player.id);
  const target = schrodingerRequiredVictoryPoints(player);
  const skills = player.skills
    .map((entry) => {
      const skill = SKILLS[entry.skillId];
      const uses = entry.usesLeft === null ? '∞' : entry.usesLeft;
      return `<span class="schro-skill-chip" title="${escapeHtml(skill.description)}">${escapeHtml(skill.name)} <i>${uses}</i></span>`;
    })
    .join('');
  const status = !player.alive ? '已淘汰' : player.id === currentId ? '当前回合' : '存活';
  return `
    <li class="${cx('schro-player-row', !player.alive && 'is-dead', player.id === currentId && player.alive && 'is-current')}" style="${colorVars(seat)}">
      ${tokenMarkup(player.name, seat, { size: 'sm', self: player.id === currentId, title: player.name })}
      <span class="schro-player-main">
        <span class="schro-player-name">${escapeHtml(player.name)}${player.isAi ? '<em class="player-ai-tag">AI · 困难</em>' : ''}</span>
        <span class="schro-player-skills">${skills}</span>
      </span>
      <span class="schro-player-stats">
        <span class="schro-hp${player.hp <= 0 ? ' is-zero' : ''}">${icon('shield')} ${player.hp}</span>
        <span class="schro-vp">${icon('crown')} ${player.victoryPoints}/${target}</span>
        <span class="schro-status ${player.alive ? (player.id === currentId ? 'is-current' : 'is-alive') : 'is-out'}">${status}</span>
      </span>
    </li>`;
}

function renderPublicBoard(
  state: SchrodingerState | null,
  snapshot: SchrodingerReplaySnapshot | null,
  fxHtml = '',
): string {
  const boardSize = snapshot?.boardSize ?? state?.boardSize ?? 6;
  const removed = new Set((snapshot?.removedCells ?? state?.removedCells ?? []).map(coordKey));
  const previewCells =
    snapshot
      ? new Set((snapshot.nextShrinkCells ?? []).map(coordKey))
      : state
        ? new Set(
            (shouldWarnShrink(state) || state.pending?.kind === 'shrink' ? nextShrinkCells(state) : []).map(
              coordKey,
            ),
          )
        : new Set<string>();
  const rawMarks = snapshot?.publicMarks ?? state?.publicMarks ?? [];
  // 攻击 / 诅咒 / 阵亡公开标记均只显示一回合（带 expiresAtTurn 的标记到期后不再渲染）。
  const marks = snapshot
    ? rawMarks
    : rawMarks.filter(
        (mark) =>
          mark.expiresAtTurn === undefined ||
          state === null ||
          state.turnNumber < mark.expiresAtTurn,
      );
  const attacks = new Set(marks.filter((m) => m.kind === 'attack').map((m) => coordKey(m.coord)));
  const curses = new Set(marks.filter((m) => m.kind === 'curse').map((m) => coordKey(m.coord)));
  // 局内手电：仅在全部玩家报完信息后展示一回合；报告过程中不高亮，也不随每次回答重绘闪烁。
  const activeFlashlight =
    !snapshot &&
    state?.lastFlashlightDisplay &&
    state.turnNumber < state.lastFlashlightDisplay.expiresAtTurn
      ? state.lastFlashlightDisplay
      : null;
  const flashlightCells = new Set<string>();
  if (activeFlashlight) {
    for (const coord of allCoords(boardSize)) {
      const inLine =
        activeFlashlight.lineType === 'row'
          ? coord.row === activeFlashlight.index + 1
          : coord.col === activeFlashlight.index;
      if (inLine) flashlightCells.add(coordKey(coord));
    }
  }
  const liveReveals = new Map<string, Array<{ seat: number; name: string; alive: boolean }>>();
  for (const item of activeFlashlight?.revealed ?? []) {
    const key = coordKey(item.coord);
    let seat = item.playerId
      ? (state?.players.findIndex((player) => player.id === item.playerId) ?? -1)
      : -1;
    if (seat < 0 && item.label) {
      seat = state?.players.findIndex((player) => player.name === item.label) ?? -1;
    }
    if (seat < 0) seat = 0;
    const name = item.label ?? state?.players[seat]?.name ?? `玩家${seat + 1}`;
    liveReveals.set(key, [...(liveReveals.get(key) ?? []), { seat, name, alive: true }]);
  }
  const deaths = new Map<string, string[]>();
  for (const mark of marks) {
    if (mark.kind !== 'death') continue;
    const key = coordKey(mark.coord);
    const list = deaths.get(key) ?? [];
    list.push(mark.label ?? '阵亡');
    deaths.set(key, list);
  }

  const letters = COL_LETTERS.slice(0, boardSize);
  const rows = Array.from({ length: boardSize }, (_, i) => i + 1);
  const cells = allCoords(boardSize)
    .map((coord) => {
      const key = coordKey(coord);
      const isRemoved = removed.has(key);
      const isPreview = previewCells.has(key) && !isRemoved;
      const deathNames = deaths.get(key) ?? [];
      const revealPlayers = liveReveals.get(key) ?? [];
      return `
        <div class="${cx(
          'schro-cell',
          isRemoved && 'schro-cell--removed',
          isPreview && 'schro-cell--preview',
          attacks.has(key) && 'schro-cell--attacked',
          curses.has(key) && 'schro-cell--cursed',
          flashlightCells.has(key) && 'schro-cell--flashlight',
          revealPlayers.length > 0 && 'schro-cell--revealed',
          deathNames.length > 0 && 'schro-cell--death',
        )}" data-coord="${key}">
          <span class="schro-cell-coord">${key}</span>
          ${!curses.has(key) && attacks.has(key) ? '<span class="schro-cell-attack" title="被攻击的格子">×</span>' : ''}
          ${isRemoved ? '<span class="schro-cell-removed-mark" title="已缩掉的格子">✕</span>' : ''}
          ${flashlightCells.has(key) ? `<span class="schro-cell-flashlight" title="手电照射">${icon('flashlight')}</span>` : ''}
          ${revealPlayers.length ? `<span class="schro-cell-reveals" style="${stackGridStyle(revealPlayers.length)}">${revealPlayers.map((item) => `<span class="schro-reveal-tag" style="${colorVars(item.seat)}" title="${escapeHtml(item.name)} 公开位于 ${key}">${item.seat + 1}</span>`).join('')}</span>` : ''}
          ${deathNames.length > 0 ? `<span class="schro-cell-death" title="阵亡公开位置：${escapeHtml(deathNames.join('、'))}">${icon('close')}</span>` : ''}
        </div>`;
    })
    .join('');

  const beamHtml = activeFlashlight
    ? (() => {
        const start = (activeFlashlight.index / boardSize) * 100;
        const span = 100 / boardSize;
        const style =
          activeFlashlight.lineType === 'row'
            ? `top:calc(${start}% + 2px);height:calc(${span}% - 4px);`
            : `left:calc(${start}% + 2px);width:calc(${span}% - 4px);`;
        return `<span class="schro-beam schro-beam--${activeFlashlight.lineType}" style="${style}" aria-hidden="true"><b>${icon('flashlight')} 手电</b></span>`;
      })()
    : '';
  const activeInfo = snapshot
    ? snapshot.infoHighlight
    : state?.lastInfoHighlight && state.turnNumber < state.lastInfoHighlight.expiresAtTurn
      ? state.lastInfoHighlight.highlight
      : null;
  const infoHtml = renderInfoHighlightLayer(schroInfoHighlights(activeInfo), boardSize);
  return `
    <div class="schro-board-wrap">
      <div class="schro-board-top">
        <span></span>
        <div class="schro-col-labels" style="grid-template-columns:repeat(${boardSize},minmax(0,1fr))">
          ${letters.map((letter) => `<span>${letter}</span>`).join('')}
        </div>
      </div>
      <div class="schro-board-main">
        <div class="schro-row-labels">${rows.map((row) => `<span>${row}</span>`).join('')}</div>
        <div class="schro-board" style="--schro-size:${boardSize};grid-template-columns:repeat(${boardSize},minmax(0,1fr));grid-template-rows:repeat(${boardSize},minmax(0,1fr));">
          ${cells}${beamHtml}${infoHtml}${fxHtml}
        </div>
      </div>
    </div>`;
}

function renderShrinkBanner(state: SchrodingerState): string {
  if (state.pending?.kind === 'shrink') {
    const cells = nextShrinkCells(state);
    return `
      <div class="shrink-banner shrink-banner--active" role="status">
        <span class="shrink-badge">${icon('domain')} 缩圈进行中</span>
        <span>本批缩掉：<b>${escapeHtml(coordText(cells))}</b>。请在信息框中依次确认自己是否在缩圈后的安全区内。</span>
      </div>`;
  }
  const round = nextShrinkRoundNumber(state);
  const cells = nextShrinkCells(state);
  if (round === null || cells.length === 0) {
    return `<div class="shrink-banner shrink-banner--done"><span class="shrink-badge">${icon('domain')} 安全区</span><span>所有缩圈已完成，剩余中央 2×2 安全区。</span></div>`;
  }
  if (!shouldWarnShrink(state)) return '';
  const leader = state.turnOrder
    .map((id) => getSchrodingerPlayer(state, id))
    .find((p) => p.alive);
  const leaderTurn = nextShrinkLeaderTurnNumber(state) ?? round;
  return `
    <div class="shrink-banner shrink-banner--warning" role="status">
      <span class="shrink-badge">${icon('domain')} 缩圈预警</span>
      <span>下一次缩圈：<b>${leader ? escapeHtml(leader.name) : '首位存活玩家'} 的第 ${leaderTurn} 回合开始前（第 ${round} 轮开始前）</b>；本批将缩掉：<b>${escapeHtml(coordText(cells))}</b>。棋盘上已标出即将缩掉的格子。</span>
    </div>`;
}

function renderCoordGrid(
  state: SchrodingerState,
  prompt: SchrodingerPrompt,
  selectedCells: Coord[] = [],
): string {
  const size = state.boardSize;
  const playable = new Set(playableCells(state).map(coordKey));
  const selectedKeys = new Set(selectedCells.map(coordKey));
  const cells = allCoords(size)
    .map((coord) => {
      const key = coordKey(coord);
      const disabled = !playable.has(key);
      const selected = selectedKeys.has(key);
      return `<button
        type="button"
        class="${cx('schro-coord-btn', selected && 'is-selected')}"
        data-action="${prompt.kind === 'crushCells' ? 'schro-toggle-cell' : 'schro-answer'}"
        data-kind="${prompt.kind}"
        data-coord="${key}"
        data-focus-key="schro-coord-${prompt.id}-${key}"
        ${disabled ? 'disabled' : ''}
        aria-pressed="${selected}"
      >${key}</button>`;
    })
    .join('');
  return `<div class="schro-coord-grid" style="--schro-size:${size}">${cells}</div>`;
}

function renderReportBox(state: SchrodingerState, prompt: SchrodingerPrompt, ui: UiState): string {
  const player = getSchrodingerPlayer(state, prompt.playerId);
  const seat = seatIndex(state, prompt.playerId);
  let controls = '';

  switch (prompt.kind) {
    case 'targetPlayer': {
      const targets = getSchrodingerOrderedPlayers(state).filter(
        (p) => p.alive && p.id !== player.id && !p.skills.some((s) => s.skillId === 'stealth'),
      );
      controls = targets.length
        ? `<div class="schro-answer-row">${targets
            .map(
              (t) =>
                `<button type="button" class="btn btn-secondary schro-player-choice" data-action="schro-answer" data-kind="targetPlayer" data-player="${t.id}" data-focus-key="schro-target-${t.id}" style="${colorVars(seatIndex(state, t.id))}">${tokenMarkup(t.name, seatIndex(state, t.id), { size: 'xs' })}<span>${escapeHtml(t.name)}</span></button>`,
            )
            .join('')}</div>`
        : `<p class="mini-note">没有可指定的目标（其他存活玩家可能拥有「隐秘」）。</p>`;
      break;
    }
    case 'lineType':
      controls = `
        <div class="schro-answer-row">
          <button type="button" class="btn btn-secondary" data-action="schro-answer" data-kind="lineType" data-line-type="row" data-focus-key="schro-line-row">询问所在行</button>
          <button type="button" class="btn btn-secondary" data-action="schro-answer" data-kind="lineType" data-line-type="col" data-focus-key="schro-line-col">询问所在列</button>
        </div>`;
      break;
    case 'lineChoice': {
      const rows = Array.from({ length: state.boardSize }, (_, i) => i)
        .map(
          (i) =>
            `<button type="button" class="schro-line-btn" data-action="schro-answer" data-kind="lineChoice" data-line-type="row" data-index="${i}" data-focus-key="schro-line-row-${i}">第 ${i + 1} 行</button>`,
        )
        .join('');
      const cols = COL_LETTERS.slice(0, state.boardSize)
        .map(
          (letter, i) =>
            `<button type="button" class="schro-line-btn" data-action="schro-answer" data-kind="lineChoice" data-line-type="col" data-index="${i}" data-focus-key="schro-line-col-${i}">${letter} 列</button>`,
        )
        .join('');
      controls = `<div class="schro-line-groups"><div class="schro-line-group">${rows}</div><div class="schro-line-group">${cols}</div></div>`;
      break;
    }
    case 'originCoord':
    case 'coord':
    case 'targetCoord':
      controls = renderCoordGrid(state, prompt);
      break;
    case 'crushCells': {
      const selected = ui.schroCrushCells;
      controls = `
        ${renderCoordGrid(state, prompt, selected)}
        <div class="schro-answer-row schro-crush-actions">
          <span class="mini-note">${icon('info')} 请选择 1~3 个同方向连续格${selected.length ? `；已选：<b>${escapeHtml(coordText(selected))}</b>` : ''}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-action="schro-clear-crush" data-focus-key="schro-clear-crush" ${selected.length ? '' : 'disabled'}>清空</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="schro-answer-crush" data-focus-key="schro-answer-crush" ${selected.length ? '' : 'disabled'}>确认报告攻击格</button>
        </div>`;
      break;
    }
    case 'cellPresence': {
      const targets = prompt.targets ?? [];
      const buttons: string[] = [];
      buttons.push(
        `<button type="button" class="btn btn-secondary" data-action="schro-answer" data-kind="presence" data-in="0" data-focus-key="schro-ans-not-in">${targets.length > 1 ? '不在这些格子' : `不在 ${formatCoord(targets[0])}`}</button>`,
      );
      const playable = new Set(playableCells(state).map(coordKey));
      for (const target of targets) {
        if (!playable.has(coordKey(target))) continue;
        buttons.push(
          `<button type="button" class="btn btn-primary" data-action="schro-answer" data-kind="presence" data-in="1" data-coord="${formatCoord(target)}" data-focus-key="schro-ans-in-${formatCoord(target)}">在 ${formatCoord(target)}</button>`,
        );
      }
      controls = `<div class="schro-answer-row">${buttons.join('')}</div>`;
      break;
    }
    case 'linePresence': {
      const lineType = prompt.lineType ?? 'row';
      const sample = prompt.targets?.[0];
      const playable = playableCells(state);
      const lineCells = sample
        ? playable.filter((cell) =>
            lineType === 'row' ? cell.row === sample.row : cell.col === sample.col,
          )
        : [];
      const buttons = lineCells.map(
        (cell) =>
          `<button type="button" class="schro-line-btn" data-action="schro-answer" data-kind="linePresence" data-in="1" data-coord="${formatCoord(cell)}" data-focus-key="schro-line-presence-${formatCoord(cell)}">在 ${formatCoord(cell)}</button>`,
      );
      controls = `
        <div class="schro-answer-row">
          <button type="button" class="btn btn-secondary" data-action="schro-answer" data-kind="linePresence" data-in="0" data-focus-key="schro-line-not-in">不在该${lineType === 'row' ? '行' : '列'}</button>
        </div>
        <div class="schro-line-group">${buttons.join('')}</div>`;
      break;
    }
    case 'lineAnswer': {
      const lineType = prompt.lineType ?? 'row';
      const buttons =
        lineType === 'row'
          ? Array.from({ length: state.boardSize }, (_, i) => i + 1)
              .map(
                (row) =>
                  `<button type="button" class="schro-line-btn" data-action="schro-answer" data-kind="lineAnswer" data-index="${row}" data-focus-key="schro-line-ans-${row}">第 ${row} 行</button>`,
              )
              .join('')
          : COL_LETTERS.slice(0, state.boardSize)
              .map(
                (letter, i) =>
                  `<button type="button" class="schro-line-btn" data-action="schro-answer" data-kind="lineAnswer" data-index="${i}" data-focus-key="schro-line-ans-${letter}">${letter} 列</button>`,
              )
              .join('');
      controls = `<div class="schro-line-group">${buttons}</div>`;
      break;
    }
    case 'quadrant':
      controls = `
        <div class="schro-answer-row">
          ${(['左上', '右上', '左下', '右下'] as Quadrant[])
            .map(
              (q) =>
                `<button type="button" class="btn btn-secondary" data-action="schro-answer" data-kind="quadrant" data-quadrant="${q}" data-focus-key="schro-quadrant-${q}">${q}</button>`,
            )
            .join('')}
        </div>`;
      break;
    case 'shrinkSafe':
      controls = `
        <div class="schro-answer-row">
          <button type="button" class="btn btn-primary" data-action="schro-answer" data-kind="shrinkSafe" data-safe="1" data-focus-key="schro-shrink-safe">我在安全区内</button>
          <button type="button" class="btn btn-danger" data-action="schro-answer" data-kind="shrinkSafe" data-safe="0" data-focus-key="schro-shrink-out">我不在安全区内（直接淘汰）</button>
        </div>
        <p class="mini-note">${icon('info')} “在安全区内”需要你的可能位置集合中至少有一个格子仍在安全区；若全部可能位置都在缩掉的格子里，即使报“在安全区”也会直接淘汰。</p>`;
      break;
  }

  return `
    <section class="schro-report-box" aria-label="报告信息框" style="${colorVars(seat)}">
      <div class="schro-report-head">
        <span class="schro-report-badge">${icon('eye')} 报告信息</span>
        <span class="schro-report-player">${tokenMarkup(player.name, seat, { size: 'xs', self: true })}<b>${escapeHtml(player.name)}</b>${player.isAi ? '<em class="player-ai-tag">AI · 自动报告</em>' : ''}</span>
        <span class="schro-report-hint">${escapeHtml(REPORT_HINT)}</span>
      </div>
      <p class="schro-report-question">${escapeHtml(prompt.question)}</p>
      <div class="schro-report-controls">${controls}</div>
      ${ui.error ? `<p class="schro-report-error">${icon('info')} ${escapeHtml(ui.error)}</p>` : ''}
    </section>`;
}

function renderActionPanel(state: SchrodingerState, ui: UiState): string {
  const actor = getSchrodingerCurrentPlayer(state);
  const seat = seatIndex(state, actor.id);

  if (state.pending) {
    return `
      <aside class="schro-action-column">
        <div class="panel action-panel schro-action-panel">
          <div class="panel-head action-head">
            <div><span class="eyebrow">报告阶段</span><h2>${state.pending.kind === 'shrink' ? '缩圈确认' : '等待报告完成'}</h2></div>
            <span class="panel-kicker">按顺序回答</span>
          </div>
          <p class="selection-desc">请所有玩家依次在棋盘下方的「报告信息」框回答。全部玩家报完后系统统一检验：不自洽的玩家扣 0.5 血并重新报告；行动者的报告导致自己死亡会取消行动并直接进入下一位玩家。</p>
        </div>
      </aside>`;
  }
  if (state.pendingFinisher) {
    const finisherPlayer = getSchrodingerPlayer(state, state.pendingFinisher.playerId);
    if (finisherPlayer.id === actor.id) {
      const uses = schrodingerSkillUses(actor, 'finisher');
      if (!actor.isAi) {
        return `
          <aside class="schro-action-column" style="${colorVars(seat)}">
            <div class="panel action-panel schro-action-panel">
              <div class="panel-head action-head">
                <div><span class="eyebrow">触发技能 · 补刀</span><h2>是否追加一次普通攻击？</h2></div>
                <span class="panel-kicker">剩余 ${uses ?? 0} 次</span>
              </div>
              <p class="selection-desc">刚才的普通攻击没有命中其他玩家，你可以追加一次普通攻击（不占额外回合、不可连锁），或放弃补刀。</p>
              <div class="schro-action-grid">
                ${renderActionButton(state, actor, 'finisherAttack', '补刀', icon('finisher'), '追加一次普通攻击')}
                ${renderActionButton(state, actor, 'declineFinisher', '放弃补刀', icon('arrowRight'), '结束本次行动')}
              </div>
              ${ui.error ? `<p class="schro-report-error">${escapeHtml(ui.error)}</p>` : ''}
            </div>
          </aside>`;
      }
    }
  }
  if (state.pendingTurnEnd && !state.debugMode) {
    return `
      <aside class="schro-action-column">
        <div class="panel action-panel turn-end-panel">
          <div class="panel-head action-head">
            <div><span class="eyebrow">回合收尾</span><h2>本回合行动已结束</h2></div>
            <span class="panel-kicker">等待确认</span>
          </div>
          <div class="turn-end-art" aria-hidden="true">${icon('check')}</div>
          <p class="selection-desc">请点击棋盘上方的「<b>确认结束回合</b>」按钮，结算回合末计数并交给下一位玩家。</p>
        </div>
      </aside>`;
  }
  if (actor.isAi) {
    return `
      <aside class="schro-action-column">
        <div class="panel action-panel schro-action-panel">
          <div class="panel-head action-head">
            <div><span class="eyebrow">AI 回合</span><h2>${escapeHtml(actor.name)} 正在行动</h2></div>
            <span class="panel-kicker">困难 AI</span>
          </div>
          <p class="selection-desc">AI 与所有玩家掌握的信息完全相同：只依据公开报告推导出的可能位置集合，自动选择自洽且对自己有利的报告与行动。无需遮罩或延迟交接。</p>
        </div>
      </aside>`;
  }

  const isDebugHuman = state.debugMode && !actor.isAi;
  const ordinaryButtons = (Object.keys(ACTION_META) as SchrodingerActionType[])
    .map((type) => {
      const meta = ACTION_META[type]!;
      return renderActionButton(state, actor, type, meta.name, icon(meta.glyph), meta.desc);
    })
    .join('');
  const skillButtons = actor.skills
    .map((entry) => {
      const skill = SKILLS[entry.skillId];
      const uses = entry.usesLeft === null ? '∞' : entry.usesLeft;
      const actionType = SKILL_ACTION_TYPE[entry.skillId];
      if (actionType) {
        const err = canStartSchrodingerAction(state, actionType);
        return `
          <button type="button"
            class="${cx('schro-action-btn', 'schro-action-btn--skill', err && 'is-disabled')}"
            data-action="schro-action"
            data-action-type="${actionType}"
            data-focus-key="schro-action-${actionType}"
            title="${escapeHtml(err ?? skill.description)}"
            ${err ? 'disabled' : ''}
          >
            <span class="schro-action-icon">${icon(SKILL_ICONS[entry.skillId])}</span>
            <span class="schro-action-text">
              <b>${escapeHtml(skill.name)} <small>${uses === null ? '∞ 无限制' : `剩余 ${uses} 次`}</small></b>
              <em>${escapeHtml(skill.tagline)}</em>
            </span>
          </button>`;
      }
      return `
        <div class="schro-passive-card">
          <span class="schro-action-icon">${icon(SKILL_ICONS[entry.skillId])}</span>
          <span class="schro-action-text">
            <b>${escapeHtml(skill.name)} <small>${skill.kind === 'passive' ? '被动' : '触发'}</small></b>
            <em>${escapeHtml(skill.description)}</em>
          </span>
        </div>`;
    })
    .join('');

  return `
    <aside class="schro-action-column" style="${colorVars(seat)}">
      <div class="panel action-panel schro-action-panel">
        <div class="panel-head action-head">
          <div>
            <span class="eyebrow">${isDebugHuman ? '调试连续行动' : '选择本回合行动'}</span>
            <h2>${escapeHtml(actor.name)} 的行动</h2>
          </div>
          <span class="panel-kicker">${isDebugHuman ? '不自动结束' : '每次行动后手动确认'}</span>
        </div>
        ${ui.error ? `<p class="schro-report-error">${escapeHtml(ui.error)}</p>` : ''}
        <div class="schro-action-section">
          <div class="section-label"><span>普通操作</span><small>无领域 / 无击杀奖励</small></div>
          <div class="schro-action-grid">${ordinaryButtons}</div>
        </div>
        <div class="schro-action-section">
          <div class="section-label"><span>已选 3 个技能</span><small>次数独立、可多被动</small></div>
          <div class="schro-action-grid">${skillButtons}</div>
        </div>
      </div>
    </aside>`;
}

function renderActionButton(
  state: SchrodingerState,
  actor: SchrodingerPlayer,
  actionType: SchrodingerActionType,
  name: string,
  glyph: string,
  desc: string,
): string {
  void actor;
  const err = canStartSchrodingerAction(state, actionType);
  return `
    <button type="button"
      class="${cx('schro-action-btn', err && 'is-disabled')}"
      data-action="schro-action"
      data-action-type="${actionType}"
      data-focus-key="schro-action-${actionType}"
      title="${escapeHtml(err ?? desc)}"
      ${err ? 'disabled' : ''}
    >
      <span class="schro-action-icon">${glyph}</span>
      <span class="schro-action-text">
        <b>${escapeHtml(name)}</b>
        <em>${escapeHtml(desc)}</em>
      </span>
    </button>`;
}

function schroSnapshotFromState(state: SchrodingerState): SchrodingerReplaySnapshot {
  return {
    boardSize: state.boardSize,
    turnNumber: state.turnNumber,
    completedTurns: state.completedTurns,
    currentPlayerIndex: state.currentPlayerIndex,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      isAi: player.isAi,
      hp: player.hp,
      alive: player.alive,
      skills: player.skills.map((entry) => ({ ...entry })),
      possible: player.possible.map((coord) => ({ ...coord })),
      victoryPoints: player.victoryPoints,
      normalAttacksPerformed: player.normalAttacksPerformed,
      shoutStreak: player.shoutStreak,
      invincibleTurns: player.invincibleTurns,
      consecutiveLeCount: player.consecutiveLeCount,
      searchUsesLeft: player.searchUsesLeft,
    })),
    removedCells: state.removedCells.map((coord) => ({ ...coord })),
    shrinkBatchesApplied: state.shrinkBatchesApplied,
    nextShrinkCells: nextShrinkCells(state).map((coord) => ({ ...coord })),
    publicMarks: state.publicMarks.map((mark) => ({
      kind: mark.kind,
      coord: { ...mark.coord },
      ...(mark.label ? { label: mark.label } : {}),
      ...(mark.playerId ? { playerId: mark.playerId } : {}),
    })),
    flashlightLine: state.replayFlashlight ? { ...state.replayFlashlight } : null,
    infoHighlight: state.replayInfoHighlight ? { ...state.replayInfoHighlight } : null,
  };
}

function buildSchroSpectateFxMarks(
  snapshot: SchrodingerReplaySnapshot,
  prev: SchrodingerReplaySnapshot | null,
): SpectateFxMark[] {
  const marks: SpectateFxMark[] = [];
  const prevRevealKeys = new Set<string>();
  const prevDeathKeys = new Set<string>();
  for (const mark of prev?.publicMarks ?? []) {
    const key = `${mark.kind}:${coordKey(mark.coord)}:${mark.label ?? ''}`;
    if (mark.kind === 'reveal') prevRevealKeys.add(key);
    if (mark.kind === 'death') prevDeathKeys.add(key);
  }
  for (const mark of snapshot.publicMarks) {
    const key = `${mark.kind}:${coordKey(mark.coord)}:${mark.label ?? ''}`;
    if (mark.kind === 'attack') marks.push({ coord: mark.coord, tone: 'attack' });
    else if (mark.kind === 'curse') marks.push({ coord: mark.coord, tone: 'curse' });
    else if (mark.kind === 'death' && !prevDeathKeys.has(key)) marks.push({ coord: mark.coord, tone: 'death' });
    else if (mark.kind === 'reveal' && !prevRevealKeys.has(key)) marks.push({ coord: mark.coord, tone: 'reveal' });
  }
  const prevRemoved = new Set((prev?.removedCells ?? []).map(coordKey));
  for (const coord of snapshot.removedCells) {
    if (!prevRemoved.has(coordKey(coord))) marks.push({ coord, tone: 'shrink' });
  }
  return marks;
}

type SchroFallbackPlayer = { id: string; name: string; isAi?: boolean; aiDifficulty?: 'easy' | 'normal' | 'hard' };

function renderSchroReplayPlayersTable(
  snapshot: SchrodingerReplaySnapshot,
  fallbackPlayers: SchroFallbackPlayer[] = [],
): string {
  const rows = snapshot.players
    .map((player) => {
      const fallback = fallbackPlayers.find((item) => item.id === player.id);
      const isAi = player.isAi ?? fallback?.isAi;
      const typeLabel = replayPlayerTypeLabel(isAi, isAi ? 'hard' : undefined);
      const seat = snapshot.players.findIndex((item) => item.id === player.id);
      return `
        <tr class="${cx(!player.alive && 'is-dead')}">
          <td>
            <span class="replay-player-cell">
              ${tokenMarkup(player.name, seat, { size: 'xs', title: player.name, extraClass: player.alive ? '' : 'token--fallen' })}
              <span>
                <b>${escapeHtml(player.name)}</b>
                <small class="replay-player-meta"><em class="replay-player-type ${isAi === true ? 'is-ai' : isAi === false ? 'is-human' : 'is-unknown'}">${escapeHtml(typeLabel)}</em><span>${escapeHtml(escapedSkills(player))}</span></small>
                <small class="replay-player-stats">胜点 ${player.victoryPoints} · 普攻 ${player.normalAttacksPerformed} · 无敌 ${player.invincibleTurns} · 连续了 ${player.consecutiveLeCount}/${snapshot.boardSize * snapshot.boardSize - snapshot.removedCells.length <= 4 ? 1 : 2}</small>
              </span>
            </span>
          </td>
          <td><span class="ref-status ${player.alive ? 'ref-status--alive' : 'ref-status--dead'}">${player.alive ? '存活' : '淘汰'}</span></td>
          <td><span class="hp-badge${player.hp <= 0 ? ' is-zero' : ''}">${player.hp}</span></td>
          <td class="schro-possible-cell"><span class="schro-possible-text">${escapeHtml(possibleText(player))}</span></td>
        </tr>`;
    })
    .join('');
  return `<table class="ref-table replay-table schro-replay-table">
    <thead>
      <tr><th>玩家 / 类型 / 战绩</th><th>状态</th><th>血量</th><th>可能位置集合（可行集合）</th></tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

/** 对局结束后的最后一击动画帧：展示最终公开棋盘与最后一步公开行动结果，随后自动进入结算页。 */
export function renderSchrodingerFinalView(state: SchrodingerState, _ui: UiState): string {
  const steps = state.replay;
  const latest = steps.length > 0 ? steps[steps.length - 1] : null;
  const prev = steps.length > 1 ? steps[steps.length - 2] : null;
  const snapshot = latest ? latest.snapshot : schroSnapshotFromState(state);
  const boardSize = snapshot.boardSize;
  const battleFxHtml = latest
    ? renderBattleFxLayer(buildSchroReplayBattleFx(latest, prev?.snapshot ?? null), boardSize)
    : '';
  const fxHtml = latest
    ? `${renderSpectateFxLayer(
        buildSchroSpectateFxMarks(snapshot, prev?.snapshot ?? null),
        boardSize,
        latest.label,
      )}${battleFxHtml}`
    : '';
  const boardHtml = renderReplayPublicBoard(snapshot, boardSize, fxHtml);
  const actor = getSchrodingerCurrentPlayer(state);
  const currentName = latest?.actorName ?? actor.name;
  const stepLabel = latest?.label ?? '对局结束';
  const stepDetail = latest?.detail ?? '对局结束，正在展示最后一步公开结果。';
  const playersTableHtml = renderSchroReplayPlayersTable(snapshot);
  const timelineHtml = steps
    .slice(-8)
    .map((item, index, arr) => {
      const stepIndex = steps.length - arr.length + index;
      const isCurrent = stepIndex === steps.length - 1;
      return `<li class="spectate-timeline-item${isCurrent ? ' is-current' : ''}">
        <span class="replay-step-no">${String(stepIndex + 1).padStart(2, '0')}</span>
        <span class="spectate-timeline-main">
          <b>${escapeHtml(item.actorName ?? '缩圈')} · ${escapeHtml(item.label)}</b>
          <small>${escapeHtml(item.detail)}</small>
        </span>
      </li>`;
    })
    .join('');

  return `
    <div class="page turn-page ai-spectate-page schro-final-page">
      <div class="turn-heading schro-heading ai-spectate-heading">
        <div>
          <div class="eyebrow">
            <span class="turn-chip">${icon('crown')} 对局结束</span>
            <span>薛定谔模式 · 最后一击</span>
            ${state.debugMode ? '<span class="debug-chip">DEBUG</span>' : ''}
          </div>
          <h1><span class="name-accent">${escapeHtml(currentName)}</span> 的最后一击</h1>
        </div>
        <span class="privacy-pill">${icon('eye')} 最终公开棋盘</span>
      </div>
      <div class="ai-spectate-lead">
        <span>${icon('info')}</span>
        <p>对局结束：先展示最终公开棋盘、所有玩家的可能位置集合与最后一步公开行动动画，随后自动进入结算页。</p>
      </div>
      <div class="ai-spectate-grid">
        <section class="panel board-panel schro-board-panel ai-spectate-board-panel">
          <div class="replay-board-head">
            <div class="replay-board-chips">
              <span class="turn-chip">主棋盘 ${boardSize}×${boardSize}</span>
              <span class="meta-chip">${statePhaseLabel(snapshot)}</span>
              <span class="meta-chip">第 ${steps.length} 步</span>
            </div>
          </div>
          ${boardHtml}
          <div class="schro-board-legend">
            <span><i class="lg-attack">×</i> 被攻击格</span>
            <span><i class="lg-curse"></i> 被诅咒格</span>
            <span><i class="lg-preview"></i> 即将缩掉</span>
            <span><i class="lg-removed">✕</i> 已缩掉</span>
            <span><i class="lg-reveal"></i> 公开坐标 / 被手电照到</span>
          </div>
          <div class="board-caption">${icon('eye')}<span>与回放信息相同：只显示公开棋盘标记与每位 AI 的可能位置集合；手电会显示光束与被照到的玩家。</span></div>
        </section>
        <aside class="ai-spectate-side">
          <section class="panel replay-step-card replay-step-card--${latest?.kind === 'shrink' ? 'duelAction' : 'action'}">
            <div class="replay-step-card-head">
              <em class="replay-kind replay-kind--${latest?.kind === 'shrink' ? 'duelAction' : 'action'}">${latest?.kind === 'shrink' ? '缩圈' : '回合行动'}</em>
              <b>${escapeHtml(currentName)}</b>
              <span class="replay-step-card-label">${escapeHtml(stepLabel)}</span>
            </div>
            <p>${escapeHtml(stepDetail)}</p>
          </section>
          <section class="panel replay-players">
            <div class="panel-title-row">
              <h3>${icon('users')} 全部玩家信息（与回放一致）</h3>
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

export function renderSchrodingerTurnView(state: SchrodingerState, ui: UiState): string {
  const actor = getSchrodingerCurrentPlayer(state);
  const currentId = actor.id;
  const prompt = getSchrodingerPrompt(state);
  const playersHtml = getSchrodingerOrderedPlayers(state)
    .map((player) => playerCard(state, player, currentId))
    .join('');
  const logHtml = state.publicLog
    .slice(-80)
    .map(
      (entry, index, arr) =>
        `<li class="log-item log-item--${entry.kind}${index === arr.length - 1 ? ' is-latest' : ''}"><span class="log-turn">T${entry.turn}</span><p>${escapeHtml(entry.text)}</p></li>`,
    )
    .join('');
  const pendingEndBar = state.pendingTurnEnd
    ? `
      <div class="turn-end-bar" role="status">
        <span class="turn-end-badge">${icon('check')} 回合结束</span>
        <span class="turn-end-text">行动与报告已结算：确认后结束本回合，再交给下一位玩家。</span>
        <button type="button" class="btn btn-primary btn-sm turn-end-btn" data-action="schro-confirm-end-turn" data-focus-key="schro-confirm-end-turn">${icon('check')}<span>确认结束回合</span></button>
      </div>`
    : state.debugMode && !actor.isAi
      ? (() => {
          const blocked = !!state.pending || !!state.pendingFinisher;
          const text = state.pendingFinisher
            ? '请先完成补刀选择（发动或放弃），再结束回合。'
            : state.pending
              ? '请先完成当前报告，再结束回合。'
              : '调试模式：本次回合不会自动结束，可连续行动多次；完成后点击右侧按钮交给下一位玩家。';
          return `
            <div class="debug-turn-bar" role="status">
              <span class="debug-turn-badge">DEBUG</span>
              <span class="debug-turn-text">${escapeHtml(text)}</span>
              <button type="button" class="btn btn-primary btn-sm debug-end-btn" data-action="schro-debug-end-turn" data-focus-key="schro-debug-end-turn" ${blocked ? 'disabled' : ''}>${icon('check')}<span>确认结束回合</span></button>
            </div>`;
        })()
      : '';

  // 刚结算的行动播放一次与经典模式一致的动态效果（搜区/查行列/手电/攻击/击杀等）；
  // 动效只含公开信息，不暴露行动者真实坐标。
  const fxHtml =
    ui.battleFx && !ui.battleFx.inDuel && ui.battleFx.boardSize === state.boardSize
      ? renderBattleFxLayer(ui.battleFx, state.boardSize)
      : '';
  const boardHtml = renderPublicBoard(state, null, fxHtml);

  return `
    <div class="page schro-page" style="${colorVars(seatIndex(state, currentId))}">
      <div class="schro-grid">
        <aside class="schro-side schro-side--left" aria-label="公开信息">
          <section class="panel log-card schro-log-card">
            <div class="panel-title-row">
              <h3>${icon('eye')} 公开信息</h3>
              <span class="log-count">${state.publicLog.length} 条</span>
            </div>
            <div class="log-scroll schro-log-scroll" data-log-scroll tabindex="0">
              ${logHtml ? `<ol class="log-list">${logHtml}</ol>` : '<p class="empty-note">暂无公开记录。</p>'}
            </div>
          </section>
        </aside>

        <section class="schro-main">
          <div class="turn-heading schro-heading">
            <div>
              <div class="eyebrow">
                <span class="turn-chip">薛定谔模式 · 第 ${state.turnNumber} 回合</span>
                <span>行动顺序 ${state.currentPlayerIndex + 1}/${state.players.length}</span>
                ${state.debugMode ? '<span class="debug-chip">DEBUG</span>' : ''}
              </div>
              <h1><span class="name-accent">${escapeHtml(actor.name)}</span> 的回合</h1>
            </div>
            <span class="privacy-pill">${icon('eye')} 单屏 · 所有信息相同</span>
          </div>
          ${pendingEndBar}
          <div class="panel board-panel schro-board-panel">
            ${boardHtml}
            <div class="schro-board-legend">
              <span><i class="lg-attack">×</i> 被攻击格</span>
              <span><i class="lg-curse"></i> 被诅咒格</span>
              <span><i class="lg-death">✕</i> 阵亡公开标记</span>
              <span><i class="lg-preview"></i> 即将缩掉</span>
              <span><i class="lg-removed">✕</i> 已缩掉</span>
            </div>
            <div class="board-caption">
              ${icon('info')}
              <span>棋盘只显示公开信息（被攻击格、被诅咒格、缩圈区域与阵亡公开标记，均只显示一回合）；可能位置集合不直接显示，由玩家自行计算。</span>
            </div>
          </div>
          ${renderShrinkBanner(state)}
          ${
            prompt
              ? renderReportBox(state, prompt, ui)
              : `<section class="schro-report-box schro-report-box--idle" aria-label="报告信息框">
                  <div class="schro-report-head">
                    <span class="schro-report-badge">${icon('eye')} 报告信息</span>
                    <span class="schro-report-hint">${escapeHtml(REPORT_HINT)}</span>
                  </div>
                  <p class="schro-report-question">${
                    state.pendingTurnEnd
                      ? '本回合报告已全部完成。请点击上方「确认结束回合」按钮交给下一位玩家。'
                      : actor.isAi
                        ? 'AI 正在依据公开可能位置集合选择行动与报告…'
                        : '等待当前玩家选择行动；选择后这里会依次显示需要每位玩家回答的报告问题。'
                  }</p>
                </section>`
          }
        </section>

        <div class="schro-side schro-side--right">
          ${renderActionPanel(state, ui)}
          <section class="panel schro-players-card" aria-label="场上玩家与技能">
            <div class="panel-title-row">
              <h3>${icon('users')} 场上玩家与技能</h3>
              <span class="muted">信息完全公开</span>
            </div>
            <ol class="schro-player-list">${playersHtml}</ol>
          </section>
        </div>
      </div>
    </div>`;
}

export function renderSchrodingerRevealView(state: SchrodingerState): string {
  const winner = state.result === 'winner' ? getSchrodingerPlayer(state, state.winnerIds[0] ?? '') : null;
  const seat = winner ? seatIndex(state, winner.id) : 0;
  const isDraw = state.result === 'draw' || !winner;
  const winByPoints = !isDraw && state.winReason === 'victoryPoints';
  const playerList = getSchrodingerOrderedPlayers(state)
    .map((player) => {
      const pSeat = seatIndex(state, player.id);
      return `
        <li class="${cx('reveal-player', !player.alive && 'is-dead', player.id === winner?.id && 'is-winner')}">
          ${tokenMarkup(player.name, pSeat, { size: 'sm', title: player.name, extraClass: player.alive ? '' : 'token--fallen' })}
          <span class="reveal-player-main">
            <b>${escapeHtml(player.name)}</b>
            <small>${escapedSkills(player)} · ${player.alive ? '存活' : '已淘汰'} · 胜利点数 ${player.victoryPoints}/${schrodingerRequiredVictoryPoints(player)}</small>
            <small class="schro-possible-line">可能位置集合：${escapeHtml(possibleText(player))}</small>
          </span>
        </li>`;
    })
    .join('');

  return `
    <div class="page reveal-page schro-reveal-page" style="${colorVars(seat)}">
      <section class="panel reveal-hero">
        <span class="eyebrow">${icon('eye')} 对局结束 · 薛定谔模式</span>
        ${
          isDraw
            ? `<h1 class="result-title result-title--draw"><span class="result-icon">${icon('users')}</span><span>平局</span></h1>`
            : `<h1 class="result-title" style="${colorVars(seat)}">
                <span class="result-icon result-icon--winner">${icon(winByPoints ? 'shout' : 'crown')}</span>
                <span class="result-winner">${tokenMarkup(winner!.name, seat, { size: 'xl' })}<span>${escapeHtml(winner!.name)}</span></span>
                <span class="result-win-word">获胜</span>
              </h1>`
        }
        <p class="result-sub">${
          isDraw
            ? '场上已无存活者，本局平局。'
            : winByPoints
              ? `${escapeHtml(winner!.name)} 通过连续「呐喊」获得 ${schrodingerRequiredVictoryPoints(winner!)} 个胜利点数，直接获胜！`
              : '所有对手均已淘汰，最后的存活者已经诞生。'
        } 以下是最终公开信息，确认后进入结算页。</p>
        <div class="result-meta">
          <span class="meta-chip">${icon('grid')} ${state.boardSize}×${state.boardSize} 棋盘</span>
          <span class="meta-chip">${icon('users')} ${state.players.length} 人局 · 薛定谔模式</span>
          <span class="meta-chip">${icon('domain')} 已缩圈 ${state.shrinkBatchesApplied}/${state.shrinkBatches.length} 批</span>
        </div>
      </section>
      <div class="reveal-layout">
        <section class="panel reveal-board-panel">
          <div class="panel-title-row"><h3>${icon('grid')} 公开棋盘信息 · ${state.boardSize}×${state.boardSize}</h3><span class="log-count">只显示公开信息</span></div>
          ${renderPublicBoard(state, null)}
        </section>
        <aside class="panel reveal-side">
          <div class="panel-title-row"><h3>${icon('users')} 最终名单与可能位置集合</h3><span class="log-count">按行动顺序</span></div>
          <ol class="reveal-player-list">${playerList}</ol>
          <div class="reveal-confirm">
            <button type="button" class="btn btn-primary btn-lg btn-block" data-action="confirm-result" data-focus-key="confirm-result">${icon('check')}<span>确认并进入结算</span></button>
          </div>
        </aside>
      </div>
    </div>`;
}

export function renderSchrodingerResultView(state: SchrodingerState): string {
  const winner = state.result === 'winner' ? getSchrodingerPlayer(state, state.winnerIds[0] ?? '') : null;
  const seat = winner ? seatIndex(state, winner.id) : 0;
  const isDraw = state.result === 'draw' || !winner;
  const winByPoints = !isDraw && state.winReason === 'victoryPoints';
  const logHtml = state.publicLog
    .map(
      (entry, index, arr) =>
        `<li class="log-item log-item--${entry.kind}${index === arr.length - 1 ? ' is-latest' : ''}"><span class="log-turn">T${entry.turn}</span><p>${escapeHtml(entry.text)}</p></li>`,
    )
    .join('');
  return `
    <div class="page result-page schro-result-page" style="${colorVars(seat)}">
      <section class="panel result-hero">
        <span class="eyebrow">对局结束 · 薛定谔模式</span>
        ${
          isDraw
            ? `<h1 class="result-title result-title--draw"><span class="result-icon">${icon('users')}</span><span>平局</span></h1>`
            : `<h1 class="result-title" style="${colorVars(seat)}">
                <span class="result-icon result-icon--winner">${icon(winByPoints ? 'shout' : 'crown')}</span>
                <span class="result-winner">${tokenMarkup(winner!.name, seat, { size: 'xl' })}<span>${escapeHtml(winner!.name)}</span></span>
                <span class="result-win-word">获胜</span>
              </h1>`
        }
        <p class="result-sub">${
          isDraw
            ? '场上已无存活者，本局平局。'
            : winByPoints
              ? `${escapeHtml(winner!.name)} 通过连续「呐喊」获得 ${schrodingerRequiredVictoryPoints(winner!)} 个胜利点数，直接获胜！`
              : '所有对手均已淘汰，最后的存活者已经诞生。'
        }</p>
        <div class="result-meta">
          <span class="meta-chip">${icon('grid')} ${state.boardSize}×${state.boardSize} 棋盘</span>
          <span class="meta-chip">${icon('users')} ${state.players.length} 人局</span>
          <span class="meta-chip">${icon('history')} 共 ${state.replay.length} 步回放</span>
          <span class="meta-chip">${icon('domain')} 缩圈 ${state.shrinkBatchesApplied}/${state.shrinkBatches.length}</span>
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
          <div class="log-scroll schro-result-log" data-log-scroll tabindex="0"><ol class="log-list">${logHtml}</ol></div>
        </div>
      </section>
    </div>`;
}

export function renderSchrodingerRefereeModal(state: SchrodingerState, ui: UiState): string {
  if (!ui.refereeOpen) return '';
  const debugPublic = state.phase !== 'gameOver';
  const nextRound = nextShrinkRoundNumber(state);
  const nextCells = nextShrinkCells(state);
  const rows = getSchrodingerOrderedPlayers(state)
    .map((player) => {
      const seat = seatIndex(state, player.id);
      const skills = player.skills
        .map((entry) => `${skillNameOf(entry.skillId)}(${entry.usesLeft === null ? '∞' : entry.usesLeft})`)
        .join(' / ');
      const skillsHtml = player.skills
        .map((entry) => `<span class="schro-possible-set">${escapeHtml(skillNameOf(entry.skillId))}</span>`)
        .join(' ');
      return `
        <tr class="${cx(!player.alive && 'is-dead')}">
          <td><span class="ref-player">${tokenMarkup(player.name, seat, { size: 'sm' })}<span><b>${escapeHtml(player.name)}</b><small>${player.id}${player.isAi ? ' · AI' : ''}</small></span></span></td>
          <td>${player.alive ? '存活' : '淘汰'}</td>
          <td>${player.hp}</td>
          <td>${player.victoryPoints}/${schrodingerRequiredVictoryPoints(player)}</td>
          <td><small>${escapeHtml(skills)}</small></td>
          <td><span class="schro-possible-text">${player.alive ? escapeHtml(possibleText(player)) : '—'}</span></td>
          <td>${skillsHtml}</td>
        </tr>`;
    })
    .join('');
  const logHtml = state.publicLog
    .map(
      (entry) =>
        `<li class="ref-log-item"><span class="log-turn">T${entry.turn}</span><p>${escapeHtml(entry.text)}</p></li>`,
    )
    .join('');
  return `
    <div class="modal-backdrop${debugPublic ? ' referee-backdrop--debug' : ''}" data-action="referee-backdrop">
      <div class="modal referee-modal${debugPublic ? ' referee-modal--debug' : ''} schro-referee-modal" role="dialog" aria-modal="true" aria-labelledby="schro-referee-title">
        <header class="modal-head">
          <div>
            <span class="eyebrow">${icon('referee')} ${debugPublic ? '调试模式 · 对局中公开' : '对局结束 · 可公开查看'} · 薛定谔模式</span>
            <h2 id="schro-referee-title">机器裁判面板 · 可能位置与报告历史</h2>
          </div>
          <button type="button" class="icon-btn" data-action="close-referee" data-focus-key="referee-close" aria-label="关闭裁判面板">${icon('close')}</button>
        </header>
        <div class="modal-body">
          <div class="referee-warning ${debugPublic ? 'referee-warning--debug' : 'referee-warning--public'}">
            ${icon('eye')}
            <span>薛定谔模式没有真实坐标：下表“可能位置集合”是每位玩家在当前全部公开报告约束下仍可能所在的位置（裁判与 AI/玩家使用同一套公开信息）。</span>
          </div>
          <div class="referee-meta">
            ${state.debugMode ? '<span class="meta-chip meta-chip--debug">调试模式：开启</span>' : ''}
            <span class="meta-chip">回合：${state.turnNumber}（已完成 ${state.completedTurns}）</span>
            <span class="meta-chip">缩圈：${state.shrinkBatchesApplied}/${state.shrinkBatches.length}${
              nextRound !== null ? ` · 下一次第 ${nextRound} 轮开始前（${escapeHtml(coordText(nextCells))}）` : ''
            }</span>
            <span class="meta-chip">安全区格数：${playableCells(state).length}</span>
          </div>
          <div class="referee-logs" style="margin-top:14px">
            <div class="section-label"><span>玩家完整状态与可能位置集合</span><small>仅裁判/调试面板显示</small></div>
            <div class="table-scroll">
              <table class="ref-table">
                <thead><tr><th>玩家</th><th>状态</th><th>血量</th><th>胜点</th><th>技能（次数）</th><th>当前可能位置集合</th><th>技能列表</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>
          <section class="referee-logs" aria-label="公开报告历史">
            <div class="section-label"><span>公开报告与行动历史</span><small>与主界面公开记录相同</small></div>
            <div class="ref-log-scroll" data-log-scroll tabindex="0">${logHtml ? `<ol class="ref-log-list">${logHtml}</ol>` : '<p class="empty-note">暂无记录。</p>'}</div>
          </section>
        </div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// 回放弹窗（薛定谔模式）
// ---------------------------------------------------------------------------

export type SchrodingerReplayView = {
  boardSize: number;
  replay: SchrodingerReplayStep[];
  result: 'winner' | 'draw';
  winnerIds: string[];
  players: Array<{ id: string; name: string; isAi?: boolean; aiDifficulty?: 'easy' | 'normal' | 'hard' }>;
  initialPlayerCount: number;
  createdAt?: string;
};

function possibleText(player: { alive: boolean; possible: Coord[] }): string {
  if (!player.alive) return '已淘汰';
  if (player.possible.length === 0) return '∅';
  if (player.possible.length >= 36) return `全盘（${player.possible.length} 格）`;
  return player.possible.map(formatCoord).join('、');
}

function escapedSkills(player: { skills: Array<{ skillId: SkillId; usesLeft: number | null }> }): string {
  return player.skills
    .map((entry) => `${skillNameOf(entry.skillId)}${entry.usesLeft === null ? '∞' : `×${entry.usesLeft}`}`)
    .join(' / ');
}

export function renderSchrodingerReplayModal(data: SchrodingerReplayView, ui: UiState): string {
  if (!ui.replayOpen) return '';
  const steps = data.replay;
  if (steps.length === 0) return '';
  const total = steps.length;
  const index = Math.min(Math.max(0, ui.replayStep), total - 1);
  const step = steps[index];
  const snapshot = step.snapshot;
  const winner = data.result === 'winner' ? data.players.find((p) => p.id === data.winnerIds[0]) : null;
  const resultText = data.result === 'winner' && winner ? `${winner.name} 获胜` : '平局';
  const atStart = index <= 0;
  const atEnd = index >= total - 1;
  const boardSize = data.boardSize;

  const playersTableHtml = renderSchroReplayPlayersTable(snapshot, data.players);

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
                <b>${escapeHtml(item.actorName ?? '缩圈')}</b>
                <em class="replay-kind replay-kind--${item.kind === 'shrink' ? 'duelAction' : 'action'}">${item.kind === 'shrink' ? '缩圈' : '回合行动'}</em>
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
  const detailActorIsAi = detailSnapshotPlayer?.isAi ?? detailFallbackPlayer?.isAi;
  const detailHtml =
    detailStep && detailStepIndex !== null
      ? renderReplayDetailModal({
          stepIndex: detailStepIndex,
          total,
          kindLabel: detailStep.kind === 'shrink' ? '缩圈' : '回合行动',
          kindClass: detailStep.kind === 'shrink' ? 'duelAction' : 'action',
          actorName: detailStep.actorName ?? '系统',
          actorType: replayPlayerTypeLabel(detailActorIsAi, detailActorIsAi ? 'hard' : undefined),
          label: detailStep.label,
          detail: detailStep.detail,
          snapshotHtml: renderSchroReplayPlayersTable(detailStep.snapshot, data.players),
        })
      : '';

  const prevSnapshot = index > 0 ? steps[index - 1].snapshot : null;
  const replayFx = buildSchroReplayBattleFx(step, prevSnapshot);
  const fxHtml = renderBattleFxLayer(replayFx, boardSize);
  const boardHtml = renderReplayPublicBoard(snapshot, boardSize, fxHtml);

  return `
    <div class="modal-backdrop replay-backdrop" data-action="replay-backdrop">
      <div class="modal replay-modal schro-replay-modal" role="dialog" aria-modal="true" aria-labelledby="replay-title">
        <header class="replay-head">
          <div class="replay-head-main">
            <span class="eyebrow">${icon('history')} 薛定谔模式 · 对局回放${ui.sharedReplay ? '（分享链接）' : ''}</span>
            <h2 id="replay-title">《雾里棋》对局回放</h2>
            <p class="replay-lead">${escapeHtml(resultText)} · 共 ${total} 步。棋盘只显示公开信息，并在每一步还原查行列、搜区、手电等公开信息的动态效果；右侧直接列出所有玩家的可能位置集合（可行集合）。</p>
          </div>
          <button type="button" class="icon-btn replay-close" data-action="close-replay" data-focus-key="replay-close" aria-label="关闭对局回放" title="关闭（Esc）">${icon('close')}</button>
        </header>

        <div class="replay-body">
          <div class="replay-main">
            <div class="panel replay-board-panel">
              <div class="replay-board-head">
                <div class="replay-board-chips">
                  <span class="turn-chip">主棋盘 ${boardSize}×${boardSize}</span>
                  <span class="meta-chip">${statePhaseLabel(snapshot)}</span>
                  <span class="meta-chip">第 ${index + 1} / ${total} 步</span>
                </div>
              </div>
              ${boardHtml}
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

            <div class="panel replay-step-card replay-step-card--${step.kind === 'shrink' ? 'duelAction' : 'action'}">
              <div class="replay-step-card-head">
                <em class="replay-kind replay-kind--${step.kind === 'shrink' ? 'duelAction' : 'action'}">${step.kind === 'shrink' ? '缩圈' : '回合行动'}</em>
                <b>${escapeHtml(step.actorName ?? '系统')}</b>
                <span class="replay-step-card-label">${escapeHtml(step.label)}</span>
              </div>
              <p>${escapeHtml(step.detail)}</p>
            </div>
          </div>

          <aside class="replay-side">
            <div class="panel replay-players">
              <div class="panel-title-row">
                <h3>${icon('users')} 当前步骤状态与可行集合（可能位置集合）</h3>
                <span class="muted">${statePhaseLabel(snapshot)}</span>
              </div>
              <div class="table-scroll replay-table-scroll">
                ${playersTableHtml}
              </div>
            </div>

            <div class="panel replay-timeline-card">
              <div class="panel-title-row">
                <h3>${icon('history')} 操作时间线</h3>
                <span class="muted">共 ${total} 步 · 含缩圈</span>
              </div>
              <ol class="replay-timeline">${timelineHtml}</ol>
            </div>
          </aside>
        </div>

        <footer class="replay-foot">
          <span class="replay-foot-note">${icon('eye')} 薛定谔模式回放：棋盘只显示公开信息；右侧直接列出每一步所有玩家的可能位置集合</span>
          <span class="replay-foot-actions">
            <button type="button" class="btn btn-secondary" data-action="share-replay" data-focus-key="replay-share">${icon('arrowRight')}<span>分享回放链接</span></button>
            <button type="button" class="btn btn-ghost" data-action="close-replay" data-focus-key="replay-close-primary">关闭回放 ${icon('close')}</button>
          </span>
        </footer>
      </div>
    </div>
    ${detailHtml}`;
}

function statePhaseLabel(snapshot: SchrodingerReplaySnapshot): string {
  return `第 ${snapshot.turnNumber} 回合 · 已缩圈 ${snapshot.shrinkBatchesApplied} 批`;
}

function schroInfoHighlights(
  info: SchrodingerInfoHighlight | null | undefined,
): InfoBoardHighlight[] {
  if (!info) return [];
  if (info.kind === 'quadrant') {
    return [
      {
        kind: 'quadrant',
        quadrant: info.quadrant,
        label: `${info.targetName} · ${info.quadrant}`,
        tone: 'target',
      },
    ];
  }
  return [
    {
      kind: 'line',
      lineType: info.targetLineType,
      index: info.targetIndex,
      label: `${info.targetName} · ${lineLabel(info.targetLineType, info.targetIndex)}`,
      tone: 'target',
    },
    {
      kind: 'line',
      lineType: info.actorLineType,
      index: info.actorIndex,
      label: `${info.actorName} · ${lineLabel(info.actorLineType, info.actorIndex)}`,
      tone: 'actor',
    },
  ];
}

function renderReplayPublicBoard(
  snapshot: SchrodingerReplaySnapshot,
  boardSize: number,
  fxHtml = '',
): string {
  const removed = new Set(snapshot.removedCells.map(coordKey));
  const preview = new Set(snapshot.nextShrinkCells.map(coordKey));
  const attacks = new Set(
    snapshot.publicMarks.filter((m) => m.kind === 'attack').map((m) => coordKey(m.coord)),
  );
  const curses = new Set(
    snapshot.publicMarks.filter((m) => m.kind === 'curse').map((m) => coordKey(m.coord)),
  );
  // 手电光束：回放快照记录了被照射的行/列，高亮整条光束与当时被照到的玩家。
  const flashlightLine = snapshot.flashlightLine ?? null;
  const flashlightCells = new Set<string>();
  if (flashlightLine) {
    for (const coord of allCoords(boardSize)) {
      const inLine =
        flashlightLine.lineType === 'row'
          ? coord.row === flashlightLine.index + 1
          : coord.col === flashlightLine.index;
      if (inLine) flashlightCells.add(coordKey(coord));
    }
  }
  const reveals = new Map<string, Array<{ seat: number; name: string; alive: boolean }>>();
  for (const mark of snapshot.publicMarks) {
    if (mark.kind !== 'reveal') continue;
    const key = coordKey(mark.coord);
    let seat = mark.playerId
      ? snapshot.players.findIndex((player) => player.id === mark.playerId)
      : -1;
    if (seat < 0 && mark.label) {
      seat = snapshot.players.findIndex((player) => player.name === mark.label);
    }
    if (seat < 0) seat = 0;
    const player = snapshot.players[seat];
    const name = mark.label ?? player?.name ?? `玩家${seat + 1}`;
    reveals.set(key, [
      ...(reveals.get(key) ?? []),
      { seat, name, alive: player?.alive !== false },
    ]);
  }
  const deaths = new Map<string, string[]>();
  for (const mark of snapshot.publicMarks) {
    if (mark.kind !== 'death') continue;
    const key = coordKey(mark.coord);
    deaths.set(key, [...(deaths.get(key) ?? []), mark.label ?? '阵亡']);
  }
  const letters = COL_LETTERS.slice(0, boardSize);
  const rows = Array.from({ length: boardSize }, (_, i) => i + 1);
  const cells = allCoords(boardSize)
    .map((coord) => {
      const key = coordKey(coord);
      const revealPlayers = reveals.get(key) ?? [];
      return `<div class="${cx(
        'schro-cell',
        removed.has(key) && 'schro-cell--removed',
        preview.has(key) && !removed.has(key) && 'schro-cell--preview',
        attacks.has(key) && 'schro-cell--attacked',
        curses.has(key) && 'schro-cell--cursed',
        flashlightCells.has(key) && 'schro-cell--flashlight',
        revealPlayers.length > 0 && 'schro-cell--revealed',
        (deaths.get(key) ?? []).length > 0 && 'schro-cell--death',
      )}" data-coord="${key}">
        <span class="schro-cell-coord">${key}</span>
        ${!curses.has(key) && attacks.has(key) ? '<span class="schro-cell-attack">×</span>' : ''}
        ${removed.has(key) ? '<span class="schro-cell-removed-mark">✕</span>' : ''}
        ${flashlightCells.has(key) ? `<span class="schro-cell-flashlight" title="手电照射">${icon('flashlight')}</span>` : ''}
        ${revealPlayers.length ? `<span class="schro-cell-reveals" style="${stackGridStyle(revealPlayers.length)}">${revealPlayers.map((item) => `<span class="${cx('schro-reveal-tag', !item.alive && 'schro-reveal-tag--dead')}" style="${colorVars(item.seat)}" title="${escapeHtml(item.name)} 公开位于 ${key}${item.alive ? '' : '（已淘汰）'}">${item.seat + 1}</span>`).join('')}</span>` : ''}
        ${(deaths.get(key) ?? []).length > 0 ? `<span class="schro-cell-death" title="阵亡公开位置：${escapeHtml((deaths.get(key) ?? []).join('、'))}">${icon('close')}</span>` : ''}
      </div>`;
    })
    .join('');
  const beamHtml = flashlightLine
    ? (() => {
        const start = (flashlightLine.index / boardSize) * 100;
        const span = 100 / boardSize;
        const style =
          flashlightLine.lineType === 'row'
            ? `top:calc(${start}% + 2px);height:calc(${span}% - 4px);`
            : `left:calc(${start}% + 2px);width:calc(${span}% - 4px);`;
        return `<span class="schro-beam schro-beam--${flashlightLine.lineType}" style="${style}" aria-hidden="true"><b>${icon('flashlight')} 手电</b></span>`;
      })()
    : '';
  const infoHtml = renderInfoHighlightLayer(schroInfoHighlights(snapshot.infoHighlight), boardSize);
  return `<div class="schro-board-wrap${flashlightLine ? ' schro-board-wrap--flashlight' : ''}"><div class="schro-board-top"><span></span><div class="schro-col-labels" style="grid-template-columns:repeat(${boardSize},minmax(0,1fr))">${letters.map((l) => `<span>${l}</span>`).join('')}</div></div><div class="schro-board-main"><div class="schro-row-labels">${rows.map((r) => `<span>${r}</span>`).join('')}</div><div class="schro-board" style="--schro-size:${boardSize};grid-template-columns:repeat(${boardSize},minmax(0,1fr));grid-template-rows:repeat(${boardSize},minmax(0,1fr));">${cells}${beamHtml}${fxHtml}${infoHtml}</div></div></div>`;
}

export function buildSchrodingerReplayViewFromState(state: SchrodingerState): SchrodingerReplayView {
  return {
    boardSize: state.boardSize,
    replay: state.replay,
    result: state.result === 'winner' ? 'winner' : 'draw',
    winnerIds: [...state.winnerIds],
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isAi: p.isAi,
      ...(p.isAi ? { aiDifficulty: 'hard' as const } : {}),
    })),
    initialPlayerCount: state.initialPlayerCount,
  };
}

export function buildSchrodingerReplayViewFromShared(shared: SharedReplay): SchrodingerReplayView | null {
  if (shared.mode !== 'schrodinger' || !shared.schrodinger) return null;
  return {
    boardSize: shared.boardSize,
    replay: shared.schrodinger.replay,
    result: shared.result,
    winnerIds: shared.winnerIds,
    players: shared.players,
    initialPlayerCount: shared.schrodinger.initialPlayerCount,
    createdAt: shared.createdAt,
  };
}

/** 薛定谔模式专属规则手札（主界面 ? 按钮）。 */
export function renderSchrodingerRulesModal(): string {
  const skillCards = SCHRODINGER_SKILL_POOL.map((skillId) => {
    const skill = SKILLS[skillId];
    const uses =
      skill.uses === null
        ? skill.kind === 'active'
          ? '无限制'
          : '常驻'
        : `${skill.uses} 次`;
    const description =
      skillId === 'returnSpear'
        ? '进行普通操作 2「走 2 步」时，同时攻击出发点格内的其他玩家；死斗中无效。触发只记入裁判侧。'
        : skill.description;
    return `
      <li class="rules-skill-item">
        <div class="rules-skill rules-skill--static">
          <span class="rules-skill-glyph" aria-hidden="true">${icon(SKILL_ICONS[skillId])}</span>
          <span class="rules-skill-text">
            <b>${escapeHtml(skill.name)}<em>${escapeHtml(uses)}</em></b>
            <span class="rules-skill-desc">${escapeHtml(description)}</span>
          </span>
        </div>
      </li>`;
  }).join('');

  return `
    <div class="modal-backdrop rules-backdrop" data-action="rules-backdrop">
      <div class="modal rules-modal rules-modal--schro" role="dialog" aria-modal="true" aria-labelledby="rules-title">
        <header class="rules-head">
          <div class="rules-head-main">
            <span class="eyebrow">${icon('eye')} 雾中手札 · 薛定谔模式规则</span>
            <h2 id="rules-title">《雾里棋》薛定谔模式怎么玩</h2>
            <p class="rules-lead">没有初始坐标，只有可能位置集合；每次涉及信息的行动都由信息所有者本人手动报告，所有报告必须自洽；第 9 轮开始前开始缩圈，最终安全区为中央 2×2。</p>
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
          <div class="callout callout-info schro-rules-advice" role="note">
            ${icon('sparkles')}
            <span><b>建议先游玩普通模式后游玩该模式。</b> 薛定谔模式需要玩家自己维护和计算每名玩家的可能位置集合，并手动报告信息、检验自洽，规则与普通模式有较大差异。</span>
          </div>

          <div class="rules-flow" aria-label="薛定谔模式流程速览">
            <div class="rules-flow-step">
              <span aria-hidden="true">壹</span>
              <b>没有初始坐标</b>
              <p>开局不选点；每名玩家的位置是一个可能位置集合。</p>
            </div>
            <div class="rules-flow-arrow" aria-hidden="true">${icon('chevronRight')}</div>
            <div class="rules-flow-step">
              <span aria-hidden="true">贰</span>
              <b>信息所有者手动报告</b>
              <p>在棋盘下方报告信息框依次回答；所有玩家报完后统一检验自洽。</p>
            </div>
            <div class="rules-flow-arrow" aria-hidden="true">${icon('chevronRight')}</div>
            <div class="rules-flow-step">
              <span aria-hidden="true">叁</span>
              <b>缩圈与胜负</b>
              <p>第 9 轮开始前首次缩圈；活到最后或连续呐喊攒满胜利点数获胜。</p>
            </div>
          </div>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">01</span>
              <h3>核心概念：只有可能位置集合</h3>
            </div>
            <ul class="rules-list">
              <li><b>没有真实初始坐标</b>：开局不选点，也不存在隐藏的真实坐标；每名玩家初始可能位于棋盘任意一格。</li>
              <li><b>可能位置集合</b>：你的每一次报告都会约束自己的可能位置集合；只要还存在至少一个初始位置（或当前时点位置）满足你报过的全部信息，该报告就自洽。</li>
              <li><b>单屏共享</b>：该模式不需要热座交接，也不需要 AI 遮罩；所有玩家盯着同一个屏幕，掌握的信息完全相同。</li>
              <li><b>自己计算</b>：棋盘只显示公开信息（被攻击格、被诅咒格、缩圈区域、阵亡公开标记）；可能位置集合需要玩家自行计算。回放文字会显示每一步后所有玩家的可能位置集合。</li>
              <li><b>移除内容</b>：该模式没有「领域」与 2×2 死斗，没有击杀奖励；击杀只淘汰对手，不会学习新技能或获得额外行动。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">02</span>
              <h3>设置、人数与技能</h3>
            </div>
            <ul class="rules-list">
              <li><b>人数</b>：支持 2~8 人。</li>
              <li><b>棋盘</b>：4~10 的偶数（4/6/8/10，默认 6×6）；所有尺寸逐层缩圈到中央 2×2（4×4 也会先缩 4 个角，再缩剩下 8 格）。</li>
              <li><b>三个技能</b>：每名玩家开局选择 <b>3 个不同技能</b>；技能次数各自独立；允许多个被动技能同时存在；「眩晕」仅双人模式可选。</li>
              <li><b>技能池</b>：不包含「领域」；补刀、回马枪、隐秘、眩晕刷新机制等与普通模式规则一致。</li>
              <li><b>机器对手</b>：固定为困难难度，初始 3 个技能仍由人类在设置页为 AI 选择；AI 与所有玩家信息相同，只依据公开报告推导出的可能位置集合行动与报告。</li>
              <li><b>调试与回放</b>：支持调试模式（公开裁判面板 + 连续行动 + 确认结束回合）；回放以与经典模式一致的动态效果（查行列光束、搜区扫描、手电光束、攻击/诅咒/击杀等）还原公开信息，棋盘只显示公开信息，公开坐标以玩家编号与对应颜色标记，右侧直接列出每一步的可能位置集合。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">03</span>
              <h3>手动报告与自洽检验</h3>
            </div>
            <ul class="rules-list">
              <li><b>报告信息框</b>：每次行动后，棋盘下方会出现报告信息框（缩圈预警位于棋盘与报告框之间），按顺序向需要报告信息的玩家提问；<b>每个玩家分别报信息，其他玩家最好不要看（非强制遮挡）</b>，因为一个玩家报的信息可能影响后续玩家报信息的决策。</li>
              <li><b>所有者本人报告</b>：任何涉及信息的报告必须由信息所有者自己完成（例如走 2 步由走的人报出发点；手电由每位玩家报自己是否在这一行/列，若在则报坐标；攻击由所有玩家逐一报自己是否在被攻击格）。</li>
              <li><b>统一检验</b>：一个行动内全部玩家报完后系统统一检验；不自洽的玩家扣 0.5 血并公开错误，只重新报告自己的问题；其余玩家的有效回答保留。</li>
              <li><b>扣血可致死</b>：反复报错会反复扣 0.5 血直到淘汰；若行动者因报错扣血死亡，则本次行动取消（不产生效果、不扣技能次数），直接进入下一位玩家。重报本身不消耗额外回合。</li>
              <li><b>自洽示例</b>：若你在开局使用「大压」报告攻击 2a、3a、4a，则能正好打出这些格子的起点只有 1a 与 5a，你的可能位置集合缩小为 {1a, 5a}；之后若你在被查行列时报告自己位于第 6 行，就与 {1a, 5a} 矛盾，扣 0.5 血并重新报告。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">04</span>
              <h3>各类行动需要报告的内容</h3>
            </div>
            <ul class="rules-list">
              <li><b>了 / 疾跑</b>：无需报告坐标；按当前可能位置集合用原移动规则扩展。缩到 2×2 后不能连续两次使用「了」（连续「了」上限变为 1 次）。</li>
              <li><b>走 2 步</b>：行动者报告出发位置；新可能集合为从该格出发走 2 步可达且不含出发格的格子；有「回马枪」时还会询问所有玩家是否在出发点格。</li>
              <li><b>查行列</b>：目标玩家报告所在行或列；询问者同时报告自己对应的列或行；各自可能集合与所报行/列取交集。</li>
              <li><b>搜区</b>：目标玩家报告自己所在的四分区（左上/右上/左下/右下）；其可能集合与分区取交集；每局最多 5 次。</li>
              <li><b>手电</b>：施放者选择一行或一列；所有玩家逐一报告“不在该行/列”或“在，并报告坐标”；在则可能集合缩为该坐标，不在则从集合中移除该行/列。</li>
              <li><b>普通攻击 / 补刀 / 金刀 / 弓箭 / 诅咒</b>：行动者选择目标格并受攻击几何约束（普通攻击/补刀=目标格及正交相邻；金刀=斜对角；弓箭/诅咒=任意格）；所有玩家逐一报告是否在目标格；按原规则结算命中、无敌、击杀、补刀与诅咒扣血。</li>
              <li><b>重击 / 尖刺</b>：行动者报告自己公开的坐标；系统生成攻击范围；所有玩家报告是否在范围内，在则报告具体坐标，不在则移除全部被攻击格。</li>
              <li><b>大压</b>：行动者报告被攻击的格子（1~3 个同方向连续格）；行动者可能集合缩小为能正好打出这些格子的起点集合；所有玩家报告是否在任一被攻击格。</li>
              <li><b>呐喊</b>：进行过 1 次普通攻击即可（v3.2 起门槛与经典模式一致）；行动者报告一个公开坐标，可能集合缩为该坐标；连续使用从第 2 次起每次获得 1 个胜利点数。</li>
              <li><b>无敌 / 眩晕</b>：无需报告坐标；眩晕仍仅双人，刷新双方 2 回合额度而非叠加。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">05</span>
              <h3>缩圈规则</h3>
            </div>
            <ul class="rules-list">
              <li><b>时机</b>：第 9 轮开始前首次缩圈——以按初始顺序第一位仍存活的玩家的回合数为准，在其第 9 个自己的回合开始前缩圈；之后每 2 轮一批（即该玩家第 11、13… 个自己的回合开始前）。被跳过的回合与眩晕额外回合都计入该玩家的回合数；即使其他玩家被淘汰，也不会延后缩圈。</li>
              <li><b>提前两轮预警</b>：缩圈前两轮显示预警，标出下一次缩圈的回合（例如“玩家 X 的第 N 回合开始前”）以及即将缩掉的格子，并在棋盘上高亮预览。</li>
              <li><b>缩圈顺序</b>：逐层从外向内：先缩 4 个角 → 再缩与角正交相邻的 8 格 → 再每次缩当前外圈剩余的 8 格（中心对称），直到该层缩完，再进入下一层；最终保留中央 2×2。6×6 为 4+8+8+4+8 五批；4×4 也会先缩 4 个角，再缩剩下 8 格，留下中央 2×2。</li>
              <li><b>安全区自报</b>：缩圈时所有存活玩家依次在报告信息框中确认自己是否在缩圈后的安全区内；回答“不在安全区”直接淘汰；回答“在安全区”但可能位置集合与安全区无交集也直接淘汰；否则存活并把可能位置集合与安全区取交集。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">06</span>
              <h3>胜负与其它规则</h3>
            </div>
            <ul class="rules-list">
              <li><b>胜负</b>：只剩 1 名存活者立即获胜；或连续「呐喊」使胜利点数达到所需值（普通玩家 3 点，拥有/选择「眩晕」的玩家 4 点）立即直接获胜；无存活者则平局。</li>
              <li><b>无击杀奖励</b>：击杀玩家只淘汰对方，不学习新技能、不叠加技能次数、不获得额外行动。</li>
              <li><b>保留的规则</b>：初始血量 1、扣半 0.5、无敌 5 回合、补刀、连续「了」最多 2 次（缩到 2×2 后与死斗相同：不能连续两次「了」，上限 1 次）、回马枪、隐秘不可被搜区/查行列指定但不免疫手电。</li>
              <li><b>操作</b>：人类玩家每次行动与报告结算后需点击「确认结束回合」；调试模式下可连续行动并手动结束回合。游戏内棋盘不显示“已公开坐标”标记，也不显示可能位置集合。</li>
            </ul>
          </section>

          <section class="rules-section">
            <div class="rules-section-head">
              <span class="rules-num">07</span>
              <h3>${icon('sparkles')} 可用技能一览（不含领域）</h3>
            </div>
            <p class="rules-p">每名玩家从中选择 3 个不同技能；「眩晕」仅双人模式可选。</p>
            <ul class="rules-skills schro-rules-skills">${skillCards}</ul>
          </section>
        </div>

        <footer class="rules-foot">
          <span class="rules-foot-note">${icon('eye')} 单屏同乐 · 手动报告 · 自洽检验 · 缩圈</span>
          <button
            type="button"
            class="btn btn-primary"
            data-action="close-rules"
            data-focus-key="rules-close-primary"
          >知道了，开始薛定谔模式 ${icon('arrowRight')}</button>
        </footer>
      </div>
    </div>`;
}

export function renderShareModal(link: string, copied: boolean): string {
  return `
    <div class="modal-backdrop share-backdrop" data-action="share-backdrop">
      <div class="modal share-modal" role="dialog" aria-modal="true" aria-labelledby="share-title">
        <header class="modal-head">
          <div>
            <span class="eyebrow">${icon('arrowRight')} 回放分享 · 紧凑链接</span>
            <h2 id="share-title">分享回放链接</h2>
          </div>
          <button type="button" class="icon-btn" data-action="close-share" data-focus-key="share-close" aria-label="关闭分享弹窗">${icon('close')}</button>
        </header>
        <div class="modal-body">
          <div class="referee-warning referee-warning--public">
            ${icon('lock')}
            <span>回放数据已用紧凑二进制编码（快照只记录与上一步的差异）并压缩后放入链接的 <code>#replay=</code> 片段；无需服务器，拿到链接即可离线观看；带校验和，不能随意篡改；旧版链接仍可打开。</span>
          </div>
          <label class="field-label" for="share-link-input">分享链接</label>
          <input id="share-link-input" class="input share-link-input" type="text" readonly value="${escapeHtml(link)}" data-share-link />
          <div class="share-actions">
            <button type="button" class="btn btn-primary" data-action="copy-share-link" data-focus-key="copy-share-link">${icon('check')}<span>${copied ? '已复制到剪贴板' : '复制链接'}</span></button>
            <button type="button" class="btn btn-secondary" data-action="close-share" data-focus-key="share-close-primary">关闭</button>
          </div>
          <p class="mini-note">${icon('info')} 链接已尽量精简；请完整复制。打开链接时会自动解码并直接进入只读回放。</p>
        </div>
      </div>
    </div>`;
}

// 供其它模块/测试使用的导出
export { REPORT_HINT, renderPublicBoard, renderShrinkBanner };
export { COL_LETTERS, SCHRODINGER_SKILL_POOL, SKILL_ORDER };
