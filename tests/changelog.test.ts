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
  it('当前版本为 v1.3，位于日志最上方，并保留 v1.2、v1.1 与 v1.0 历史记录', () => {
    expect(CURRENT_VERSION).toBe('v1.3');
    expect(RULES_VERSION).toBe('v1.0');
    expect(CHANGELOG.length).toBeGreaterThanOrEqual(4);
    expect(CHANGELOG[0].version).toBe('v1.3');
    expect(CHANGELOG[0].tag).toBe('当前版本');
    expect(latestChangelog()).toBe(CHANGELOG[0]);

    const v12 = CHANGELOG.find((entry) => entry.version === 'v1.2');
    expect(v12).toBeDefined();
    expect(v12?.tag).toBe('上一版本');

    const v11 = CHANGELOG.find((entry) => entry.version === 'v1.1');
    expect(v11).toBeDefined();
    expect(v11?.tag).toBe('历史版本');

    const v10 = CHANGELOG.find((entry) => entry.version === 'v1.0');
    expect(v10).toBeDefined();
    expect(v10?.tag).toBe('初版');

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

  it('v1.3 记录本版关键改动，v1.2 / v1.1 / v1.0 保留各自历史记录', () => {
    const text = latestChangelog()
      .changes.map((change) => change.text)
      .join('\n');
    expect(text).toContain('棋盘大小');
    expect(text).toContain('4~10');
    expect(text).toContain('一局最多进行 5 次「搜区」');
    expect(text).toContain('非法目标不扣次数');
    expect(text).toContain('攻击提示');
    expect(text).toContain('阵亡');
    expect(text).toContain('只显示一轮');
    expect(text).toContain('雾散');
    expect(text).toContain('对局回放');
    expect(text).toContain('回放棋盘');
    expect(text).toContain('原位更新');
    expect(text).toContain('技能详情页');
    expect(text).toContain('动态演示');
    expect(text).toContain('重播动画');
    expect(text).toContain('死斗');
    expect(text).toContain('公开日志');
    expect(text).toContain('左上');
    expect(text).toContain('149 个用例');
    // 裁判面板隐藏后公开属于 v1.2 的改动，不应重复归入 v1.3。
    expect(text).not.toContain('隐藏裁判面板');

    const v12Text = CHANGELOG.find((entry) => entry.version === 'v1.2')!
      .changes.map((change) => change.text)
      .join('\n');
    expect(v12Text).toContain('隐藏裁判面板');
    expect(v12Text).toContain('裁判面板（公开复盘）');
    expect(v12Text).toContain('对局回放');
    expect(v12Text).toContain('左侧栏');
    expect(v12Text).toContain('133 个用例');
    expect(v12Text).not.toContain('棋盘大小');

    const v11Text = CHANGELOG.find((entry) => entry.version === 'v1.1')!
      .changes.map((change) => change.text)
      .join('\n');
    expect(v11Text).toContain('查行列');
    expect(v11Text).toContain('死斗中不能进行搜区和查行列');
    expect(v11Text).toContain('简单 / 普通 / 困难');
    expect(v11Text).toContain('雾里棋');
    expect(v11Text).toContain('128 个用例');
  });
});
