import { formatEnumMemberRef, generateId, parseEnumMemberRef } from '../domain/tree-ops.js';
import type {
  ArgValue,
  BuiltinCommandId,
  CommandId,
  CommandNode,
  CommandSlots,
  ComparisonSymbol,
  CustomSprite,
  EnumDef,
  EnumMemberDef,
  GamepadButton,
  OperatorSymbol,
  ParamDef,
  Project,
  SortOrder,
  StructDef,
  StructFieldDef,
  Variable,
  VarType,
} from '../domain/types.js';
import { SpriteCatalog } from '../master/sprites/index.js';

/** URLハッシュ共有の容量上限（仕様：3,000バイト） */
export const MAX_SHARE_BYTES = 3000;

const PREFIX_V1_DEFLATE = '#v1.';
const PREFIX_V1_RAW = '#v1u.';
const PREFIX_V2_DEFLATE = '#v2.';
const PREFIX_V2_RAW = '#v2u.';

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

const V2_VERSION = 6;
const V2_BUILTIN_IDS: readonly BuiltinCommandId[] = [
  'start', 'tap', 'gamepad', 'update',
  'show', 'delete', 'clear', 'clear_rect', 'rotate', 'flip_x', 'flip_y', 'scale', 'invert', 'show_number', 'show_text',
  'assignment', 'operation', 'random', 'floor', 'ceil', 'round', 'trunc', 'abs', 'sqrt', 'min', 'max', 'clamp', 'sign',
  'if', 'if_button', 'loop', 'repeat', 'continue', 'break', 'end', 'wait', 'return',
  'array_init_1d', 'array_init_2d', 'array_get_1d', 'array_get_2d', 'array_set_1d', 'array_set_2d',
  'array_get_row', 'array_set_row', 'array_len', 'array_find_1d', 'array_find_2d', 'array_includes',
  'array_slice', 'array_push', 'array_pop', 'array_unshift', 'array_shift', 'array_sort',
  'array_unique', 'array_reverse', 'array_remove_at', 'array_insert_at', 'array_fill', 'for_each',
  'define',
  'enum_to_number',
];
const V2_BUILTIN_INDEX_MAP = new Map<string, number>(
  V2_BUILTIN_IDS.map((id, idx) => [id, idx]),
);
const V2_CMD_UNKNOWN = V2_BUILTIN_IDS.length;
const V2_CMD_ORIGINAL_BASE = V2_CMD_UNKNOWN + 1;
/** ver <= 5 時代の組込コマンド数（enum_to_number 追加前） */
const V2_BUILTIN_COUNT_LEGACY_V5 = 62;
const V2_OPERATORS: readonly OperatorSymbol[] = ['+', '-', '*', '/', '%', '^'];
const V2_SORT_ORDERS: readonly SortOrder[] = ['asc', 'desc'];
const V2_BUILTIN_LOCALS: readonly string[] = ['X', 'Y', 'dt', 'it', 'item', 'index'];
const V2_PRESET_SPRITE_IDS: readonly string[] = SpriteCatalog.getAll().map((s) => s.def.id);
const V2_PRESET_SPRITE_MAP = new Map<string, number>(
  V2_PRESET_SPRITE_IDS.map((id, idx) => [id, idx]),
);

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
const V1_VERSION_WITH_SPRITES = 2;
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
const V1_ARG_OP_POW = 0x1f;
const V1_ARG_CUSTOM_SPRITE = 0x20;
const V1_ARG_SORT_ASC = 0x21;
const V1_ARG_SORT_DESC = 0x22;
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

  const customSprites = project.sprites ?? [];
  const w = new BinaryWriter();
  w.writeByte(customSprites.length > 0 ? V1_VERSION_WITH_SPRITES : V1_VERSION);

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
      (isFloat32 ? 8 : 0) |
      (v.varType === 'array1d' ? 16 : v.varType === 'array2d' ? 32 : 0);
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

  const customSpriteIndexMap = new Map<string, number>();
  if (customSprites.length > 0) {
    w.writeVarint(customSprites.length);
    for (let i = 0; i < customSprites.length; i++) {
      const sp = customSprites[i];
      if (!sp) continue;
      customSpriteIndexMap.set(sp.id, i);
      w.writeString(sp.name);
      for (let row = 0; row < 8; row++) {
        let byte = 0;
        for (let col = 0; col < 8; col++) {
          if (sp.pixels[row * 8 + col] === 1) {
            byte |= 1 << (7 - col);
          }
        }
        w.writeByte(byte);
      }
    }
  }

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
        if (arg[1] === '^') {
          w.writeByte(V1_ARG_OP_POW);
          return;
        }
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
      case 'SortOrder': {
        w.writeByte(arg[1] === 'desc' ? V1_ARG_SORT_DESC : V1_ARG_SORT_ASC);
        return;
      }
      case 'Sprite': {
        if (typeof arg[1] !== 'string') {
          throw new Error('Invalid sprite ID');
        }
        const customIdx = customSpriteIndexMap.get(arg[1]);
        if (customIdx !== undefined) {
          w.writeByte(V1_ARG_CUSTOM_SPRITE);
          w.writeVarint(customIdx);
        } else {
          const idx = V1_PRESET_SPRITES.indexOf(arg[1]);
          if (idx >= 0) {
            w.writeByte(V1_ARG_SPRITE_BASE + idx);
          } else {
            w.writeByte(V1_ARG_SPRITE_STR);
            w.writeString(arg[1]);
          }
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
    const binVer = r.readByte();
    if (binVer !== V1_VERSION && binVer !== V1_VERSION_WITH_SPRITES) return null;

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
      const varType =
        (flags & 16) !== 0 ? 'array1d' : (flags & 32) !== 0 ? 'array2d' : undefined;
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
      variables.push({ id, name, ...(varType ? { varType } : {}), initial, readOnly });
    }

    // 2. define ID テーブルを事前発行
    const defCount = r.readVarint();
    if (defCount > MAX_DEFINE_COUNT) return null;
    const defineIds: string[] = [];
    for (let i = 0; i < defCount; i++) {
      defineIds.push(`d_${generateId().slice(0, 8)}`);
    }
    const sprites: CustomSprite[] = [];
    const customSpriteIds: string[] = [];
    if (binVer === V1_VERSION_WITH_SPRITES) {
      const spriteCount = r.readVarint();
      if (spriteCount > MAX_VAR_COUNT) return null;
      for (let i = 0; i < spriteCount; i++) {
        const name = r.readString();
        const pixels: number[] = [];
        for (let row = 0; row < 8; row++) {
          const byte = r.readByte();
          for (let col = 0; col < 8; col++) {
            pixels.push((byte & (1 << (7 - col))) !== 0 ? 1 : 0);
          }
        }
        const id = `custom_${i}_${generateId().slice(0, 4)}`;
        customSpriteIds.push(id);
        sprites.push({ id, name, pixels });
      }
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
        case V1_ARG_OP_POW:
          return ['Operator', '^'];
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
        case V1_ARG_CUSTOM_SPRITE: {
          const idx = r.readVarint();
          const spId = customSpriteIds[idx];
          if (!spId) throw new Error('Custom sprite index out of bounds');
          return ['Sprite', spId];
        }
        case V1_ARG_SORT_ASC:
          return ['SortOrder', 'asc'];
        case V1_ARG_SORT_DESC:
          return ['SortOrder', 'desc'];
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
          commandId === 'if_button' ||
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
              ...(commandId === 'if' || commandId === 'if_button' ? { elseBody: finalElse ?? [] } : {}),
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
      sprites,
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
const V2_ARG_NULL = 0;
const V2_ARG_STRING = 1;
const V2_ARG_NUM_ZERO = 2;
const V2_ARG_NUM_INT = 3;
const V2_ARG_NUM_F32 = 4;
const V2_ARG_NUM_F64 = 5;
const V2_ARG_GLOBAL = 6;
const V2_ARG_LOCAL = 7;
const V2_ARG_BUILTIN_LOCAL = 8;
const V2_ARG_OP = 9;
const V2_ARG_CMP = 10;
const V2_ARG_SPRITE = 11;
const V2_ARG_GAMEPAD = 12;
const V2_ARG_SORT = 13;
const V2_ARG_STRUCT_PATH = 14;
const V2_ARG_STRUCT_KEY = 15;
const V2_ARG_ENUM_MEMBER = 16;

function encodeVarTypeByte(vt: VarType | undefined): number {
  return vt === 'array1d' ? 1 : vt === 'array2d' ? 2 : vt === 'struct' ? 3 : vt === 'enum' ? 4 : 0;
}

function decodeVarTypeByte(b: number): VarType | undefined {
  return b === 1 ? 'array1d' : b === 2 ? 'array2d' : b === 3 ? 'struct' : b === 4 ? 'enum' : undefined;
}

export function packProjectV2(project: Project): Uint8Array {
  if (!project || !Array.isArray(project.variables) || !Array.isArray(project.commands)) {
    throw new Error('Invalid project structure');
  }
  if (project.variables.length > MAX_VAR_COUNT) {
    throw new Error('Variable count exceeded');
  }

  const w = new BinaryWriter();
  w.writeByte(V2_VERSION);

  // 0. 構造体の定義一覧（V2_VERSION >= 4）
  const structs = project.structs ?? [];
  const structIndexMap = new Map<string, number>();
  const fieldLocMap = new Map<string, readonly [number, number]>();
  for (let si = 0; si < structs.length; si++) {
    const st = structs[si];
    if (!st) continue;
    structIndexMap.set(st.id, si);
    for (let fi = 0; fi < st.fields.length; fi++) {
      const f = st.fields[fi];
      if (f) fieldLocMap.set(f.id, [si, fi]);
    }
  }
  const encodeStructIdx = (sid: string | undefined): number => {
    if (!sid) return 0;
    const idx = structIndexMap.get(sid);
    return idx !== undefined ? idx + 1 : 0;
  };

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
      (isFloat32 ? 8 : 0) |
      (v.varType === 'array1d' ? 16 : v.varType === 'array2d' ? 32 : v.varType === 'struct' ? 48 : v.varType === 'enum' ? 64 : 0);
    w.writeByte(flags);
    w.writeString(v.name);
    if (!isPositiveZero) {
      if (isSafeZigzagInt) w.writeZigzag(v.initial);
      else if (isFloat32) w.writeFloat32(v.initial);
      else w.writeFloat64(v.initial);
    }
    if (v.varType === 'array1d') {
      w.writeVarint(Math.max(0, Math.min(10000, Math.trunc(v.initialLength ?? 0))));
      w.writeVarint(encodeStructIdx(v.structId));
    } else if (v.varType === 'array2d') {
      w.writeVarint(Math.max(0, Math.min(1000, Math.trunc(v.initialRows ?? 0))));
      w.writeVarint(Math.max(0, Math.min(1000, Math.trunc(v.initialCols ?? 0))));
      w.writeVarint(encodeStructIdx(v.structId));
    } else if (v.varType === 'struct') {
      w.writeVarint(encodeStructIdx(v.structId));
    }
  }

  // 2. define インデックス
  const defineIndexMap = new Map<string, number>();
  let defSeq = 0;
  for (const cmd of project.commands) {
    if (cmd && cmd.commandId === 'define') {
      defineIndexMap.set(cmd.id, defSeq++);
    }
  }
  w.writeVarint(defSeq);

  // 3. カスタム画像一覧
  const customSprites = project.sprites ?? [];
  const customSpriteIndexMap = new Map<string, number>();
  w.writeVarint(customSprites.length);
  for (let i = 0; i < customSprites.length; i++) {
    const sp = customSprites[i];
    if (!sp) continue;
    customSpriteIndexMap.set(sp.id, i);
    w.writeString(sp.name);
    for (let byteIdx = 0; byteIdx < 8; byteIdx++) {
      let b = 0;
      for (let bit = 0; bit < 8; bit++) {
        if (sp.pixels[byteIdx * 8 + bit] === 1) {
          b |= 1 << bit;
        }
      }
      w.writeByte(b);
    }
  }

  // 3.5. 構造体の定義テーブル（V2_VERSION >= 4）
  w.writeVarint(structs.length);
  for (const st of structs) {
    w.writeString(st.name);
    w.writeVarint(st.fields.length);
    for (const f of st.fields) {
      w.writeByte(encodeVarTypeByte(f.varType));
      w.writeString(f.name);
      if (f.varType === 'struct' || f.varType === 'array1d' || f.varType === 'array2d') {
        w.writeVarint(encodeStructIdx(f.structId));
      }
      if (f.varType === 'array1d') {
        w.writeVarint(Math.max(0, Math.min(10000, Math.trunc(f.initialLength ?? 0))));
      } else if (f.varType === 'array2d') {
        w.writeVarint(Math.max(0, Math.min(1000, Math.trunc(f.initialRows ?? 0))));
        w.writeVarint(Math.max(0, Math.min(1000, Math.trunc(f.initialCols ?? 0))));
      }
    }
  }

  // 3.6. 構造体プロジェクト変数の1段目数値メンバ初期値（V2_VERSION >= 5）
  const structInitEntries: { varIdx: number; fields: { fieldIdx: number; value: number }[] }[] = [];
  for (let vi = 0; vi < project.variables.length; vi++) {
    const v = project.variables[vi];
    if (!v || v.varType !== 'struct' || !v.structId || !v.initialFields) continue;
    const stDef = structs.find((s) => s.id === v.structId);
    if (!stDef) continue;
    const fEntries: { fieldIdx: number; value: number }[] = [];
    for (let fi = 0; fi < stDef.fields.length; fi++) {
      const f = stDef.fields[fi];
      if (!f || f.varType !== 'scalar') continue;
      const val = v.initialFields[f.id];
      if (typeof val === 'number' && Number.isFinite(val) && !Object.is(val, 0)) {
        fEntries.push({ fieldIdx: fi, value: val });
      }
    }
    if (fEntries.length > 0) {
      structInitEntries.push({ varIdx: vi, fields: fEntries });
    }
  }
  w.writeVarint(structInitEntries.length);
  for (const entry of structInitEntries) {
    w.writeVarint(entry.varIdx);
    w.writeVarint(entry.fields.length);
    for (const fe of entry.fields) {
      w.writeVarint(fe.fieldIdx);
      const isNegZero = Object.is(fe.value, -0);
      const isSafeZigzag =
        Number.isInteger(fe.value) &&
        !isNegZero &&
        Math.abs(fe.value) <= MAX_ZIGZAG_ABS;
      const isF32 = !isSafeZigzag && Object.is(Math.fround(fe.value), fe.value);
      if (isSafeZigzag) {
        w.writeByte(0);
        w.writeZigzag(fe.value);
      } else if (isF32) {
        w.writeByte(1);
        w.writeFloat32(fe.value);
      } else {
        w.writeByte(2);
        w.writeFloat64(fe.value);
      }
    }
  }

  // 3.7. 列挙型の定義テーブル（V2_VERSION >= 6）
  const enums = project.enums ?? [];
  const enumIndexMap = new Map<string, number>();
  const enumMemberLocMap = new Map<string, readonly [number, number]>();
  w.writeVarint(enums.length);
  for (let ei = 0; ei < enums.length; ei++) {
    const en = enums[ei];
    if (!en) continue;
    enumIndexMap.set(en.id, ei);
    w.writeString(en.name);
    w.writeVarint(en.members.length);
    for (let mi = 0; mi < en.members.length; mi++) {
      const m = en.members[mi];
      if (!m) continue;
      enumMemberLocMap.set(`${en.id}.${m.id}`, [ei, mi]);
      w.writeString(m.name);
      const isNegZero = Object.is(m.value, -0);
      const isSafeZigzag =
        Number.isInteger(m.value) &&
        !isNegZero &&
        Math.abs(m.value) <= MAX_ZIGZAG_ABS;
      const isF32 = !isSafeZigzag && Object.is(Math.fround(m.value), m.value);
      if (isSafeZigzag) {
        w.writeByte(0);
        w.writeZigzag(m.value);
      } else if (isF32) {
        w.writeByte(1);
        w.writeFloat32(m.value);
      } else {
        w.writeByte(2);
        w.writeFloat64(m.value);
      }
    }
  }
  const encodeEnumIdx = (eid: string | undefined): number => {
    if (!eid) return 0;
    const idx = enumIndexMap.get(eid);
    return idx !== undefined ? idx + 1 : 0;
  };

  // 3.8. 変数・構造体メンバの enumId マッピング（V2_VERSION >= 6）
  const varEnumLinks: [number, number][] = [];
  for (let vi = 0; vi < project.variables.length; vi++) {
    const v = project.variables[vi];
    if (v?.enumId) {
      const eIdx = encodeEnumIdx(v.enumId);
      if (eIdx > 0) varEnumLinks.push([vi, eIdx]);
    }
  }
  w.writeVarint(varEnumLinks.length);
  for (const [vi, eIdx] of varEnumLinks) {
    w.writeVarint(vi);
    w.writeVarint(eIdx);
  }
  const fieldEnumLinks: [number, number, number][] = [];
  for (let si = 0; si < structs.length; si++) {
    const st = structs[si];
    if (!st) continue;
    for (let fi = 0; fi < st.fields.length; fi++) {
      const f = st.fields[fi];
      if (f?.enumId) {
        const eIdx = encodeEnumIdx(f.enumId);
        if (eIdx > 0) fieldEnumLinks.push([si, fi, eIdx]);
      }
    }
  }
  w.writeVarint(fieldEnumLinks.length);
  for (const [si, fi, eIdx] of fieldEnumLinks) {
    w.writeVarint(si);
    w.writeVarint(fi);
    w.writeVarint(eIdx);
  }

  const writeParamList = (list: readonly ParamDef[]): void => {
    if (list.length > MAX_PARAM_COUNT) throw new Error('Param count exceeded');
    w.writeVarint(list.length);
    for (const p of list) {
      w.writeByte(encodeVarTypeByte(p.varType));
      w.writeString(p.name);
      if (p.varType === 'struct' || p.varType === 'array1d' || p.varType === 'array2d') {
        w.writeVarint(encodeStructIdx(p.structId));
      }
      if (p.varType === 'enum' || p.varType === 'array1d' || p.varType === 'array2d') {
        w.writeVarint(encodeEnumIdx(p.enumId));
      }
    }
  };

  const writeArgV2 = (
    arg: ArgValue | null,
    scopedLocalMap: ReadonlyMap<string, number>,
  ): void => {
    if (arg === null) {
      w.writeByte(V2_ARG_NULL);
      return;
    }
    switch (arg[0]) {
      case 'String':
        w.writeByte(V2_ARG_STRING);
        w.writeString(arg[1]);
        return;
      case 'Number': {
        const n = arg[1];
        if (!Number.isFinite(n)) throw new Error('Invalid number argument');
        if (Object.is(n, 0)) {
          w.writeByte(V2_ARG_NUM_ZERO);
        } else if (Number.isInteger(n) && !Object.is(n, -0) && Math.abs(n) <= MAX_ZIGZAG_ABS) {
          w.writeByte(V2_ARG_NUM_INT);
          w.writeZigzag(n);
        } else if (Object.is(Math.fround(n), n)) {
          w.writeByte(V2_ARG_NUM_F32);
          w.writeFloat32(n);
        } else {
          w.writeByte(V2_ARG_NUM_F64);
          w.writeFloat64(n);
        }
        return;
      }
      case 'Variable': {
        const varId = arg[1];
        const parsedEnumRef = parseEnumMemberRef(varId);
        if (parsedEnumRef) {
          const loc = enumMemberLocMap.get(`${parsedEnumRef.enumId}.${parsedEnumRef.memberId}`);
          if (!loc) throw new Error(`Unknown enum member: ${varId}`);
          w.writeByte(V2_ARG_ENUM_MEMBER);
          w.writeVarint(loc[0]);
          w.writeVarint(loc[1]);
          return;
        }
        if (varId.includes('.')) {
          const parts = varId.split('.');
          const rootId = parts[0] ?? '';
          const fieldParts = parts.slice(1);
          const locs = fieldParts.map((fid) => {
            const loc = fieldLocMap.get(fid);
            if (!loc) throw new Error(`Unknown struct field: ${fid}`);
            return loc;
          });
          w.writeByte(V2_ARG_STRUCT_PATH);
          const rlIdx = scopedLocalMap.get(rootId);
          if (rlIdx !== undefined) {
            w.writeByte(V2_ARG_LOCAL);
            w.writeVarint(rlIdx);
          } else {
            const rgIdx = globalIndexMap.get(rootId);
            if (rgIdx !== undefined) {
              w.writeByte(V2_ARG_GLOBAL);
              w.writeVarint(rgIdx);
            } else {
              const rblIdx = V2_BUILTIN_LOCALS.indexOf(rootId);
              if (rblIdx >= 0) {
                w.writeByte(V2_ARG_BUILTIN_LOCAL);
                w.writeByte(rblIdx);
              } else {
                throw new Error(`Unknown variable reference: ${rootId}`);
              }
            }
          }
          w.writeVarint(locs.length);
          for (const [si, fi] of locs) {
            w.writeVarint(si);
            w.writeVarint(fi);
          }
          return;
        }
        const lIdx = scopedLocalMap.get(varId);
        if (lIdx !== undefined) {
          w.writeByte(V2_ARG_LOCAL);
          w.writeVarint(lIdx);
          return;
        }
        const gIdx = globalIndexMap.get(varId);
        if (gIdx !== undefined) {
          w.writeByte(V2_ARG_GLOBAL);
          w.writeVarint(gIdx);
          return;
        }
        const blIdx = V2_BUILTIN_LOCALS.indexOf(varId);
        if (blIdx >= 0) {
          w.writeByte(V2_ARG_BUILTIN_LOCAL);
          w.writeByte(blIdx);
          return;
        }
        throw new Error(`Unknown variable reference: ${varId}`);
      }
      case 'Operator': {
        const idx = V2_OPERATORS.indexOf(arg[1]);
        if (idx < 0) throw new Error('Invalid operator');
        w.writeByte(V2_ARG_OP);
        w.writeByte(idx);
        return;
      }
      case 'Comparison': {
        const idx = V1_COMPARISONS.indexOf(arg[1]);
        if (idx < 0) throw new Error('Invalid comparison');
        w.writeByte(V2_ARG_CMP);
        w.writeByte(idx);
        return;
      }
      case 'Sprite': {
        w.writeByte(V2_ARG_SPRITE);
        const pIdx = V2_PRESET_SPRITE_MAP.get(arg[1]);
        if (pIdx !== undefined) {
          w.writeByte(0);
          w.writeVarint(pIdx);
          return;
        }
        const cIdx = customSpriteIndexMap.get(arg[1]);
        if (cIdx !== undefined) {
          w.writeByte(1);
          w.writeVarint(cIdx);
          return;
        }
        w.writeByte(2);
        w.writeString(arg[1]);
        return;
      }
      case 'Gamepad': {
        const idx = V1_GAMEPADS.indexOf(arg[1]);
        if (idx < 0) throw new Error('Invalid gamepad');
        w.writeByte(V2_ARG_GAMEPAD);
        w.writeByte(idx);
        return;
      }
      case 'SortOrder': {
        const idx = V2_SORT_ORDERS.indexOf(arg[1]);
        if (idx < 0) throw new Error('Invalid sort order');
        w.writeByte(V2_ARG_SORT);
        w.writeByte(idx);
        return;
      }
    }
  };

  let totalNodeCount = 0;
  const writeNodeListV2 = (
    nodes: readonly CommandNode[],
    scopedLocalMap: ReadonlyMap<string, number>,
    depth: number,
  ): void => {
    if (depth > MAX_NEST_DEPTH) throw new Error('Nest depth exceeded');
    w.writeVarint(nodes.length);
    for (const node of nodes) {
      totalNodeCount++;
      if (totalNodeCount > MAX_CMD_COUNT) throw new Error('Total command count exceeded');

      if (node.commandId.startsWith('original:')) {
        const defId = node.commandId.slice('original:'.length);
        const defIdx = defineIndexMap.get(defId);
        if (defIdx === undefined) throw new Error('Unknown original command');
        w.writeVarint(V2_CMD_ORIGINAL_BASE + defIdx);
      } else {
        const bIdx = V2_BUILTIN_INDEX_MAP.get(node.commandId);
        if (bIdx !== undefined) {
          w.writeVarint(bIdx);
        } else {
          w.writeVarint(V2_CMD_UNKNOWN);
          w.writeString(node.commandId);
        }
      }

      const hasBody = Boolean(node.slots.body && node.slots.body.length > 0);
      const hasElse = Boolean(node.slots.elseBody && node.slots.elseBody.length > 0);
      const defineReturns: readonly ParamDef[] =
        node.commandId === 'define'
          ? node.returns ??
            Array.from(
              { length: Math.max(0, Math.floor(node.returnCount ?? 0)) },
              (_, idx) => ({
                id: `r${idx}`,
                name: `戻り値${idx + 1}`,
                allowedTypes: ['Number', 'Variable'] as const,
              }),
            )
          : [];
      const hasExtra =
        node.commandId === 'define'
          ? Boolean(
              defineReturns.length > 0 ||
                (node.params && node.params.length > 0) ||
                (node.localVars && node.localVars.length > 0),
            )
          : node.commandId.startsWith('original:')
            ? Boolean(node.returnTargets && node.returnTargets.length > 0)
            : Boolean(
                (node.localVars && node.localVars.length > 0) ||
                  (node.builtinLocalNames && Object.keys(node.builtinLocalNames).length > 0),
              );

      const totalArgs = node.arguments.length;
      if (totalArgs > MAX_ARG_COUNT) throw new Error('Argument count exceeded');
      const argCountField = totalArgs >= V1_ARG_COUNT_ESCAPE ? V1_ARG_COUNT_ESCAPE : totalArgs;
      const flags =
        (hasBody ? 1 : 0) |
        (hasElse ? 2 : 0) |
        (hasExtra ? 4 : 0) |
        (argCountField << 3);
      w.writeByte(flags);
      if (argCountField === V1_ARG_COUNT_ESCAPE) {
        w.writeVarint(totalArgs);
      }

      // v2では hasExtra を body/elseBody より先に書き込む
      // loop は条件式（arguments）内で自身のローカル変数を参照できるため、arguments より先に書き込む
      const childLocalMap =
        node.commandId === 'define' ? new Map<string, number>() : new Map(scopedLocalMap);

      if (node.commandId === 'loop' && hasExtra && node.localVars) {
        writeParamList(node.localVars);
        for (const lv of node.localVars) {
          childLocalMap.set(lv.id, childLocalMap.size);
        }
      }

      const argLocalMap = node.commandId === 'loop' ? childLocalMap : scopedLocalMap;
      for (let i = 0; i < totalArgs; i++) {
        const a = node.arguments[i] ?? null;
        if (node.commandId === 'array_sort' && i === 2 && a && a[0] === 'String' && a[1].trim().length > 0) {
          const fieldParts = a[1].split('.');
          const locs = fieldParts.map((fid) => fieldLocMap.get(fid));
          if (locs.every((l): l is readonly [number, number] => l !== undefined)) {
            w.writeByte(V2_ARG_STRUCT_KEY);
            w.writeVarint(locs.length);
            for (const [si, fi] of locs) {
              w.writeVarint(si);
              w.writeVarint(fi);
            }
            continue;
          }
        }
        writeArgV2(a, argLocalMap);
      }

      if (hasExtra && node.commandId !== 'loop') {
        if (node.commandId === 'define') {
          const params = node.params ?? [];
          const localVars = node.localVars ?? [];
          writeParamList(params);
          writeParamList(localVars);
          writeParamList(defineReturns);
          for (const p of params) {
            childLocalMap.set(p.id, childLocalMap.size);
          }
          for (const lv of localVars) {
            childLocalMap.set(lv.id, childLocalMap.size);
          }
        } else if (node.commandId.startsWith('original:') && node.returnTargets) {
          if (node.returnTargets.length > MAX_PARAM_COUNT) {
            throw new Error('Return targets count exceeded');
          }
          w.writeVarint(node.returnTargets.length);
          for (const rt of node.returnTargets) {
            writeArgV2(rt ?? null, scopedLocalMap);
          }
        } else if (node.commandId === 'repeat' || node.commandId === 'for_each') {
          writeParamList(node.localVars ?? []);
          const entries = Object.entries(node.builtinLocalNames ?? {}).filter(
            ([, v]) => typeof v === 'string' && v.trim().length > 0,
          );
          w.writeVarint(entries.length);
          for (const [k, v] of entries) {
            w.writeString(k);
            w.writeString(v);
          }
          for (const lv of node.localVars ?? []) {
            childLocalMap.set(lv.id, childLocalMap.size);
          }
        } else if (node.localVars) {
          writeParamList(node.localVars);
          for (const lv of node.localVars) {
            childLocalMap.set(lv.id, childLocalMap.size);
          }
        }
      }

      if (node.commandId === 'repeat') {
        childLocalMap.set(`${node.id}::index`, childLocalMap.size);
      } else if (node.commandId === 'for_each') {
        childLocalMap.set(`${node.id}::item`, childLocalMap.size);
        childLocalMap.set(`${node.id}::index`, childLocalMap.size);
      }

      if (hasBody && node.slots.body) {
        writeNodeListV2(node.slots.body, childLocalMap, depth + 1);
      }
      if (hasElse && node.slots.elseBody) {
        writeNodeListV2(node.slots.elseBody, childLocalMap, depth + 1);
      }
    }
  };

  writeNodeListV2(project.commands, new Map(), 0);
  return w.toUint8Array();
}

export function unpackProjectV2(bytes: Uint8Array): Project | null {
  try {
    const r = new BinaryReader(bytes);
    const ver = r.readByte();
    if (ver !== 3 && ver !== 4 && ver !== 5 && ver !== V2_VERSION) return null;
    const hasStructSupport = ver >= 4;
    const hasStructInitialFields = ver >= 5;
    const hasEnumSupport = ver >= 6;
    const builtinLen = hasEnumSupport ? V2_BUILTIN_IDS.length : V2_BUILTIN_COUNT_LEGACY_V5;
    const cmdUnknownCode = builtinLen;
    const cmdOriginalBase = cmdUnknownCode + 1;

    // 1. 変数一覧
    const varCount = r.readVarint();
    if (varCount > MAX_VAR_COUNT) return null;
    const variables: Variable[] = [];
    const varIds: string[] = [];
    const varStructIndices: (number | undefined)[] = [];
    for (let i = 0; i < varCount; i++) {
      const flags = r.readByte();
      const readOnly = (flags & 1) !== 0;
      const isZero = (flags & 2) !== 0;
      const isInt = (flags & 4) !== 0;
      const isFloat32 = (flags & 8) !== 0;
      const vtBits = flags & (hasEnumSupport ? 112 : 48);
      const varType: VarType | undefined =
        vtBits === 16 ? 'array1d' : vtBits === 32 ? 'array2d' : vtBits === 48 ? 'struct' : vtBits === 64 ? 'enum' : undefined;
      const name = r.readString();
      const initial = isZero
        ? 0
        : isInt
          ? r.readZigzag()
          : isFloat32
            ? r.readFloat32()
            : r.readFloat64();
      const initialLength = varType === 'array1d' ? r.readVarint() : undefined;
      const initialRows = varType === 'array2d' ? r.readVarint() : undefined;
      const initialCols = varType === 'array2d' ? r.readVarint() : undefined;
      let rawStructIdx: number | undefined;
      if (hasStructSupport && (varType === 'array1d' || varType === 'array2d' || varType === 'struct')) {
        rawStructIdx = r.readVarint();
      }
      varStructIndices.push(rawStructIdx);
      const id = `v${i}_${generateId().slice(0, 4)}`;
      varIds.push(id);
      variables.push({
        id,
        name,
        ...(varType ? { varType } : {}),
        initial,
        ...(initialLength !== undefined ? { initialLength } : {}),
        ...(initialRows !== undefined ? { initialRows } : {}),
        ...(initialCols !== undefined ? { initialCols } : {}),
        readOnly,
      });
    }

    // 2. define ID テーブル
    const defCount = r.readVarint();
    if (defCount > MAX_DEFINE_COUNT) return null;
    const defineIds: string[] = [];
    for (let i = 0; i < defCount; i++) {
      defineIds.push(`d_${generateId().slice(0, 8)}`);
    }

    // 3. カスタム画像一覧
    const spCount = r.readVarint();
    if (spCount > 256) return null;
    const sprites: CustomSprite[] = [];
    const customSpriteIds: string[] = [];
    for (let i = 0; i < spCount; i++) {
      const name = r.readString();
      const pixels: number[] = new Array<number>(64).fill(0);
      for (let byteIdx = 0; byteIdx < 8; byteIdx++) {
        const b = r.readByte();
        for (let bit = 0; bit < 8; bit++) {
          if ((b & (1 << bit)) !== 0) {
            pixels[byteIdx * 8 + bit] = 1;
          }
        }
      }
      const spId = `sp_${generateId().slice(0, 8)}`;
      customSpriteIds.push(spId);
      sprites.push({ id: spId, name, pixels });
    }

    // 3.5. 構造体の定義テーブル（ver >= 4）
    const structs: StructDef[] = [];
    const structIds: string[] = [];
    if (hasStructSupport) {
      const stCount = r.readVarint();
      if (stCount > 256) return null;
      const rawStructFields: { name: string; varType: VarType; rawStructIdx: number; initialLength?: number; initialRows?: number; initialCols?: number }[][] = [];
      const structNames: string[] = [];
      for (let si = 0; si < stCount; si++) {
        structIds.push(`st_${si}_${generateId().slice(0, 4)}`);
        structNames.push(r.readString());
        const fCount = r.readVarint();
        if (fCount > 256) return null;
        const fieldsRaw: { name: string; varType: VarType; rawStructIdx: number; initialLength?: number; initialRows?: number; initialCols?: number }[] = [];
        for (let fi = 0; fi < fCount; fi++) {
          const fvt = decodeVarTypeByte(r.readByte()) ?? 'scalar';
          const fname = r.readString();
          const rawSid = (fvt === 'struct' || fvt === 'array1d' || fvt === 'array2d') ? r.readVarint() : 0;
          const initialLength = fvt === 'array1d' ? r.readVarint() : undefined;
          const initialRows = fvt === 'array2d' ? r.readVarint() : undefined;
          const initialCols = fvt === 'array2d' ? r.readVarint() : undefined;
          fieldsRaw.push({
            name: fname,
            varType: fvt,
            rawStructIdx: rawSid,
            ...(initialLength !== undefined ? { initialLength } : {}),
            ...(initialRows !== undefined ? { initialRows } : {}),
            ...(initialCols !== undefined ? { initialCols } : {}),
          });
        }
        rawStructFields.push(fieldsRaw);
      }
      for (let si = 0; si < stCount; si++) {
        const fields: StructFieldDef[] = (rawStructFields[si] ?? []).map((rf, fi) => {
          const mappedSid = rf.rawStructIdx > 0 ? structIds[rf.rawStructIdx - 1] : undefined;
          return {
            id: `sf_${si}_${fi}_${generateId().slice(0, 4)}`,
            name: rf.name,
            varType: rf.varType,
            ...(mappedSid ? { structId: mappedSid } : {}),
            ...(rf.initialLength !== undefined ? { initialLength: rf.initialLength } : {}),
            ...(rf.initialRows !== undefined ? { initialRows: rf.initialRows } : {}),
            ...(rf.initialCols !== undefined ? { initialCols: rf.initialCols } : {}),
          };
        });
        structs.push({
          id: structIds[si] as string,
          name: structNames[si] ?? '',
          fields,
        });
      }
      for (let i = 0; i < variables.length; i++) {
        const rIdx = varStructIndices[i];
        if (rIdx !== undefined && rIdx > 0) {
          const mappedSid = structIds[rIdx - 1];
          const v = variables[i];
          if (mappedSid && v) {
            variables[i] = { ...v, structId: mappedSid };
          }
        }
      }
    }

    // 3.6. 構造体プロジェクト変数の1段目数値メンバ初期値（ver >= 5）
    if (hasStructInitialFields) {
      const initEntryCount = r.readVarint();
      if (initEntryCount > MAX_VAR_COUNT) return null;
      for (let ei = 0; ei < initEntryCount; ei++) {
        const vi = r.readVarint();
        const fEntryCount = r.readVarint();
        if (fEntryCount > 256) return null;
        const v = variables[vi];
        const stDef = v?.structId ? structs.find((s) => s.id === v.structId) : undefined;
        const parsedFields: Record<string, number> = {};
        for (let k = 0; k < fEntryCount; k++) {
          const fi = r.readVarint();
          const numKind = r.readByte();
          const val =
            numKind === 0
              ? r.readZigzag()
              : numKind === 1
                ? r.readFloat32()
                : r.readFloat64();
          const f = stDef?.fields[fi];
          if (f && f.varType === 'scalar' && Number.isFinite(val) && !Object.is(val, 0)) {
            parsedFields[f.id] = val;
          }
        }
        if (v && v.varType === 'struct' && Object.keys(parsedFields).length > 0) {
          variables[vi] = { ...v, initialFields: parsedFields };
        }
      }
    }

    // 3.7. 列挙型の定義テーブル（ver >= 6）
    const enums: EnumDef[] = [];
    const enumIds: string[] = [];
    if (hasEnumSupport) {
      const enCount = r.readVarint();
      if (enCount > 256) return null;
      for (let ei = 0; ei < enCount; ei++) {
        const eId = `en_${ei}_${generateId().slice(0, 4)}`;
        enumIds.push(eId);
        const eName = r.readString();
        const mCount = r.readVarint();
        if (mCount > 256) return null;
        const members: EnumMemberDef[] = [];
        for (let mi = 0; mi < mCount; mi++) {
          const mName = r.readString();
          const numKind = r.readByte();
          const value =
            numKind === 0
              ? r.readZigzag()
              : numKind === 1
                ? r.readFloat32()
                : r.readFloat64();
          members.push({
            id: `em_${ei}_${mi}_${generateId().slice(0, 4)}`,
            name: mName,
            value: Number.isFinite(value) ? value : 0,
          });
        }
        enums.push({ id: eId, name: eName, members });
      }
      // 3.8. 変数・構造体メンバの enumId マッピング
      const varEnumCount = r.readVarint();
      if (varEnumCount > MAX_VAR_COUNT) return null;
      for (let k = 0; k < varEnumCount; k++) {
        const vi = r.readVarint();
        const eIdx = r.readVarint();
        const mappedEid = eIdx > 0 ? enumIds[eIdx - 1] : undefined;
        const v = variables[vi];
        if (v && mappedEid) {
          variables[vi] = { ...v, enumId: mappedEid };
        }
      }
      const fieldEnumCount = r.readVarint();
      if (fieldEnumCount > 4096) return null;
      for (let k = 0; k < fieldEnumCount; k++) {
        const si = r.readVarint();
        const fi = r.readVarint();
        const eIdx = r.readVarint();
        const mappedEid = eIdx > 0 ? enumIds[eIdx - 1] : undefined;
        const st = structs[si];
        if (st && mappedEid && st.fields[fi]) {
          const nextFields = st.fields.map((f, idx) =>
            idx === fi ? { ...f, enumId: mappedEid } : f,
          );
          structs[si] = { ...st, fields: nextFields };
        }
      }
    }

    const readParamList = (): ParamDef[] => {
      const cnt = r.readVarint();
      if (cnt > MAX_PARAM_COUNT) throw new Error('Param count exceeded');
      const list: ParamDef[] = [];
      for (let i = 0; i < cnt; i++) {
        const varType = decodeVarTypeByte(r.readByte());
        const name = r.readString();
        let mappedSid: string | undefined;
        let mappedEid: string | undefined;
        if (hasStructSupport && (varType === 'struct' || varType === 'array1d' || varType === 'array2d')) {
          const rawSid = r.readVarint();
          mappedSid = rawSid > 0 ? structIds[rawSid - 1] : undefined;
        }
        if (hasEnumSupport && (varType === 'enum' || varType === 'array1d' || varType === 'array2d')) {
          const rawEid = r.readVarint();
          mappedEid = rawEid > 0 ? enumIds[rawEid - 1] : undefined;
        }
        list.push({
          id: `lp_${generateId().slice(0, 6)}`,
          name,
          ...(varType ? { varType } : {}),
          ...(mappedSid ? { structId: mappedSid } : {}),
          ...(mappedEid ? { enumId: mappedEid } : {}),
          allowedTypes: ['Number', 'Variable'],
        });
      }
      return list;
    };

    const readArgV2 = (scopedLocalIds: readonly string[]): ArgValue | null => {
      const tag = r.readByte();
      switch (tag) {
        case V2_ARG_NULL:
          return null;
        case V2_ARG_STRING:
          return ['String', r.readString()];
        case V2_ARG_NUM_ZERO:
          return ['Number', 0];
        case V2_ARG_NUM_INT:
          return ['Number', r.readZigzag()];
        case V2_ARG_NUM_F32:
          return ['Number', r.readFloat32()];
        case V2_ARG_NUM_F64:
          return ['Number', r.readFloat64()];
        case V2_ARG_STRUCT_PATH: {
          const rootTag = r.readByte();
          let rootId: string | undefined;
          if (rootTag === V2_ARG_GLOBAL) {
            rootId = varIds[r.readVarint()];
          } else if (rootTag === V2_ARG_LOCAL) {
            rootId = scopedLocalIds[r.readVarint()];
          } else if (rootTag === V2_ARG_BUILTIN_LOCAL) {
            rootId = V2_BUILTIN_LOCALS[r.readByte()];
          }
          const pathLen = r.readVarint();
          if (!rootId || pathLen > 32) return null;
          const fids: string[] = [];
          for (let pi = 0; pi < pathLen; pi++) {
            const si = r.readVarint();
            const fi = r.readVarint();
            const fid = structs[si]?.fields[fi]?.id;
            if (!fid) return null;
            fids.push(fid);
          }
          return ['Variable', [rootId, ...fids].join('.')];
        }
        case V2_ARG_ENUM_MEMBER: {
          const ei = r.readVarint();
          const mi = r.readVarint();
          const en = enums[ei];
          const mem = en?.members[mi];
          if (!en || !mem) return null;
          return ['Variable', formatEnumMemberRef(en.id, mem.id)];
        }
        case V2_ARG_STRUCT_KEY: {
          const pathLen = r.readVarint();
          if (pathLen > 32) return null;
          const fids: string[] = [];
          for (let pi = 0; pi < pathLen; pi++) {
            const si = r.readVarint();
            const fi = r.readVarint();
            const fid = structs[si]?.fields[fi]?.id;
            if (!fid) return null;
            fids.push(fid);
          }
          return ['String', fids.join('.')];
        }
        case V2_ARG_GLOBAL: {
          const gIdx = r.readVarint();
          const gId = varIds[gIdx];
          if (!gId) throw new Error('Global var out of bounds');
          return ['Variable', gId];
        }
        case V2_ARG_LOCAL: {
          const lIdx = r.readVarint();
          const lId = scopedLocalIds[lIdx];
          if (!lId) throw new Error('Local var out of bounds');
          return ['Variable', lId];
        }
        case V2_ARG_BUILTIN_LOCAL: {
          const bIdx = r.readByte();
          const bId = V2_BUILTIN_LOCALS[bIdx];
          if (!bId) throw new Error('Invalid builtin local');
          return ['Variable', bId];
        }
        case V2_ARG_OP: {
          const op = V2_OPERATORS[r.readByte()];
          if (!op) throw new Error('Invalid operator');
          return ['Operator', op];
        }
        case V2_ARG_CMP: {
          const cmp = V1_COMPARISONS[r.readByte()];
          if (!cmp) throw new Error('Invalid comparison');
          return ['Comparison', cmp];
        }
        case V2_ARG_SPRITE: {
          const kind = r.readByte();
          if (kind === 0) {
            const spId = V2_PRESET_SPRITE_IDS[r.readVarint()];
            if (!spId) throw new Error('Invalid preset sprite');
            return ['Sprite', spId];
          }
          if (kind === 1) {
            const spId = customSpriteIds[r.readVarint()];
            if (!spId) throw new Error('Invalid custom sprite');
            return ['Sprite', spId];
          }
          return ['Sprite', r.readString()];
        }
        case V2_ARG_GAMEPAD: {
          const gp = V1_GAMEPADS[r.readByte()];
          if (!gp) throw new Error('Invalid gamepad');
          return ['Gamepad', gp];
        }
        case V2_ARG_SORT: {
          const so = V2_SORT_ORDERS[r.readByte()];
          if (!so) throw new Error('Invalid sort order');
          return ['SortOrder', so];
        }
        default:
          throw new Error(`Unknown v2 arg tag: ${tag}`);
      }
    };

    let topDefineCursor = 0;
    let totalNodeCount = 0;
    const readNodeListV2 = (
      scopedLocalIds: readonly string[],
      isTopLevel: boolean,
      depth: number,
    ): CommandNode[] => {
      if (depth > MAX_NEST_DEPTH) throw new Error('Nest depth exceeded');
      const count = r.readVarint();
      if (count > MAX_CMD_COUNT) throw new Error('Command count exceeded');
      const result: CommandNode[] = [];

      for (let i = 0; i < count; i++) {
        totalNodeCount++;
        if (totalNodeCount > MAX_CMD_COUNT) throw new Error('Total command count exceeded');

        const cmdCode = r.readVarint();
        let commandId: CommandId;
        let nodeId = generateId();

        if (cmdCode < builtinLen) {
          const builtin = V2_BUILTIN_IDS[cmdCode];
          if (!builtin) throw new Error('Invalid builtin code');
          commandId = builtin;
          if (isTopLevel && builtin === 'define') {
            if (topDefineCursor >= defineIds.length) throw new Error('Define count mismatch');
            const assigned = defineIds[topDefineCursor++];
            if (assigned) nodeId = assigned;
          }
        } else if (cmdCode === cmdUnknownCode) {
          commandId = r.readString() as CommandId;
        } else {
          const defIdx = cmdCode - cmdOriginalBase;
          const targetDefId = defineIds[defIdx];
          if (!targetDefId) throw new Error('Invalid define reference index');
          commandId = `original:${targetDefId}`;
        }

        const flags = r.readByte();
        const hasBody = (flags & 1) !== 0;
        const hasElse = (flags & 2) !== 0;
        const hasExtra = (flags & 4) !== 0;
        const argCountField = flags >>> 3;
        const argCount =
          argCountField === V1_ARG_COUNT_ESCAPE ? r.readVarint() : argCountField;
        if (argCount > MAX_ARG_COUNT) throw new Error('Argument count exceeded');

        let params: ParamDef[] | undefined;
        let localVars: ParamDef[] | undefined;
        let builtinLocalNames: Readonly<Record<string, string>> | undefined;
        let returns: ParamDef[] | undefined;
        let returnCount: number | undefined;
        let returnTargets: (readonly ['Variable', string] | null)[] | undefined;

        const childScopedLocalIds =
          commandId === 'define' ? [] : [...scopedLocalIds];

        if (commandId === 'loop' && hasExtra) {
          localVars = readParamList();
          for (const lv of localVars) childScopedLocalIds.push(lv.id);
        }

        const argScopedLocalIds =
          commandId === 'loop' ? childScopedLocalIds : scopedLocalIds;
        const args: (ArgValue | null)[] = [];
        for (let a = 0; a < argCount; a++) {
          args.push(readArgV2(argScopedLocalIds));
        }

        if (commandId === 'define') {
          if (hasExtra) {
            params = readParamList();
            localVars = readParamList();
            returns = readParamList();
            returnCount = returns.length;
            for (const p of params) childScopedLocalIds.push(p.id);
            for (const lv of localVars) childScopedLocalIds.push(lv.id);
          } else {
            params = [];
            localVars = [];
            returns = [];
            returnCount = 0;
          }
        } else if (commandId.startsWith('original:')) {
          if (hasExtra) {
            const tCount = r.readVarint();
            if (tCount > MAX_PARAM_COUNT) throw new Error('Return targets count exceeded');
            returnTargets = [];
            for (let t = 0; t < tCount; t++) {
              const ret = readArgV2(scopedLocalIds);
              if (ret !== null && ret[0] !== 'Variable') {
                throw new Error('Invalid returnTarget');
              }
              returnTargets.push(ret);
            }
          } else {
            returnTargets = [];
          }
        } else if (hasExtra && (commandId === 'repeat' || commandId === 'for_each')) {
          localVars = readParamList();
          const bCount = r.readVarint();
          if (bCount > 16) throw new Error('Too many builtin local names');
          if (bCount > 0) {
            const map: Record<string, string> = {};
            for (let b = 0; b < bCount; b++) {
              const k = r.readString();
              const v = r.readString();
              if (v.trim().length > 0) map[k] = v;
            }
            if (Object.keys(map).length > 0) builtinLocalNames = map;
          }
          for (const lv of localVars) childScopedLocalIds.push(lv.id);
        } else if (hasExtra && commandId !== 'loop') {
          localVars = readParamList();
          for (const lv of localVars) childScopedLocalIds.push(lv.id);
        }

        if (commandId === 'repeat') {
          childScopedLocalIds.push(`${nodeId}::index`);
        } else if (commandId === 'for_each') {
          childScopedLocalIds.push(`${nodeId}::item`);
          childScopedLocalIds.push(`${nodeId}::index`);
        }

        const bodyNodes = hasBody
          ? readNodeListV2(childScopedLocalIds, false, depth + 1)
          : undefined;
        const elseNodes = hasElse
          ? readNodeListV2(childScopedLocalIds, false, depth + 1)
          : undefined;

        const needsSlots =
          hasBody ||
          hasElse ||
          commandId === 'if' ||
          commandId === 'if_button' ||
          commandId === 'define' ||
          commandId === 'start' ||
          commandId === 'tap' ||
          commandId === 'gamepad' ||
          commandId === 'update' ||
          commandId === 'loop' ||
          commandId === 'repeat' ||
          commandId === 'for_each';

        const slots: CommandSlots = needsSlots
          ? {
              body: bodyNodes ?? [],
              ...(commandId === 'if' || commandId === 'if_button'
                ? { elseBody: elseNodes ?? [] }
                : {}),
            }
          : {};

        result.push({
          id: nodeId,
          commandId,
          arguments: args,
          slots,
          ...(params !== undefined ? { params } : {}),
          ...(localVars !== undefined ? { localVars } : {}),
          ...(builtinLocalNames !== undefined ? { builtinLocalNames } : {}),
          ...(returns !== undefined ? { returns } : {}),
          ...(returnCount !== undefined ? { returnCount } : {}),
          ...(returnTargets !== undefined ? { returnTargets } : {}),
        });
      }
      return result;
    };

    const commands = readNodeListV2([], true, 0);
    if (r.remaining() !== 0) return null;

    return {
      version: 1,
      ...(enums.length > 0 ? { enums } : {}),
      ...(structs.length > 0 ? { structs } : {}),
      variables,
      sprites,
      commands,
    };
  } catch {
    return null;
  }
}

export async function encodeProjectToHash(
  project: Project,
): Promise<UrlEncodeResult> {
  const binaryBytes = packProjectV2(project);
  const rawHash = `${PREFIX_V2_RAW}${bytesToBase64Url(binaryBytes)}`;

  let hash = rawHash;
  if (typeof CompressionStream !== 'undefined') {
    try {
      const compressed = await compressDeflateRaw(binaryBytes);
      const compressedHash = `${PREFIX_V2_DEFLATE}${bytesToBase64Url(compressed)}`;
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
 * - `#v2.` / `#v2u.` および旧形式 `#v1.` / `#v1u.` に対応しています。
 * - 破損・上限超過・非対応形式の場合は例外を投げずに `null` を返します。
 */
export async function decodeProjectFromHash(
  hash: string,
): Promise<Project | null> {
  if (!hash || hash === '#' || hash.length > MAX_HASH_LENGTH) return null;

  const normalizedHash = hash.startsWith('#') ? hash : `#${hash}`;
  if (normalizedHash.length > MAX_HASH_LENGTH) return null;

  try {
    if (normalizedHash.startsWith(PREFIX_V2_DEFLATE)) {
      if (typeof DecompressionStream === 'undefined') return null;
      const payload = normalizedHash.slice(PREFIX_V2_DEFLATE.length);
      const compressed = base64UrlToBytes(payload);
      const decompressed = await decompressDeflateRaw(compressed);
      return unpackProjectV2(decompressed);
    }

    if (normalizedHash.startsWith(PREFIX_V2_RAW)) {
      const payload = normalizedHash.slice(PREFIX_V2_RAW.length);
      const rawBytes = base64UrlToBytes(payload);
      return unpackProjectV2(rawBytes);
    }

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
