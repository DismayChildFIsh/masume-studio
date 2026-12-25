import { ENUM_REF_PREFIX, getAvailableVariables } from '../domain/tree-ops.js';
import type {
  ArgValue,
  CommandId,
  CommandNode,
  CommandSlots,
  ComparisonSymbol,
  CustomSprite,
  GamepadButton,
  OperatorSymbol,
  ParamDef,
  Project,
  SortOrder,
  Variable,
  VarType,
} from '../domain/types.js';
import { CommandRegistry } from '../master/commands/index.js';
import { SpriteCatalog } from '../master/sprites/index.js';

const MAX_STRING_LEN = 50;
const MIN_NUMBER = -9999;
const MAX_NUMBER = 9999;

const VALID_OPERATORS = new Set<string>(['+', '-', '*', '/', '%', '^']);
const VALID_COMPARISONS = new Set<string>(['==', '!=', '>', '<', '>=', '<=']);
const VALID_GAMEPAD = new Set<string>(['A', 'B', 'Up', 'Down', 'Left', 'Right']);

/** JSONインポートの成否を表す判別共用体 */
export type ImportResult =
  | { readonly ok: true; readonly project: Project }
  | { readonly ok: false; readonly error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(MIN_NUMBER, Math.min(MAX_NUMBER, value));
}

function clampNonNegInt(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(max, Math.trunc(value)));
}

function truncateString(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.length > MAX_STRING_LEN
    ? value.slice(0, MAX_STRING_LEN)
    : value;
}

function normalizeVarType(value: unknown): VarType | undefined {
  if (value === 'array1d' || value === 'array2d' || value === 'struct' || value === 'enum') return value;
  return undefined;
}

function normalizeEnums(rawList: unknown): readonly import('../domain/types.js').EnumDef[] {
  if (!Array.isArray(rawList)) return [];
  const result: import('../domain/types.js').EnumDef[] = [];
  const seenIds = new Set<string>();
  for (const item of rawList) {
    if (!isPlainObject(item)) continue;
    const id = item['id'];
    if (typeof id !== 'string' || id.length === 0 || seenIds.has(id)) continue;
    seenIds.add(id);
    const rawMembers = Array.isArray(item['members']) ? item['members'] : [];
    const members: import('../domain/types.js').EnumMemberDef[] = [];
    const seenMemberIds = new Set<string>();
    for (const rm of rawMembers) {
      if (!isPlainObject(rm)) continue;
      const mid = rm['id'];
      if (typeof mid !== 'string' || mid.length === 0 || seenMemberIds.has(mid)) continue;
      seenMemberIds.add(mid);
      members.push({
        id: mid,
        name: truncateString(rm['name']),
        value: clampNumber(rm['value']),
      });
    }
    result.push({ id, name: truncateString(item['name']), members });
  }
  return result;
}

function normalizeStructs(rawList: unknown): readonly import('../domain/types.js').StructDef[] {
  if (!Array.isArray(rawList)) return [];
  const result: import('../domain/types.js').StructDef[] = [];
  const seenIds = new Set<string>();
  for (const item of rawList) {
    if (!isPlainObject(item)) continue;
    const id = item['id'];
    if (typeof id !== 'string' || id.length === 0 || seenIds.has(id)) continue;
    seenIds.add(id);
    const rawFields = Array.isArray(item['fields']) ? item['fields'] : [];
    const fields: import('../domain/types.js').StructFieldDef[] = [];
    const seenFieldIds = new Set<string>();
    for (const rf of rawFields) {
      if (!isPlainObject(rf)) continue;
      const fid = rf['id'];
      if (typeof fid !== 'string' || fid.length === 0 || seenFieldIds.has(fid)) continue;
      seenFieldIds.add(fid);
      const fType = normalizeVarType(rf['varType']) ?? 'scalar';
      const fSid = typeof rf['structId'] === 'string' && rf['structId'].length > 0 ? rf['structId'] : undefined;
      const fEid = typeof rf['enumId'] === 'string' && rf['enumId'].length > 0 ? rf['enumId'] : undefined;
      fields.push({
        id: fid,
        name: truncateString(rf['name']),
        varType: fType,
        ...(fSid && (fType === 'struct' || fType === 'array1d' || fType === 'array2d') ? { structId: fSid } : {}),
        ...(fEid && (fType === 'enum' || fType === 'array1d' || fType === 'array2d') ? { enumId: fEid } : {}),
        ...(fType === 'array1d' && rf['initialLength'] !== undefined ? { initialLength: clampNonNegInt(rf['initialLength'], 10000) } : {}),
        ...(fType === 'array2d' && rf['initialRows'] !== undefined ? { initialRows: clampNonNegInt(rf['initialRows'], 1000) } : {}),
        ...(fType === 'array2d' && rf['initialCols'] !== undefined ? { initialCols: clampNonNegInt(rf['initialCols'], 1000) } : {}),
      });
    }
    result.push({ id, name: truncateString(item['name']), fields });
  }
  return result;
}

/**
 * 変数配列を正規化します。
 * - オブジェクト以外、または id が空文字・非文字列の要素は除外
 * - name は最大50文字に切り詰め、initial は -9999〜9999 に丸め込み
 * - readOnly は true 以外を false に正規化
 */
function normalizeVariables(rawList: readonly unknown[]): readonly Variable[] {
  const result: Variable[] = [];
  const seenIds = new Set<string>();

  for (const item of rawList) {
    if (!isPlainObject(item)) continue;
    const id = item['id'];
    if (typeof id !== 'string' || id.length === 0 || seenIds.has(id)) continue;

    seenIds.add(id);
    const varType = normalizeVarType(item['varType']);
    const structId = typeof item['structId'] === 'string' && item['structId'].length > 0 ? item['structId'] : undefined;
    const enumId = typeof item['enumId'] === 'string' && item['enumId'].length > 0 ? item['enumId'] : undefined;
    let initialFields: Record<string, number> | undefined;
    if (varType === 'struct' && isPlainObject(item['initialFields'])) {
      const cleaned: Record<string, number> = {};
      for (const [k, rawVal] of Object.entries(item['initialFields'])) {
        if (k.length === 0) continue;
        const val = clampNumber(rawVal);
        if (!Object.is(val, 0)) {
          cleaned[k] = val;
        }
      }
      if (Object.keys(cleaned).length > 0) {
        initialFields = cleaned;
      }
    }
    result.push({
      id,
      name: truncateString(item['name']),
      ...(varType ? { varType } : {}),
      ...(structId && (varType === 'struct' || varType === 'array1d' || varType === 'array2d') ? { structId } : {}),
      ...(enumId && (varType === 'enum' || varType === 'array1d' || varType === 'array2d') ? { enumId } : {}),
      initial: clampNumber(item['initial']),
      ...(varType === 'array1d'
        ? { initialLength: clampNonNegInt(item['initialLength'], 10000) }
        : {}),
      ...(varType === 'array2d'
        ? {
            initialRows: clampNonNegInt(item['initialRows'], 1000),
            initialCols: clampNonNegInt(item['initialCols'], 1000),
          }
        : {}),
      ...(initialFields ? { initialFields } : {}),
      readOnly: item['readOnly'] === true,
    });
  }
  return result;
}

/**
 * define コマンドの仮引数定義配列を正規化します。
 */
function normalizeCustomSprites(rawList: unknown): readonly CustomSprite[] {
  if (!Array.isArray(rawList)) return [];
  const result: CustomSprite[] = [];
  const seenIds = new Set<string>();

  for (const item of rawList) {
    if (!isPlainObject(item)) continue;
    const id = item['id'];
    if (typeof id !== 'string' || id.length === 0 || seenIds.has(id)) continue;

    const rawPixels = item['pixels'];
    if (!Array.isArray(rawPixels)) continue;

    const pixels: number[] = [];
    for (let i = 0; i < 64; i++) {
      pixels.push(rawPixels[i] === 1 ? 1 : 0);
    }

    seenIds.add(id);
    result.push({
      id,
      name: truncateString(item['name']) || 'オリジナル画像',
      pixels,
    });
  }
  return result;
}

function normalizeDefineParams(rawParams: unknown): readonly ParamDef[] {
  if (!Array.isArray(rawParams)) return [];
  const result: ParamDef[] = [];
  const seenIds = new Set<string>();

  for (const item of rawParams) {
    if (!isPlainObject(item)) continue;
    const id = item['id'];
    if (typeof id !== 'string' || id.length === 0 || seenIds.has(id)) continue;

    seenIds.add(id);
    const varType = normalizeVarType(item['varType']);
    const structId = typeof item['structId'] === 'string' && item['structId'].length > 0 ? item['structId'] : undefined;
    const enumId = typeof item['enumId'] === 'string' && item['enumId'].length > 0 ? item['enumId'] : undefined;
    result.push({
      id,
      name: truncateString(item['name']),
      ...(varType ? { varType } : {}),
      ...(structId && (varType === 'struct' || varType === 'array1d' || varType === 'array2d') ? { structId } : {}),
      ...(enumId && (varType === 'enum' || varType === 'array1d' || varType === 'array2d') ? { enumId } : {}),
      allowedTypes: ['Number', 'Variable'],
    });
  }
  return result;
}

/**
 * 単一の引数タプル [型名, 値] を仕様制約に基づいて正規化します。
 * 不適合な値はエラーにせず null へ正規化します。
 */
function normalizeArgTuple(
  rawArg: unknown,
  validVarIds: ReadonlySet<string>,
  validSpriteIds: ReadonlySet<string>,
): ArgValue | null {
  if (!Array.isArray(rawArg) || rawArg.length !== 2) return null;
  const [typeName, rawValue] = rawArg;
  if (typeof typeName !== 'string') return null;

  switch (typeName) {
    case 'String': {
      if (typeof rawValue !== 'string') return null;
      return ['String', truncateString(rawValue)];
    }
    case 'Number': {
      if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) return null;
      return ['Number', clampNumber(rawValue)];
    }
    case 'Variable': {
      if (typeof rawValue !== 'string') return null;
      if (rawValue.startsWith(ENUM_REF_PREFIX)) {
        return ['Variable', rawValue];
      }
      const rootId = rawValue.split('.')[0] ?? '';
      if (!validVarIds.has(rawValue) && !validVarIds.has(rootId)) return null;
      return ['Variable', rawValue];
    }
    case 'Operator': {
      if (typeof rawValue !== 'string' || !VALID_OPERATORS.has(rawValue)) return null;
      return ['Operator', rawValue as OperatorSymbol];
    }
    case 'Comparison': {
      if (typeof rawValue !== 'string' || !VALID_COMPARISONS.has(rawValue)) return null;
      return ['Comparison', rawValue as ComparisonSymbol];
    }
    case 'Sprite': {
      if (
        typeof rawValue !== 'string' ||
        (!SpriteCatalog.has(rawValue) && !validSpriteIds.has(rawValue))
      ) {
        return null;
      }
      return ['Sprite', rawValue];
    }
    case 'Gamepad': {
      if (typeof rawValue !== 'string' || !VALID_GAMEPAD.has(rawValue)) return null;
      return ['Gamepad', rawValue as GamepadButton];
    }
    case 'SortOrder': {
      if (rawValue !== 'asc' && rawValue !== 'desc') return null;
      return ['SortOrder', rawValue as SortOrder];
    }
    default:
      return null;
  }
}

/**
 * Project オブジェクトを JSON 文字列へシリアライズします。
 */
export function serializeProject(project: Project, pretty = false): string {
  return pretty ? JSON.stringify(project, null, 2) : JSON.stringify(project);
}

/**
 * JSON文字列をインポートし、仕様書に定められた4つの致命的エラーを検証した上で
 * 個別の不正値を自動正規化して Project を返します。
 *
 * 致命的エラー（読込拒否）:
 * 1. JSON構文不正
 * 2. ルートがオブジェクト以外
 * 3. version が 1 以外
 * 4. variables または commands が配列でない
 */
export function importProjectFromJson(jsonText: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'JSONの構文が不正です。' };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'プロジェクトデータのルートがオブジェクトではありません。' };
  }

  if (parsed['version'] !== 1) {
    return {
      ok: false,
      error: `未対応のバージョンです（version: ${String(parsed['version'])}）。`,
    };
  }

  if (!Array.isArray(parsed['variables']) || !Array.isArray(parsed['commands'])) {
    return {
      ok: false,
      error: 'variables または commands が配列形式ではありません。',
    };
  }

  const enums = normalizeEnums(parsed['enums']);
  const structs = normalizeStructs(parsed['structs']);
  const variables = normalizeVariables(parsed['variables']);
  const sprites = normalizeCustomSprites(parsed['sprites']);
  const validSpriteIds = new Set<string>(sprites.map((s) => s.id));

  // パス1: 最上位にある有効な define ノードIDを収集し、original:<id> 呼び出しの妥当性判定に使う
  const validDefineIds = new Set<string>();
  for (const rawCmd of parsed['commands']) {
    if (!isPlainObject(rawCmd)) continue;
    const id = rawCmd['id'];
    const commandId = rawCmd['commandId'];
    if (
      typeof id === 'string' &&
      id.length > 0 &&
      commandId === 'define'
    ) {
      validDefineIds.add(id);
    }
  }

  const baseProject: Project = {
    version: 1,
    ...(enums.length > 0 ? { enums } : {}),
    ...(structs.length > 0 ? { structs } : {}),
    variables,
    sprites,
    commands: [],
  };

  // パス2: コマンドツリーを再帰的に正規化
  const normalizeCommandList = (
    rawList: readonly unknown[],
    ancestors: readonly CommandNode[],
  ): readonly CommandNode[] => {
    const validVarIds = new Set(
      getAvailableVariables(baseProject, ancestors).map((v) => v.id),
    );
    const result: CommandNode[] = [];

    for (const rawItem of rawList) {
      if (!isPlainObject(rawItem)) continue;

      const id = rawItem['id'];
      const rawCommandId = rawItem['commandId'];
      if (typeof id !== 'string' || id.length === 0) continue;
      if (typeof rawCommandId !== 'string') continue;

      const isBuiltin = CommandRegistry.isBuiltinId(rawCommandId);
      const isOriginalCall = CommandRegistry.isOriginalCallId(rawCommandId);
      if (!isBuiltin && !isOriginalCall) continue;

      if (isOriginalCall) {
        const defId = CommandRegistry.extractDefineId(rawCommandId as CommandId);
        if (!defId || !validDefineIds.has(defId)) continue;
      }

      const commandId = rawCommandId as CommandId;
      // define / コンテナ固有フィールドを先に正規化（loopの条件式や子ノードがローカル変数を参照できるよう）
      const params =
        commandId === 'define' ? normalizeDefineParams(rawItem['params']) : undefined;
      const parsedLocalVars = normalizeDefineParams(rawItem['localVars']);
      const localVars =
        commandId === 'define' || parsedLocalVars.length > 0
          ? parsedLocalVars
          : undefined;
      let builtinLocalNames: Readonly<Record<string, string>> | undefined;
      if (
        (commandId === 'repeat' || commandId === 'for_each') &&
        isPlainObject(rawItem['builtinLocalNames'])
      ) {
        const cleaned: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawItem['builtinLocalNames'])) {
          if (typeof v === 'string' && v.trim().length > 0) {
            cleaned[k] = truncateString(v.trim());
          }
        }
        if (Object.keys(cleaned).length > 0) {
          builtinLocalNames = cleaned;
        }
      }

      const argValidVarIds =
        commandId === 'loop' && parsedLocalVars.length > 0
          ? new Set([...validVarIds, ...parsedLocalVars.map((lv) => lv.id)])
          : validVarIds;
      const rawArgs = Array.isArray(rawItem['arguments'])
        ? rawItem['arguments']
        : [];
      const normalizedArgs = rawArgs.map((arg) =>
        normalizeArgTuple(arg, argValidVarIds, validSpriteIds),
      );
      const returns =
        commandId === 'define' && rawItem['returns'] !== undefined
          ? normalizeDefineParams(rawItem['returns'])
          : undefined;
      const returnCount =
        commandId === 'define'
          ? returns !== undefined
            ? returns.length
            : typeof rawItem['returnCount'] === 'number' &&
                Number.isFinite(rawItem['returnCount'])
              ? Math.max(0, Math.floor(rawItem['returnCount']))
              : 0
          : undefined;

      let returnTargets:
        | readonly (readonly ['Variable', string] | null)[]
        | undefined;
      if (isOriginalCall) {
        returnTargets = Array.isArray(rawItem['returnTargets'])
          ? rawItem['returnTargets'].map((rt) => {
              const normalized = normalizeArgTuple(rt, validVarIds, validSpriteIds);
              return normalized && normalized[0] === 'Variable'
                ? normalized
                : null;
            })
          : [];
      }

      // 子ノード探索用の仮ノード（defineのparams/localVarsを親コンテキストに含める）
      const provisionalNode: CommandNode = {
        id,
        commandId,
        arguments: normalizedArgs,
        slots: {},
        ...(params !== undefined ? { params } : {}),
        ...(localVars !== undefined ? { localVars } : {}),
        ...(builtinLocalNames !== undefined ? { builtinLocalNames } : {}),
        ...(returns !== undefined ? { returns } : {}),
        ...(returnCount !== undefined ? { returnCount } : {}),
        ...(returnTargets !== undefined ? { returnTargets } : {}),
      };

      const nextAncestors = [...ancestors, provisionalNode];
      const rawSlots = isPlainObject(rawItem['slots']) ? rawItem['slots'] : {};
      let slots: CommandSlots = {};

      if (CommandRegistry.isBuiltinId(commandId)) {
        const spec = CommandRegistry.getSpec(commandId);
        const hasBody = spec?.slots.some((s) => s.key === 'body') ?? false;
        const hasElse = spec?.slots.some((s) => s.key === 'elseBody') ?? false;

        if (hasBody) {
          const bodyList = Array.isArray(rawSlots['body'])
            ? normalizeCommandList(rawSlots['body'], nextAncestors)
            : [];
          const elseList =
            hasElse && Array.isArray(rawSlots['elseBody'])
              ? normalizeCommandList(rawSlots['elseBody'], nextAncestors)
              : undefined;

          slots = {
            body: bodyList,
            ...(elseList !== undefined ? { elseBody: elseList } : {}),
          };
        }
      }

      result.push({
        ...provisionalNode,
        slots,
      });
    }

    return result;
  };

  const normalizedCommands = normalizeCommandList(parsed['commands'], []);
  return {
    ok: true,
    project: {
      version: 1,
      ...(enums.length > 0 ? { enums } : {}),
      ...(structs.length > 0 ? { structs } : {}),
      variables,
      sprites,
      commands: normalizedCommands,
    },
  };
}