/**
 * skillGuide.ts — 规则手札「技能详细展示页」。
 *
 * 每个技能包含：技能说明、使用案例、要点，以及一块 6×6 缩略棋盘的动态演示。
 * 演示动画完全由 CSS 关键帧驱动（见 style.css 的 demo-* 规则），支持「重播动画」。
 */

import { COL_LETTERS, parseCoord, type Coord, type SkillId } from '../engine/state';
import { SKILL_ORDER, SKILLS, type SkillKind } from '../engine/skillRules';
import { escapeHtml } from './dom';
import { icon, SKILL_ICONS } from './icons';
import { tokenMarkup } from './theme';

const DEMO_SIZE = 6;

// ---------------------------------------------------------------------------
// 演示用小部件
// ---------------------------------------------------------------------------

function demoXY(key: string): { x: number; y: number; vx: number; vy: number } {
  const coord: Coord = parseCoord(key) ?? { row: 3, col: 2 };
  return {
    x: ((coord.col + 0.5) / DEMO_SIZE) * 100,
    y: ((coord.row - 0.5) / DEMO_SIZE) * 100,
    vx: (coord.col + 0.5) * 100,
    vy: (coord.row - 0.5) * 100,
  };
}

function actorToken(): string {
  return tokenMarkup('你', 0, { size: 'md', self: true, title: '你' });
}
function opponentToken(): string {
  return tokenMarkup('对手', 1, { size: 'md', title: '对手' });
}
function fallenToken(): string {
  return tokenMarkup('对手', 1, { size: 'md', extraClass: 'token--fallen', title: '对手（已淘汰）' });
}
function tokenLayer(html: string, extraClass = '', delay = 0): string {
  const style = extraClass ? ` style="--t:${delay}s"` : '';
  return `<span class="demo-token-layer ${extraClass}"${style}>${html}</span>`;
}
function demoActorLayer(extraClass = '', delay = 0): string {
  return tokenLayer(actorToken(), extraClass, delay);
}
function demoOpponentLayer(extraClass = '', delay = 0): string {
  return tokenLayer(opponentToken(), extraClass, delay);
}
function demoFallenLayer(delay: number): string {
  return tokenLayer(fallenToken(), 'demo-pop', delay);
}
function demoOpponentDying(delay: number): string {
  return `${tokenLayer(opponentToken(), 'demo-hide', delay)}${demoFallenLayer(delay)}`;
}
function demoHiddenOpponent(delay: number): string {
  return `<span class="demo-hidden demo-hide" style="--t:${delay}s">?</span>${tokenLayer(opponentToken(), 'demo-pop', delay)}`;
}
function demoStaticHidden(label = '?'): string {
  return `<span class="demo-hidden">${label}</span>`;
}

function demoFx(kind: string, delay: number): string {
  return `<span class="demo-fx-layer demo-fx-layer--${kind} demo-show" style="--t:${delay}s"></span>`;
}
function demoX(delay: number): string {
  return `<span class="demo-x demo-pop" style="--t:${delay}s">×</span>`;
}
function demoBadge(text: string, delay: number, variant = ''): string {
  return `<span class="demo-badge${variant ? ` demo-badge--${variant}` : ''} demo-pop" style="--t:${delay}s">${text}</span>`;
}
function demoLine(from: string, to: string, delay: number, variant = 'attack'): string {
  const a = demoXY(from);
  const b = demoXY(to);
  return `<line class="demo-line demo-line--${variant} demo-draw" x1="${a.vx}" y1="${a.vy}" x2="${b.vx}" y2="${b.vy}" pathLength="1" style="--t:${delay}s" />`;
}
function demoSvg(inner: string): string {
  return `<svg class="demo-svg" viewBox="0 0 600 600" aria-hidden="true">${inner}</svg>`;
}
function demoMover(from: string, to: string, delay: number): string {
  const a = demoXY(from);
  const b = demoXY(to);
  return `<span class="demo-mover" style="--fx:${a.x}%;--fy:${a.y}%;--tx:${b.x}%;--ty:${b.y}%;--t:${delay}s">${actorToken()}</span>`;
}
function demoBeamRow(row: number, delay: number): string {
  const y = ((row - 0.5) / DEMO_SIZE) * 100;
  return `<span class="demo-beam demo-beam--row" style="top:${y}%;--t:${delay}s"></span>`;
}
function demoAt(key: string, extra = ''): string {
  const point = demoXY(key);
  return `left:${point.x}%;top:${point.y}%;${extra}`;
}
function demoAngle(from: string, to: string): number {
  const a = parseCoord(from);
  const b = parseCoord(to);
  if (!a || !b) return 0;
  return Math.atan2(b.row - a.row, b.col - a.col);
}
/** v2.2 特化演示部件：与局内/回放使用同一套视觉语言（仅动画循环方式适配演示时间轴）。 */
function demoSpikeCluster(delay: number): string {
  return `<span class="demo-spike-cluster" style="--t:${delay}s"><i></i><i></i><i></i><i></i></span>`;
}
function demoCurseFill(delay: number): string {
  return `<span class="demo-curse-fill demo-show" style="--t:${delay}s"><i></i></span><span class="demo-curse-glyph demo-pop" style="--t:${delay}s">咒</span>`;
}
function demoArrow(from: string, to: string, delay: number): string {
  const a = demoXY(from);
  const b = demoXY(to);
  return `<span class="demo-arrow" style="--fx:${a.x}%;--fy:${a.y}%;--tx:${b.x}%;--ty:${b.y}%;--rot:${demoAngle(from, to)}rad;--t:${delay}s"><i class="demo-arrow-shaft"></i><i class="demo-arrow-head"></i><i class="demo-arrow-fletch"></i></span><span class="demo-arrow-hit" style="left:${b.x}%;top:${b.y}%;--t:${delay}s"><i></i><i></i></span>`;
}
function demoGoldArc(from: string, to: string, delay: number): string {
  const b = demoXY(to);
  return `<span class="demo-gold-arc" style="left:${b.x}%;top:${b.y}%;--rot:${demoAngle(from, to)}rad;--t:${delay}s"><i></i><i></i></span>`;
}
function demoDoubleSlash(key: string, delay: number): string {
  return `<span class="demo-double-slash" style="${demoAt(key)}--t:${delay}s"><i></i><i></i></span>`;
}
function demoHitBurst(key: string, delay: number): string {
  return `<span class="demo-hit-burst" style="${demoAt(key)}--t:${delay}s"><i></i><i></i><i></i><i></i><i></i><i></i></span>`;
}
function demoShockwave(key: string, delay: number): string {
  return `<span class="demo-shockwave" style="${demoAt(key)}--t:${delay}s"><i></i><i></i><i></i></span>`;
}
function demoCrushWave(from: string, delay: number): string {
  return `<span class="demo-crush-wave" style="${demoAt(from)}--t:${delay}s"><i></i><i></i><i></i></span>`;
}
function demoGhosts(from: string, to: string, delay: number): string {
  const a = demoXY(from);
  const b = demoXY(to);
  return [1, 2, 3, 4]
    .map((step) => {
      const t = step / 5;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      return `<span class="demo-ghost demo-pop" style="left:${x}%;top:${y}%;--t:${(delay + step * 0.04).toFixed(2)}s"></span>`;
    })
    .join('');
}
function demoFootprints(from: string, to: string, delay: number): string {
  const a = demoXY(from);
  const b = demoXY(to);
  return [0.28, 0.56, 0.84]
    .map((t, index) => {
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      return `<span class="demo-footprint demo-pop" style="left:${x}%;top:${y}%;--t:${(delay + index * 0.08).toFixed(2)}s"></span>`;
    })
    .join('');
}
function demoSpear(key: string, delay: number): string {
  return `<span class="demo-spear" style="${demoAt(key)}--t:${delay}s"><i></i></span>`;
}
function demoWisp(key: string, delay: number): string {
  return `<span class="demo-wisp" style="${demoAt(key)}--t:${delay}s"><i></i><i></i><i></i></span>`;
}
function demoHex(delay: number): string {
  return `<span class="demo-hex demo-pop" style="--t:${delay}s"></span>`;
}
function demoDomainZone(key: string, delay: number): string {
  const point = demoXY(key);
  const cell = 100 / DEMO_SIZE;
  const width = cell * 3;
  return `<span class="demo-domain-zone demo-show" style="left:${point.x - width / 2}%;top:${point.y - width / 2}%;width:${width}%;height:${width}%;--t:${delay}s"><i></i></span>`;
}
function demoStunStars(): string {
  return `<span class="demo-stun-stars"><i>✦</i><i>✦</i><i>✦</i></span>`;
}
function demoHp(value: string, showAt: number, hideAt?: number): string {
  const inner =
    hideAt !== undefined
      ? `<span class="demo-hp-value demo-hide" style="--t:${hideAt}s">${value}</span>`
      : `<span class="demo-hp-value">${value}</span>`;
  return `<span class="demo-hp demo-pop" style="--t:${showAt}s">${inner}</span>`;
}

function demoPairCell(opponentHideAt: number, actorHideAt: number): string {
  return `
    <span class="demo-pair">
      <span class="demo-pair-token demo-hide" style="--t:${opponentHideAt}s">${opponentToken()}</span>
      <span class="demo-pair-token demo-pop" style="--t:${opponentHideAt}s">${fallenToken()}</span>
      <span class="demo-pair-token demo-hide" style="--t:${actorHideAt}s">${actorToken()}</span>
    </span>
  `;
}

function demoBoard(cells: Record<string, string>, overlays = '', extraClass = ''): string {
  const list: string[] = [];
  for (let row = 1; row <= DEMO_SIZE; row += 1) {
    for (let col = 0; col < DEMO_SIZE; col += 1) {
      const key = `${row}${COL_LETTERS[col]}`;
      list.push(
        `<div class="demo-cell" data-coord="${key}">${cells[key] ?? ''}<span class="demo-coord">${key}</span></div>`,
      );
    }
  }
  return `<div class="demo-board-wrap ${extraClass}"><div class="demo-board">${list.join('')}</div>${overlays}</div>`;
}

function demoDuelBoard(): string {
  const cells = [
    { key: '1a', html: tokenLayer(actorToken(), 'demo-pop', 2.2) },
    { key: '1b', html: tokenLayer(opponentToken(), 'demo-pop', 2.35) },
    { key: '2a', html: tokenLayer(opponentToken(), 'demo-pop', 2.5) },
    { key: '2b', html: '' },
  ]
    .map(
      (cell) =>
        `<div class="demo-duel-cell" data-coord="${cell.key}"><span class="demo-duel-coord">${cell.key}</span>${cell.html}</div>`,
    )
    .join('');
  return `<div class="demo-duel-board">${cells}</div>`;
}

// ---------------------------------------------------------------------------
// 15 个技能的动态演示
// ---------------------------------------------------------------------------

type SkillDemoStep = { at: number; text: string };
type SkillDemoSpec = { title: string; duration: number; stage: string; steps: SkillDemoStep[] };

function flashlightDemo(): SkillDemoSpec {
  const rowCells = ['3a', '3b', '3c', '3d', '3e', '3f'];
  const cells: Record<string, string> = {
    '1a': demoStaticHidden(),
    '3c': demoActorLayer() + demoFx('flashlight', 0.4),
    '3e': demoHiddenOpponent(1.0) + demoFx('flashlight', 0.4),
  };
  for (const key of rowCells) {
    if (key === '3c' || key === '3e') continue;
    cells[key] = demoFx('flashlight', 0.4);
  }
  return {
    title: '照一行，公开整行所有存活玩家',
    duration: 6.4,
    stage: demoBoard(cells, demoBeamRow(3, 0.3)),
    steps: [
      { at: 0.2, text: '选择一行或一列：这里照 <b>第 3 行</b>' },
      { at: 1.1, text: '该行所有存活玩家公开位置（<b>包括你自己</b>）' },
      { at: 2.6, text: '「隐秘」无法免疫手电；使用<b>无次数限制</b>' },
    ],
  };
}

function heavyStrikeDemo(): SkillDemoSpec {
  const neighbors = ['2b', '2c', '2d', '3b', '3d', '4b', '4c', '4d'];
  const cells: Record<string, string> = {
    '3c': demoActorLayer() + demoFx('reveal', 0.4),
  };
  for (const key of neighbors) {
    cells[key] = demoFx('attack', 0.8);
  }
  cells['2d'] = demoOpponentDying(1.5) + demoX(1.5) + demoFx('attack', 0.8);
  const ring = `<circle class="demo-ring demo-show" cx="250" cy="250" r="146" style="--t:0.4s" />`;
  return {
    title: '先公开自己，再攻击周围一圈 8 格',
    duration: 6.4,
    stage: demoBoard(cells, `${demoSvg(ring)}${demoShockwave('3c', 0.8)}`),
    steps: [
      { at: 0.2, text: '确认后先<b>公开自己的位置</b>：3c' },
      { at: 0.9, text: '攻击周围一圈 <b>8 格</b>（不含自己格）' },
      { at: 1.6, text: '命中 2d 的对手 → 淘汰并显示「×」；<b>无敌可挡</b>' },
    ],
  };
}

function goldenBladeDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer(),
    '2d': demoOpponentDying(1.4) + demoX(1.4) + demoFx('attack', 0.5),
  };
  for (const key of ['2b', '4b', '4d']) {
    cells[key] = demoFx('attack', 0.5);
  }
  return {
    title: '斜对角一刀：公开显示「使用金刀攻击」',
    duration: 6.4,
    stage: demoBoard(cells, `${demoSvg(demoLine('3c', '2d', 0.9, 'gold'))}${demoGoldArc('3c', '2d', 0.9)}`),
    steps: [
      { at: 0.2, text: '选择斜对角相邻 1 格（例：3c → <b>2d</b>）' },
      { at: 1.0, text: '命中并淘汰对手，该格显示「×」' },
      { at: 2.4, text: '公开日志显示「使用金刀攻击 2d」与结果；共 6 次' },
    ],
  };
}

function bowDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer(),
    '1a': demoOpponentDying(1.5) + demoX(1.5) + demoFx('attack', 0.4),
  };
  return {
    title: '全场任意一格，一箭命中',
    duration: 6.4,
    stage: demoBoard(cells, `${demoSvg(demoLine('3c', '1a', 0.5, 'gold'))}${demoArrow('3c', '1a', 0.5)}`),
    steps: [
      { at: 0.2, text: '选择场上<b>任意一格</b>作为目标（这里是 1a）' },
      { at: 0.9, text: '箭矢飞向目标格，距离不限' },
      { at: 1.7, text: '命中对手 → 淘汰；仅 1 次，射自己所在空格会按普通攻击结算' },
    ],
  };
}

function curseDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer(),
    '4e':
      demoOpponentDying(2.5) +
      demoFx('curse', 0.4) +
      demoFx('curse', 2.1) +
      demoCurseFill(0.4) +
      demoCurseFill(2.1) +
      demoX(2.5) +
      demoHp('1', 0, 0.9) +
      demoHp('0.5', 0.9, 2.5) +
      demoHp('0', 2.5),
  };
  return {
    title: '每次扣 0.5 血：两次诅咒淘汰一名满血对手',
    duration: 7.0,
    stage: demoBoard(cells),
    steps: [
      { at: 0.2, text: '对任意一格施放诅咒（这里是 4e）' },
      { at: 0.9, text: '格内其他存活玩家各扣 0.5：<b>1 → 0.5</b>' },
      { at: 2.4, text: '再中一次：<b>0.5 → 0</b> 淘汰；无敌可挡' },
    ],
  };
}

function footStrengthDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer('demo-hide', 2.1),
    '3d': demoFx('move', 0.7),
    '3e': demoFx('move', 0.8) + demoActorLayer('demo-pop', 2.1),
  };
  return {
    title: '「了」可以选择走 2 格（仍不公开位置）',
    duration: 6.4,
    stage: demoBoard(cells, `${demoMover('3c', '3e', 0.8)}${demoFootprints('3c', '3e', 0.8)}`),
    steps: [
      { at: 0.2, text: '选择普通操作「了」时启用足力健' },
      { at: 0.9, text: '本回合可走 <b>2 格</b>（可拐弯），仍然不公开位置' },
      { at: 2.2, text: '连续两个自己的回合<b>不能都走 2 格</b>；仍计入连续「了」' },
    ],
  };
}

function sprintDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer('demo-hide', 1.9),
    '2d': demoFx('move', 0.5),
    '1e': demoFx('move', 0.5) + demoActorLayer('demo-pop', 1.9),
  };
  return {
    title: '至多 6 格：出发位置与落点都不公开',
    duration: 6.4,
    stage: demoBoard(cells, `${demoMover('3c', '1e', 0.6)}${demoGhosts('3c', '1e', 0.55)}`),
    steps: [
      { at: 0.2, text: '本回合移动<b>至多 6 格</b>（可拐弯、可不走满）' },
      { at: 0.9, text: '3c → 1e：不公开出发位置，也不公开落点' },
      { at: 2.2, text: '清空连续「了」计数；共 2 次' },
    ],
  };
}

function stunDemo(): SkillDemoSpec {
  const queue = [
    { text: '你 · 本次行动', cls: 'demo-turn-item' },
    { text: '你 · 额外 1', cls: 'demo-turn-item demo-turn-item--self' },
    { text: '你 · 额外 2', cls: 'demo-turn-item demo-turn-item--self' },
    { text: '对手 · 跳过', cls: 'demo-turn-item demo-turn-item--skip' },
    { text: '对手 · 跳过', cls: 'demo-turn-item demo-turn-item--skip' },
    { text: '对手 · 正常', cls: 'demo-turn-item' },
  ]
    .map(
      (item, index) =>
        `<li class="${item.cls} demo-pop" style="--t:${(1.0 + index * 0.42).toFixed(2)}s">${item.text}</li>`,
    )
    .join('');
  const stage = `
    <div class="demo-stun-stage">
      <div class="demo-stun-duelists">
        <div class="demo-stun-side demo-pop" style="--t:0.2s">
          <span class="demo-stun-token">${actorToken()}${demoStunStars()}</span>
          <b>你</b>
          <span class="demo-tag demo-tag--good">额外行动 +2</span>
        </div>
        <div class="demo-stun-mid demo-pop" style="--t:0.5s">仅双人模式</div>
        <div class="demo-stun-side demo-pop" style="--t:0.2s">
          <span class="demo-stun-token">${opponentToken()}${demoStunStars()}</span>
          <b>对手</b>
          <span class="demo-tag demo-tag--danger">跳过回合 ×2</span>
        </div>
      </div>
      <ol class="demo-turn-queue">${queue}</ol>
    </div>
  `;
  return {
    title: '跳过对手 2 回合，自己立即额外行动 2 次',
    duration: 7.4,
    stage,
    steps: [
      { at: 0.2, text: '<b>仅双人模式</b>可用；共 2 次' },
      { at: 0.9, text: '对手接下来的 <b>2 个回合被跳过</b>' },
      { at: 2.0, text: '你立即获得 <b>2 个额外行动回合</b>，之后才轮到对手正常行动' },
    ],
  };
}

function spikesDemo(): SkillDemoSpec {
  const targets = ['1c', '2c', '3a', '3b', '3d', '3e', '4c', '5c'];
  const cells: Record<string, string> = {
    '3c': demoActorLayer() + demoFx('reveal', 0.3),
  };
  for (const key of targets) {
    cells[key] = demoFx('attack', 0.7) + demoSpikeCluster(0.7);
  }
  cells['1c'] = demoOpponentDying(1.5) + demoX(1.5) + demoFx('attack', 0.7) + demoSpikeCluster(0.7);
  return {
    title: '十字距离 1 与 2 的 8 格同时攻击',
    duration: 6.4,
    stage: demoBoard(cells),
    steps: [
      { at: 0.2, text: '确认后先<b>公开自己的位置</b>：3c' },
      { at: 0.8, text: '同时攻击上下左右距离 <b>1 和 2</b> 的 8 格（不含自己格）' },
      { at: 1.6, text: '命中 1c 的对手 → 淘汰并显示「×」；无敌可挡' },
    ],
  };
}

function crushDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer(),
    '3d': demoFx('attack', 0.6),
    '3e': demoFx('attack', 0.6),
    '3f': demoOpponentDying(1.5) + demoX(1.5) + demoFx('attack', 0.6),
  };
  return {
    title: '选一个方向，压制距离 1~3 的格子',
    duration: 6.4,
    stage: demoBoard(
      cells,
      `${demoSvg(demoLine('3c', '3f', 0.5, 'attack'))}${demoCrushWave('3c', 0.55)}`,
    ),
    steps: [
      { at: 0.2, text: '选择上下左右一个方向（例：<b>→ 右</b>）' },
      { at: 0.9, text: '攻击该方向距离 <b>1~3</b> 的格子：3d、3e、3f' },
      { at: 1.7, text: '命中 3f 的对手 → 淘汰；公开被攻击的格子与结果' },
    ],
  };
}

function finisherDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer(),
    '3d': demoFx('attack', 0.4) + demoX(0.9),
    '3b': demoOpponentDying(2.0) + demoFx('attack', 1.5) + demoX(2.0),
  };
  return {
    title: '普通攻击未命中，立即追加一次普通攻击',
    duration: 7.0,
    stage: demoBoard(cells, `${demoDoubleSlash('3b', 1.55)}${demoHitBurst('3b', 1.55)}`),
    steps: [
      { at: 0.2, text: '普通攻击 3d：未命中任何其他玩家' },
      { at: 1.1, text: '触发「补刀」：可<b>立即追加一次普通攻击</b>' },
      { at: 1.9, text: '再攻击 3b 命中对手 → 淘汰；<b>不可连锁、不占额外回合</b>' },
    ],
  };
}

function invincibleDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c':
      demoActorLayer() +
      demoFx('shield', 0.3) +
      demoFx('shield', 1.2) +
      demoHex(1.2) +
      demoBadge('免疫', 1.2, 'good'),
    '3d': demoOpponentLayer(),
  };
  const pips = [1, 2, 3, 4, 5]
    .map((n) => `<span class="demo-pip demo-pop" style="--t:${(1.6 + n * 0.16).toFixed(2)}s">${n}</span>`)
    .join('');
  const stage = `
    <div class="demo-invincible-stage">
      ${demoBoard(cells, demoSvg(demoLine('3d', '3c', 0.9, 'attack')))}
      <div class="demo-pips-row">
        <span class="demo-pips-label demo-show" style="--t:1.5s">自己的回合：</span>
        ${pips}
        <span class="demo-pips-note demo-show" style="--t:2.4s">共 5 回合免疫</span>
      </div>
    </div>
  `;
  return {
    title: '当回合立即免疫，并覆盖 5 个自己的回合',
    duration: 7.2,
    stage,
    steps: [
      { at: 0.2, text: '使用当回合<b>立即免疫所有伤害</b>' },
      { at: 1.0, text: '对手攻击被挡下，不扣血' },
      { at: 1.9, text: '连续 <b>5 个自己的回合</b>有效（含当前回合），第 6 回合前失效' },
    ],
  };
}

function domainDemo(): SkillDemoSpec {
  const zone = ['2b', '2c', '2d', '3b', '3c', '3d', '4b', '4c', '4d'];
  const cells: Record<string, string> = {};
  for (const key of zone) {
    cells[key] = demoFx('info', 0.4);
  }
  cells['3c'] = demoActorLayer() + demoFx('info', 0.4);
  cells['2b'] = demoOpponentLayer() + demoFx('info', 0.4);
  cells['4d'] = demoOpponentLayer() + demoFx('info', 0.4);
  const main = demoBoard(
    cells,
    `${demoSvg(`${demoLine('2b', '3c', 0.9, 'info')}${demoLine('4d', '3c', 0.9, 'info')}`)}${demoDomainZone('3c', 0.4)}`,
  );
  const stage = `
    <div class="demo-domain-stage">
      <div class="demo-domain-side">
        ${main}
        <span class="demo-small-label">主棋盘 · 3×3 范围</span>
      </div>
      <div class="demo-domain-arrow demo-show" style="--t:1.5s">→</div>
      <div class="demo-domain-side">
        ${demoDuelBoard()}
        <span class="demo-small-label">2×2 死斗 · 你先手</span>
      </div>
    </div>
  `;
  return {
    title: '把 3×3 内的玩家拉进 2×2 死斗',
    duration: 7.6,
    stage,
    steps: [
      { at: 0.2, text: '以你为中心的 <b>3×3</b> 内所有存活玩家（含你）' },
      { at: 1.2, text: '全部被拉入 <b>2×2 死斗</b>，你固定先手，其他参与者随机顺序' },
      { at: 2.6, text: '只有自己时自己扣 0.5；死斗中技能失效，只能 了 / 走 2 步 / 普通攻击（不能搜区/查行列/呐喊）' },
    ],
  };
}

function returnSpearDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoPairCell(1.4, 1.9) + demoX(1.4),
    '3d': demoFx('move', 0.5),
    '3e': demoFx('move', 0.6) + demoActorLayer('demo-pop', 1.9),
  };
  return {
    title: '「走 2 步」离开时，攻击出发点上的其他玩家',
    duration: 7.0,
    stage: demoBoard(cells, `${demoMover('3c', '3e', 0.6)}${demoSpear('3c', 1.1)}`),
    steps: [
      { at: 0.2, text: '你与对手同在 3c；选择普通操作「<b>走 2 步</b>」' },
      { at: 1.1, text: '离开时攻击出发点 3c 的其他玩家（<b>不伤自己</b>）' },
      { at: 2.2, text: '只对「走 2 步」生效；足力健「了」/ 疾跑 / 死斗不触发' },
      { at: 3.0, text: '「走 2 步」不能回到出发格（3c → 3e 为合法直线 2 步）' },
    ],
  };
}

function stealthDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer() + demoFx('shield', 0.2) + demoFx('info', 2.5),
    '1a': demoOpponentLayer(),
  };
  const badges = `
    <span class="demo-stealth-badges">
      ${demoBadge('搜区 ✕ 不能指定', 0.5, 'danger')}
      ${demoBadge('查行列 ✕ 不能指定', 1.4, 'danger')}
      ${demoBadge('手电 ✓ 仍可照到', 2.5, 'good')}
    </span>
  `;
  return {
    title: '不能被搜区 / 查行列指定，但不免疫手电',
    duration: 7.2,
    stage: demoBoard(cells, `${demoBeamRow(3, 2.5)}${badges}${demoWisp('3c', 0.35)}`),
    steps: [
      { at: 0.2, text: '搜区与查行列都<b>不能指定你</b>为目标' },
      { at: 1.4, text: '对手只能换目标或改用其他方式' },
      { at: 2.5, text: '但<b>手电仍可照到你</b>；死斗中隐秘失效' },
    ],
  };
}

function craftStaffDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer(),
    '2c': `<span class="demo-staff" style="--t:0.6s">杖</span>`,
    '3b': demoOpponentDying(1.4) + demoX(1.4),
  };
  return {
    title: '在脚下或周围 8 格制 1 根自己的杖',
    duration: 5.2,
    stage: demoBoard(cells, ''),
    steps: [
      { at: 0.2, text: '制杖只能选择脚下或周围 <b>8 格</b>之一' },
      { at: 0.8, text: '目标格高度 +1，并记下这根杖属于你' },
      { at: 1.6, text: '若目标原本是空地，站在该格的其他玩家会公开坐标并强制「了」' },
    ],
  };
}

function dismantleStaffDemo(): SkillDemoSpec {
  const cells: Record<string, string> = {
    '3c': demoActorLayer(),
    '2d': `<span class="demo-staff">杖</span><span class="demo-staff">杖</span>` + demoOpponentDying(1.2) + demoX(1.2),
  };
  return {
    title: '清除高度 ≥ 2 的整格杖并杀死站在格上的人',
    duration: 5.2,
    stage: demoBoard(cells, ''),
    steps: [
      { at: 0.2, text: '只能选择高度至少为 <b>2</b> 的格子' },
      { at: 0.9, text: '清除该格全部杖（无论属于谁），高度归 0' },
      { at: 1.5, text: '站在该格上的所有玩家死亡（包括施放者自己）' },
    ],
  };
}

const SKILL_DEMOS: Record<SkillId, () => SkillDemoSpec> = {
  flashlight: flashlightDemo,
  heavyStrike: heavyStrikeDemo,
  goldenBlade: goldenBladeDemo,
  bow: bowDemo,
  curse: curseDemo,
  footStrength: footStrengthDemo,
  sprint: sprintDemo,
  stun: stunDemo,
  spikes: spikesDemo,
  crush: crushDemo,
  finisher: finisherDemo,
  invincible: invincibleDemo,
  domain: domainDemo,
  returnSpear: returnSpearDemo,
  stealth: stealthDemo,
  craftStaff: craftStaffDemo,
  dismantleStaff: dismantleStaffDemo,
};

// ---------------------------------------------------------------------------
// 技能使用案例与要点
// ---------------------------------------------------------------------------

type SkillGuideText = { caseTitle: string; caseText: string; tips: string[] };

const SKILL_GUIDE_TEXTS: Record<SkillId, SkillGuideText> = {
  flashlight: {
    caseTitle: '案例：照第 3 行，揪出 3e 的对手',
    caseText:
      '你在 <b>3c</b>，对手藏在 <b>3e</b>，1a 还有一名未知玩家。你使用手电照射第 3 行：机器裁判公开「你：3c；对手：3e」——该行所有存活玩家（包括你自己）的位置同时公开；1a 的玩家不在这一行，仍然隐藏。',
    tips: [
      '只公开所选行或列上的存活玩家，不影响其他格子。',
      '「隐秘」无法免疫手电；使用无次数限制。',
      '死斗中所有技能不可用。',
    ],
  },
  heavyStrike: {
    caseTitle: '案例：3c 重击命中斜角的 2d',
    caseText:
      '你在 <b>3c</b>，对手在斜角相邻的 <b>2d</b>。使用重击：先公开你在 3c，再攻击周围一圈 8 格（2b~4d，不含 3c）。2d 的对手被命中并淘汰，该格显示「×」且对手位置公开一轮；若对手处于无敌则只免伤。',
    tips: [
      '攻击范围是周围一圈 8 格（正交与斜角相邻），不含自己所在格。',
      '必须公开自己的位置；无敌可挡下伤害。',
      '死斗中技能不可用。',
    ],
  },
  goldenBlade: {
    caseTitle: '案例：3c 使用金刀斜切 2d',
    caseText:
      '你在 <b>3c</b>，对手在斜对角的 <b>2d</b>。使用金刀攻击 2d：命中并淘汰对手；公开日志显示「你 使用「金刀」攻击 2d：命中：对手 死亡。」，技能名、目标与结果均公开。',
    tips: [
      '只能攻击斜对角相邻 1 格（上下左右相邻打不到）。',
      '共 6 次；使用时会公开显示「使用金刀攻击某格」。',
      '死斗中技能不可用。',
    ],
  },
  bow: {
    caseTitle: '案例：从 3c 一箭射中 1a',
    caseText:
      '你在 <b>3c</b>，对手在远处的 <b>1a</b>。使用弓箭攻击 1a：直接命中并淘汰对手，距离不限。如果射击的是自己所在的空格且格内没有别人，会按普通攻击规则反伤自己。',
    tips: [
      '可攻击场上任意一格，仅 1 次。',
      '射击自己所在格时按普通攻击规则结算（格内无他人会自杀）。',
      '死斗中技能不可用。',
    ],
  },
  curse: {
    caseTitle: '案例：两次诅咒 4e，满血对手出局',
    caseText:
      '你在 <b>3c</b>，对手在 <b>4e</b>（血量 1）。第一次诅咒 4e：对手扣 0.5 血（<b>1 → 0.5</b>）；下一次再诅咒 4e：再扣 0.5（<b>0.5 → 0</b>）并淘汰。若诅咒自己所在格且格内只有你，则改为自己扣 0.5。',
    tips: [
      '目标格内所有其他存活玩家各扣 0.5，可同时命中多人。',
      '自己与别人同格时自己不受影响；独自在目标格才自扣 0.5。',
      '无敌可挡；共 4 次；死斗中技能不可用。',
    ],
  },
  footStrength: {
    caseTitle: '案例：在 3c 用「了」走 2 格到 3e',
    caseText:
      '你在 <b>3c</b>，选择普通操作「了」并启用足力健：本回合可以走 1 格（3d）或走 2 格（3d → <b>3e</b>，可拐弯）。两种走法都不公开位置，仍然计入连续「了」。',
    tips: [
      '只在使用普通操作「了」时生效，不改变「了」的其他性质。',
      '走 2 格同样不能回到出发格（终点不能等于起点）。',
      '不能连续两个自己的回合都触发走 2 格；死斗中被动技能失效。',
    ],
  },
  sprint: {
    caseTitle: '案例：从 3c 疾跑到 1e',
    caseText:
      '你在 <b>3c</b>，使用疾跑移动到 <b>1e</b>（曼哈顿距离 4，≤6）。出发位置 3c 与落点 1e 都不公开，连续「了」计数清零。',
    tips: [
      '至多 6 格，可拐弯、可不走满、可穿过或停在同格（含原地折返）。',
      '不公开出发位置与落点；共 2 次。',
      '死斗中技能不可用。',
    ],
  },
  stun: {
    caseTitle: '案例：双人局里连续行动 3 次',
    caseText:
      '仅 2 人局：你对对手使用眩晕后，对手接下来的 <b>2 个回合被跳过</b>；你立即获得 <b>2 个额外行动回合</b>（连同本次共可连续行动 3 次），之后才轮到对手正常行动。',
    tips: [
      '仅双人模式可用，共 2 次；选/拥有「眩晕」的玩家需要 4 个胜利点数才能直接获胜。',
      '眩晕回合数是刷新而不是延长：连续「晕晕」不会得到三连动，等效三连动只能「晕动晕动动」。',
      '被跳过的回合只推进回合序号，不改变对手的连续「了」、无敌等计数；死斗中技能不可用。',
    ],
  },
  spikes: {
    caseTitle: '案例：3c 尖刺命中 1c 的对手',
    caseText:
      '你在 <b>3c</b>，对手在正上方距离 2 的 <b>1c</b>。使用尖刺：先公开你在 3c，同时攻击上下左右距离 1 和 2 的 8 格（2c、4c、3b、3d、1c、5c、3a、3e）；1c 的对手被命中并淘汰。',
    tips: [
      '十字形 8 格，不含自己所在格；棋盘边缘处只覆盖界内格。',
      '必须公开自己的位置；无敌可挡。',
      '死斗中技能不可用。',
    ],
  },
  crush: {
    caseTitle: '案例：向右大压，3d~3f 一并压制',
    caseText:
      '你在 <b>3c</b>，选择方向「→ 右」。大压攻击同一行右侧距离 1~3 的格子：3d、3e、<b>3f</b>；对手在 3f 被命中并淘汰。公开被攻击的格子，不直接公开你的位置。',
    tips: [
      '必须选择上下左右一个方向，攻击该方向距离 1~3 的界内格。',
      '公开被攻击的格子与结果；共 2 次。',
      '死斗中技能不可用。',
    ],
  },
  finisher: {
    caseTitle: '案例：打空 3d 后补刀命中 3b',
    caseText:
      '你在 <b>3c</b>，先用普通攻击打 <b>3d</b> 空格——没有命中任何其他玩家，于是触发「补刀」：你可以立即再普通攻击一次（例：攻击 3b 的对手并淘汰）。补刀不占额外回合，也不可连锁。',
    tips: [
      '仅在普通攻击未命中任何其他玩家时触发；共 4 次。',
      '追加攻击的目标与结果进入公开日志，但不出现「补刀」技能名。',
      '死斗中失效；不可连锁。',
    ],
  },
  invincible: {
    caseTitle: '案例：在 3c 开启无敌，挡下对手攻击',
    caseText:
      '你在 <b>3c</b> 使用无敌：当回合立即免疫所有伤害，对手紧接着的攻击（普通攻击/金刀/重击/诅咒扣半等）会被挡下，并连续覆盖 <b>5 个自己的回合</b>（含当前回合），第 6 个自己的回合开始前失效。',
    tips: [
      '可挡所有伤害（含死斗伤害、诅咒与领域单人扣 0.5）。',
      '不阻挡眩晕等非伤害效果；仅 1 次。',
      '已生效的无敌在死斗中仍然有效。',
    ],
  },
  domain: {
    caseTitle: '案例：3×3 内的对手被拉入 2×2 死斗',
    caseText:
      '你在 <b>3c</b>，对手在 2b、4d（都在以你为中心的 3×3 内）。发动领域：范围内所有存活玩家被拉入 <b>2×2 死斗</b>，你固定先手，其他参与者随机顺序；死斗中只能使用「了」「走 2 步」「普通攻击」。若 3×3 内只有你，则自己扣 0.5。',
    tips: [
      '只有自己时不会进入死斗，自己扣 0.5（无敌可挡）。',
      '死斗中所有技能（含被动/触发）失效，搜区、查行列与呐喊不可用。',
      '死斗无人生还直接判平局；唯一存活者回到进入死斗前的原位置。',
    ],
  },
  returnSpear: {
    caseTitle: '案例：同格 3c 离开时回马枪命中',
    caseText:
      '你和对手同在 <b>3c</b>，你使用普通操作「走 2 步」离开（例：走到 3e）。出发时回马枪自动攻击出发点 3c 的其他玩家，对手被淘汰；不会伤害你自己。',
    tips: [
      '只对普通操作「走 2 步」生效，不作用于足力健「了」或疾跑。',
      '普通操作「走 2 步」不能回到出发格；「了」/ 足力健走 2 格不触发回马枪。',
      '攻击出发点上除你以外的存活玩家；不伤害自己；触发只记入裁判侧。',
      '死斗中被动技能失效。',
    ],
  },
  stealth: {
    caseTitle: '案例：对手的搜区与查行列都选不中你',
    caseText:
      '你在 <b>3c</b>，对手尝试对你使用搜区或查行列：因为「隐秘」生效，机器裁判会拒绝该目标（提示隐秘生效），对手只能换目标；但手电照射你所在行或列时，你的位置仍会公开。',
    tips: [
      '只免疫搜区与查行列，不免疫手电。',
      '主动技能、普通攻击、领域等仍可正常影响你。',
      '死斗中隐秘失效。',
    ],
  },
  craftStaff: {
    caseTitle: '案例：在脚下 3c 制杖，同时暴露同格的对手',
    caseText:
      '你在 <b>3c</b>（空地）使用制杖选择脚下：该格多出 1 根属于你的杖（高度 0 → 1）。若对手也站在 3c 的空地上，他会公开坐标并立刻暗中「了」一次；没有合法落点则当场死亡。',
    tips: [
      '只能选择自己脚下或周围 8 格中的一格。',
      '在脚下制杖不会触发自己；同一格可以叠放多名玩家的杖，高度相加。',
      '只能停留在空地或拥有自己杖的格子上；每步至多把高度提升 1 格。',
    ],
  },
  dismantleStaff: {
    caseTitle: '案例：拆掉 2d 高度 2 的杖，杀死格上对手',
    caseText:
      '2d 上叠了 2 根杖（无论属于谁）。你对 2d 使用拆杖：该格全部杖被清除（高度归 0），站在 2d 上的所有玩家死亡；如果你自己也站在 2d，同样会死亡。',
    tips: [
      '只能选择高度至少为 2 的格子；高度不足时不能选择。',
      '清除的是该格全部杖，不区分归属。',
      '站在该格上的所有人都会死亡（包括施放者自己）。',
    ],
  },
};

const KIND_LABEL: Record<SkillKind, string> = {
  active: '主动技能',
  passive: '被动技能',
  trigger: '触发技能',
};

// ---------------------------------------------------------------------------
// 技能详情页
// ---------------------------------------------------------------------------

export function renderSkillGuideModal(skillId: SkillId): string {
  const def = SKILLS[skillId];
  const text = SKILL_GUIDE_TEXTS[skillId];
  const demo = SKILL_DEMOS[skillId]();
  const index = SKILL_ORDER.indexOf(skillId);
  const prevId = SKILL_ORDER[(index - 1 + SKILL_ORDER.length) % SKILL_ORDER.length];
  const nextId = SKILL_ORDER[(index + 1) % SKILL_ORDER.length];

  const stepsHtml = demo.steps
    .map(
      (step, i) => `
        <li class="demo-step" style="--t:${step.at}s">
          <span class="demo-step-no">${i + 1}</span>
          <span>${step.text}</span>
        </li>`,
    )
    .join('');

  return `
    <div class="modal-backdrop rules-backdrop" data-action="rules-backdrop">
      <div class="modal rules-modal rules-modal--skill" role="dialog" aria-modal="true" aria-labelledby="rules-title">
        <header class="rules-head skill-detail-head">
          <div class="rules-head-main">
            <button
              type="button"
              class="btn btn-ghost btn-sm skill-back-btn"
              data-action="rules-skill-back"
              data-focus-key="rules-skill-back"
            >‹ 返回技能列表</button>
            <span class="eyebrow">${icon('sparkles')} 技能详解 · ${KIND_LABEL[def.kind]}</span>
            <h2 id="rules-title" class="skill-detail-title">
              <span class="skill-detail-glyph" aria-hidden="true">${icon(SKILL_ICONS[skillId])}</span>
              <span>${escapeHtml(def.name)}</span>
              <em class="skill-detail-tagline">${escapeHtml(def.tagline)}</em>
            </h2>
            <p class="rules-lead">${escapeHtml(def.description)}</p>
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

        <div class="rules-body skill-detail-body">
          <section class="skill-demo-panel" aria-label="技能动态演示">
            <div class="skill-demo-head">
              <div>
                <span class="eyebrow">${icon('play')} 动态演示 · 6×6 缩略棋盘</span>
                <h3>${demo.title}</h3>
              </div>
              <div class="skill-demo-controls">
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  data-action="rules-demo-replay"
                  data-focus-key="rules-demo-replay"
                >${icon('restart')}<span>重播动画</span></button>
                <span class="skill-demo-loop">${icon('info')} 循环播放</span>
              </div>
            </div>
            <div class="skill-demo-runner demo-run" style="--dur:${demo.duration}s">
              <div class="skill-demo-stage">${demo.stage}</div>
              <ol class="skill-demo-steps">${stepsHtml}</ol>
            </div>
            <p class="skill-demo-legend">
              <span><i class="demo-legend-token demo-legend-token--self"></i> 你</span>
              <span><i class="demo-legend-token"></i> 对手</span>
              <span><i class="demo-legend-x">×</i> 被攻击的格子</span>
              <span><i class="demo-legend-fallen"></i> 阵亡公开位置</span>
              <small>动画仅用于说明效果；实际结算以机器裁判为准。</small>
            </p>
          </section>

          <div class="skill-detail-grid">
            <section class="skill-info-card skill-case-card">
              <div class="rules-section-head">
                <span class="rules-num">例</span>
                <h3>${text.caseTitle}</h3>
              </div>
              <p class="skill-case-text">${text.caseText}</p>
            </section>
            <section class="skill-info-card skill-tips-card">
              <div class="rules-section-head">
                <span class="rules-num">要</span>
                <h3>使用要点</h3>
              </div>
              <ul class="rules-list">
                ${text.tips.map((tip) => `<li>${tip}</li>`).join('')}
              </ul>
            </section>
          </div>

          <nav class="skill-detail-nav" aria-label="切换技能">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-action="rules-skill-prev"
              data-focus-key="rules-skill-prev"
            >‹ 上一个：${escapeHtml(SKILLS[prevId].name)}</button>
            <span class="skill-detail-index">${index + 1} / ${SKILL_ORDER.length}</span>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-action="rules-skill-next"
              data-focus-key="rules-skill-next"
            >下一个：${escapeHtml(SKILLS[nextId].name)} ›</button>
          </nav>
        </div>

        <footer class="rules-foot">
          <span class="rules-foot-note">${icon('info')} 技能详情页：按 Esc 返回技能列表，再按一次 Esc 关闭手札</span>
          <button
            type="button"
            class="btn btn-primary"
            data-action="close-rules"
            data-focus-key="rules-close-primary"
          >关闭手札 ${icon('close')}</button>
        </footer>
      </div>
    </div>
  `;
}
