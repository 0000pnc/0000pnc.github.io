import type { FactionId, GameSetup, GameState, PlayerId } from '../core/types';
import { createInitialState } from '../core/state';

export { createInitialState };

export interface SetupOptions {
  blueFaction?: FactionId;
  yellowFaction?: FactionId;
  allowSameFaction?: boolean;
  startingPlayer?: PlayerId;
}

/** 默认对局：蓝方席位使用蓝色阵营，黄方席位使用黄色测试阵营。 */
export function createSetup(options: SetupOptions = {}): GameSetup {
  return {
    players: {
      blue: { name: '蓝方', faction: options.blueFaction ?? 'blue' },
      yellow: { name: '黄方', faction: options.yellowFaction ?? 'yellow' },
    },
    allowSameFaction: options.allowSameFaction ?? false,
    startingPlayer: options.startingPlayer,
  };
}

export function createDefaultGame(
  options: SetupOptions = {},
  rng: () => number = Math.random,
): GameState {
  return createInitialState(createSetup(options), rng);
}
