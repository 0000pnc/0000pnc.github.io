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
  nextShrinkRoundNumber,
  playableCells,
  schrodingerRequiredVictoryPoints,
  schrodingerSkillUses,
  shouldWarnShrink,
  type SchrodingerActionType,
} from '../engine/schrodinger';
import { SKILLS, SKILL_ORDER } from '../engine/skillRules';
import type { SharedReplay } from '../share/replayLink';
import { escapeHtml, cx } from './dom';
import { icon, SKILL_ICONS, type IconName } from './icons';
import { colorVars, tokenMarkup } from './theme';
import type { UiState } from './types';

const REPORT_HINT = '每个玩家分别报信息，其他玩家最好不要看（非强制遮挡）——一个玩家报的信息可能影响后续玩家报信息的决策。';

const ACTION_META: Partial<Record<SchrodingerActionType, { name: string; glyph: IconName; desc: string }>> = {
  le: { name: '了', glyph: 'le', desc: '走 1 格（或足力健 2 格）；不公开位置，仅按可能集合拓展。' },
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
  const marks = snapshot?.publicMarks ?? state?.publicMarks ?? [];
  const attacks = new Set(marks.filter((m) => m.kind === 'attack').map((m) => coordKey(m.coord)));
  const reveals = new Map<string, string[]>();
  for (const mark of marks) {
    if (mark.kind !== 'reveal') continue;
    const key = coordKey(mark.coord);
    const list = reveals.get(key) ?? [];
    list.push(mark.label ?? '?');
    reveals.set(key, list);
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
      const revealNames = reveals.get(key) ?? [];
      const deathNames = deaths.get(key) ?? [];
      const revealHtml = revealNames
        .map(
          (name) =>
            `<span class="schro-reveal-tag" title="${escapeHtml(name)} 公开位于 ${key}">${escapeHtml(name.slice(0, 1))}</span>`,
        )
        .join('');
      return `
        <div class="${cx(
          'schro-cell',
          isRemoved && 'schro-cell--removed',
          isPreview && 'schro-cell--preview',
          attacks.has(key) && 'schro-cell--attacked',
          revealNames.length > 0 && 'schro-cell--revealed',
          deathNames.length > 0 && 'schro-cell--death',
        )}" data-coord="${key}">
          <span class="schro-cell-coord">${key}</span>
          ${attacks.has(key) ? '<span class="schro-cell-attack" title="被攻击的格子">×</span>' : ''}
          ${isRemoved ? '<span class="schro-cell-removed-mark" title="已缩掉的格子">✕</span>' : ''}
          ${revealHtml ? `<span class="schro-cell-reveals">${revealHtml}</span>` : ''}
          ${deathNames.length > 0 ? `<span class="schro-cell-death" title="阵亡公开位置：${escapeHtml(deathNames.join('、'))}">${icon('close')}</span>` : ''}
        </div>`;
    })
    .join('');

  return `
    <div class="schro-board-wrap">
      <div class="schro-board-top">
        <span></span>
        <div class="schro-col-labels" style="grid-template-columns:repeat(${boardSize},1fr)">
          ${letters.map((letter) => `<span>${letter}</span>`).join('')}
        </div>
      </div>
      <div class="schro-board-main">
        <div class="schro-row-labels">${rows.map((row) => `<span>${row}</span>`).join('')}</div>
        <div class="schro-board" style="grid-template-columns:repeat(${boardSize},1fr)">
          ${cells}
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
    return `<div class="shrink-banner shrink-banner--done"><span class="shrink-badge">${icon('domain')} 安全区</span><span>所有缩圈已完成，剩余中央 4×4 安全区。</span></div>`;
  }
  if (!shouldWarnShrink(state)) return '';
  const leader = state.turnOrder
    .map((id) => getSchrodingerPlayer(state, id))
    .find((p) => p.alive);
  return `
    <div class="shrink-banner shrink-banner--warning" role="status">
      <span class="shrink-badge">${icon('domain')} 缩圈预警</span>
      <span>下一次缩圈：<b>${leader ? escapeHtml(leader.name) : '首位存活玩家'} 的第 ${round} 回合开始前（第 ${round} 轮开始前）</b>；本批将缩掉：<b>${escapeHtml(coordText(cells))}</b>。棋盘上已标出即将缩掉的格子。</span>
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
    case 'leMode':
      controls = `
        <div class="schro-answer-row">
          <button type="button" class="btn btn-secondary" data-action="schro-answer" data-kind="leMode" data-two="0" data-focus-key="schro-ans-no">只走 1 格</button>
          <button type="button" class="btn btn-primary" data-action="schro-answer" data-kind="leMode" data-two="1" data-focus-key="schro-ans-yes">触发足力健走 2 格</button>
        </div>`;
      break;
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
          <p class="selection-desc">请所有玩家依次在棋盘上方的「报告信息」框回答。全部玩家报完后系统统一检验：不自洽的玩家扣 0.5 血并重新报告；行动者的报告导致自己死亡会取消行动并直接进入下一位玩家。</p>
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

  const boardHtml = renderPublicBoard(state, null);

  return `
    <div class="page schro-page" style="${colorVars(seatIndex(state, currentId))}">
      <div class="schro-grid">
        <aside class="schro-side">
          <section class="panel schro-players-card">
            <div class="panel-title-row">
              <h3>${icon('users')} 场上玩家与技能</h3>
              <span class="muted">信息完全公开</span>
            </div>
            <ol class="schro-player-list">${playersHtml}</ol>
          </section>
          <section class="panel log-card schro-log-card">
            <div class="panel-title-row">
              <h3>${icon('eye')} 公开记录</h3>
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
          ${renderShrinkBanner(state)}
          ${pendingEndBar}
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
          <div class="panel board-panel schro-board-panel">
            ${boardHtml}
            <div class="schro-board-legend">
              <span><i class="lg-attack">×</i> 被攻击格</span>
              <span><i class="lg-reveal"></i> 已公开坐标</span>
              <span><i class="lg-preview"></i> 即将缩掉</span>
              <span><i class="lg-removed">✕</i> 已缩掉</span>
            </div>
            <div class="board-caption">
              ${icon('info')}
              <span>棋盘只显示公开信息（被攻击格、已公开坐标、缩圈区域与阵亡公开标记）；可能位置集合不直接显示，由玩家自行计算。</span>
            </div>
          </div>
        </section>

        ${renderActionPanel(state, ui)}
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
  players: Array<{ id: string; name: string }>;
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

  const possibleRows = snapshot.players
    .map(
      (player) => `
        <tr class="${cx(!player.alive && 'is-dead')}">
          <td>${escapeHtml(player.name)}${player.isAi ? ' <small>AI</small>' : ''}</td>
          <td>${player.alive ? '存活' : '淘汰'}</td>
          <td>${player.hp}</td>
          <td>${player.victoryPoints}</td>
          <td><span class="schro-possible-text">${escapeHtml(possibleText(player))}</span></td>
        </tr>`,
    )
    .join('');

  const timelineHtml = steps
    .map(
      (item, stepIndex) => `
        <li>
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
            </span>
          </button>
        </li>`,
    )
    .join('');

  const boardHtml = renderReplayPublicBoard(snapshot, boardSize);

  return `
    <div class="modal-backdrop replay-backdrop" data-action="replay-backdrop">
      <div class="modal replay-modal schro-replay-modal" role="dialog" aria-modal="true" aria-labelledby="replay-title">
        <header class="replay-head">
          <div class="replay-head-main">
            <span class="eyebrow">${icon('history')} 薛定谔模式 · 对局回放${ui.sharedReplay ? '（分享链接）' : ''}</span>
            <h2 id="replay-title">《雾里棋》对局回放</h2>
            <p class="replay-lead">${escapeHtml(resultText)} · 共 ${total} 步。薛定谔模式回放不播放技能/攻击/移动动画；棋盘只显示公开信息，文字部分显示每一步结束后所有玩家的可能位置集合。</p>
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

            <div class="panel replay-players">
              <div class="panel-title-row">
                <h3>${icon('users')} 当前步骤状态与可能位置集合</h3>
                <span class="muted">${statePhaseLabel(snapshot)}</span>
              </div>
              <div class="table-scroll replay-table-scroll">
                <table class="ref-table replay-table schro-replay-table">
                  <thead><tr><th>玩家</th><th>状态</th><th>血量</th><th>胜点</th><th>可能位置集合</th></tr></thead>
                  <tbody>${possibleRows}</tbody>
                </table>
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
          <span class="replay-foot-note">${icon('eye')} 薛定谔模式回放：棋盘只显示公开信息，可能位置集合列在文字中</span>
          <span class="replay-foot-actions">
            <button type="button" class="btn btn-secondary" data-action="share-replay" data-focus-key="replay-share">${icon('arrowRight')}<span>分享回放链接</span></button>
            <button type="button" class="btn btn-ghost" data-action="close-replay" data-focus-key="replay-close-primary">关闭回放 ${icon('close')}</button>
          </span>
        </footer>
      </div>
    </div>`;
}

function statePhaseLabel(snapshot: SchrodingerReplaySnapshot): string {
  return `第 ${snapshot.turnNumber} 回合 · 已缩圈 ${snapshot.shrinkBatchesApplied} 批`;
}

function renderReplayPublicBoard(snapshot: SchrodingerReplaySnapshot, boardSize: number): string {
  // 复用公开棋盘渲染，构造一个临时 state 形状供 renderPublicBoard 使用
  const fakeState = null;
  const removed = new Set(snapshot.removedCells.map(coordKey));
  const preview = new Set(snapshot.nextShrinkCells.map(coordKey));
  const attacks = new Set(
    snapshot.publicMarks.filter((m) => m.kind === 'attack').map((m) => coordKey(m.coord)),
  );
  const reveals = new Map<string, string[]>();
  for (const mark of snapshot.publicMarks) {
    if (mark.kind !== 'reveal') continue;
    const key = coordKey(mark.coord);
    reveals.set(key, [...(reveals.get(key) ?? []), mark.label ?? '?']);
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
      const revealNames = reveals.get(key) ?? [];
      return `<div class="${cx('schro-cell', removed.has(key) && 'schro-cell--removed', preview.has(key) && !removed.has(key) && 'schro-cell--preview', attacks.has(key) && 'schro-cell--attacked', revealNames.length > 0 && 'schro-cell--revealed', (deaths.get(key) ?? []).length > 0 && 'schro-cell--death')}" data-coord="${key}">
        <span class="schro-cell-coord">${key}</span>
        ${attacks.has(key) ? '<span class="schro-cell-attack">×</span>' : ''}
        ${removed.has(key) ? '<span class="schro-cell-removed-mark">✕</span>' : ''}
        ${revealNames.length ? `<span class="schro-cell-reveals">${revealNames.map((n) => `<span class="schro-reveal-tag" title="${escapeHtml(n)} 公开位于 ${key}">${escapeHtml(n.slice(0, 1))}</span>`).join('')}</span>` : ''}
      </div>`;
    })
    .join('');
  void fakeState;
  return `<div class="schro-board-wrap"><div class="schro-board-top"><span></span><div class="schro-col-labels" style="grid-template-columns:repeat(${boardSize},1fr)">${letters.map((l) => `<span>${l}</span>`).join('')}</div></div><div class="schro-board-main"><div class="schro-row-labels">${rows.map((r) => `<span>${r}</span>`).join('')}</div><div class="schro-board" style="grid-template-columns:repeat(${boardSize},1fr)">${cells}</div></div></div>`;
}

export function buildSchrodingerReplayViewFromState(state: SchrodingerState): SchrodingerReplayView {
  return {
    boardSize: state.boardSize,
    replay: state.replay,
    result: state.result === 'winner' ? 'winner' : 'draw',
    winnerIds: [...state.winnerIds],
    players: state.players.map((p) => ({ id: p.id, name: p.name })),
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

export function renderShareModal(link: string, copied: boolean): string {
  return `
    <div class="modal-backdrop share-backdrop" data-action="share-backdrop">
      <div class="modal share-modal" role="dialog" aria-modal="true" aria-labelledby="share-title">
        <header class="modal-head">
          <div>
            <span class="eyebrow">${icon('arrowRight')} 回放迁移 · 加密链接</span>
            <h2 id="share-title">分享回放链接</h2>
          </div>
          <button type="button" class="icon-btn" data-action="close-share" data-focus-key="share-close" aria-label="关闭分享弹窗">${icon('close')}</button>
        </header>
        <div class="modal-body">
          <div class="referee-warning referee-warning--public">
            ${icon('lock')}
            <span>回放数据已压缩并使用 AES-GCM 加密后放入链接的 <code>#replay=</code> 片段；密钥随链接片段一起传递（无需服务器，拿到链接即可离线观看；带完整性校验，不能随意篡改）。</span>
          </div>
          <label class="field-label" for="share-link-input">分享链接</label>
          <input id="share-link-input" class="input share-link-input" type="text" readonly value="${escapeHtml(link)}" data-share-link />
          <div class="share-actions">
            <button type="button" class="btn btn-primary" data-action="copy-share-link" data-focus-key="copy-share-link">${icon('check')}<span>${copied ? '已复制到剪贴板' : '复制链接'}</span></button>
            <button type="button" class="btn btn-secondary" data-action="close-share" data-focus-key="share-close-primary">关闭</button>
          </div>
          <p class="mini-note">${icon('info')} 链接可能较长；请完整复制。打开链接时会自动解密并直接进入只读回放。</p>
        </div>
      </div>
    </div>`;
}

// 供其它模块/测试使用的导出
export { REPORT_HINT, renderPublicBoard, renderShrinkBanner };
export { COL_LETTERS, SCHRODINGER_SKILL_POOL, SKILL_ORDER };
