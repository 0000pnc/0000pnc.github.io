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
  { name: '灯金', main: '#f2c879', soft: 'rgba(242, 200, 121, 0.16)', ink: '#231703', glow: 'rgba(242, 200, 121, 0.44)' },
  { name: '雾青', main: '#5fd6c4', soft: 'rgba(95, 214, 196, 0.15)', ink: '#03221e', glow: 'rgba(95, 214, 196, 0.4)' },
  { name: '丹砂', main: '#ff9188', soft: 'rgba(255, 145, 136, 0.15)', ink: '#2c0a08', glow: 'rgba(255, 145, 136, 0.38)' },
  { name: '暮紫', main: '#b9a4ff', soft: 'rgba(185, 164, 255, 0.16)', ink: '#180d35', glow: 'rgba(185, 164, 255, 0.4)' },
  { name: '松绿', main: '#b8e07a', soft: 'rgba(184, 224, 122, 0.15)', ink: '#162205', glow: 'rgba(184, 224, 122, 0.36)' },
  { name: '霜蓝', main: '#8cc9ff', soft: 'rgba(140, 201, 255, 0.16)', ink: '#082038', glow: 'rgba(140, 201, 255, 0.4)' },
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

/**
 * 同格堆叠棋子/标记的布局变量：按数量选择尽量接近正方形的 cols × rows 网格，
 * 让每个棋子在同一格内按可用空间自动缩小，避免第 3 枚起被挤出格或裁掉。
 * 返回可直接放进 style 属性的 CSS 变量串。
 */
export function stackGridStyle(
  count: number,
  options: { maxTokenPx?: number; maxFontPx?: number } = {},
): string {
  const n = Math.max(1, Math.floor(count));
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const fontFactor = Math.round((42 / cols) * 10) / 10;
  const parts = [`--stack-cols:${cols}`, `--stack-rows:${rows}`, `--stack-font-factor:${fontFactor}`];
  if (options.maxTokenPx !== undefined) parts.push(`--stack-token-max:${options.maxTokenPx}px`);
  if (options.maxFontPx !== undefined) parts.push(`--stack-font-max:${options.maxFontPx}px`);
  return parts.join(';');
}

export function tokenMarkup(
  name: string,
  seatIndex: number,
  options: {
    size?: TokenSize;
    self?: boolean;
    extraClass?: string;
    title?: string;
    /** 只保留棋子外观与提示，不显示文字（用于规则技能演示中的“你 / 对”占位棋子）。 */
    hideText?: boolean;
  } = {},
): string {
  const { size = 'md', self = false, extraClass = '', title, hideText = false } = options;
  const label = title ?? name;
  return `<span class="token token--${size}${self ? ' token--self' : ''}${extraClass ? ` ${extraClass}` : ''}" style="${colorVars(seatIndex)}" title="${escapeHtml(label)}" aria-hidden="true">${hideText ? '' : escapeHtml(initialOf(name))}</span>`;
}
