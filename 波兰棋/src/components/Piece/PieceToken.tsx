import type { PieceInstance } from '../../game/core/types';
import { getDefinition } from '../../game/pieces/definitions';
import Countryball from './Countryball';

interface PieceTokenProps {
  piece: PieceInstance;
  small?: boolean;
}

/**
 * 棋盘上的波兰球棋子。
 * 球体使用所属阵营对应的国旗与配饰；底部的圆形底座颜色由座位（蓝方 / 黄方席位）决定，
 * 因此在同阵营测试模式下也能一眼区分双方。
 */
export default function PieceToken({ piece, small = false }: PieceTokenProps) {
  const definition = getDefinition(piece.definitionId);

  const classes = [
    'piece-token',
    small ? 'piece-token--small' : '',
    definition.isKing ? 'piece-token--king' : '',
    definition.role === 'fused' ? 'piece-token--fused' : '',
    definition.role === 'transformed' ? 'piece-token--transformed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      className={classes}
      data-faction={definition.faction}
      data-owner={piece.owner}
      data-country={definition.country}
      data-role={definition.role}
      aria-hidden="true"
    >
      <Countryball
        country={definition.country}
        isKing={definition.isKing}
        role={definition.role}
      />
    </span>
  );
}
