import { generateId } from '../domain/tree-ops.js';
import type {
  ArgValue,
  BuiltinCommandId,
  CommandId,
  CommandNode,
  CommandSlots,
  ComparisonSymbol,
  GamepadButton,
  OperatorSymbol,
  ParamDef,
  Project,
  Variable,
} from '../domain/types.js';

/** URLハッシュ共有の容量上限（仕様：3,000バイト） */
export const MAX_SHARE_BYTES = 3000;

const PREFIX_V1_DEFLATE = '#v1.';
const PREFIX_V1_RAW = '#v1u.';

/** 組み込みコマンド23種の固定テーブル（インデックス番号で超コンパクトに表現するため） */
const BUILTIN_IDS: readonly BuiltinCommandId[] = [
  'start',
  'tap',
  'gamepad',
  'update',
  'show',
  'delete',
  'clear',
  'rotate',
  'flip_x',
  'flip_y',
  'scale',
  'assignment',
  'operation',
  'random',
  'if',
  'loop',
  'repeat',
  'continue',
  'break',
  'end',
  'wait',
  'return',
  'define',
  'invert',
];

const BUILTIN_INDEX_MAP = new Map<string, number>(
  BUILTIN_IDS.map((id, idx) => [id, idx]),
);

/** v1バイナリ用：固定テーブル */
const V1_OPERATORS: readonly OperatorSymbol[] = ['+', '-', '*', '/', '%'];
const V1_COMPARISONS: readonly ComparisonSymbol[] = [
  '==',
  '!=',
  '>',
  '<',
  '>=',
  '<=',
];
const V1_GAMEPADS: readonly GamepadButton[] = [
  'A',
  'B',
  'Up',
  'Down',
  'Left',
  'Right',
];
const V1_PRESET_SPRITES: readonly string[] = ['alien', 'smile', 'square'];

/** エンコード・デコード共通の安全上限値（不完全データ生成・過大メモリ確保・DoSを防止） */
export const MAX_VAR_COUNT = 4096;
export const MAX_DEFINE_COUNT = 4096;
export const MAX_CMD_COUNT = 10000;
export const MAX_ARG_COUNT = 4096;
export const MAX_PARAM_COUNT = 4096;
export const MAX_STRING_BYTES = 65536;
export const MAX_NEST_DEPTH = 128;
export const MAX_HASH_LENGTH = 65536;
export const MAX_DECOMPRESSED_BYTES = 262144;
const MAX_ZIGZAG_ABS = 4503599627370495; // Math.floor(Number.MAX_SAFE_INTEGER / 2)

/** URLハッシュエンコード結果 */
export interface UrlEncodeResult {
  readonly hash: string;
  readonly byteLength: number;
  readonly isOverLimit: boolean;
}

/** 共有アクションの実行結果 */
export type ShareOutcome =
  | { readonly method: 'web-share'; readonly ok: true }
  | { readonly method: 'clipboard'; readonly ok: true }
  | { readonly method: 'manual'; readonly url: string }
  | { readonly method: 'cancelled' };

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(base64Url: string): Uint8Array {
  let base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64.length % 4;
  if (pad === 2) base64 += '==';
  else if (pad === 3) base64 += '=';
  else if (pad === 1) throw new Error('Invalid Base64URL length');

  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * deflate-raw 圧縮
 * 注意: readable 側の読み取り（new Response(cs.readable).arrayBuffer()）を
 * writer.close() より先に開始しないと、ストリームのバックプレッシャでハングすることがあります。
 */
async function compressDeflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const bufPromise = new Response(cs.readable).arrayBuffer();
  const writer = cs.writable.getWriter();
  await writer.write(new Uint8Array(input));
  await writer.close();
  const buf = await bufPromise;
  return new Uint8Array(buf);
}

/**
 * deflate-raw 展開（チャンク単位で累積サイズを監視し、上限超過時は即座に中止）
 */
async function decompressDeflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const reader = ds.readable.getReader();
  const writer = ds.writable.getWriter();

  const writePromise = (async () => {
    try {
      await writer.write(new Uint8Array(input));
      await writer.close();
    } catch {
      // 読み取り側のキャンセルや破損ストリームによる書き込みエラーを抑制
    }
  })();

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_DECOMPRESSED_BYTES) {
          await reader.cancel('Decompressed size limit exceeded');
          throw new Error('Decompressed size limit exceeded');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  await writePromise;

  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

// ============================================================================
// #v1. 超高圧縮バイナリシリアライザ（厳密検証・負のゼロ保存・53bit安全Varint）
// ============================================================================

const V1_VERSION = 1;
const V1_ARG_NULL = 0x00;
const V1_ARG_OP_BASE = 0x01; // 0x01..0x05 (5)
const V1_ARG_CMP_BASE = 0x06; // 0x06..0x0b (6)
const V1_ARG_GP_BASE = 0x0c; // 0x0c..0x11 (6)
const V1_ARG_LOCAL_X = 0x12;
const V1_ARG_LOCAL_Y = 0x13;
const V1_ARG_LOCAL_OTHER = 0x14;
const V1_ARG_INT = 0x15;
const V1_ARG_FLOAT64 = 0x16;
const V1_ARG_GLOBAL_VAR = 0x17;
const V1_ARG_PARAM_VAR = 0x18;
const V1_ARG_STRING = 0x19;
const V1_ARG_SPRITE_STR = 0x1a;
const V1_ARG_SPRITE_BASE = 0x1b; // 0x1b..0x1d (3)
const V1_ARG_FLOAT32 = 0x1e;
const V1_ARG_PARAM_SHORT_BASE = 0x50; // 0x50..0x5f (16)
const V1_ARG_GLOBAL_SHORT_BASE = 0x60; // 0x60..0x7f (32)
const V1_ARG_SMALL_INT_BASE = 0x80; // 0x80..0xff (-16..111)

const V1_CMD_UNKNOWN = 24;
const V1_CMD_ORIGINAL_BASE = 25;
const V1_ARG_COUNT_ESCAPE = 31;

class BinaryWriter {
  private readonly bytes: number[] = [];
  private readonly encoder = new TextEncoder();

  writeByte(b: number): void {
    this.bytes.push(b & 0xff);
  }

  /** JavaScript の安全整数範囲（0〜Number.MAX_SAFE_INTEGER）に対応した Varint */
  writeVarint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error('Invalid varint value');
    }
    let n = value;
    while (n >= 128) {
      this.bytes.push((n % 128) | 0x80);
      n = Math.floor(n / 128);
    }
    this.bytes.push(n);
  }

  writeZigzag(value: number): void {
    const encoded = value >= 0 ? value * 2 : -value * 2 - 1;
    this.writeVarint(encoded);
  }

  writeFloat32(value: number): void {
    const ab = new ArrayBuffer(4);
    new DataView(ab).setFloat32(0, value, false);
    const u8 = new Uint8Array(ab);
    for (let i = 0; i < 4; i++) {
      this.bytes.push(u8[i] ?? 0);
    }
  }

  writeFloat64(value: number): void {
    const ab = new ArrayBuffer(8);
    new DataView(ab).setFloat64(0, value, false);
    const u8 = new Uint8Array(ab);
    for (let i = 0; i < 8; i++) {
      this.bytes.push(u8[i] ?? 0);
    }
  }

  writeString(str: string): void {
    if (typeof str !== 'string') {
      throw new Error('Invalid string value');
    }
    const utf8 = this.encoder.encode(str);
    if (utf8.length > MAX_STRING_BYTES) {
      throw new Error('String byte length exceeded');
    }
    this.writeVarint(utf8.length);
    for (let i = 0; i < utf8.length; i++) {
      this.bytes.push(utf8[i] ?? 0);
    }
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.bytes);
  }
}

class BinaryReader {
  private offset = 0;
  private readonly bytes: Uint8Array;
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  remaining(): number {
    return this.bytes.length - this.offset;
  }

  readByte(): number {
    if (this.offset >= this.bytes.length) {
      throw new Error('Unexpected end of binary stream');
    }
    return this.bytes[this.offset++] ?? 0;
  }

  /** JavaScript の安全整数範囲（最大8バイト・53bit）に対応した Varint */
  readVarint(): number {
    let result = 0;
    let multiplier = 1;
    for (let i = 0; i < 8; i++) {
      const b = this.readByte();
      result += (b & 0x7f) * multiplier;
      if (!Number.isSafeInteger(result)) {
        throw new Error('Varint overflow');
      }
      if ((b & 0x80) === 0) return result;
      multiplier *= 128;
    }
    throw new Error('Varint too long');
  }

  readZigzag(): number {
    const n = this.readVarint();
    return n % 2 === 1 ? -((n + 1) / 2) : n / 2;
  }

  readFloat32(): number {
    if (this.offset + 4 > this.bytes.length) {
      throw new Error('Unexpected end of binary stream');
    }
    const view = new DataView(
      this.bytes.buffer,
      this.bytes.byteOffset + this.offset,
      4,
    );
    this.offset += 4;
    return view.getFloat32(0, false);
  }

  readFloat64(): number {
    if (this.offset + 8 > this.bytes.length) {
      throw new Error('Unexpected end of binary stream');
    }
    const view = new DataView(
      this.bytes.buffer,
      this.bytes.byteOffset + this.offset,
      8,
    );
    this.offset += 8;
    return view.getFloat64(0, false);
  }

  readString(): string {
    const len = this.readVarint();
    if (len > MAX_STRING_BYTES || this.offset + len > this.bytes.length) {
      throw new Error('String length out of bounds');
    }
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return this.decoder.decode(slice);
  }
}

export function packProjectV1(project: Project): Uint8Array {
  if (!project || !Array.isArray(project.variables) || !Array.isArray(project.commands)) {
    throw new Error('Invalid project structure');
  }
  if (project.variables.length > MAX_VAR_COUNT) {
    throw new Error('Variable count exceeded');
  }

  const w = new BinaryWriter();
  w.writeByte(V1_VERSION);

  // 1. 変数一覧
  const globalIndexMap = new Map<string, number>();
  w.writeVarint(project.variables.length);
  for (let i = 0; i < project.variables.length; i++) {
    const v = project.variables[i];
    if (!v || typeof v.id !== 'string' || typeof v.name !== 'string') {
      throw new Error('Invalid variable entry');
    }
    if (typeof v.initial !== 'number' || !Number.isFinite(v.initial)) {
      throw new Error('Invalid variable initial value');
    }
    globalIndexMap.set(v.id, i);

    const isPositiveZero = Object.is(v.initial, 0);
    const isNegativeZero = Object.is(v.initial, -0);
    const isSafeZigzagInt =
      Number.isInteger(v.initial) &&
      !isNegativeZero &&
      Math.abs(v.initial) <= MAX_ZIGZAG_ABS;
    const isFloat32 =
      !isPositiveZero &&
      !isSafeZigzagInt &&
      Object.is(Math.fround(v.initial), v.initial);
    const flags =
      (v.readOnly ? 1 : 0) |
      (isPositiveZero ? 2 : 0) |
      (isSafeZigzagInt ? 4 : 0) |
      (isFloat32 ? 8 : 0);
    w.writeByte(flags);
    w.writeString(v.name);
    if (!isPositiveZero) {
      if (isSafeZigzagInt) w.writeZigzag(v.initial);
      else if (isFloat32) w.writeFloat32(v.initial);
      else w.writeFloat64(v.initial);
    }
  }

  // 2. 最上位 define ノードの索引
  const defineIndexMap = new Map<string, number>();
  let defSeq = 0;
  for (const cmd of project.commands) {
    if (cmd && cmd.commandId === 'define') {
      defineIndexMap.set(cmd.id, defSeq++);
    }
  }
  if (defSeq > MAX_DEFINE_COUNT) {
    throw new Error('Define count exceeded');
  }
  w.writeVarint(defSeq);

  let totalNodeCount = 0;

  const writeArg = (
    arg: ArgValue | null,
    localParamIndexMap: ReadonlyMap<string, number>,
  ): void => {
    if (arg === null) {
      w.writeByte(V1_ARG_NULL);
      return;
    }
    if (!Array.isArray(arg) || arg.length !== 2) {
      throw new Error('Invalid argument tuple');
    }

    switch (arg[0]) {
      case 'Operator': {
        const idx = V1_OPERATORS.indexOf(arg[1]);
        if (idx < 0) throw new Error(`Invalid operator: ${String(arg[1])}`);
        w.writeByte(V1_ARG_OP_BASE + idx);
        return;
      }
      case 'Comparison': {
        const idx = V1_COMPARISONS.indexOf(arg[1]);
        if (idx < 0) throw new Error(`Invalid comparison: ${String(arg[1])}`);
        w.writeByte(V1_ARG_CMP_BASE + idx);
        return;
      }
      case 'Gamepad': {
        const idx = V1_GAMEPADS.indexOf(arg[1]);
        if (idx < 0) throw new Error(`Invalid gamepad button: ${String(arg[1])}`);
        w.writeByte(V1_ARG_GP_BASE + idx);
        return;
      }
      case 'Sprite': {
        if (typeof arg[1] !== 'string') {
          throw new Error('Invalid sprite ID');
        }
        const idx = V1_PRESET_SPRITES.indexOf(arg[1]);
        if (idx >= 0) {
          w.writeByte(V1_ARG_SPRITE_BASE + idx);
        } else {
          w.writeByte(V1_ARG_SPRITE_STR);
          w.writeString(arg[1]);
        }
        return;
      }
      case 'String': {
        if (typeof arg[1] !== 'string') {
          throw new Error('Invalid string argument');
        }
        w.writeByte(V1_ARG_STRING);
        w.writeString(arg[1]);
        return;
      }
      case 'Number': {
        const n = arg[1];
        if (typeof n !== 'number' || !Number.isFinite(n)) {
          throw new Error(`Invalid number argument: ${String(n)}`);
        }
        const isNegZero = Object.is(n, -0);
        if (Number.isInteger(n) && !isNegZero && n >= -16 && n <= 111) {
          w.writeByte(V1_ARG_SMALL_INT_BASE + (n + 16));
        } else if (
          Number.isInteger(n) &&
          !isNegZero &&
          Math.abs(n) <= MAX_ZIGZAG_ABS
        ) {
          w.writeByte(V1_ARG_INT);
          w.writeZigzag(n);
        } else if (Object.is(Math.fround(n), n)) {
          w.writeByte(V1_ARG_FLOAT32);
          w.writeFloat32(n);
        } else {
          w.writeByte(V1_ARG_FLOAT64);
          w.writeFloat64(n);
        }
        return;
      }
      case 'Variable': {
        if (typeof arg[1] !== 'string' || arg[1].length === 0) {
          throw new Error('Invalid variable reference');
        }
        const paramIdx = localParamIndexMap.get(arg[1]);
        if (paramIdx !== undefined) {
          if (paramIdx < 16) {
            w.writeByte(V1_ARG_PARAM_SHORT_BASE + paramIdx);
          } else {
            w.writeByte(V1_ARG_PARAM_VAR);
            w.writeVarint(paramIdx);
          }
          return;
        }
        const gIdx = globalIndexMap.get(arg[1]);
        if (gIdx !== undefined) {
          if (gIdx < 32) {
            w.writeByte(V1_ARG_GLOBAL_SHORT_BASE + gIdx);
          } else {
            w.writeByte(V1_ARG_GLOBAL_VAR);
            w.writeVarint(gIdx);
          }
          return;
        }
        if (arg[1] === 'X') {
          w.writeByte(V1_ARG_LOCAL_X);
          return;
        }
        if (arg[1] === 'Y') {
          w.writeByte(V1_ARG_LOCAL_Y);
          return;
        }
        throw new Error(`Unknown variable reference: ${arg[1]}`);
      }
      default:
        throw new Error(`Unsupported argument type: ${String(arg[0])}`);
    }
  };

  const writeNodeList = (
    nodes: readonly CommandNode[],
    localParamIndexMap: ReadonlyMap<string, number>,
    depth: number,
  ): void => {
    if (depth > MAX_NEST_DEPTH) {
      throw new Error('Nest depth exceeded');
    }
    w.writeVarint(nodes.length);
    for (const node of nodes) {
      totalNodeCount++;
      if (totalNodeCount > MAX_CMD_COUNT) {
        throw new Error('Total command count exceeded');
      }
      if (!node || typeof node.commandId !== 'string') {
        throw new Error('Invalid command node');
      }

      if (node.commandId.startsWith('original:')) {
        const defId = node.commandId.slice('original:'.length);
        const defIdx = defineIndexMap.get(defId);
        if (defIdx !== undefined) {
          w.writeVarint(V1_CMD_ORIGINAL_BASE + defIdx);
        } else {
          w.writeVarint(V1_CMD_UNKNOWN);
          w.writeString(node.commandId);
        }
      } else {
        const builtinIdx = BUILTIN_INDEX_MAP.get(node.commandId);
        if (builtinIdx !== undefined) {
          w.writeVarint(builtinIdx);
        } else {
          w.writeVarint(V1_CMD_UNKNOWN);
          w.writeString(String(node.commandId));
        }
      }

      let childParamMap = localParamIndexMap;
      if (node.commandId === 'define') {
        const params = node.params ?? [];
        const localVars = node.localVars ?? [];
        if (params.length + localVars.length > MAX_PARAM_COUNT) {
          throw new Error('Param count exceeded');
        }
        const map = new Map<string, number>();
        params.forEach((p, idx) => map.set(p.id, idx));
        localVars.forEach((lv, idx) => map.set(lv.id, params.length + idx));
        childParamMap = map;
      }

      const hasBody = Boolean(node.slots.body && node.slots.body.length > 0);
      const hasElse = Boolean(
        node.slots.elseBody && node.slots.elseBody.length > 0,
      );
      const hasExtra =
        node.commandId === 'define'
          ? Boolean(
              (node.returnCount ?? 0) > 0 ||
                (node.params && node.params.length > 0) ||
                (node.localVars && node.localVars.length > 0),
            )
          : Boolean(node.returnTargets && node.returnTargets.length > 0);

      if (!Array.isArray(node.arguments)) {
        throw new Error('Invalid node arguments');
      }
      const totalArgs = node.arguments.length;
      if (totalArgs > MAX_ARG_COUNT) {
        throw new Error('Argument count exceeded');
      }

      const argCountField =
        totalArgs >= V1_ARG_COUNT_ESCAPE ? V1_ARG_COUNT_ESCAPE : totalArgs;
      const flags =
        (hasBody ? 1 : 0) |
        (hasElse ? 2 : 0) |
        (hasExtra ? 4 : 0) |
        (argCountField << 3);
      w.writeByte(flags);
      if (argCountField === V1_ARG_COUNT_ESCAPE) {
        w.writeVarint(totalArgs);
      }

      for (let i = 0; i < totalArgs; i++) {
        writeArg(node.arguments[i] ?? null, localParamIndexMap);
      }

      if (hasBody && node.slots.body) {
        writeNodeList(node.slots.body, childParamMap, depth + 1);
      }
      if (hasElse && node.slots.elseBody) {
        writeNodeList(node.slots.elseBody, childParamMap, depth + 1);
      }
      if (hasExtra) {
        if (node.commandId === 'define') {
          const retCount = node.returnCount ?? 0;
          if (!Number.isInteger(retCount) || retCount < 0 || retCount > MAX_PARAM_COUNT) {
            throw new Error('Invalid returnCount');
          }
          w.writeVarint(retCount);
          const params = node.params ?? [];
          w.writeVarint(params.length);
          for (const p of params) {
            w.writeString(p.name);
          }
          const localVars = node.localVars ?? [];
          w.writeVarint(localVars.length);
          for (const lv of localVars) {
            w.writeString(lv.name);
          }
        } else if (node.returnTargets) {
          if (node.returnTargets.length > MAX_PARAM_COUNT) {
            throw new Error('Return targets count exceeded');
          }
          w.writeVarint(node.returnTargets.length);
          for (const rt of node.returnTargets) {
            writeArg(rt ?? null, localParamIndexMap);
          }
        }
      }
    }
  };

  writeNodeList(project.commands, new Map(), 0);
  return w.toUint8Array();
}

export function unpackProjectV1(bytes: Uint8Array): Project | null {
  try {
    const r = new BinaryReader(bytes);
    if (r.readByte() !== V1_VERSION) return null;

    // 1. 変数一覧
    const varCount = r.readVarint();
    if (varCount > MAX_VAR_COUNT) return null;
    const variables: Variable[] = [];
    const varIds: string[] = [];
    for (let i = 0; i < varCount; i++) {
      const flags = r.readByte();
      const readOnly = (flags & 1) !== 0;
      const isZero = (flags & 2) !== 0;
      const isInt = (flags & 4) !== 0;
      const isFloat32 = (flags & 8) !== 0;
      const name = r.readString();
      const initial = isZero
        ? 0
        : isInt
          ? r.readZigzag()
          : isFloat32
            ? r.readFloat32()
            : r.readFloat64();
      const id = `v${i}_${generateId().slice(0, 4)}`;
      varIds.push(id);
      variables.push({ id, name, initial, readOnly });
    }

    // 2. define ID テーブルを事前発行
    const defCount = r.readVarint();
    if (defCount > MAX_DEFINE_COUNT) return null;
    const defineIds: string[] = [];
    for (let i = 0; i < defCount; i++) {
      defineIds.push(`d_${generateId().slice(0, 8)}`);
    }
    let topDefineCursor = 0;
    let totalNodeCount = 0;

    const readArg = (
      localParamIds: string[],
      allowParamPlaceholder: boolean,
    ): ArgValue | null => {
      const tag = r.readByte();
      if (tag === V1_ARG_NULL) return null;
      if (tag >= V1_ARG_SMALL_INT_BASE) {
        return ['Number', tag - V1_ARG_SMALL_INT_BASE - 16];
      }
      if (tag >= V1_ARG_GLOBAL_SHORT_BASE && tag <= 0x7f) {
        const idx = tag - V1_ARG_GLOBAL_SHORT_BASE;
        const vid = varIds[idx];
        if (!vid) throw new Error('Global variable index out of bounds');
        return ['Variable', vid];
      }
      if (tag >= V1_ARG_PARAM_SHORT_BASE && tag <= 0x5f) {
        const idx = tag - V1_ARG_PARAM_SHORT_BASE;
        if (idx >= MAX_PARAM_COUNT) {
          throw new Error('Param index out of bounds');
        }
        if (allowParamPlaceholder) {
          while (localParamIds.length <= idx) {
            localParamIds.push(`__v1p_${localParamIds.length}__`);
          }
        }
        const pid = localParamIds[idx];
        if (!pid) throw new Error('Param index out of bounds');
        return ['Variable', pid];
      }
      if (tag >= V1_ARG_OP_BASE && tag < V1_ARG_CMP_BASE) {
        const op = V1_OPERATORS[tag - V1_ARG_OP_BASE];
        if (!op) throw new Error('Invalid operator tag');
        return ['Operator', op];
      }
      if (tag >= V1_ARG_CMP_BASE && tag < V1_ARG_GP_BASE) {
        const cmp = V1_COMPARISONS[tag - V1_ARG_CMP_BASE];
        if (!cmp) throw new Error('Invalid comparison tag');
        return ['Comparison', cmp];
      }
      if (tag >= V1_ARG_GP_BASE && tag < V1_ARG_LOCAL_X) {
        const gp = V1_GAMEPADS[tag - V1_ARG_GP_BASE];
        if (!gp) throw new Error('Invalid gamepad tag');
        return ['Gamepad', gp];
      }
      if (
        tag >= V1_ARG_SPRITE_BASE &&
        tag < V1_ARG_SPRITE_BASE + V1_PRESET_SPRITES.length
      ) {
        const sp = V1_PRESET_SPRITES[tag - V1_ARG_SPRITE_BASE];
        if (!sp) throw new Error('Invalid sprite tag');
        return ['Sprite', sp];
      }
      switch (tag) {
        case V1_ARG_LOCAL_X:
          return ['Variable', 'X'];
        case V1_ARG_LOCAL_Y:
          return ['Variable', 'Y'];
        case V1_ARG_LOCAL_OTHER:
          return ['Variable', r.readString()];
        case V1_ARG_INT:
          return ['Number', r.readZigzag()];
        case V1_ARG_FLOAT32:
          return ['Number', r.readFloat32()];
        case V1_ARG_FLOAT64:
          return ['Number', r.readFloat64()];
        case V1_ARG_GLOBAL_VAR: {
          const idx = r.readVarint();
          const vid = varIds[idx];
          if (!vid) throw new Error('Global variable index out of bounds');
          return ['Variable', vid];
        }
        case V1_ARG_PARAM_VAR: {
          const idx = r.readVarint();
          if (idx >= MAX_PARAM_COUNT) {
            throw new Error('Param index out of bounds');
          }
          if (allowParamPlaceholder) {
            while (localParamIds.length <= idx) {
              localParamIds.push(`__v1p_${localParamIds.length}__`);
            }
          }
          const pid = localParamIds[idx];
          if (!pid) throw new Error('Param index out of bounds');
          return ['Variable', pid];
        }
        case V1_ARG_STRING:
          return ['String', r.readString()];
        case V1_ARG_SPRITE_STR:
          return ['Sprite', r.readString()];
        default:
          throw new Error(`Unknown arg tag: ${tag}`);
      }
    };

    const readNodeList = (
      localParamIds: string[],
      allowParamPlaceholder: boolean,
      isTopLevel: boolean,
      depth: number,
    ): CommandNode[] => {
      if (depth > MAX_NEST_DEPTH) {
        throw new Error('Nest depth exceeded');
      }
      const count = r.readVarint();
      if (count > MAX_CMD_COUNT) {
        throw new Error('Command count exceeded');
      }
      const result: CommandNode[] = [];

      for (let i = 0; i < count; i++) {
        totalNodeCount++;
        if (totalNodeCount > MAX_CMD_COUNT) {
          throw new Error('Total command count exceeded');
        }

        const cmdCode = r.readVarint();
        let commandId: CommandId;
        let nodeId = generateId();

        if (cmdCode < BUILTIN_IDS.length) {
          const builtin = BUILTIN_IDS[cmdCode];
          if (!builtin) throw new Error('Invalid builtin code');
          commandId = builtin;
          if (isTopLevel && builtin === 'define') {
            if (topDefineCursor >= defineIds.length) {
              throw new Error('Define count mismatch');
            }
            const assigned = defineIds[topDefineCursor++];
            if (assigned) nodeId = assigned;
          }
        } else if (cmdCode === V1_CMD_UNKNOWN) {
          commandId = r.readString() as CommandId;
        } else {
          const defIdx = cmdCode - V1_CMD_ORIGINAL_BASE;
          if (defIdx >= defineIds.length) {
            throw new Error('Invalid define reference index');
          }
          const targetDefId = defineIds[defIdx];
          commandId = targetDefId
            ? `original:${targetDefId}`
            : (`original:missing_${defIdx}` as CommandId);
        }

        const flags = r.readByte();
        const hasBody = (flags & 1) !== 0;
        const hasElse = (flags & 2) !== 0;
        const hasExtra = (flags & 4) !== 0;
        const argCountField = flags >>> 3;
        const argCount =
          argCountField === V1_ARG_COUNT_ESCAPE
            ? r.readVarint()
            : argCountField;
        if (argCount > MAX_ARG_COUNT) {
          throw new Error('Argument count exceeded');
        }

        const args: (ArgValue | null)[] = [];
        for (let a = 0; a < argCount; a++) {
          args.push(readArg(localParamIds, allowParamPlaceholder));
        }

        const childParamIds =
          commandId === 'define' ? ([] as string[]) : localParamIds;
        const childAllowPlaceholder =
          commandId === 'define' ? true : allowParamPlaceholder;

        const bodyNodes = hasBody
          ? readNodeList(childParamIds, childAllowPlaceholder, false, depth + 1)
          : undefined;
        const elseNodes = hasElse
          ? readNodeList(childParamIds, childAllowPlaceholder, false, depth + 1)
          : undefined;

        let params: ParamDef[] | undefined;
        let localVars: ParamDef[] | undefined;
        let returnCount: number | undefined;
        let returnTargets:
          | (readonly ['Variable', string] | null)[]
          | undefined;

        if (commandId === 'define') {
          if (hasExtra) {
            const retCnt = r.readVarint();
            if (retCnt > MAX_PARAM_COUNT) {
              throw new Error('Invalid returnCount');
            }
            returnCount = retCnt;
            const pCount = r.readVarint();
            if (pCount > MAX_PARAM_COUNT) {
              throw new Error('Param count exceeded');
            }
            params = [];
            for (let p = 0; p < pCount; p++) {
              params.push({
                id: `p${p}_${generateId().slice(0, 4)}`,
                name: r.readString(),
                allowedTypes: ['Number', 'Variable'],
              });
            }
            const lCount = r.readVarint();
            if (pCount + lCount > MAX_PARAM_COUNT) {
              throw new Error('Local var count exceeded');
            }
            localVars = [];
            for (let l = 0; l < lCount; l++) {
              localVars.push({
                id: `l${l}_${generateId().slice(0, 4)}`,
                name: r.readString(),
                allowedTypes: ['Number', 'Variable'],
              });
            }
          } else {
            returnCount = 0;
            params = [];
            localVars = [];
          }
        } else if (commandId.startsWith('original:')) {
          if (hasExtra) {
            const tCount = r.readVarint();
            if (tCount > MAX_PARAM_COUNT) {
              throw new Error('Return targets count exceeded');
            }
            returnTargets = [];
            for (let t = 0; t < tCount; t++) {
              const ret = readArg(localParamIds, allowParamPlaceholder);
              if (ret !== null && ret[0] !== 'Variable') {
                throw new Error('Invalid returnTarget');
              }
              returnTargets.push(ret);
            }
          } else {
            returnTargets = [];
          }
        }

        const replaceParamPlaceholders = (
          list: readonly CommandNode[],
          realScopedVars: readonly ParamDef[],
        ): readonly CommandNode[] => {
          const map = new Map<string, string>();
          realScopedVars.forEach((p, idx) => map.set(`__v1p_${idx}__`, p.id));
          const mapArg = (av: ArgValue | null): ArgValue | null => {
            if (av && av[0] === 'Variable') {
              const real = map.get(av[1]);
              if (real) return ['Variable', real];
              if (av[1].startsWith('__v1p_')) {
                throw new Error('Param index out of bounds');
              }
            }
            return av;
          };
          return list.map((cn) => ({
            ...cn,
            arguments: cn.arguments.map(mapArg),
            ...(cn.returnTargets
              ? {
                  returnTargets: cn.returnTargets.map(
                    (rt) =>
                      mapArg(rt) as readonly ['Variable', string] | null,
                  ),
                }
              : {}),
            slots: {
              ...(cn.slots.body
                ? {
                    body: replaceParamPlaceholders(
                      cn.slots.body,
                      realScopedVars,
                    ),
                  }
                : {}),
              ...(cn.slots.elseBody
                ? {
                    elseBody: replaceParamPlaceholders(
                      cn.slots.elseBody,
                      realScopedVars,
                    ),
                  }
                : {}),
            },
          }));
        };

        const combinedScopedVars = [...(params ?? []), ...(localVars ?? [])];
        const finalBody =
          commandId === 'define' && bodyNodes
            ? replaceParamPlaceholders(bodyNodes, combinedScopedVars)
            : bodyNodes;
        const finalElse =
          commandId === 'define' && elseNodes
            ? replaceParamPlaceholders(elseNodes, combinedScopedVars)
            : elseNodes;

        const needsSlots =
          hasBody ||
          hasElse ||
          commandId === 'if' ||
          commandId === 'define' ||
          commandId === 'start' ||
          commandId === 'tap' ||
          commandId === 'gamepad' ||
          commandId === 'update' ||
          commandId === 'loop' ||
          commandId === 'repeat';

        const slots: CommandSlots = needsSlots
          ? {
              body: finalBody ?? [],
              ...(commandId === 'if' ? { elseBody: finalElse ?? [] } : {}),
            }
          : {};

        result.push({
          id: nodeId,
          commandId,
          arguments: args,
          slots,
          ...(params !== undefined ? { params } : {}),
          ...(localVars !== undefined ? { localVars } : {}),
          ...(returnCount !== undefined ? { returnCount } : {}),
          ...(returnTargets !== undefined ? { returnTargets } : {}),
        });
      }
      return result;
    };

    const commands = readNodeList([], false, true, 0);
    if (r.remaining() !== 0) return null;

    return {
      version: 1,
      variables,
      commands,
    };
  } catch {
    return null;
  }
}

/**
 * プロジェクトを URL ハッシュ共有形式（#v1. / #v1u.）へエンコードします。
 * - 上限超過や不正値がある場合は例外を送出し、不完全なデータを生成しません。
 * - CompressionStream('deflate-raw') 利用時は圧縮版（#v1.）と非圧縮版（#v1u.）を比較し、
 *   最終的なURLハッシュ文字列が短い方を自動選択します。
 */
export async function encodeProjectToHash(
  project: Project,
): Promise<UrlEncodeResult> {
  const binaryBytes = packProjectV1(project);
  const rawHash = `${PREFIX_V1_RAW}${bytesToBase64Url(binaryBytes)}`;

  let hash = rawHash;
  if (typeof CompressionStream !== 'undefined') {
    try {
      const compressed = await compressDeflateRaw(binaryBytes);
      const compressedHash = `${PREFIX_V1_DEFLATE}${bytesToBase64Url(compressed)}`;
      if (compressedHash.length <= rawHash.length) {
        hash = compressedHash;
      }
    } catch {
      hash = rawHash;
    }
  }

  const byteLength = new TextEncoder().encode(hash).length;
  return {
    hash,
    byteLength,
    isOverLimit: byteLength > MAX_SHARE_BYTES,
  };
}

/**
 * URL末尾のハッシュ文字列からプロジェクトを復元します。
 * - `#v1.`（deflate-raw圧縮）および `#v1u.`（非圧縮）に対応しています。
 * - 破損・上限超過・非対応形式の場合は例外を投げずに `null` を返します。
 */
export async function decodeProjectFromHash(
  hash: string,
): Promise<Project | null> {
  if (!hash || hash === '#' || hash.length > MAX_HASH_LENGTH) return null;

  const normalizedHash = hash.startsWith('#') ? hash : `#${hash}`;
  if (normalizedHash.length > MAX_HASH_LENGTH) return null;

  try {
    if (normalizedHash.startsWith(PREFIX_V1_DEFLATE)) {
      if (typeof DecompressionStream === 'undefined') return null;
      const payload = normalizedHash.slice(PREFIX_V1_DEFLATE.length);
      const compressed = base64UrlToBytes(payload);
      const decompressed = await decompressDeflateRaw(compressed);
      return unpackProjectV1(decompressed);
    }

    if (normalizedHash.startsWith(PREFIX_V1_RAW)) {
      const payload = normalizedHash.slice(PREFIX_V1_RAW.length);
      const rawBytes = base64UrlToBytes(payload);
      return unpackProjectV1(rawBytes);
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * 共有URLをユーザー端末へ受け渡します。
 */
export async function shareProjectUrl(
  url: string,
  title = 'マス目スタジオ',
): Promise<ShareOutcome> {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, url });
      return { method: 'web-share', ok: true };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { method: 'cancelled' };
      }
    }
  }

  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(url);
      return { method: 'clipboard', ok: true };
    } catch {
      // 権限拒否や非HTTPS時は手動表示へフォールバック
    }
  }

  return { method: 'manual', url };
}
