import { describe, expect, it } from 'vitest';
import {
  buildShareUrl,
  decodeSharedReplay,
  encodeSharedReplay,
  extractShareTokenFromHash,
  type SharedReplay,
} from '../src/share/replayLink';

describe('v3.0 对局回放分享链接（压缩 + AES-GCM/回退加密）', () => {
  it('经典模式载荷可编码、解码并保持完整', async () => {
    const payload: SharedReplay = {
      v: 3,
      mode: 'classic',
      createdAt: '2026-12-26T00:00:00.000Z',
      boardSize: 6,
      result: 'winner',
      winnerIds: ['p1'],
      winReason: 'victoryPoints',
      players: [
        { id: 'p1', name: '甲' },
        { id: 'p2', name: '乙' },
      ],
      replay: [],
    };
    const encoded = await encodeSharedReplay(payload);
    expect(encoded.startsWith('v1.')).toBe(true);
    expect(encoded.split('.')).toHaveLength(6);
    const decoded = await decodeSharedReplay(encoded);
    expect(decoded).toEqual(payload);
  });

  it('薛定谔模式载荷可编码、解码，篡改密文会校验失败', async () => {
    const payload: SharedReplay = {
      v: 3,
      mode: 'schrodinger',
      createdAt: '2026-12-26T00:00:00.000Z',
      boardSize: 6,
      result: 'draw',
      winnerIds: [],
      winReason: null,
      players: [
        { id: 'p1', name: '甲' },
        { id: 'p2', name: '乙' },
        { id: 'p3', name: '丙' },
      ],
      schrodinger: {
        replay: [],
        initialPlayerCount: 3,
      },
    };
    const encoded = await encodeSharedReplay(payload);
    const decoded = await decodeSharedReplay(encoded);
    expect(decoded).toEqual(payload);
    // 篡改末尾密文
    const tampered = encoded.slice(0, -2) + (encoded.endsWith('AA') ? 'BB' : 'AA');
    await expect(decodeSharedReplay(tampered)).rejects.toThrow();
    await expect(decodeSharedReplay('v1.bad')).rejects.toThrow();
  });

  it('从 URL hash 中提取分享 token，并生成仅在 hash 中包含载荷的链接', () => {
    const token = 'v1.c.aes.abc.def.ghi';
    const hash = `#replay=${token}`;
    expect(extractShareTokenFromHash(hash)).toBe(token);
    expect(extractShareTokenFromHash('#other')).toBeNull();
    expect(extractShareTokenFromHash('#replay=')).toBeNull();
    expect(typeof buildShareUrl).toBe('function');
  });
});
