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

const CATEGORIES: ChangeCategory[] = ['规则', '体验', '美术'];

function entryText(version: string): string {
  return CHANGELOG.find((entry) => entry.version === version)!
    .changes.map((change) => change.text)
    .join('\n');
}

describe('版本更新日志', () => {
  it('当前版本为 v3.0，位于日志最上方，并保留 v2.2 / v2.1 / v2.0 / v1.5 / v1.4 / v1.3 ~ v1.0 历史记录', () => {
    expect(CURRENT_VERSION).toBe('v3.0');
    expect(RULES_VERSION).toBe('v1.0');
    expect(CHANGELOG.length).toBeGreaterThanOrEqual(10);
    expect(CHANGELOG[0].version).toBe('v3.0');
    expect(CHANGELOG[0].tag).toBe('当前版本');
    expect(latestChangelog()).toBe(CHANGELOG[0]);

    const v22 = CHANGELOG.find((entry) => entry.version === 'v2.2');
    expect(v22).toBeDefined();
    expect(v22?.tag).toBe('上一版本');

    const v21 = CHANGELOG.find((entry) => entry.version === 'v2.1');
    expect(v21).toBeDefined();
    expect(v21?.tag).toBe('历史版本');

    const v20 = CHANGELOG.find((entry) => entry.version === 'v2.0');
    expect(v20).toBeDefined();
    expect(v20?.tag).toBe('历史版本');

    const v15 = CHANGELOG.find((entry) => entry.version === 'v1.5');
    expect(v15).toBeDefined();
    expect(v15?.tag).toBe('历史版本');

    const v14 = CHANGELOG.find((entry) => entry.version === 'v1.4');
    expect(v14).toBeDefined();
    expect(v14?.tag).toBe('历史版本');

    const v13 = CHANGELOG.find((entry) => entry.version === 'v1.3');
    expect(v13).toBeDefined();
    expect(v13?.tag).toBe('历史版本');

    const v12 = CHANGELOG.find((entry) => entry.version === 'v1.2');
    expect(v12).toBeDefined();
    expect(v12?.tag).toBe('早期版本');

    const v11 = CHANGELOG.find((entry) => entry.version === 'v1.1');
    expect(v11).toBeDefined();
    expect(v11?.tag).toBe('旧版本');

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
      expect(entry.changes.length).toBeLessThanOrEqual(8);
      for (const change of entry.changes) {
        expect(CATEGORIES).toContain(change.category);
        expect(change.text.trim().length).toBeGreaterThan(4);
        expect(change.text.length).toBeLessThanOrEqual(140);
        expect(['AI', '工程']).not.toContain(change.category);
      }
    }
  });

  it('各版本日志保留简洁的玩家向关键改动，不包含 AI 或技术实现条目', () => {
    const v30Text = entryText('v3.0');
    expect(v30Text).toContain('薛定谔模式');
    expect(v30Text).toContain('可能位置集合');
    expect(v30Text).toContain('缩圈');
    expect(v30Text).toContain('4×4');
    expect(v30Text).toContain('手动报告');
    expect(v30Text).toContain('报告信息框');
    expect(v30Text).toContain('分享');
    expect(v30Text).toContain('#replay=');
    expect(v30Text).toContain('性能优化');
    expect(v30Text).toContain('滚动');
    expect(v30Text).not.toContain('AI');
    expect(v30Text).not.toContain('测试');
    expect(v30Text).not.toContain('工程');

    const v22Text = entryText('v2.2');
    expect(v22Text).toContain('调试模式');
    expect(v22Text).toContain('裁判面板');
    expect(v22Text).toContain('连续行动');
    expect(v22Text).toContain('非调试模式');
    expect(v22Text).toContain('确认结束回合');
    expect(v22Text).toContain('尖刺');
    expect(v22Text).toContain('弓箭');
    expect(v22Text).toContain('诅咒');
    expect(v22Text).toContain('紫色');
    expect(v22Text).toContain('演示');
    expect(v22Text).toContain('回放');
    expect(v22Text).not.toContain('AI');
    expect(v22Text).not.toContain('测试');
    expect(v22Text).not.toContain('工程');

    const v21Text = entryText('v2.1');
    expect(v21Text).toContain('击杀奖励改为新增技能');
    expect(v21Text).toContain('原有技能全部保留');
    expect(v21Text).toContain('叠加次数');
    expect(v21Text).toContain('11 次');
    expect(v21Text).toContain('被动技能不可重复学习');
    expect(v21Text).toContain('足力健');
    expect(v21Text).toContain('2 次普通攻击');
    expect(v21Text).toContain('补刀');
    expect(v21Text).toContain('眩晕');
    expect(v21Text).toContain('刷新为 2');
    expect(v21Text).toContain('晕动晕动动');
    expect(v21Text).toContain('4 个胜利点数');
    expect(v21Text).toContain('行进路线');
    expect(v21Text).toContain('手电演示');
    expect(v21Text).toContain('对局回放');
    expect(v21Text).toContain('动态效果');
    expect(v21Text).toContain('纵向滚动');
    expect(v21Text).toContain('原地更新');
    expect(v21Text).not.toContain('AI');
    expect(v21Text).not.toContain('测试');
    expect(v21Text).not.toContain('工程');

    const v20Text = entryText('v2.0');
    expect(v20Text).toContain('走 2 步');
    expect(v20Text).toContain('出发格');
    expect(v20Text).toContain('呐喊');
    expect(v20Text).toContain('3 点');
    expect(v20Text).toContain('击杀奖励');
    expect(v20Text).toContain('替换当前技能并重置次数');
    expect(v20Text).toContain('被动技能不可重复学习');
    expect(v20Text).toContain('战斗动态效果');
    expect(v20Text).toContain('闪黑屏');
    // v2.1 才调整的规则不应提前写回 v2.0，保持规则发展连续。
    expect(v20Text).not.toContain('叠加次数');
    expect(v20Text).not.toContain('2 次普通攻击');
    expect(v20Text).not.toContain('刷新为 2');
    expect(v20Text).not.toContain('4 个胜利点数');
    expect(v20Text).not.toContain('足力健');
    expect(v20Text).not.toContain('AI');
    expect(v20Text).not.toContain('测试');

    const v15 = CHANGELOG.find((entry) => entry.version === 'v1.5')!;
    expect(v15.title).toContain('偶数棋盘');
    const v15Text = entryText('v1.5');
    expect(v15Text).toContain('4~10 的偶数');
    expect(v15Text).toContain('4/6/8/10');
    expect(v15Text).toContain('6×6');
    expect(v15Text).not.toContain('动态视觉');
    expect(v15Text).not.toContain('AI');
    expect(v15Text).not.toContain('测试');

    const v14 = CHANGELOG.find((entry) => entry.version === 'v1.4')!;
    expect(v14.summary).toContain('动态视觉');
    const v14Text = entryText('v1.4');
    expect(v14Text).toContain('视觉动态化');
    expect(v14Text).toContain('减少动态效果');
    expect(v14Text).not.toContain('偶数');
    expect(v14Text).not.toContain('AI');
    expect(v14Text).not.toContain('测试');

    const v13Text = entryText('v1.3');
    expect(v13Text).toContain('棋盘大小');
    expect(v13Text).toContain('搜区');
    expect(v13Text).toContain('5 次');
    expect(v13Text).toContain('×');
    expect(v13Text).toContain('阵亡');
    expect(v13Text).toContain('只显示一轮');
    expect(v13Text).toContain('雾散');
    expect(v13Text).toContain('对局回放');
    expect(v13Text).toContain('原位更新');
    expect(v13Text).toContain('技能详情页');
    expect(v13Text).toContain('动态演示');
    expect(v13Text).toContain('左上');
    expect(v13Text).not.toContain('测试');
    expect(v13Text).not.toContain('工程');

    const v12Text = entryText('v1.2');
    expect(v12Text).toContain('裁判面板');
    expect(v12Text).toContain('对局回放');
    expect(v12Text).toContain('左侧栏');
    expect(v12Text).not.toContain('测试');

    const v11Text = entryText('v1.1');
    expect(v11Text).toContain('查行列');
    expect(v11Text).toContain('死斗');
    expect(v11Text).toContain('三档 AI 难度');
    expect(v11Text).toContain('规则手札');
    expect(v11Text).toContain('更新日志');
    expect(v11Text).toContain('雾里棋');
    expect(v11Text).not.toContain('selfExposure');
    expect(v11Text).not.toContain('测试');

    const v10Text = entryText('v1.0');
    expect(v10Text).toContain('15 种技能');
    expect(v10Text).toContain('2×2 死斗');
    expect(v10Text).toContain('隐藏信息');
    expect(v10Text).toContain('公开日志');
    expect(v10Text).toContain('隐私交接屏');
    expect(v10Text).toContain('夜局');
    expect(v10Text).not.toContain('测试');
    expect(v10Text).not.toContain('工程');
  });
});
