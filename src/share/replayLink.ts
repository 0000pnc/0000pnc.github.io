/** 对局回放分享链接（v3.0 起）：纯前端压缩 + 加密，数据放在 URL #replay=... 片段中。 */

import type { AiDifficulty, GameState, ReplayStep } from '../engine/state';
import type { SchrodingerReplayStep, SchrodingerState } from '../engine/schrodinger';
import type { StaffReplayStep, StaffState } from '../engine/staff';

export type SharedReplay = {
  v: 3;
  mode: 'classic' | 'schrodinger' | 'staff';
  createdAt: string;
  boardSize: number;
  result: 'winner' | 'draw';
  winnerIds: string[];
  winReason: 'lastAlive' | 'victoryPoints' | null;
  players: Array<{
    id: string;
    name: string;
    isAi?: boolean;
    aiDifficulty?: AiDifficulty;
  }>;
  /** 经典模式回放步骤。 */
  replay?: ReplayStep[];
  /** 薛定谔模式回放步骤与参数。 */
  schrodinger?: {
    replay: SchrodingerReplayStep[];
    initialPlayerCount: number;
  };
  /** 制杖模式（v3.1）回放步骤。 */
  staff?: {
    replay: StaffReplayStep[];
  };
};

const HASH_PREFIX = '#replay=';
const FORMAT_VERSION = 'v1';

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

function canUseWebCrypto(): boolean {
  return typeof crypto !== 'undefined' && !!crypto.subtle;
}

async function gzip(bytes: Uint8Array): Promise<{ data: Uint8Array; compressed: boolean }> {
  if (typeof CompressionStream === 'undefined') return { data: bytes, compressed: false };
  try {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
    const buffer = await new Response(stream).arrayBuffer();
    return { data: new Uint8Array(buffer), compressed: true };
  } catch {
    return { data: bytes, compressed: false };
  }
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

async function aesGcmEncrypt(
  data: Uint8Array,
  keyBytes: Uint8Array,
): Promise<{ iv: Uint8Array; cipher: Uint8Array }> {
  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, 'AES-GCM', false, ['encrypt']);
  const iv = randomBytes(12);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, data as BufferSource);
  return { iv, cipher: new Uint8Array(cipher) };
}

async function aesGcmDecrypt(
  cipher: Uint8Array,
  iv: Uint8Array,
  keyBytes: Uint8Array,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    cipher as BufferSource,
  );
  return new Uint8Array(plain);
}

function xorEncrypt(data: Uint8Array, key: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 1) out[i] = data[i] ^ key[i % key.length];
  return out;
}

function fnv1a(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** 加密并编码回放载荷：`v1.<c|r>.<aes|xor>.<key>.<iv>.<payload>`。 */
export async function encodeSharedReplay(payload: SharedReplay): Promise<string> {
  const json = JSON.stringify(payload);
  const raw = new TextEncoder().encode(json);
  const { data, compressed } = await gzip(raw);
  const key = randomBytes(32);
  if (canUseWebCrypto()) {
    const { iv, cipher } = await aesGcmEncrypt(data, key);
    return [
      FORMAT_VERSION,
      compressed ? 'c' : 'r',
      'aes',
      bytesToBase64Url(key),
      bytesToBase64Url(iv),
      bytesToBase64Url(cipher),
    ].join('.');
  }
  const iv = randomBytes(12);
  const cipher = xorEncrypt(data, key);
  const checksum = fnv1a(cipher);
  const combined = new Uint8Array(cipher.length + 4);
  combined.set(cipher, 0);
  combined.set(
    [checksum & 0xff, (checksum >>> 8) & 0xff, (checksum >>> 16) & 0xff, (checksum >>> 24) & 0xff],
    cipher.length,
  );
  return [
    FORMAT_VERSION,
    compressed ? 'c' : 'r',
    'xor',
    bytesToBase64Url(key),
    bytesToBase64Url(iv),
    bytesToBase64Url(combined),
  ].join('.');
}

export async function decodeSharedReplay(encoded: string): Promise<SharedReplay> {
  const parts = encoded.trim().split('.');
  if (parts.length !== 6 || parts[0] !== FORMAT_VERSION) {
    throw new Error('回放链接格式不受支持。');
  }
  const [, flag, cipherKind, keyText, ivText, payloadText] = parts;
  const key = base64UrlToBytes(keyText);
  const iv = base64UrlToBytes(ivText);
  const payload = base64UrlToBytes(payloadText);
  if (key.length !== 32 || iv.length !== 12) {
    throw new Error('回放链接数据损坏或密钥无效。');
  }
  let compressed = flag === 'c';
  let data: Uint8Array;
  if (cipherKind === 'aes') {
    if (!canUseWebCrypto()) throw new Error('当前环境不支持解密该回放链接。');
    try {
      data = await aesGcmDecrypt(payload, iv, key);
    } catch {
      throw new Error('回放链接校验失败：内容可能已被篡改或密钥无效。');
    }
  } else if (cipherKind === 'xor') {
    if (payload.length < 4) throw new Error('回放链接数据损坏。');
    const cipher = payload.subarray(0, payload.length - 4);
    const expected = fnv1a(cipher);
    const actual =
      payload[payload.length - 4] |
      (payload[payload.length - 3] << 8) |
      (payload[payload.length - 2] << 16) |
      (payload[payload.length - 1] << 24);
    if (expected >>> 0 !== actual >>> 0) throw new Error('回放链接校验失败。');
    data = xorEncrypt(cipher, key);
  } else {
    throw new Error('未知的回放加密方式。');
  }
  let jsonBytes = data;
  if (compressed) {
    try {
      jsonBytes = await gunzip(data);
    } catch {
      throw new Error('回放链接解压失败。');
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
  } catch {
    throw new Error('回放链接内容无法解析。');
  }
  return validateSharedReplay(parsed);
}

function validateSharedReplay(value: unknown): SharedReplay {
  if (!value || typeof value !== 'object') throw new Error('回放数据无效。');
  const obj = value as Partial<SharedReplay>;
  if (obj.v !== 3) throw new Error('回放数据版本不匹配。');
  if (obj.mode !== 'classic' && obj.mode !== 'schrodinger' && obj.mode !== 'staff') {
    throw new Error('回放模式无效。');
  }
  const staffMode = obj.mode === 'staff';
  if (
    typeof obj.boardSize !== 'number' ||
    (staffMode ? obj.boardSize !== 3 : obj.boardSize < 4 || obj.boardSize > 10)
  ) {
    throw new Error('回放棋盘尺寸无效。');
  }
  if (obj.result !== 'winner' && obj.result !== 'draw') throw new Error('回放结果无效。');
  if (!Array.isArray(obj.winnerIds)) throw new Error('回放胜者信息无效。');
  if (!Array.isArray(obj.players)) throw new Error('回放玩家信息无效。');
  const players = obj.players
    .filter(
      (p): p is { id: string; name: string; isAi?: boolean; aiDifficulty?: AiDifficulty } =>
        !!p && typeof p.id === 'string' && typeof p.name === 'string',
    )
    .map((p) => ({
      id: p.id,
      name: p.name,
      ...(typeof p.isAi === 'boolean' ? { isAi: p.isAi } : {}),
      ...(p.aiDifficulty === 'easy' || p.aiDifficulty === 'normal' || p.aiDifficulty === 'hard'
        ? { aiDifficulty: p.aiDifficulty }
        : {}),
    }));
  const base = {
    v: 3 as const,
    mode: obj.mode,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
    boardSize: obj.boardSize,
    result: obj.result,
    winnerIds: obj.winnerIds.filter((id): id is string => typeof id === 'string'),
    winReason:
      obj.winReason === 'lastAlive' || obj.winReason === 'victoryPoints' ? obj.winReason : null,
    players,
  };
  if (obj.mode === 'classic') {
    if (!obj.replay || !Array.isArray(obj.replay)) throw new Error('经典模式回放数据缺失。');
    return { ...base, replay: obj.replay };
  }
  if (obj.mode === 'staff') {
    if (!obj.staff || !Array.isArray(obj.staff.replay)) throw new Error('制杖模式回放数据缺失。');
    return { ...base, staff: { replay: obj.staff.replay } };
  }
  if (!obj.schrodinger || !Array.isArray(obj.schrodinger.replay)) {
    throw new Error('薛定谔模式回放数据缺失。');
  }
  return {
    ...base,
    schrodinger: {
      replay: obj.schrodinger.replay,
      initialPlayerCount:
        typeof obj.schrodinger.initialPlayerCount === 'number'
          ? obj.schrodinger.initialPlayerCount
          : Math.max(2, players.length),
    },
  };
}

export function buildClassicSharePayload(game: GameState): SharedReplay {
  return {
    v: 3,
    mode: 'classic',
    createdAt: new Date().toISOString(),
    boardSize: game.boardSize,
    result: game.result === 'winner' ? 'winner' : 'draw',
    winnerIds: [...game.winnerIds],
    winReason: game.winReason,
    players: game.players.map((player) => ({
      id: player.id,
      name: player.name,
      isAi: player.isAi,
      aiDifficulty: player.aiDifficulty,
    })),
    replay: game.replay,
  };
}

export function buildSchrodingerSharePayload(state: SchrodingerState): SharedReplay {
  return {
    v: 3,
    mode: 'schrodinger',
    createdAt: new Date().toISOString(),
    boardSize: state.boardSize,
    result: state.result === 'winner' ? 'winner' : 'draw',
    winnerIds: [...state.winnerIds],
    winReason: state.winReason,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      isAi: player.isAi,
      ...(player.isAi ? { aiDifficulty: 'hard' as const } : {}),
    })),
    schrodinger: {
      replay: state.replay,
      initialPlayerCount: state.initialPlayerCount,
    },
  };
}

export function buildStaffSharePayload(state: StaffState): SharedReplay {
  return {
    v: 3,
    mode: 'staff',
    createdAt: new Date().toISOString(),
    boardSize: state.boardSize,
    result: state.result === 'winner' ? 'winner' : 'draw',
    winnerIds: [...state.winnerIds],
    winReason: state.winReason,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      isAi: player.isAi,
      ...(player.isAi ? { aiDifficulty: 'hard' as const } : {}),
    })),
    staff: {
      replay: state.replay,
    },
  };
}

/** 生成完整分享链接（保留当前页面地址，仅替换 hash）。 */
export function buildShareUrl(encoded: string): string {
  const base = `${window.location.href.split('#')[0]}`;
  return `${base}${HASH_PREFIX}${encoded}`;
}

export function extractShareTokenFromHash(hash: string): string | null {
  if (!hash.startsWith(HASH_PREFIX)) return null;
  const token = hash.slice(HASH_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}
