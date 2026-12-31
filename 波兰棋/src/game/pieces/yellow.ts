import { createBlueStyleDefinitions } from './blue';
import type { PieceDefinition } from '../core/types';

/**
 * 黄方正式棋子规则尚未录入。
 * 现阶段提供“黄方测试阵营”：使用与蓝方相同的 12 种棋子蓝图、独立定义 ID、
 * 位于棋盘上侧并向行号减少的方向前进，用于验证双方向、镜像对局与完整交互。
 * 正式黄方规则到位后，只需替换本文件的定义与初始布局，无需改动引擎或棋盘组件。
 */
export const YELLOW_TEST_PIECE_DEFINITIONS: PieceDefinition[] = createBlueStyleDefinitions(
  'yellow',
  { testOnly: true },
);
