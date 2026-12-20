import { describe, expect, it } from 'vitest';
import {
  CHANGELOG,
  CURRENT_VERSION,
  RULES_VERSION,
  latestChangelog,
  type ChangeCategory,
} from '../src/ui/changelog';

function versionParts(version: string): number[] {
  return version
    .replace(/^v/i, '')
    .split('.')
    .map((part) => Number(part));
}

function compareVersion(a: string, b: string): number {
  const pa = versionParts(a);
  const pb = versionParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const CATEGORIES: ChangeCategory[] = ['规则', '体验', 'AI', '美术', '工程'];

describe('版本更新日志', () => {
  it('当前版本为 v1.1，位于日志最上方，并保留 v1.0 初版记录', () => {
    expect(CURRENT_VERSION).toBe('v1.1');
    expect(RULES_VERSION).toBe('v1.0');
    expect(CHANGELOG.length).toBeGreaterThanOrEqual(2);
    expect(CHANGELOG[0].version).toBe('v1.1');
    expect(CHANGELOG[0].tag).toBe('当前版本');
    expect(latestChangelog()).toBe(CHANGELOG[0]);
    expect(CHANGELOG.some((entry) => entry.version === 'v1.0')).toBe(true);
    expect(CHANGELOG.filter((entry) => entry.version === 'v1.0')[0].tag).toBe('初版');
    expect(new Set(CHANGELOG.map((entry) => entry.version)).size).toBe(CHANGELOG.length);
  });

  it('版本按新到旧排列，每条记录都有标题、摘要与非空改动条目', () => {
    for (let i = 1; i < CHANGELOG.length; i += 1) {
      expect(compareVersion(CHANGELOG[i - 1].version, CHANGELOG[i].version)).toBeGreaterThan(0);
    }
    for (const entry of CHANGELOG) {
      expect(entry.date.trim().length).toBeGreaterThan(0);
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.summary.trim().length).toBeGreaterThan(0);
      expect(entry.changes.length).toBeGreaterThan(0);
      for (const change of entry.changes) {
        expect(CATEGORIES).toContain(change.category);
        expect(change.text.trim().length).toBeGreaterThan(4);
      }
    }
  });

  it('v1.1 记录覆盖本版关键改动：规则更新、单人提示、规则手札、AI 难度与更名美术', () => {
    const text = latestChangelog()
      .changes.map((change) => change.text)
      .join('\n');
    expect(text).toContain('查行列');
    expect(text).toContain('死斗中不能进行搜区和查行列');
    expect(text).toContain('AI 已全部行动完毕');
    expect(text).toContain('规则手札');
    expect(text).toContain('简单 / 普通 / 困难');
    expect(text).toContain('雾里棋');
    expect(text).toContain('版本更新日志');
  });
});
