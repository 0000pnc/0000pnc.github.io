/**
 * staffFx.ts — 制杖模式专属动态效果层（v3.2 优化）。
 *
 * 与经典模式通用的 `renderBattleFxLayer`（按整块棋盘百分比定位）不同，制杖棋盘是带 6px 间距的 3×3 网格；
 * 这里用与 `.staff-board` 完全相同的网格覆盖层，把每个动画放进对应格子的「槽位」里并裁剪到该格范围内：
 * - 制杖：目标格浮现金色制杖光柱、扩散光环与上升光点，顶部小徽标「制杖！」；
 * - 拆杖：橙色冲击闪光、扩散环与飞散的木杖碎片，顶部徽标「拆杖！」（击杀时「拆杖击杀！」）；
 * - 普通攻击：斜向斩击、放射状星爆与红色闪光，顶部徽标「击杀！」或「落空」；
 * - 诅咒：紫色侵蚀波、旋转符文环与上升紫雾，顶部徽标「诅咒！」（击杀时「诅咒击杀！」）；
 * - 选位 / 了 / 走 2 步（仅回放与观战公开全部位置时）：对应格子的光环、消散环与淡色徽标。
 * 徽标统一位于格子顶部居中（避开左上角坐标与右上角「×」/阵亡标记，也不遮挡格子中部的棋子与高度文字）。
 * 所有效果都是 `.board-fx-layer` 的一次性动画：每次 render() 前移除旧层后重新插入，因此局内、回放与观战都能重播。
 */

import { cx, escapeHtml } from './dom';
import type { BattleFx } from './types';

const STAFF_SIZE = 3;

type StaffSlotEffect =
  | { kind: 'craft'; badge: string }
  | { kind: 'dismantle'; badge: string }
  | { kind: 'attack'; badge: string; kill: boolean }
  | { kind: 'curse'; badge: string }
  | { kind: 'curseFrom' }
  | { kind: 'pick'; badge: string }
  | { kind: 'moveFrom' }
  | { kind: 'moveTo'; badge: string };

function insideStaffBoard(coord: { row: number; col: number } | null | undefined): boolean {
  return !!coord && coord.row >= 1 && coord.row <= STAFF_SIZE && coord.col >= 0 && coord.col < STAFF_SIZE;
}

function slotIndex(coord: { row: number; col: number } | null | undefined): number | null {
  if (!insideStaffBoard(coord)) return null;
  return (coord!.row - 1) * STAFF_SIZE + coord!.col;
}

/** 以 50,50 为中心、半径 r1→r2 的 8 道放射线（viewBox 0~100）。 */
function burstLines(r1: number, r2: number, count = 8, offset = 0): string {
  const lines: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = ((i * (360 / count) + offset) * Math.PI) / 180;
    const x1 = (50 + Math.cos(angle) * r1).toFixed(2);
    const y1 = (50 + Math.sin(angle) * r1).toFixed(2);
    const x2 = (50 + Math.cos(angle) * r2).toFixed(2);
    const y2 = (50 + Math.sin(angle) * r2).toFixed(2);
    lines.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`);
  }
  return lines.join('');
}

function starburstSvg(className: string): string {
  return `<svg class="sf-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><g class="${className}">${burstLines(15, 46)}</g></svg>`;
}

const SHARDS: Array<{ tx: number; ty: number; rot: number; delay: number }> = [
  { tx: -34, ty: -30, rot: -140, delay: 0 },
  { tx: 30, ty: -36, rot: 120, delay: 0.03 },
  { tx: 40, ty: 12, rot: 220, delay: 0.06 },
  { tx: 18, ty: 38, rot: 80, delay: 0.02 },
  { tx: -26, ty: 34, rot: -90, delay: 0.08 },
  { tx: -42, ty: 4, rot: -210, delay: 0.05 },
];

function badgeHtml(text: string): string {
  return `<b class="sf-badge">${escapeHtml(text)}</b>`;
}

function renderSlotEffect(effect: StaffSlotEffect): string {
  switch (effect.kind) {
    case 'craft':
      return `
        <i class="sf-flash sf-flash--craft"></i>
        <i class="sf-ring sf-ring--craft"></i>
        <i class="sf-ring sf-ring--craft sf-ring--2"></i>
        <i class="sf-craft-pillar"></i>
        <i class="sf-craft-spark sf-craft-spark--1"></i>
        <i class="sf-craft-spark sf-craft-spark--2"></i>
        <i class="sf-craft-spark sf-craft-spark--3"></i>
        ${badgeHtml(effect.badge)}`;
    case 'dismantle':
      return `
        <i class="sf-flash sf-flash--dismantle"></i>
        ${starburstSvg('sf-burst sf-burst--dismantle')}
        <i class="sf-ring sf-ring--dismantle"></i>
        <i class="sf-ring sf-ring--dismantle sf-ring--2"></i>
        ${SHARDS.map(
          (shard, index) =>
            `<i class="sf-shard sf-shard--${index + 1}" style="--tx:${shard.tx}%;--ty:${shard.ty}%;--rot:${shard.rot}deg;--d:${shard.delay}s;"></i>`,
        ).join('')}
        ${badgeHtml(effect.badge)}`;
    case 'attack':
      return `
        <i class="sf-flash sf-flash--attack"></i>
        ${starburstSvg('sf-burst sf-burst--attack')}
        <i class="sf-slash"></i>
        ${effect.kill ? '<i class="sf-slash sf-slash--2"></i>' : ''}
        ${badgeHtml(effect.badge)}`;
    case 'curse':
      return `
        <i class="sf-curse-wave"></i>
        <i class="sf-ring sf-ring--curse"></i>
        <i class="sf-curse-swirl"></i>
        <i class="sf-curse-wisp sf-curse-wisp--1"></i>
        <i class="sf-curse-wisp sf-curse-wisp--2"></i>
        <i class="sf-curse-wisp sf-curse-wisp--3"></i>
        ${badgeHtml(effect.badge)}`;
    case 'curseFrom':
      // 施咒者所在格：紫色聚能光点（随后魔力弹沿光束飞向被诅咒格）
      return '<i class="sf-curse-cast"></i>';
    case 'pick':
      return `
        <i class="sf-flash sf-flash--pick"></i>
        <i class="sf-ring sf-ring--pick"></i>
        <i class="sf-ring sf-ring--pick sf-ring--2"></i>
        ${badgeHtml(effect.badge)}`;
    case 'moveFrom':
      return '<i class="sf-move-from"></i>';
    case 'moveTo':
      return `
        <i class="sf-flash sf-flash--move"></i>
        <i class="sf-ring sf-ring--move"></i>
        ${badgeHtml(effect.badge)}`;
  }
}

const SLOT_CLASS: Record<StaffSlotEffect['kind'], string> = {
  craft: 'staff-fx-slot--craft',
  dismantle: 'staff-fx-slot--dismantle',
  attack: 'staff-fx-slot--attack',
  curse: 'staff-fx-slot--curse',
  curseFrom: 'staff-fx-slot--curse',
  pick: 'staff-fx-slot--pick',
  moveFrom: 'staff-fx-slot--move',
  moveTo: 'staff-fx-slot--move',
};

/**
 * 3×3 棋盘某一列/行格子中心相对整块棋盘的 CSS 位置：
 * 棋盘有 6px 间距，单元格宽 (W - 12px) / 3，中心 = (col + 0.5)/3 * W + (col - 1) * 2px。
 */
function staffCenterCss(index: number): string {
  const pct = (((index + 0.5) / 3) * 100).toFixed(4);
  const offset = (index - 1) * 2;
  if (offset === 0) return `${pct}%`;
  return `calc(${pct}% ${offset > 0 ? '+' : '-'} ${Math.abs(offset)}px)`;
}

/**
 * 施咒者 → 被诅咒格 的魔力光束（仅回放与观战公开全部位置时提供 from；局内 from 为 null 时不渲染，避免泄露施咒者位置）。
 * 坐标按 3×3 网格的 6px 间距精确换算到对应格子的中心，与棋盘尺寸无关。
 */
function curseArcHtml(from: { row: number; col: number }, to: { row: number; col: number }): string {
  const dx = to.col - from.col;
  const dy = to.row - from.row;
  if (dx === 0 && dy === 0) return '';
  const lengthFactor = Math.hypot(dx, dy);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const style = `left:${staffCenterCss(from.col)};top:${staffCenterCss(from.row - 1)};width:calc((100% + 6px) / 3 * ${lengthFactor.toFixed(5)});transform:rotate(${angle.toFixed(2)}deg);`;
  return `<div class="sf-curse-arc" style="${style}" aria-hidden="true"><i class="sf-curse-beam"></i><i class="sf-curse-bolt"></i></div>`;
}

/** 3×3 制杖棋盘专属效果层；非 3×3 或没有可播放内容时返回空字符串。 */
export function renderStaffFxLayer(fx: BattleFx | null | undefined): string {
  if (!fx || fx.boardSize !== STAFF_SIZE || fx.inDuel) return '';
  const killedOthers = fx.killedIds.filter((id) => id !== fx.actorId);
  const slots: Array<StaffSlotEffect | undefined> = new Array<StaffSlotEffect | undefined>(
    STAFF_SIZE * STAFF_SIZE,
  ).fill(undefined);
  /** 制杖模式诅咒：施咒者 → 被诅咒格 的光束（仅回放 / 观战）。 */
  let curseArc = '';

  switch (fx.actionType) {
    case 'craftStaff': {
      const index = slotIndex(fx.target);
      if (index !== null) slots[index] = { kind: 'craft', badge: '制杖！' };
      break;
    }
    case 'dismantleStaff': {
      const index = slotIndex(fx.target);
      if (index !== null) {
        slots[index] = {
          kind: 'dismantle',
          badge: killedOthers.length > 0 ? '拆杖击杀！' : '拆杖！',
        };
      }
      break;
    }
    case 'normalAttack': {
      const index = slotIndex(fx.target);
      if (index !== null) {
        slots[index] = {
          kind: 'attack',
          badge: killedOthers.length > 0 ? '击杀！' : '落空',
          kill: killedOthers.length > 0,
        };
      }
      break;
    }
    case 'curse': {
      const index = slotIndex(fx.target);
      if (index !== null) {
        slots[index] = {
          kind: 'curse',
          badge: killedOthers.length > 0 ? '诅咒击杀！' : '诅咒！',
        };
      }
      // 回放 / 观战（公开全部位置）时，额外从施咒者所在格到被诅咒格画一道魔力光束与飞行弹；
      // 局内隐藏位置（from 为 null）不绘制，避免泄露施咒者坐标。
      const arcFrom = fx.from;
      const arcTo = fx.target;
      if (arcFrom && arcTo && insideStaffBoard(arcFrom) && insideStaffBoard(arcTo) && index !== null) {
        const fromIndex = slotIndex(arcFrom);
        const targetIndex = slotIndex(arcTo);
        if (fromIndex !== null && targetIndex !== null && fromIndex !== targetIndex) {
          slots[fromIndex] = { kind: 'curseFrom' };
          curseArc = curseArcHtml(arcFrom, arcTo);
        }
      }
      break;
    }
    case 'pick': {
      const index = slotIndex(fx.to ?? fx.from ?? fx.target);
      if (index !== null) slots[index] = { kind: 'pick', badge: '选位' };
      break;
    }
    case 'le':
    case 'walkTwo': {
      const fromIndex = slotIndex(fx.from);
      const toIndex = slotIndex(fx.to);
      if (fromIndex !== null && fromIndex !== toIndex) {
        slots[fromIndex] = { kind: 'moveFrom' };
      }
      if (toIndex !== null) {
        slots[toIndex] = { kind: 'moveTo', badge: fx.actionType === 'le' ? '了' : '走 2 步' };
      }
      break;
    }
    default:
      break;
  }

  const hasSlotEffect = slots.some((effect) => effect !== undefined);
  if (!hasSlotEffect && fx.killedIds.length === 0) return '';

  const gridHtml = slots
    .map((effect, index) => {
      if (!effect) return '<div class="staff-fx-slot" aria-hidden="true"></div>';
      const coord = `${Math.floor(index / STAFF_SIZE) + 1}${String.fromCharCode(97 + (index % STAFF_SIZE))}`;
      return `<div class="${cx('staff-fx-slot', 'staff-fx-slot--active', SLOT_CLASS[effect.kind])}" data-fx-coord="${coord}" aria-hidden="true">${renderSlotEffect(effect)}</div>`;
    })
    .join('');

  const layerClass = cx(
    'board-fx-layer',
    'staff-fx-layer',
    fx.actionType === 'curse' && 'staff-fx-layer--curse',
    curseArc && 'staff-fx-layer--curse-arc',
  );
  return `<div class="${layerClass}" data-fx="${fx.actionType}" aria-hidden="true"><div class="staff-fx-grid">${gridHtml}</div>${curseArc}${fx.killedIds.length > 0 ? '<i class="sf-kill-flash"></i>' : ''}</div>`;
}
