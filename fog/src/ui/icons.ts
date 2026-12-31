/** 内联 SVG 图标集，避免额外图标依赖，离线也能正常显示。 */

import type { SkillId } from '../engine/state';

const ICON_PATHS = {
  le: `
    <path d="M5 14.5c0-1.7.9-3.2 1.2-5.1C6.5 7 7.6 4 9.8 4c1.7 0 2.7 1.5 2.7 3.4 0 2.7-1.6 4.6-1.6 7.1v.5a2.45 2.45 0 0 1-4.9 0Z"/>
    <path d="M19 19.5c0-1.7-.9-3.2-1.2-5.1-.3-2.4-1.4-5.4-3.6-5.4-1.7 0-2.7 1.5-2.7 3.4 0 2.7 1.6 4.6 1.6 7.1v.5a2.45 2.45 0 0 0 4.9 0Z"/>
    <path d="M4.5 17h5"/><path d="M14.5 8h5"/>
  `,
  walkTwo: `
    <path d="m4 17 5-5-5-5"/><path d="m11 17 5-5-5-5"/><path d="M20 6v12"/>
  `,
  searchArea: `
    <path d="M3 6.5 9 3l6 3 6-3v14.5l-6 3-6-3-6 3V6.5Z"/>
    <path d="M9 3v14.5"/><path d="M15 6v14.5"/>
    <circle cx="12" cy="11" r="1.3" fill="currentColor" stroke="none"/>
  `,
  normalAttack: `
    <circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.2"/>
    <path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>
  `,
  inspectLine: `
    <path d="M3 6h18M3 12h8M3 18h6"/>
    <circle cx="16" cy="15" r="4"/><path d="m19 18 3 3"/>
  `,
  shout: `
    <path d="M3 10v4a1 1 0 0 0 1 1h2l4 3V6L6 9H4a1 1 0 0 0-1 1Z"/>
    <path d="M13 8.5a5 5 0 0 1 0 7M16.5 6a8.5 8.5 0 0 1 0 12M20 3.5a12 12 0 0 1 0 17"/>
  `,
  flashlight: `
    <path d="M8 2h8l-1.5 6h-5L8 2Z"/><path d="M9.5 8v5.5a2.5 2.5 0 0 0 5 0V8"/>
    <path d="M12 16v3"/><path d="M10 21h4"/><path d="M19 5h2M17.5 8.5l1.5 1.5"/>
  `,
  heavyStrike: `
    <path d="m15 12-8.5 8.5a2.12 2.12 0 0 1-3-3L12 9"/>
    <path d="M17.64 15 22 10.64"/>
    <path d="m20.91 11.7-1.25-1.25a3.5 3.5 0 0 1-.93-2.25v-.86L16.01 4.6a5.56 5.56 0 0 0-3.94-1.64H9l.92.82A6.18 6.18 0 0 1 12 8.4v1.56l2 2h2.47l2.26 1.91"/>
  `,
  goldenBlade: `
    <path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="m13 19 6-6"/>
    <path d="m16 16 4 4"/><path d="m19 21 2-2"/>
  `,
  bow: `
    <path d="M5 19 19 5"/><path d="M13 5h6v6"/><path d="m3 21 3-1-2-2-1 3Z"/>
    <path d="M8.5 8.5a6 6 0 0 0 7 7"/>
  `,
  curse: `
    <path d="M12 2a8 8 0 0 0-8 8c0 2.5 1.1 4.5 3 6v3a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-3c1.9-1.5 3-3.5 3-6a8 8 0 0 0-8-8Z"/>
    <circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/>
    <circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/>
    <path d="M10 18v3M14 18v3"/>
  `,
  footStrength: `
    <path d="M3 8h11a3 3 0 1 0-3-3"/><path d="M3 12h15a3 3 0 1 1-3 3"/><path d="M3 16h7"/>
  `,
  sprint: `
    <path d="m9 6 5 6-5 6"/><path d="m15 6 5 6-5 6"/><path d="M2 9h4M2 15h4"/>
  `,
  stun: `
    <circle cx="11" cy="13" r="8"/><path d="M11 9a4 4 0 1 1-4 4"/>
    <path d="m19 2 .9 2.1L22 5l-2.1.9L19 8l-.9-2.1L16 5l2.1-.9L19 2Z"/>
  `,
  spikes: `
    <path d="M12 2 14.6 9.4 22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6L12 2Z"/>
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>
  `,
  crush: `
    <path d="M12 3v13"/><path d="m7 11 5 5 5-5"/><path d="M4 21h16"/><path d="M8 3h8"/>
  `,
  finisher: `
    <path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/>
    <path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>
  `,
  invincible: `
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>
  `,
  domain: `
    <rect x="3" y="3" width="18" height="18" rx="3"/><rect x="7.5" y="7.5" width="9" height="9" rx="1.5"/>
    <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>
  `,
  returnSpear: `
    <path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v5"/><path d="m17 17 3 3 3-3"/>
  `,
  stealth: `
    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19"/>
    <path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 8 10 8a9.74 9.74 0 0 0 5.39-1.61"/>
    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="m2 2 20 20"/>
  `,
  craftStaff: `
    <path d="M7 21V8"/><path d="M5 8h4"/><path d="M7 8V4"/>
    <circle cx="7" cy="3.2" r="1.4"/><path d="M13 21v-7l4-2"/><path d="M15 21h4"/>
  `,
  dismantleStaff: `
    <path d="M7 21V8"/><path d="M5 8h4"/><path d="M7 8V4"/>
    <circle cx="7" cy="3.2" r="1.4"/><path d="m14 13 6 6M20 13l-6 6"/><path d="M13 21h8"/>
  `,
  lock: `
    <rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>
    <circle cx="12" cy="16" r="1.2" fill="currentColor" stroke="none"/>
  `,
  referee: `
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>
  `,
  eye: `
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>
  `,
  play: `<path d="m7 4 13 8-13 8V4Z"/>`,
  pause: `<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>`,
  restart: `<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>`,
  close: `<path d="M18 6 6 18M6 6l12 12"/>`,
  crown: `<path d="m2 7 5 4 5-7 5 7 5-4-2 12H4L2 7Z"/><path d="M4 19h16"/>`,
  check: `<path d="m5 12 4 4L19 6"/>`,
  info: `<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".8" fill="currentColor" stroke="none"/>`,
  history: `<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3.2 2"/>`,
  alert: `<path d="M10.3 3.7 2.4 17a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.7a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><circle cx="12" cy="17" r=".8" fill="currentColor" stroke="none"/>`,
  arrowRight: `<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>`,
  users: `
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
    <path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>
  `,
  grid: `<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>`,
  shield: `<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>`,
  sparkles: `
    <path d="m12 3-1.9 5.1L5 10l5.1 1.9L12 17l1.9-5.1L19 10l-5.1-1.9L12 3Z"/>
    <path d="M5 3v4M3 5h4M19 17v4M17 19h4"/>
  `,
  chevronRight: `<path d="m9 18 6-6-6-6"/>`,
  minus: `<path d="M5 12h14"/>`,
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function icon(name: IconName, className = ''): string {
  return `<svg class="icon${className ? ` ${className}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name]}</svg>`;
}

export const SKILL_ICONS: Record<SkillId, IconName> = {
  flashlight: 'flashlight',
  heavyStrike: 'heavyStrike',
  goldenBlade: 'goldenBlade',
  bow: 'bow',
  curse: 'curse',
  footStrength: 'footStrength',
  sprint: 'sprint',
  stun: 'stun',
  spikes: 'spikes',
  crush: 'crush',
  finisher: 'finisher',
  invincible: 'invincible',
  domain: 'domain',
  returnSpear: 'returnSpear',
  stealth: 'stealth',
  craftStaff: 'craftStaff',
  dismantleStaff: 'dismantleStaff',
};
