/**
 * 对局回放分享链接（v3.0 起）：纯前端压缩，数据放在 URL #replay=... 片段中。
 *
 * 载荷格式：
 * - v1（旧链接，仅解码兼容）：JSON → gzip → AES-GCM（或 XOR 回退），`v1.<c|r>.<aes|xor>.<key>.<iv>.<payload>`；
 * - v2（当前）：SharedReplay 先经紧凑二进制编码，再用 deflate-raw（回退 gzip / 原样）压缩，`v2.<d|c|r>.<payload>`：
 *   - 字符串/键统一进入字典，重复出现的 id、技能名、地名等只写一次；
 *   - 每个回放步骤只记录「相对上一步的变化」：快照中未变化的字段用位掩码跳过（整块相同只占 1 字节），
 *     玩家只写变化的字段，棋盘标记/杖分布/缩圈格/可能位置集合都按增量编码；
 *   - 不再把随机密钥/IV（它们只是随链接一起公开的混淆数据，却要多占约 70 个字符）写进链接；
 *   - 末尾附带 4 字节校验和，篡改或损坏会被解码器拒绝。
 */

import type { AiDifficulty, Coord, GameState, LineType, ReplayStep } from '../engine/state';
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
const LEGACY_FORMAT_VERSION = 'v1';
const FORMAT_VERSION = 'v2';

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

function canUseWebCrypto(): boolean {
  return typeof crypto !== 'undefined' && !!crypto.subtle;
}

/** v2 压缩：优先 deflate-raw（比 gzip 少 18 字节头/尾），其次 gzip，都不可用时原样携带。 */
async function compressBytes(bytes: Uint8Array): Promise<{ data: Uint8Array; flag: 'd' | 'c' | 'r' }> {
  if (typeof CompressionStream !== 'undefined') {
    for (const [format, flag] of [
      ['deflate-raw', 'd'],
      ['gzip', 'c'],
    ] as const) {
      try {
        const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream(format));
        const buffer = await new Response(stream).arrayBuffer();
        return { data: new Uint8Array(buffer), flag };
      } catch {
        // 尝试下一种压缩格式
      }
    }
  }
  return { data: bytes, flag: 'r' };
}

async function decompressBytes(bytes: Uint8Array, flag: 'd' | 'c' | 'r'): Promise<Uint8Array> {
  if (flag === 'r') return bytes;
  const format = flag === 'd' ? 'deflate-raw' : 'gzip';
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream(format));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

// ---------------------------------------------------------------------------
// 旧版（v1）加密辅助：保留解码兼容
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 基础读写器
// ---------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

class ByteWriter {
  private buf: number[] = [];
  readonly strings = new Map<string, number>();

  byte(value: number): void {
    this.buf.push(value & 0xff);
  }

  raw(bytes: Uint8Array): void {
    for (const b of bytes) this.buf.push(b);
  }

  varint(value: number): void {
    let v = Math.max(0, Math.floor(value));
    while (v >= 0x80) {
      this.buf.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    this.buf.push(v);
  }

  svarint(value: number): void {
    const zigzag = value < 0 ? -value * 2 - 1 : value * 2;
    this.varint(zigzag);
  }

  float64(value: number): void {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value);
    for (let i = 0; i < 8; i += 1) this.buf.push(view.getUint8(i));
  }

  str(value: string): void {
    const existing = this.strings.get(value);
    if (existing !== undefined) {
      this.varint((existing << 1) | 1);
      return;
    }
    const id = this.strings.size;
    this.strings.set(value, id);
    this.varint(id << 1);
    const bytes = UTF8_ENCODER.encode(value);
    this.varint(bytes.length);
    this.raw(bytes);
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

class ByteReader {
  private pos = 0;
  readonly strings: string[] = [];

  constructor(private readonly bytes: Uint8Array) {}

  private ensure(count: number): void {
    if (this.pos + count > this.bytes.length) throw new Error('回放链接数据不完整。');
  }

  byte(): number {
    this.ensure(1);
    return this.bytes[this.pos++];
  }

  take(count: number): Uint8Array {
    this.ensure(count);
    const slice = this.bytes.subarray(this.pos, this.pos + count);
    this.pos += count;
    return slice;
  }

  varint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 8; i += 1) {
      const b = this.byte();
      result += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return result;
      mul *= 128;
    }
    throw new Error('回放链接数据损坏。');
  }

  svarint(): number {
    const zigzag = this.varint();
    return zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
  }

  float64(): number {
    const slice = this.take(8);
    const view = new DataView(slice.buffer, slice.byteOffset, 8);
    return view.getFloat64(0);
  }

  str(): string {
    const head = this.varint();
    const index = Math.floor(head / 2);
    if (head % 2 === 1) {
      if (index < 0 || index >= this.strings.length) throw new Error('回放链接数据损坏。');
      return this.strings[index];
    }
    const length = this.varint();
    const text = UTF8_DECODER.decode(this.take(length));
    this.strings.push(text);
    return text;
  }

  get done(): boolean {
    return this.pos >= this.bytes.length;
  }
}

// ---------------------------------------------------------------------------
// 通用值编码（用于 action / duel / infoHighlight 等较小或形态不固定的子对象）
// ---------------------------------------------------------------------------

const TAG = {
  SAME: 0,
  NULL: 1,
  FALSE: 2,
  TRUE: 3,
  INT: 4,
  FLOAT: 5,
  STR: 6,
  ARR: 7,
  OBJ: 8,
  ARR_DIFF: 9,
  OBJ_DIFF: 10,
} as const;

const OBJ_OP = {
  SET: 0,
  ADD: 1,
  DEL: 2,
} as const;

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return false;
  const aArr = Array.isArray(a);
  const bArr = Array.isArray(b);
  if (aArr !== bArr) return false;
  if (aArr && bArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!jsonEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const ao = a as JsonObject;
  const bo = b as JsonObject;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  if (ak.length !== bk.length) return false;
  for (const key of ak) {
    if (!hasOwn(bo, key)) return false;
    if (!jsonEqual(ao[key], bo[key])) return false;
  }
  return true;
}

function cloneJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => cloneJson(item)) as unknown as T;
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value as JsonObject)) {
    out[key] = cloneJson(item);
  }
  return out as T;
}

function encodeValue(w: ByteWriter, value: unknown, template: unknown, hasTemplate: boolean): void {
  if (hasTemplate && jsonEqual(value, template)) {
    w.byte(TAG.SAME);
    return;
  }
  if (value === null || value === undefined) {
    w.byte(TAG.NULL);
    return;
  }
  if (typeof value === 'boolean') {
    w.byte(value ? TAG.TRUE : TAG.FALSE);
    return;
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      w.byte(TAG.INT);
      w.svarint(value);
    } else {
      w.byte(TAG.FLOAT);
      w.float64(value);
    }
    return;
  }
  if (typeof value === 'string') {
    w.byte(TAG.STR);
    w.str(value);
    return;
  }
  if (Array.isArray(value)) {
    if (hasTemplate && Array.isArray(template)) {
      w.byte(TAG.ARR_DIFF);
      w.varint(value.length);
      for (let i = 0; i < value.length; i += 1) {
        if (i < template.length) encodeValue(w, value[i], template[i], true);
        else encodeValue(w, value[i], undefined, false);
      }
      return;
    }
    w.byte(TAG.ARR);
    w.varint(value.length);
    for (const item of value) encodeValue(w, item, undefined, false);
    return;
  }
  const obj = value as JsonObject;
  if (hasTemplate && isPlainObject(template)) {
    const sets: Array<[string, unknown]> = [];
    const adds: Array<[string, unknown]> = [];
    const dels: string[] = [];
    for (const key of Object.keys(obj)) {
      if (hasOwn(template, key)) {
        if (!jsonEqual(obj[key], template[key])) sets.push([key, obj[key]]);
      } else {
        adds.push([key, obj[key]]);
      }
    }
    for (const key of Object.keys(template)) {
      if (!hasOwn(obj, key)) dels.push(key);
    }
    w.byte(TAG.OBJ_DIFF);
    w.varint(sets.length + adds.length + dels.length);
    for (const [key, item] of sets) {
      w.byte(OBJ_OP.SET);
      w.str(key);
      encodeValue(w, item, template[key], true);
    }
    for (const [key, item] of adds) {
      w.byte(OBJ_OP.ADD);
      w.str(key);
      encodeValue(w, item, undefined, false);
    }
    for (const key of dels) {
      w.byte(OBJ_OP.DEL);
      w.str(key);
    }
    return;
  }
  const keys = Object.keys(obj);
  w.byte(TAG.OBJ);
  w.varint(keys.length);
  for (const key of keys) {
    w.str(key);
    encodeValue(w, obj[key], undefined, false);
  }
}

function decodeValue(r: ByteReader, template: unknown, hasTemplate: boolean): unknown {
  const tag = r.byte();
  switch (tag) {
    case TAG.SAME:
      if (!hasTemplate) throw new Error('回放链接数据损坏。');
      return cloneJson(template);
    case TAG.NULL:
      return null;
    case TAG.FALSE:
      return false;
    case TAG.TRUE:
      return true;
    case TAG.INT:
      return r.svarint();
    case TAG.FLOAT:
      return r.float64();
    case TAG.STR:
      return r.str();
    case TAG.ARR:
    case TAG.ARR_DIFF: {
      const length = r.varint();
      const out: unknown[] = [];
      if (tag === TAG.ARR_DIFF) {
        if (!Array.isArray(template)) throw new Error('回放链接数据损坏。');
        const prev = template;
        for (let i = 0; i < length; i += 1) {
          if (i < prev.length) out.push(decodeValue(r, prev[i], true));
          else out.push(decodeValue(r, undefined, false));
        }
      } else {
        for (let i = 0; i < length; i += 1) out.push(decodeValue(r, undefined, false));
      }
      return out;
    }
    case TAG.OBJ: {
      const count = r.varint();
      const out: JsonObject = {};
      for (let i = 0; i < count; i += 1) {
        const key = r.str();
        out[key] = decodeValue(r, undefined, false);
      }
      return out;
    }
    case TAG.OBJ_DIFF: {
      if (!isPlainObject(template)) throw new Error('回放链接数据损坏。');
      const out: JsonObject = cloneJson(template);
      const count = r.varint();
      for (let i = 0; i < count; i += 1) {
        const op = r.byte();
        const key = r.str();
        if (op === OBJ_OP.SET) {
          out[key] = decodeValue(r, template[key], true);
        } else if (op === OBJ_OP.ADD) {
          out[key] = decodeValue(r, undefined, false);
        } else if (op === OBJ_OP.DEL) {
          delete out[key];
        } else {
          throw new Error('回放链接数据损坏。');
        }
      }
      return out;
    }
    default:
      throw new Error('回放链接数据损坏。');
  }
}

// ---------------------------------------------------------------------------
// 基础字段读写
// ---------------------------------------------------------------------------

function writeCoord(w: ByteWriter, coord: Coord): void {
  w.byte((coord.row << 4) | coord.col);
}

function readCoord(r: ByteReader): Coord {
  const b = r.byte();
  return { row: b >> 4, col: b & 15 };
}

function writeCoordList(w: ByteWriter, coords: readonly Coord[]): void {
  w.varint(coords.length);
  for (const coord of coords) writeCoord(w, coord);
}

function readCoordList(r: ByteReader): Coord[] {
  const count = r.varint();
  const out: Coord[] = [];
  for (let i = 0; i < count; i += 1) out.push(readCoord(r));
  return out;
}

function writeNum(w: ByteWriter, value: number): void {
  if (Number.isInteger(value) && Number.isSafeInteger(value)) {
    w.byte(0);
    w.svarint(value);
  } else {
    w.byte(1);
    w.float64(value);
  }
}

function readNum(r: ByteReader): number {
  return r.byte() === 0 ? r.svarint() : r.float64();
}

/** number | null：0 = null，1 = 数值。 */
function writeNullableNum(w: ByteWriter, value: number | null | undefined): void {
  if (value === null || value === undefined) w.byte(0);
  else {
    w.byte(1);
    w.svarint(value);
  }
}

function readNullableNum(r: ByteReader): number | null {
  return r.byte() === 0 ? null : r.svarint();
}

/** position: Coord | null。 */
function writePosition(w: ByteWriter, value: Coord | null | undefined): void {
  if (value === null || value === undefined) {
    w.byte(0);
  } else {
    w.byte(1);
    writeCoord(w, value);
  }
}

function readPosition(r: ByteReader): Coord | null {
  return r.byte() === 0 ? null : readCoord(r);
}

/** 字符串数组：0 = 与上一步相同，1 = 完整数组。 */
function writeStrArray(w: ByteWriter, values: readonly string[], prev: readonly string[] | null): void {
  if (prev !== null && jsonEqual(values, prev)) {
    w.byte(0);
    return;
  }
  w.byte(1);
  w.varint(values.length);
  for (const value of values) w.str(value);
}

function readStrArray(r: ByteReader, prev: readonly string[] | null): string[] {
  if (r.byte() === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return [...prev];
  }
  const count = r.varint();
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) out.push(r.str());
  return out;
}

/** 必填坐标数组：0 = 与上一步相同，1 = 完整数组。 */
function writeCoordArray(w: ByteWriter, values: readonly Coord[], prev: readonly Coord[] | null): void {
  if (prev !== null && jsonEqual(values, prev)) {
    w.byte(0);
    return;
  }
  w.byte(1);
  writeCoordList(w, values);
}

function readCoordArray(r: ByteReader, prev: readonly Coord[] | null): Coord[] {
  if (r.byte() === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return prev.map((coord) => ({ ...coord }));
  }
  return readCoordList(r);
}

/** 可选坐标数组：0 = 字段不存在，1 = 与上一步相同，2 = 完整数组。 */
function writeOptionalCoordArray(
  w: ByteWriter,
  values: readonly Coord[] | undefined,
  prev: readonly Coord[] | undefined,
): void {
  if (values === undefined) {
    w.byte(0);
    return;
  }
  if (prev !== undefined && jsonEqual(values, prev)) {
    w.byte(1);
    return;
  }
  w.byte(2);
  writeCoordList(w, values);
}

function readOptionalCoordArray(r: ByteReader, prev: readonly Coord[] | undefined): Coord[] | undefined {
  const flag = r.byte();
  if (flag === 0) return undefined;
  if (flag === 1) {
    if (prev === undefined) throw new Error('回放链接数据损坏。');
    return prev.map((coord) => ({ ...coord }));
  }
  return readCoordList(r);
}

// ---------------------------------------------------------------------------
// 棋盘标记（经典 / 制杖共用）：BoardMark[]
// ---------------------------------------------------------------------------

function writeBoardMarks(w: ByteWriter, marks: readonly JsonObject[], prev: readonly JsonObject[] | null): void {
  if (prev !== null && jsonEqual(marks, prev)) {
    w.byte(0);
    return;
  }
  w.byte(1);
  w.varint(marks.length);
  for (const mark of marks) {
    const kind = mark.kind === 'attack' ? 0 : mark.kind === 'curse' ? 1 : 2;
    let flags = kind;
    if (mark.scope === 'duel') flags |= 1 << 2;
    if (mark.playerId !== undefined) flags |= 1 << 3;
    w.byte(flags);
    writeCoord(w, mark.coord as Coord);
    if (mark.playerId !== undefined) w.str(String(mark.playerId));
    w.svarint(Number(mark.expiresAtTurn ?? 0));
  }
}

function readBoardMarks(r: ByteReader, prev: readonly JsonObject[] | null): JsonObject[] {
  if (r.byte() === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return cloneJson(prev) as JsonObject[];
  }
  const count = r.varint();
  const out: JsonObject[] = [];
  for (let i = 0; i < count; i += 1) {
    const flags = r.byte();
    const kind = flags & 3;
    const mark: JsonObject = {
      kind: kind === 0 ? 'attack' : kind === 1 ? 'curse' : 'death',
      scope: flags & (1 << 2) ? 'duel' : 'main',
      coord: readCoord(r),
    };
    if (flags & (1 << 3)) mark.playerId = r.str();
    mark.expiresAtTurn = r.svarint();
    out.push(mark);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 经典模式
// ---------------------------------------------------------------------------

const CLASSIC_STEP_KINDS = ['pick', 'duelPick', 'action', 'duelAction'] as const;
const PHASE_CODES: Record<string, number> = { picking: 0, normal: 1, duel: 2, gameOver: 3 };
const PHASE_NAMES = ['picking', 'normal', 'duel', 'gameOver'] as const;
const MODE_CODES: Record<string, number> = { classic: 0, schrodinger: 1, staff: 2 };
const MODE_NAMES = ['classic', 'schrodinger', 'staff'] as const;

const CLASSIC_PLAYER_FIELDS = [
  'id',
  'name',
  'isAi',
  'aiDifficulty',
  'skillId',
  'skills',
  'alive',
  'hp',
  'position',
  'duelPosition',
  'inDuel',
  'skillUsesLeft',
  'consecutiveLeCount',
  'shoutStreak',
  'victoryPoints',
  'normalAttacksPerformed',
  'invincibleTurns',
] as const;

const AI_DIFFICULTY_CODES: Record<string, number> = { easy: 1, normal: 2, hard: 3 };
const AI_DIFFICULTY_NAMES = [undefined, 'easy', 'normal', 'hard'] as const;

function writeSkills(w: ByteWriter, skills: readonly JsonObject[]): void {
  w.varint(skills.length);
  for (const skill of skills) {
    w.str(String(skill.skillId));
    writeNullableNum(w, skill.usesLeft as number | null | undefined);
  }
}

function readSkills(r: ByteReader): JsonObject[] {
  const count = r.varint();
  const out: JsonObject[] = [];
  for (let i = 0; i < count; i += 1) {
    const skillId = r.str();
    const usesLeft = readNullableNum(r);
    out.push({ skillId, usesLeft });
  }
  return out;
}

function writeClassicPlayer(w: ByteWriter, player: JsonObject, prev: JsonObject | null): void {
  let mask = 0;
  let remMask = 0;
  for (let i = 0; i < CLASSIC_PLAYER_FIELDS.length; i += 1) {
    const key = CLASSIC_PLAYER_FIELDS[i];
    const inCur = hasOwn(player, key);
    const inPrev = prev !== null && hasOwn(prev, key);
    if (inCur) {
      if (!inPrev || !jsonEqual(player[key], prev![key])) mask |= 1 << i;
    } else if (inPrev) {
      remMask |= 1 << i;
    }
  }
  const remFlag = 1 << CLASSIC_PLAYER_FIELDS.length;
  w.varint(remMask !== 0 ? mask | remFlag : mask);
  if (remMask !== 0) w.varint(remMask);
  for (let i = 0; i < CLASSIC_PLAYER_FIELDS.length; i += 1) {
    if (!(mask & (1 << i))) continue;
    const value = player[CLASSIC_PLAYER_FIELDS[i]];
    switch (CLASSIC_PLAYER_FIELDS[i]) {
      case 'id':
      case 'name':
      case 'skillId':
        w.str(String(value));
        break;
      case 'isAi':
        w.byte(value === true ? 2 : value === false ? 1 : 0);
        break;
      case 'aiDifficulty':
        w.byte(AI_DIFFICULTY_CODES[String(value)] ?? 0);
        break;
      case 'skills':
        writeSkills(w, value as JsonObject[]);
        break;
      case 'alive':
      case 'inDuel':
        w.byte(value === true ? 1 : 0);
        break;
      case 'hp':
        writeNum(w, Number(value));
        break;
      case 'position':
        writePosition(w, value as Coord | null | undefined);
        break;
      case 'duelPosition': {
        const pos = value as Coord | null | undefined;
        if (pos === undefined) w.byte(0);
        else if (pos === null) w.byte(1);
        else {
          w.byte(2);
          writeCoord(w, pos);
        }
        break;
      }
      case 'skillUsesLeft':
        writeNullableNum(w, value as number | null | undefined);
        break;
      default:
        w.svarint(Number(value ?? 0));
        break;
    }
  }
}

function readClassicPlayer(r: ByteReader, prev: JsonObject | null): JsonObject {
  const out: JsonObject = prev !== null ? cloneJson(prev) : {};
  const remFlag = 1 << CLASSIC_PLAYER_FIELDS.length;
  const mask = r.varint();
  const remMask = mask & remFlag ? r.varint() : 0;
  for (let i = 0; i < CLASSIC_PLAYER_FIELDS.length; i += 1) {
    const key = CLASSIC_PLAYER_FIELDS[i];
    if (remMask & (1 << i)) {
      delete out[key];
      continue;
    }
    if (!(mask & (1 << i))) continue;
    switch (key) {
      case 'id':
      case 'name':
      case 'skillId':
        out[key] = r.str();
        break;
      case 'isAi': {
        const flag = r.byte();
        if (flag !== 0) out.isAi = flag === 2;
        break;
      }
      case 'aiDifficulty': {
        const code = r.byte();
        if (code !== 0) out.aiDifficulty = AI_DIFFICULTY_NAMES[code] ?? 'hard';
        break;
      }
      case 'skills':
        out.skills = readSkills(r);
        break;
      case 'alive':
      case 'inDuel':
        out[key] = r.byte() === 1;
        break;
      case 'hp':
        out.hp = readNum(r);
        break;
      case 'position':
        out.position = readPosition(r);
        break;
      case 'duelPosition': {
        const flag = r.byte();
        if (flag === 0) delete out.duelPosition;
        else if (flag === 1) out.duelPosition = null;
        else out.duelPosition = readCoord(r);
        break;
      }
      case 'skillUsesLeft':
        out.skillUsesLeft = readNullableNum(r);
        break;
      default:
        out[key] = r.svarint();
        break;
    }
  }
  return out;
}

function writeClassicPlayers(w: ByteWriter, players: readonly JsonObject[], prev: readonly JsonObject[] | null): void {
  if (prev !== null && jsonEqual(players, prev)) {
    w.byte(0);
    return;
  }
  w.byte(1);
  w.varint(players.length);
  for (let i = 0; i < players.length; i += 1) {
    writeClassicPlayer(w, players[i], prev !== null && i < prev.length ? prev[i] : null);
  }
}

function readClassicPlayers(r: ByteReader, prev: readonly JsonObject[] | null): JsonObject[] {
  if (r.byte() === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return cloneJson(prev) as JsonObject[];
  }
  const count = r.varint();
  const out: JsonObject[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(readClassicPlayer(r, prev !== null && i < prev.length ? prev[i] : null));
  }
  return out;
}

function writeClassicSnapshot(w: ByteWriter, snap: JsonObject, prev: JsonObject | null): void {
  w.byte(PHASE_CODES[String(snap.phase)] ?? 1);
  w.svarint(Number(snap.turnNumber) - (prev ? Number(prev.turnNumber) : 0));
  w.svarint(Number(snap.boardSize) - (prev ? Number(prev.boardSize) : 0));
  writeStrArray(w, snap.turnOrder as string[], prev ? (prev.turnOrder as string[]) : null);
  w.svarint(Number(snap.currentPlayerIndex) - (prev ? Number(prev.currentPlayerIndex) : 0));
  writeClassicPlayers(
    w,
    snap.players as JsonObject[],
    prev ? (prev.players as JsonObject[]) : null,
  );
  const duel = snap.duel ?? null;
  if (duel === null) {
    w.byte(0);
  } else if (prev && prev.duel && jsonEqual(duel, prev.duel)) {
    w.byte(1);
  } else {
    w.byte(2);
    encodeValue(w, duel, undefined, false);
  }
  writeBoardMarks(
    w,
    (snap.boardMarks ?? []) as JsonObject[],
    prev ? ((prev.boardMarks ?? []) as JsonObject[]) : null,
  );
  writeOptionalCoordArray(
    w,
    snap.removedCells as Coord[] | undefined,
    prev ? (prev.removedCells as Coord[] | undefined) : undefined,
  );
  writeOptionalCoordArray(
    w,
    snap.nextShrinkCells as Coord[] | undefined,
    prev ? (prev.nextShrinkCells as Coord[] | undefined) : undefined,
  );
}

function readClassicSnapshot(r: ByteReader, prev: JsonObject | null): JsonObject {
  const phase = PHASE_NAMES[r.byte()] ?? 'normal';
  const prevTurn = prev ? Number(prev.turnNumber) : 0;
  const turnNumber = prevTurn + r.svarint();
  const prevBoardSize = prev ? Number(prev.boardSize) : 0;
  const boardSize = prevBoardSize + r.svarint();
  const turnOrder = readStrArray(r, prev ? (prev.turnOrder as string[]) : null);
  const prevIndex = prev ? Number(prev.currentPlayerIndex) : 0;
  const currentPlayerIndex = prevIndex + r.svarint();
  const players = readClassicPlayers(r, prev ? (prev.players as JsonObject[]) : null);
  let duel: unknown = null;
  const duelFlag = r.byte();
  if (duelFlag === 1) {
    if (!prev || prev.duel === null || prev.duel === undefined) throw new Error('回放链接数据损坏。');
    duel = cloneJson(prev.duel);
  } else if (duelFlag === 2) {
    duel = decodeValue(r, undefined, false);
  }
  const boardMarks = readBoardMarks(r, prev ? ((prev.boardMarks ?? []) as JsonObject[]) : null);
  const removedCells = readOptionalCoordArray(r, prev ? (prev.removedCells as Coord[] | undefined) : undefined);
  const nextShrinkCells = readOptionalCoordArray(
    r,
    prev ? (prev.nextShrinkCells as Coord[] | undefined) : undefined,
  );
  const snap: JsonObject = {
    phase,
    turnNumber,
    boardSize,
    turnOrder,
    currentPlayerIndex,
    players,
    duel,
    boardMarks,
  };
  if (removedCells !== undefined) snap.removedCells = removedCells;
  if (nextShrinkCells !== undefined) snap.nextShrinkCells = nextShrinkCells;
  return snap;
}

function writeClassicSteps(w: ByteWriter, steps: readonly JsonObject[]): void {
  w.varint(steps.length);
  let prev: JsonObject | null = null;
  for (const step of steps) {
    w.svarint(Number(step.index) - (prev ? Number(prev.index) + 1 : 0));
    const kind = CLASSIC_STEP_KINDS.indexOf(step.kind as (typeof CLASSIC_STEP_KINDS)[number]);
    w.byte(kind < 0 ? 2 : kind);
    w.str(String(step.actorId));
    w.str(String(step.actorName));
    w.str(String(step.label));
    w.str(String(step.detail));
    const action = step.action;
    if (action === undefined || action === null) {
      w.byte(0);
    } else {
      w.byte(1);
      const prevAction = prev && prev.action !== undefined && prev.action !== null ? prev.action : undefined;
      encodeValue(w, action, prevAction, prevAction !== undefined);
    }
    writeClassicSnapshot(w, step.snapshot as JsonObject, prev ? (prev.snapshot as JsonObject) : null);
    prev = step;
  }
}

function readClassicSteps(r: ByteReader): JsonObject[] {
  const count = r.varint();
  const steps: JsonObject[] = [];
  let prev: JsonObject | null = null;
  for (let i = 0; i < count; i += 1) {
    const step: JsonObject = {};
    step.index = (prev ? Number(prev.index) + 1 : 0) + r.svarint();
    step.kind = CLASSIC_STEP_KINDS[r.byte()] ?? 'action';
    step.actorId = r.str();
    step.actorName = r.str();
    step.label = r.str();
    step.detail = r.str();
    const hasAction = r.byte() === 1;
    if (hasAction) {
      const prevAction = prev && prev.action !== undefined && prev.action !== null ? prev.action : undefined;
      step.action = decodeValue(r, prevAction, prevAction !== undefined);
    }
    step.snapshot = readClassicSnapshot(r, prev ? (prev.snapshot as JsonObject) : null);
    steps.push(step);
    prev = step;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 制杖模式
// ---------------------------------------------------------------------------

const STAFF_STEP_KINDS = ['pick', 'action', 'forcedLe'] as const;

const STAFF_PLAYER_FIELDS = [
  'id',
  'name',
  'seat',
  'isAi',
  'alive',
  'hp',
  'position',
  'consecutiveLeCount',
] as const;

function writeStaffPlayer(w: ByteWriter, player: JsonObject, prev: JsonObject | null): void {
  let mask = 0;
  for (let i = 0; i < STAFF_PLAYER_FIELDS.length; i += 1) {
    const key = STAFF_PLAYER_FIELDS[i];
    if (!prev || !hasOwn(prev, key) || !jsonEqual(player[key], prev[key])) mask |= 1 << i;
  }
  w.varint(mask);
  for (let i = 0; i < STAFF_PLAYER_FIELDS.length; i += 1) {
    if (!(mask & (1 << i))) continue;
    const key = STAFF_PLAYER_FIELDS[i];
    const value = player[key];
    switch (key) {
      case 'id':
      case 'name':
        w.str(String(value));
        break;
      case 'seat':
        w.varint(Number(value));
        break;
      case 'isAi':
      case 'alive':
        w.byte(value === true ? 1 : 0);
        break;
      case 'hp':
        writeNum(w, Number(value));
        break;
      case 'position':
        writePosition(w, value as Coord | null | undefined);
        break;
      default:
        w.varint(Number(value ?? 0));
        break;
    }
  }
}

function readStaffPlayer(r: ByteReader, prev: JsonObject | null): JsonObject {
  const out: JsonObject = prev !== null ? cloneJson(prev) : {};
  const mask = r.varint();
  for (let i = 0; i < STAFF_PLAYER_FIELDS.length; i += 1) {
    if (!(mask & (1 << i))) continue;
    const key = STAFF_PLAYER_FIELDS[i];
    switch (key) {
      case 'id':
      case 'name':
        out[key] = r.str();
        break;
      case 'seat':
        out.seat = r.varint();
        break;
      case 'isAi':
      case 'alive':
        out[key] = r.byte() === 1;
        break;
      case 'hp':
        out.hp = readNum(r);
        break;
      case 'position':
        out.position = readPosition(r);
        break;
      default:
        out[key] = r.varint();
        break;
    }
  }
  return out;
}

function writeStaffPlayers(w: ByteWriter, players: readonly JsonObject[], prev: readonly JsonObject[] | null): void {
  if (prev !== null && jsonEqual(players, prev)) {
    w.byte(0);
    return;
  }
  w.byte(1);
  w.varint(players.length);
  for (let i = 0; i < players.length; i += 1) {
    writeStaffPlayer(w, players[i], prev !== null && i < prev.length ? prev[i] : null);
  }
}

function readStaffPlayers(r: ByteReader, prev: readonly JsonObject[] | null): JsonObject[] {
  if (r.byte() === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return cloneJson(prev) as JsonObject[];
  }
  const count = r.varint();
  const out: JsonObject[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(readStaffPlayer(r, prev !== null && i < prev.length ? prev[i] : null));
  }
  return out;
}

function writeCellKey(w: ByteWriter, key: string): void {
  const row = Number(key.slice(0, -1));
  const col = key.charCodeAt(key.length - 1) - 97;
  w.byte(((row & 15) << 4) | (col & 15));
}

function readCellKey(r: ByteReader): string {
  const b = r.byte();
  return `${b >> 4}${String.fromCharCode(97 + (b & 15))}`;
}

/** staff: Record<格键, 归属玩家 id 列表>：0 = 相同，1 = 完整，2 = 与上一步的增量。 */
function writeStaffMap(w: ByteWriter, staff: JsonObject, prev: JsonObject | null): void {
  if (prev !== null && jsonEqual(staff, prev)) {
    w.byte(0);
    return;
  }
  if (prev !== null) {
    const changes: Array<[string, string[] | null]> = [];
    for (const [key, owners] of Object.entries(staff)) {
      if (!hasOwn(prev, key) || !jsonEqual(owners, prev[key])) changes.push([key, owners as string[]]);
    }
    for (const key of Object.keys(prev)) {
      if (!hasOwn(staff, key)) changes.push([key, null]);
    }
    w.byte(2);
    w.varint(changes.length);
    for (const [key, owners] of changes) {
      writeCellKey(w, key);
      if (owners === null) {
        w.varint(0);
      } else {
        w.varint(owners.length);
        for (const id of owners) w.str(id);
      }
    }
    return;
  }
  w.byte(1);
  const entries = Object.entries(staff);
  w.varint(entries.length);
  for (const [key, owners] of entries) {
    writeCellKey(w, key);
    const list = owners as string[];
    w.varint(list.length);
    for (const id of list) w.str(id);
  }
}

function readStaffMap(r: ByteReader, prev: JsonObject | null): JsonObject {
  const flag = r.byte();
  if (flag === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return cloneJson(prev);
  }
  if (flag === 2) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    const out: JsonObject = cloneJson(prev);
    const count = r.varint();
    for (let i = 0; i < count; i += 1) {
      const key = readCellKey(r);
      const ownersCount = r.varint();
      if (ownersCount === 0) {
        delete out[key];
      } else {
        const owners: string[] = [];
        for (let j = 0; j < ownersCount; j += 1) owners.push(r.str());
        out[key] = owners;
      }
    }
    return out;
  }
  const count = r.varint();
  const out: JsonObject = {};
  for (let i = 0; i < count; i += 1) {
    const key = readCellKey(r);
    const ownersCount = r.varint();
    const owners: string[] = [];
    for (let j = 0; j < ownersCount; j += 1) owners.push(r.str());
    out[key] = owners;
  }
  return out;
}

function writeStaffSnapshot(w: ByteWriter, snap: JsonObject, prev: JsonObject | null): void {
  w.byte(PHASE_CODES[String(snap.phase)] ?? 1);
  w.svarint(Number(snap.turnNumber) - (prev ? Number(prev.turnNumber) : 0));
  writeStrArray(w, snap.turnOrder as string[], prev ? (prev.turnOrder as string[]) : null);
  w.svarint(Number(snap.currentPlayerIndex) - (prev ? Number(prev.currentPlayerIndex) : 0));
  writeStaffPlayers(w, snap.players as JsonObject[], prev ? (prev.players as JsonObject[]) : null);
  writeStaffMap(w, (snap.staff ?? {}) as JsonObject, prev ? ((prev.staff ?? {}) as JsonObject) : null);
  writeBoardMarks(
    w,
    (snap.boardMarks ?? []) as JsonObject[],
    prev ? ((prev.boardMarks ?? []) as JsonObject[]) : null,
  );
}

function readStaffSnapshot(r: ByteReader, prev: JsonObject | null): JsonObject {
  const phase = PHASE_NAMES[r.byte()] ?? 'normal';
  const turnNumber = (prev ? Number(prev.turnNumber) : 0) + r.svarint();
  const turnOrder = readStrArray(r, prev ? (prev.turnOrder as string[]) : null);
  const currentPlayerIndex = (prev ? Number(prev.currentPlayerIndex) : 0) + r.svarint();
  const players = readStaffPlayers(r, prev ? (prev.players as JsonObject[]) : null);
  const staff = readStaffMap(r, prev ? ((prev.staff ?? {}) as JsonObject) : null);
  const boardMarks = readBoardMarks(r, prev ? ((prev.boardMarks ?? []) as JsonObject[]) : null);
  return { phase, turnNumber, turnOrder, currentPlayerIndex, players, staff, boardMarks };
}

function writeStaffSteps(w: ByteWriter, steps: readonly JsonObject[]): void {
  w.varint(steps.length);
  let prev: JsonObject | null = null;
  for (const step of steps) {
    w.svarint(Number(step.index) - (prev ? Number(prev.index) + 1 : 0));
    const kind = STAFF_STEP_KINDS.indexOf(step.kind as (typeof STAFF_STEP_KINDS)[number]);
    w.byte(kind < 0 ? 1 : kind);
    w.str(String(step.actorId));
    w.str(String(step.actorName));
    w.str(String(step.label));
    w.str(String(step.detail));
    writeStaffSnapshot(w, step.snapshot as JsonObject, prev ? (prev.snapshot as JsonObject) : null);
    prev = step;
  }
}

function readStaffSteps(r: ByteReader): JsonObject[] {
  const count = r.varint();
  const steps: JsonObject[] = [];
  let prev: JsonObject | null = null;
  for (let i = 0; i < count; i += 1) {
    const step: JsonObject = {};
    step.index = (prev ? Number(prev.index) + 1 : 0) + r.svarint();
    step.kind = STAFF_STEP_KINDS[r.byte()] ?? 'action';
    step.actorId = r.str();
    step.actorName = r.str();
    step.label = r.str();
    step.detail = r.str();
    step.snapshot = readStaffSnapshot(r, prev ? (prev.snapshot as JsonObject) : null);
    steps.push(step);
    prev = step;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 薛定谔模式
// ---------------------------------------------------------------------------

const SCHRO_STEP_KINDS = ['action', 'shrink'] as const;

const SCHRO_PLAYER_FIELDS = [
  'id',
  'name',
  'isAi',
  'hp',
  'alive',
  'skills',
  'possible',
  'victoryPoints',
  'normalAttacksPerformed',
  'shoutStreak',
  'invincibleTurns',
  'consecutiveLeCount',
  'searchUsesLeft',
] as const;

function writePossible(w: ByteWriter, possible: readonly Coord[], prev: readonly Coord[] | null): void {
  if (prev === null) {
    w.byte(1);
    writeCoordList(w, possible);
    return;
  }
  if (jsonEqual(possible, prev)) {
    w.byte(0);
    return;
  }
  const prevKeys = new Set(prev.map((coord) => `${coord.row},${coord.col}`));
  const curKeys = new Set(possible.map((coord) => `${coord.row},${coord.col}`));
  const removed = prev.filter((coord) => !curKeys.has(`${coord.row},${coord.col}`));
  const added = possible.filter((coord) => !prevKeys.has(`${coord.row},${coord.col}`));
  if (added.length > 0) {
    w.byte(1);
    writeCoordList(w, possible);
    return;
  }
  w.byte(2);
  writeCoordList(w, removed);
}

function readPossible(r: ByteReader, prev: readonly Coord[] | null): Coord[] {
  const flag = r.byte();
  if (flag === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return prev.map((coord) => ({ ...coord }));
  }
  if (flag === 2) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    const removed = new Set(readCoordList(r).map((coord) => `${coord.row},${coord.col}`));
    return prev.filter((coord) => !removed.has(`${coord.row},${coord.col}`)).map((coord) => ({ ...coord }));
  }
  return readCoordList(r);
}

function writeSchroPlayer(w: ByteWriter, player: JsonObject, prev: JsonObject | null): void {
  let mask = 0;
  for (let i = 0; i < SCHRO_PLAYER_FIELDS.length; i += 1) {
    const key = SCHRO_PLAYER_FIELDS[i];
    if (!prev || !hasOwn(prev, key) || !jsonEqual(player[key], prev[key])) mask |= 1 << i;
  }
  w.varint(mask);
  for (let i = 0; i < SCHRO_PLAYER_FIELDS.length; i += 1) {
    if (!(mask & (1 << i))) continue;
    const key = SCHRO_PLAYER_FIELDS[i];
    const value = player[key];
    switch (key) {
      case 'id':
      case 'name':
        w.str(String(value));
        break;
      case 'isAi':
      case 'alive':
        w.byte(value === true ? 1 : 0);
        break;
      case 'hp':
        writeNum(w, Number(value));
        break;
      case 'skills':
        writeSkills(w, value as JsonObject[]);
        break;
      case 'possible':
        writePossible(
          w,
          value as Coord[],
          prev && Array.isArray(prev.possible) ? (prev.possible as Coord[]) : null,
        );
        break;
      default:
        w.varint(Number(value ?? 0));
        break;
    }
  }
}

function readSchroPlayer(r: ByteReader, prev: JsonObject | null): JsonObject {
  const out: JsonObject = prev !== null ? cloneJson(prev) : {};
  const mask = r.varint();
  for (let i = 0; i < SCHRO_PLAYER_FIELDS.length; i += 1) {
    if (!(mask & (1 << i))) continue;
    const key = SCHRO_PLAYER_FIELDS[i];
    switch (key) {
      case 'id':
      case 'name':
        out[key] = r.str();
        break;
      case 'isAi':
      case 'alive':
        out[key] = r.byte() === 1;
        break;
      case 'hp':
        out.hp = readNum(r);
        break;
      case 'skills':
        out.skills = readSkills(r);
        break;
      case 'possible':
        out.possible = readPossible(
          r,
          prev && Array.isArray(prev.possible) ? (prev.possible as Coord[]) : null,
        );
        break;
      default:
        out[key] = r.varint();
        break;
    }
  }
  return out;
}

function writeSchroPlayers(w: ByteWriter, players: readonly JsonObject[], prev: readonly JsonObject[] | null): void {
  if (prev !== null && jsonEqual(players, prev)) {
    w.byte(0);
    return;
  }
  w.byte(1);
  w.varint(players.length);
  for (let i = 0; i < players.length; i += 1) {
    writeSchroPlayer(w, players[i], prev !== null && i < prev.length ? prev[i] : null);
  }
}

function readSchroPlayers(r: ByteReader, prev: readonly JsonObject[] | null): JsonObject[] {
  if (r.byte() === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return cloneJson(prev) as JsonObject[];
  }
  const count = r.varint();
  const out: JsonObject[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(readSchroPlayer(r, prev !== null && i < prev.length ? prev[i] : null));
  }
  return out;
}

const SCHRO_MARK_KINDS = ['attack', 'curse', 'reveal', 'death'] as const;

function writeSchroMarks(w: ByteWriter, marks: readonly JsonObject[], prev: readonly JsonObject[] | null): void {
  if (prev !== null && jsonEqual(marks, prev)) {
    w.byte(0);
    return;
  }
  w.byte(1);
  w.varint(marks.length);
  for (const mark of marks) {
    const kind = SCHRO_MARK_KINDS.indexOf(mark.kind as (typeof SCHRO_MARK_KINDS)[number]);
    let flags = kind < 0 ? 0 : kind;
    if (mark.label !== undefined) flags |= 1 << 2;
    if (mark.playerId !== undefined) flags |= 1 << 3;
    if (mark.expiresAtTurn !== undefined) flags |= 1 << 4;
    w.byte(flags);
    writeCoord(w, mark.coord as Coord);
    if (mark.label !== undefined) w.str(String(mark.label));
    if (mark.playerId !== undefined) w.str(String(mark.playerId));
    if (mark.expiresAtTurn !== undefined) w.svarint(Number(mark.expiresAtTurn));
  }
}

function readSchroMarks(r: ByteReader, prev: readonly JsonObject[] | null): JsonObject[] {
  if (r.byte() === 0) {
    if (prev === null) throw new Error('回放链接数据损坏。');
    return cloneJson(prev) as JsonObject[];
  }
  const count = r.varint();
  const out: JsonObject[] = [];
  for (let i = 0; i < count; i += 1) {
    const flags = r.byte();
    const mark: JsonObject = {
      kind: SCHRO_MARK_KINDS[flags & 3] ?? 'attack',
      coord: readCoord(r),
    };
    if (flags & (1 << 2)) mark.label = r.str();
    if (flags & (1 << 3)) mark.playerId = r.str();
    if (flags & (1 << 4)) mark.expiresAtTurn = r.svarint();
    out.push(mark);
  }
  return out;
}

/** flashlightLine：0 = 缺省，1 = null，2 = 与上一步相同，3 = 完整对象。 */
function writeFlashlight(w: ByteWriter, value: JsonObject | null | undefined, prev: JsonObject | null | undefined): void {
  if (value === undefined) {
    w.byte(0);
    return;
  }
  if (value === null) {
    w.byte(1);
    return;
  }
  if (prev !== undefined && prev !== null && jsonEqual(value, prev)) {
    w.byte(2);
    return;
  }
  w.byte(3);
  w.byte(value.lineType === 'col' ? 1 : 0);
  w.varint(Number(value.index));
  w.str(String(value.actorId));
  w.str(String(value.actorName));
}

function readFlashlight(r: ByteReader, prev: JsonObject | null | undefined): JsonObject | null | undefined {
  const flag = r.byte();
  if (flag === 0) return undefined;
  if (flag === 1) return null;
  if (flag === 2) {
    if (!prev) throw new Error('回放链接数据损坏。');
    return cloneJson(prev);
  }
  const lineType: LineType = r.byte() === 1 ? 'col' : 'row';
  const index = r.varint();
  const actorId = r.str();
  const actorName = r.str();
  return { lineType, index, actorId, actorName };
}

/** infoHighlight：0 = 缺省，1 = null，2 = 对象（与上一步同位置对象做增量）。 */
function writeInfoHighlight(
  w: ByteWriter,
  value: JsonObject | null | undefined,
  prev: JsonObject | null | undefined,
): void {
  if (value === undefined) {
    w.byte(0);
    return;
  }
  if (value === null) {
    w.byte(1);
    return;
  }
  w.byte(2);
  const hasPrev = prev !== undefined && prev !== null;
  encodeValue(w, value, hasPrev ? prev : undefined, hasPrev);
}

function readInfoHighlight(r: ByteReader, prev: JsonObject | null | undefined): JsonObject | null | undefined {
  const flag = r.byte();
  if (flag === 0) return undefined;
  if (flag === 1) return null;
  const hasPrev = prev !== undefined && prev !== null;
  return decodeValue(r, hasPrev ? prev : undefined, hasPrev) as JsonObject;
}

function writeSchroSnapshot(w: ByteWriter, snap: JsonObject, prev: JsonObject | null): void {
  w.svarint(Number(snap.boardSize) - (prev ? Number(prev.boardSize) : 0));
  w.svarint(Number(snap.turnNumber) - (prev ? Number(prev.turnNumber) : 0));
  w.svarint(Number(snap.completedTurns) - (prev ? Number(prev.completedTurns) : 0));
  w.svarint(Number(snap.currentPlayerIndex) - (prev ? Number(prev.currentPlayerIndex) : 0));
  w.svarint(Number(snap.shrinkBatchesApplied) - (prev ? Number(prev.shrinkBatchesApplied) : 0));
  writeSchroPlayers(w, snap.players as JsonObject[], prev ? (prev.players as JsonObject[]) : null);
  writeCoordArray(
    w,
    (snap.removedCells ?? []) as Coord[],
    prev ? ((prev.removedCells ?? []) as Coord[]) : null,
  );
  writeCoordArray(
    w,
    (snap.nextShrinkCells ?? []) as Coord[],
    prev ? ((prev.nextShrinkCells ?? []) as Coord[]) : null,
  );
  writeSchroMarks(
    w,
    (snap.publicMarks ?? []) as JsonObject[],
    prev ? ((prev.publicMarks ?? []) as JsonObject[]) : null,
  );
  writeFlashlight(
    w,
    snap.flashlightLine as JsonObject | null | undefined,
    prev ? (prev.flashlightLine as JsonObject | null | undefined) : undefined,
  );
  writeInfoHighlight(
    w,
    snap.infoHighlight as JsonObject | null | undefined,
    prev ? (prev.infoHighlight as JsonObject | null | undefined) : undefined,
  );
}

function readSchroSnapshot(r: ByteReader, prev: JsonObject | null): JsonObject {
  const boardSize = (prev ? Number(prev.boardSize) : 0) + r.svarint();
  const turnNumber = (prev ? Number(prev.turnNumber) : 0) + r.svarint();
  const completedTurns = (prev ? Number(prev.completedTurns) : 0) + r.svarint();
  const currentPlayerIndex = (prev ? Number(prev.currentPlayerIndex) : 0) + r.svarint();
  const shrinkBatchesApplied = (prev ? Number(prev.shrinkBatchesApplied) : 0) + r.svarint();
  const players = readSchroPlayers(r, prev ? (prev.players as JsonObject[]) : null);
  const removedCells = readCoordArray(r, prev ? ((prev.removedCells ?? []) as Coord[]) : null);
  const nextShrinkCells = readCoordArray(r, prev ? ((prev.nextShrinkCells ?? []) as Coord[]) : null);
  const publicMarks = readSchroMarks(r, prev ? ((prev.publicMarks ?? []) as JsonObject[]) : null);
  const flashlightLine = readFlashlight(r, prev ? (prev.flashlightLine as JsonObject | null | undefined) : undefined);
  const infoHighlight = readInfoHighlight(r, prev ? (prev.infoHighlight as JsonObject | null | undefined) : undefined);
  const snap: JsonObject = {
    boardSize,
    turnNumber,
    completedTurns,
    currentPlayerIndex,
    players,
    removedCells,
    shrinkBatchesApplied,
    nextShrinkCells,
    publicMarks,
  };
  if (flashlightLine !== undefined) snap.flashlightLine = flashlightLine;
  if (infoHighlight !== undefined) snap.infoHighlight = infoHighlight;
  return snap;
}

function writeSchroSteps(w: ByteWriter, steps: readonly JsonObject[]): void {
  w.varint(steps.length);
  let prev: JsonObject | null = null;
  for (const step of steps) {
    w.svarint(Number(step.index) - (prev ? Number(prev.index) + 1 : 0));
    const kind = SCHRO_STEP_KINDS.indexOf(step.kind as (typeof SCHRO_STEP_KINDS)[number]);
    w.byte(kind < 0 ? 0 : kind);
    if (step.actorId === undefined) {
      w.byte(0);
    } else {
      w.byte(1);
      w.str(String(step.actorId));
    }
    if (step.actorName === undefined) {
      w.byte(0);
    } else {
      w.byte(1);
      w.str(String(step.actorName));
    }
    w.str(String(step.label));
    w.str(String(step.detail));
    writeSchroSnapshot(w, step.snapshot as JsonObject, prev ? (prev.snapshot as JsonObject) : null);
    prev = step;
  }
}

function readSchroSteps(r: ByteReader): JsonObject[] {
  const count = r.varint();
  const steps: JsonObject[] = [];
  let prev: JsonObject | null = null;
  for (let i = 0; i < count; i += 1) {
    const step: JsonObject = {};
    step.index = (prev ? Number(prev.index) + 1 : 0) + r.svarint();
    step.kind = SCHRO_STEP_KINDS[r.byte()] ?? 'action';
    if (r.byte() === 1) step.actorId = r.str();
    if (r.byte() === 1) step.actorName = r.str();
    step.label = r.str();
    step.detail = r.str();
    step.snapshot = readSchroSnapshot(r, prev ? (prev.snapshot as JsonObject) : null);
    steps.push(step);
    prev = step;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 整包打包 / 解包
// ---------------------------------------------------------------------------

/** 将 SharedReplay 归一化为纯 JSON 值（丢弃 undefined 字段等），再编码为紧凑二进制。 */
export function packSharedReplay(payload: SharedReplay): Uint8Array {
  const normalized = JSON.parse(JSON.stringify(payload)) as JsonObject;
  const w = new ByteWriter();
  const mode = String(normalized.mode);
  w.byte(MODE_CODES[mode] ?? 0);
  w.str(String(normalized.createdAt ?? ''));
  w.varint(Number(normalized.boardSize ?? 0));
  w.byte(normalized.result === 'winner' ? 1 : 0);
  const winnerIds = (normalized.winnerIds ?? []) as string[];
  w.varint(winnerIds.length);
  for (const id of winnerIds) w.str(String(id));
  w.byte(normalized.winReason === 'lastAlive' ? 1 : normalized.winReason === 'victoryPoints' ? 2 : 0);
  const players = (normalized.players ?? []) as JsonObject[];
  w.varint(players.length);
  for (const player of players) {
    w.str(String(player.id));
    w.str(String(player.name));
    let flags = 0;
    if (player.isAi !== undefined) {
      flags |= 1;
      if (player.isAi === true) flags |= 2;
    }
    const diff = AI_DIFFICULTY_CODES[String(player.aiDifficulty)] ?? 0;
    flags |= diff << 2;
    w.byte(flags);
  }
  if (mode === 'schrodinger') {
    const schro = (normalized.schrodinger ?? {}) as JsonObject;
    w.varint(Number(schro.initialPlayerCount ?? players.length));
    writeSchroSteps(w, (schro.replay ?? []) as JsonObject[]);
  } else if (mode === 'staff') {
    const staff = (normalized.staff ?? {}) as JsonObject;
    writeStaffSteps(w, (staff.replay ?? []) as JsonObject[]);
  } else {
    writeClassicSteps(w, (normalized.replay ?? []) as JsonObject[]);
  }
  return w.finish();
}

function unpackSharedReplay(bytes: Uint8Array): unknown {
  const r = new ByteReader(bytes);
  const modeCode = r.byte();
  const mode = MODE_NAMES[modeCode];
  if (!mode) throw new Error('回放链接数据损坏。');
  const createdAt = r.str();
  const boardSize = r.varint();
  const result = r.byte() === 1 ? 'winner' : 'draw';
  const winnerCount = r.varint();
  const winnerIds: string[] = [];
  for (let i = 0; i < winnerCount; i += 1) winnerIds.push(r.str());
  const winCode = r.byte();
  const winReason = winCode === 1 ? 'lastAlive' : winCode === 2 ? 'victoryPoints' : null;
  const playerCount = r.varint();
  const players: JsonObject[] = [];
  for (let i = 0; i < playerCount; i += 1) {
    const id = r.str();
    const name = r.str();
    const flags = r.byte();
    const player: JsonObject = { id, name };
    if (flags & 1) player.isAi = (flags & 2) !== 0;
    const diff = AI_DIFFICULTY_NAMES[(flags >> 2) & 3];
    if (diff !== undefined) player.aiDifficulty = diff;
    players.push(player);
  }
  const base: JsonObject = {
    v: 3,
    mode,
    createdAt,
    boardSize,
    result,
    winnerIds,
    winReason,
    players,
  };
  let out: JsonObject;
  if (mode === 'schrodinger') {
    const initialPlayerCount = r.varint();
    const replay = readSchroSteps(r);
    out = { ...base, schrodinger: { replay, initialPlayerCount } };
  } else if (mode === 'staff') {
    const replay = readStaffSteps(r);
    out = { ...base, staff: { replay } };
  } else {
    const replay = readClassicSteps(r);
    out = { ...base, replay };
  }
  if (!r.done) throw new Error('回放链接数据损坏。');
  return out;
}

// ---------------------------------------------------------------------------
// 对外接口
// ---------------------------------------------------------------------------

/** 压缩并编码回放载荷：当前格式 `v2.<c|r>.<payload>`；旧格式 `v1` 仍可被 decodeSharedReplay 解码。 */
export async function encodeSharedReplay(payload: SharedReplay): Promise<string> {
  const packed = packSharedReplay(payload);
  const checksum = fnv1a(packed);
  const withChecksum = new Uint8Array(packed.length + 4);
  withChecksum.set(packed, 0);
  withChecksum[packed.length] = checksum & 0xff;
  withChecksum[packed.length + 1] = (checksum >>> 8) & 0xff;
  withChecksum[packed.length + 2] = (checksum >>> 16) & 0xff;
  withChecksum[packed.length + 3] = (checksum >>> 24) & 0xff;
  const { data, flag } = await compressBytes(withChecksum);
  return [FORMAT_VERSION, flag, bytesToBase64Url(data)].join('.');
}

async function decodeLegacySharedReplay(encoded: string): Promise<unknown> {
  const parts = encoded.trim().split('.');
  if (parts.length !== 6 || parts[0] !== LEGACY_FORMAT_VERSION) {
    throw new Error('回放链接格式不受支持。');
  }
  const [, flag, cipherKind, keyText, ivText, payloadText] = parts;
  const key = base64UrlToBytes(keyText);
  const iv = base64UrlToBytes(ivText);
  const payload = base64UrlToBytes(payloadText);
  if (key.length !== 32 || iv.length !== 12) {
    throw new Error('回放链接数据损坏或密钥无效。');
  }
  const compressed = flag === 'c';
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
  try {
    return JSON.parse(new TextDecoder().decode(jsonBytes));
  } catch {
    throw new Error('回放链接内容无法解析。');
  }
}

async function decodeV2SharedReplay(encoded: string): Promise<unknown> {
  const parts = encoded.trim().split('.');
  if (parts.length !== 3 || parts[0] !== FORMAT_VERSION) {
    throw new Error('回放链接格式不受支持。');
  }
  const [, flag, payloadText] = parts;
  if (flag !== 'd' && flag !== 'c' && flag !== 'r') throw new Error('回放链接格式不受支持。');
  let data: Uint8Array;
  try {
    data = base64UrlToBytes(payloadText);
  } catch {
    throw new Error('回放链接数据损坏。');
  }
  let body: Uint8Array;
  try {
    body = await decompressBytes(data, flag);
  } catch {
    throw new Error('回放链接解压失败。');
  }
  if (body.length < 4) throw new Error('回放链接数据损坏。');
  const packed = body.subarray(0, body.length - 4);
  const expected =
    body[body.length - 4] |
    (body[body.length - 3] << 8) |
    (body[body.length - 2] << 16) |
    (body[body.length - 1] << 24);
  if (fnv1a(packed) !== (expected >>> 0)) {
    throw new Error('回放链接校验失败：内容可能已被篡改或已损坏。');
  }
  try {
    return unpackSharedReplay(packed);
  } catch {
    throw new Error('回放链接内容无法解析。');
  }
}

export async function decodeSharedReplay(encoded: string): Promise<SharedReplay> {
  const trimmed = encoded.trim();
  if (trimmed.startsWith(`${LEGACY_FORMAT_VERSION}.`)) {
    return validateSharedReplay(await decodeLegacySharedReplay(trimmed));
  }
  return validateSharedReplay(await decodeV2SharedReplay(trimmed));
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
