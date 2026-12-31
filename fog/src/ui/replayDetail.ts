/** 回放步骤详情独立弹窗（经典 / 薛定谔 / 制杖回放共用）。 */

import type { AiDifficulty } from '../engine/state';
import { escapeHtml } from './dom';
import { icon } from './icons';

export function replayDifficultyLabel(difficulty: AiDifficulty | undefined): string {
  if (difficulty === 'easy') return '简单';
  if (difficulty === 'hard') return '困难';
  if (difficulty === 'normal') return '普通';
  return '';
}

/** 回放/观战中的玩家类型文本：人类 / AI · 简单/普通/困难。 */
export function replayPlayerTypeLabel(
  isAi: boolean | undefined,
  aiDifficulty?: AiDifficulty,
): string {
  if (isAi === undefined) return '未知';
  if (!isAi) return '人类';
  const label = replayDifficultyLabel(aiDifficulty);
  return label ? `AI · ${label}` : 'AI';
}

export type ReplayDetailData = {
  stepIndex: number;
  total: number;
  kindLabel: string;
  kindClass: string;
  actorName: string;
  actorType?: string;
  label: string;
  detail: string;
  snapshotHtml?: string;
};

export function renderReplayDetailModal(data: ReplayDetailData): string {
  return `
    <div class="modal-backdrop replay-detail-backdrop" data-action="replay-detail-backdrop">
      <div class="modal replay-detail-modal" role="dialog" aria-modal="true" aria-labelledby="replay-detail-title">
        <header class="replay-detail-head">
          <div class="replay-detail-head-main">
            <span class="eyebrow">${icon('history')} 操作详情 · 第 ${data.stepIndex + 1} / ${data.total} 步</span>
            <h2 id="replay-detail-title">
              ${escapeHtml(data.actorName)}
              ${data.actorType ? `<em class="replay-player-type">${escapeHtml(data.actorType)}</em>` : ''}
            </h2>
            <div class="replay-detail-sub">
              <em class="replay-kind replay-kind--${data.kindClass}">${escapeHtml(data.kindLabel)}</em>
              <span class="replay-step-card-label">${escapeHtml(data.label)}</span>
            </div>
          </div>
          <button
            type="button"
            class="icon-btn"
            data-action="close-replay-detail"
            data-focus-key="close-replay-detail"
            aria-label="关闭操作详情"
            title="关闭（Esc）"
          >${icon('close')}</button>
        </header>
        <div class="replay-detail-body">
          <section class="replay-detail-section">
            <div class="section-label"><span>完整操作结果</span><small>公开日志与裁判记录</small></div>
            <p class="replay-detail-text">${escapeHtml(data.detail)}</p>
          </section>
          ${
            data.snapshotHtml
              ? `<section class="replay-detail-section">
                  <div class="section-label"><span>本步结束后状态</span><small>与回放右侧信息一致</small></div>
                  <div class="table-scroll replay-detail-table-scroll">${data.snapshotHtml}</div>
                </section>`
              : ''
          }
        </div>
        <footer class="replay-detail-foot">
          <button type="button" class="btn btn-primary" data-action="close-replay-detail" data-focus-key="close-replay-detail-primary">关闭详情 ${icon('check')}</button>
        </footer>
      </div>
    </div>
  `;
}
