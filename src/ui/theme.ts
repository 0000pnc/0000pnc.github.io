/** 玩家席位配色与棋子（token）标记。 */

import { escapeHtml } from './dom';

export type PlayerColor = {
  name: string;
  main: string;
  soft: string;
  ink: string;
  glow: string;
};

export const PLAYER_COLORS: PlayerColor[] = [
  { name: '鎏金', main: '#f5b942', soft: 'rgba(245, 185, 66, 0.16)', ink: '#1d1403', glow: 'rgba(245, 185, 66, 0.42)' },
  { name: '青碧', main: '#3dd6c6', soft: 'rgba(61, 214, 198, 0.15)', ink: '#03201d', glow: 'rgba(61, 214, 198, 0.38)' },
  { name: '珊瑚', main: '#ff7d7d', soft: 'rgba(255, 125, 125, 0.15)', ink: '#2a0707', glow: 'rgba(255, 125, 125, 0.36)' },
  { name: '藤紫', main: '#b89bff', soft: 'rgba(184, 155, 255, 0.16)', ink: '#170b33', glow: 'rgba(184, 155, 255, 0.38)' },
  { name: '嫩芽', main: '#b2e35f', soft: 'rgba(178, 227, 95, 0.15)', ink: '#142004', glow: 'rgba(178, 227, 95, 0.34)' },
  { name: '天蓝', main: '#77bcff', soft: 'rgba(119, 188, 255, 0.16)', ink: '#061b33', glow: 'rgba(119, 188, 255, 0.38)' },
];

export function colorForSeat(seatIndex: number): PlayerColor {
  return PLAYER_COLORS[((seatIndex % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length];
}

/** 生成内联 CSS 变量，供 --pc / --pc-soft / --pc-ink / --pc-glow 使用。 */
export function colorVars(seatIndex: number): string {
  const color = colorForSeat(seatIndex);
  return `--pc:${color.main};--pc-soft:${color.soft};--pc-ink:${color.ink};--pc-glow:${color.glow};`;
}

export function initialOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  // 默认名「玩家1」「玩家2」只取编号部分，避免所有人的棋子都是「玩」。
  const withoutPrefix = trimmed.replace(/^玩家\s*/, '');
  const source = withoutPrefix || trimmed;
  return Array.from(source)[0] ?? '?';
}

export type TokenSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export function tokenMarkup(
  name: string,
  seatIndex: number,
  options: { size?: TokenSize; self?: boolean; extraClass?: string; title?: string } = {},
): string {
  const { size = 'md', self = false, extraClass = '', title } = options;
  const label = title ?? name;
  return `<span class="token token--${size}${self ? ' token--self' : ''}${extraClass ? ` ${extraClass}` : ''}" style="${colorVars(seatIndex)}" title="${escapeHtml(label)}" aria-hidden="true">${escapeHtml(initialOf(name))}</span>`;
}
