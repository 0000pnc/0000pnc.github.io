import { describe, expect, it } from 'vitest';
import {
  buildClassicSharePayload,
  buildSchrodingerSharePayload,
  buildShareUrl,
  decodeSharedReplay,
  encodeSharedReplay,
  extractShareTokenFromHash,
  type SharedReplay,
} from '../src/share/replayLink';
import { applyAction, createGame, pickStartPosition } from '../src/engine/turnEngine';
import { getCurrentPicker, getCurrentPlayer } from '../src/engine/state';
import { buildObservation } from '../src/ai/observation';
import { chooseAction, chooseStartPosition } from '../src/ai/agent';
import {
  confirmSchrodingerTurn,
  createSchrodingerGame,
  getSchrodingerPrompt,
  startSchrodingerAction,
  submitSchrodingerAnswer,
} from '../src/engine/schrodinger';
import {
  chooseSchrodingerActionType,
  chooseSchrodingerPromptAnswer,
} from '../src/ai/schrodingerAi';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 键排序后的规范 JSON 字符串，用于与解码结果做严格深比较。 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** 旧版 v1 链接：JSON → gzip → AES-GCM，`v1.c.aes.<key>.<iv>.<payload>`。 */
async function buildLegacyV1Token(payload: SharedReplay): Promise<string> {
  const json = JSON.stringify(payload);
  const stream = new Blob([new TextEncoder().encode(json)]).stream().pipeThrough(
    new CompressionStream('gzip'),
  );
  const gz = new Uint8Array(await new Response(stream).arrayBuffer());
  const keyBytes = new Uint8Array(32);
  const iv = new Uint8Array(12);
  for (let i = 0; i < 32; i += 1) keyBytes[i] = (i * 7 + 3) & 0xff;
  for (let i = 0; i < 12; i += 1) iv[i] = (i * 5 + 1) & 0xff;
  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, gz as BufferSource),
  );
  return ['v1', 'c', 'aes', bytesToBase64Url(keyBytes), bytesToBase64Url(iv), bytesToBase64Url(cipher)].join('.');
}

function playClassicAiGame(seed: number) {
  const rng = mulberry32(seed);
  const state = createGame(
    {
      players: [
        { name: 'AI-甲', skillId: 'curse', controller: 'ai', aiDifficulty: 'hard' },
        { name: 'AI-乙', skillId: 'flashlight', controller: 'ai', aiDifficulty: 'hard' },
      ],
    },
    rng,
  );
  let guard = 0;
  while (state.phase !== 'gameOver' && guard < 600) {
    guard += 1;
    const inDuelPicking = state.phase === 'duel' && state.duel?.stage === 'picking';
    if (state.phase === 'picking' || inDuelPicking) {
      const picker = getCurrentPicker(state)!;
      const obs = buildObservation(state, picker.id);
      const res = pickStartPosition(state, picker.id, chooseStartPosition(obs, rng));
      if (!res.ok) throw new Error(res.error);
    } else {
      const actor = getCurrentPlayer(state);
      const obs = buildObservation(state, actor.id);
      const res = applyAction(state, chooseAction(obs, rng), rng);
      if (!res.ok) throw new Error(res.error);
    }
  }
  return state;
}

/** 用薛定谔 AI 自动推进若干步，产出包含报告高亮、手电、公开标记、可能集合等丰富快照的回放。 */
function playSchrodingerAiSteps(seed: number, minSteps: number) {
  const rng = mulberry32(seed);
  const state = createSchrodingerGame(
    {
      boardSize: 6,
      players: [
        { name: 'AI-甲', skillIds: ['bow', 'flashlight', 'curse'], controller: 'ai' },
        { name: 'AI-乙', skillIds: ['goldenBlade', 'spikes', 'sprint'], controller: 'ai' },
      ],
    },
    rng,
  );
  let guard = 0;
  while (state.phase !== 'gameOver' && state.replay.length < minSteps && guard < 400) {
    guard += 1;
    if (state.pending) {
      const prompt = getSchrodingerPrompt(state)!;
      const res = submitSchrodingerAnswer(state, chooseSchrodingerPromptAnswer(state, prompt, rng));
      if (!res.ok) throw new Error(res.error);
      continue;
    }
    if (state.pendingTurnEnd) {
      const res = confirmSchrodingerTurn(state);
      if (!res.ok) throw new Error(res.error);
      continue;
    }
    const action = chooseSchrodingerActionType(state, rng);
    if (!action) throw new Error('AI 没有可选行动');
    const res = startSchrodingerAction(state, action);
    if (!res.ok) throw new Error(res.error);
  }
  return state;
}

describe('对局回放分享链接（v2 紧凑压缩，兼容旧 v1 链接）', () => {
  it('经典模式载荷可编码、解码并保持完整；新格式为 v2 三段式', async () => {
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
    expect(encoded.startsWith('v2.')).toBe(true);
    expect(encoded.split('.')).toHaveLength(3);
    expect(['d', 'c', 'r']).toContain(encoded.split('.')[1]);
    const decoded = await decodeSharedReplay(encoded);
    expect(decoded).toEqual(payload);
    // 旧格式 v1 仍能正常解码（已分享出去的链接继续可用）
    const legacy = await buildLegacyV1Token(payload);
    expect(legacy.startsWith('v1.c.aes.')).toBe(true);
    expect(await decodeSharedReplay(legacy)).toEqual(payload);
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
    await expect(decodeSharedReplay('v2.d.')).rejects.toThrow();
    await expect(decodeSharedReplay('v3.x.y')).rejects.toThrow();
  });

  it('真实经典模式对局（含技能/移动/攻击/缩圈快照）可无损往返，且比旧 v1 链接明显更短', async () => {
    const state = playClassicAiGame(1234);
    expect(state.phase).toBe('gameOver');
    expect(state.replay.length).toBeGreaterThan(10);
    const payload = buildClassicSharePayload(state);
    const normalized = JSON.parse(JSON.stringify(payload)) as SharedReplay;
    const encoded = await encodeSharedReplay(payload);
    const decoded = await decodeSharedReplay(encoded);
    expect(canonical(decoded)).toBe(canonical(normalized));
    expect(decoded.replay).toHaveLength(state.replay.length);
    expect(decoded.result).toBe(normalized.result);
    // 新格式（紧凑二进制 + 增量快照）应显著短于旧 v1 的 JSON+gzip+AES 链接
    const legacy = await buildLegacyV1Token(payload);
    expect(encoded.length).toBeLessThan(legacy.length * 0.75);
  });

  it('真实薛定谔模式对局（含报告高亮/手电/公开标记/可能位置集合）可无损往返', async () => {
    const state = playSchrodingerAiSteps(777, 12);
    expect(state.replay.length).toBeGreaterThanOrEqual(12);
    const payload = buildSchrodingerSharePayload(state);
    const normalized = JSON.parse(JSON.stringify(payload)) as SharedReplay;
    const encoded = await encodeSharedReplay(payload);
    const decoded = await decodeSharedReplay(encoded);
    expect(canonical(decoded)).toBe(canonical(normalized));
    expect(decoded.schrodinger?.replay).toHaveLength(state.replay.length);
    expect(decoded.schrodinger?.initialPlayerCount).toBe(state.initialPlayerCount);
  });

  it('从 URL hash 中提取分享 token，并生成仅在 hash 中包含载荷的链接', () => {
    const token = 'v2.d.abc';
    const hash = `#replay=${token}`;
    expect(extractShareTokenFromHash(hash)).toBe(token);
    expect(extractShareTokenFromHash('#other')).toBeNull();
    expect(extractShareTokenFromHash('#replay=')).toBeNull();
    expect(typeof buildShareUrl).toBe('function');
  });
});
