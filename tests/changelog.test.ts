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
  it('最近修订已整合为 v3.3 里程碑：v3.3（当前版本）、v3.2 / v3.1 / v2.0（历史版本）与 v1.0（初版）', () => {
    expect(CURRENT_VERSION).toBe('v3.3');
    expect(RULES_VERSION).toBe('v1.0');
    expect(CHANGELOG.map((entry) => entry.version)).toEqual(['v3.3', 'v3.2', 'v3.1', 'v2.0', 'v1.0']);
    expect(CHANGELOG.map((entry) => entry.tag)).toEqual([
      '当前版本',
      '历史版本',
      '历史版本',
      '历史版本',
      '初版',
    ]);
    expect(latestChangelog()).toBe(CHANGELOG[0]);
    expect(latestChangelog().version).toBe('v3.3');
    expect(new Set(CHANGELOG.map((entry) => entry.version)).size).toBe(CHANGELOG.length);
  });

  it('版本按新到旧排列，每条记录都有标题、摘要与非空改动条目，且条目简洁不超限', () => {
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

  it('整合后的各里程碑保留玩家向关键改动，不包含 AI 或技术实现条目', () => {
    const v33Text = entryText('v3.3');
    expect(v33Text).toContain('不能连续两次使用「了」');
    expect(v33Text).toContain('走 2 步');
    expect(v33Text).toContain('混合所有权');
    expect(v33Text).toContain('拆杖');
    expect(v33Text).toContain('对手领地叠杖开路');
    expect(v33Text).toContain('开局多样');
    expect(v33Text).toContain('相邻非角落制杖');
    expect(v33Text).toContain('自动缩小');
    expect(v33Text).toContain('回放');
    expect(v33Text).toContain('观战');
    expect(v33Text).toContain('薛定谔');
    expect(v33Text).toContain('新手教程');
    expect(v33Text).toContain('教程入口');
    expect(v33Text).toContain('雾中藏子');
    expect(v33Text).toContain('经典 23 课');
    expect(v33Text).toContain('薛定谔 21 课');
    expect(v33Text).toContain('制杖 8 课');
    expect(v33Text).toContain('所有普通操作');
    expect(v33Text).toContain('全部技能');
    expect(v33Text).toContain('死亡结算');
    expect(v33Text).toContain('多人模式');
    expect(v33Text).toContain('先看演示再亲手操作');
    expect(v33Text).toContain('反复进行教程');
    expect(v33Text).toContain('规则介绍');
    expect(v33Text).toContain('技能动画');
    expect(v33Text).toContain('搜区');
    expect(v33Text).toContain('查行列');
    expect(v33Text).toContain('从「你」发出');
    expect(v33Text).not.toContain('AI');
    expect(v33Text).not.toContain('测试');
    expect(v33Text).not.toContain('工程');

    const v32Text = entryText('v3.2');
    expect(v32Text).toContain('可能位置集合');
    expect(v32Text).toContain('诅咒');
    expect(v32Text).toContain('8×8/10×10');
    expect(v32Text).toContain('中心对称');
    expect(v32Text).toContain('详情');
    expect(v32Text).toContain('玩家类型');
    expect(v32Text).toContain('技能');
    expect(v32Text).toContain('血量');
    expect(v32Text).toContain('薛定谔模式');
    expect(v32Text).toContain('搜区');
    expect(v32Text).toContain('查行列');
    expect(v32Text).toContain('手电');
    expect(v32Text).toContain('制杖');
    expect(v32Text).toContain('结算');
    expect(v32Text).toContain('放慢');
    expect(v32Text).toContain('2×2');
    expect(v32Text).toContain('思考');
    expect(v32Text).toContain('阵亡');
    expect(v32Text).toContain('可行集合');
    expect(v32Text).toContain('缩圈');
    expect(v32Text).toContain('无敌');
    expect(v32Text).toContain('十字格');
    expect(v32Text).toContain('退路');
    expect(v32Text).toContain('1/初始人数');
    expect(v32Text).toContain('旧链接');
    expect(v32Text).toContain('反推');
    expect(v32Text).toContain('观战每步间隔缩短 0.5 秒');
    expect(v32Text).toContain('1 次普通攻击');
    expect(v32Text).toContain('回合提示');
    expect(v32Text).toContain('自对弈');
    expect(v32Text).toContain('多棋盘');
    expect(v32Text).toContain('公开攻击格');
    expect(v32Text).toContain('回合自动顺延');
    expect(v32Text).toContain('破除走位循环');
    expect(v32Text).toContain('领域按命中概率判断');
    expect(v32Text).toContain('待领奖励随死亡清除');
    expect(v32Text).not.toContain('新手教程');
    expect(v32Text).not.toContain('自动缩小');
    expect(v32Text).not.toContain('开局多样');
    expect(v32Text).toContain('终局僵局主动推进');
    expect(v32Text).not.toContain('AI');
    expect(v32Text).not.toContain('测试');
    expect(v32Text).not.toContain('工程');

    const v31Text = entryText('v3.1');
    expect(v31Text).toContain('薛定谔模式');
    expect(v31Text).toContain('可能位置集合');
    expect(v31Text).toContain('报告信息框');
    expect(v31Text).toContain('缩圈');
    expect(v31Text).toContain('4×4');
    expect(v31Text).toContain('制杖模式');
    expect(v31Text).toContain('3×3');
    expect(v31Text).toContain('拆杖');
    expect(v31Text).toContain('强制');
    expect(v31Text).toContain('高度');
    expect(v31Text).toContain('足力健');
    expect(v31Text).toContain('金刀');
    expect(v31Text).toContain('公开');
    expect(v31Text).toContain('回放');
    expect(v31Text).toContain('分享');
    expect(v31Text).toContain('#replay=');
    expect(v31Text).toContain('性能优化');
    expect(v31Text).toContain('滚动');
    expect(v31Text).not.toContain('AI');
    expect(v31Text).not.toContain('测试');
    expect(v31Text).not.toContain('工程');

    const v20Text = entryText('v2.0');
    expect(v20Text).toContain('呐喊');
    expect(v20Text).toContain('胜利点数');
    expect(v20Text).toContain('击杀奖励');
    expect(v20Text).toContain('叠加');
    expect(v20Text).toContain('调试模式');
    expect(v20Text).toContain('裁判面板');
    expect(v20Text).toContain('确认结束回合');
    expect(v20Text).toContain('尖刺');
    expect(v20Text).toContain('飞箭');
    expect(v20Text).toContain('紫色');
    expect(v20Text).toContain('诅咒');
    expect(v20Text).toContain('眩晕');
    expect(v20Text).toContain('刷新');
    expect(v20Text).toContain('演示');
    expect(v20Text).toContain('回放');
    expect(v20Text).not.toContain('AI');
    expect(v20Text).not.toContain('测试');
    expect(v20Text).not.toContain('工程');

    const v10Text = entryText('v1.0');
    expect(v10Text).toContain('15 种技能');
    expect(v10Text).toContain('2×2 死斗');
    expect(v10Text).toContain('隐私交接屏');
    expect(v10Text).toContain('4/6/8/10');
    expect(v10Text).toContain('偶数');
    expect(v10Text).toContain('雾散');
    expect(v10Text).toContain('回放');
    expect(v10Text).toContain('规则手札');
    expect(v10Text).toContain('三档');
    expect(v10Text).toContain('视觉动态化');
    expect(v10Text).toContain('减少动态效果');
    expect(v10Text).not.toContain('AI');
    expect(v10Text).not.toContain('测试');
    expect(v10Text).not.toContain('工程');
  });
});
