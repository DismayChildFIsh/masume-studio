import { CommandRegistry } from '../master/commands/index.js';
import type {
  ArgValue,
  CommandId,
  CommandNode,
  CommandSlots,
  EnumDef,
  EnumMemberDef,
  NodeLocation,
  ParamDef,
  Project,
  ScopedVariableInfo,
  SlotKey,
  StructDef,
  StructFieldDef,
  VarType,
  Variable,
} from './types.js';

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const MAX_VARIABLE_NAME_LENGTH = 50;

/**
 * 変数名の末尾に半角数字の連番を付与（既存の末尾半角数字は +1）します。
 * 全角数字は数値として扱わず、そのまま末尾に `1` を付与します。
 * 例: "変数A" -> "変数A1", "変数A1" -> "変数A2", "変数B１" -> "変数B１1"
 */
export function nextSequentialVariableName(
  name: string,
  existingNames: ReadonlySet<string> = new Set(),
): string {
  const match = /^(.*?)([0-9]+)$/.exec(name);
  const prefix = match ? (match[1] ?? '') : name;
  const digits = match ? (match[2] ?? '0') : '';
  let nextNum = match ? Number(digits) + 1 : 1;
  const padLen =
    match && digits.length > 1 && digits.startsWith('0') ? digits.length : 0;

  while (true) {
    const numStr =
      padLen > 0
        ? String(nextNum).padStart(padLen, '0')
        : String(nextNum);
    const maxPrefixLen = Math.max(0, MAX_VARIABLE_NAME_LENGTH - numStr.length);
    const candidate = `${prefix.slice(0, maxPrefixLen)}${numStr}`;
    if (!existingNames.has(candidate)) {
      return candidate;
    }
    nextNum += 1;
  }
}

/**
 * 既存の変数を複製した新しい Variable を生成します（IDは新規発行・初期値と読取専用設定を継承）。
 */
export function createCopiedVariable(
  source: Variable,
  existingNames: ReadonlySet<string> = new Set(),
): Variable {
  return {
    id: `v_${generateId()}`,
    name: nextSequentialVariableName(source.name, existingNames),
    ...(source.varType ? { varType: source.varType } : {}),
    ...(source.structId ? { structId: source.structId } : {}),
    ...(source.enumId ? { enumId: source.enumId } : {}),
    initial: source.initial,
    ...(source.initialLength !== undefined ? { initialLength: source.initialLength } : {}),
    ...(source.initialRows !== undefined ? { initialRows: source.initialRows } : {}),
    ...(source.initialCols !== undefined ? { initialCols: source.initialCols } : {}),
    ...(source.initialFields ? { initialFields: { ...source.initialFields } } : {}),
    readOnly: source.readOnly,
  };
}
const ID_LENGTH = 10;

/**
 * 新規・複製コマンド用のランダム10文字IDを生成します。
 */
export function generateId(): string {
  let result = '';
  for (let i = 0; i < ID_LENGTH; i++) {
    const idx = Math.floor(Math.random() * ID_CHARS.length);
    result += ID_CHARS[idx] ?? '0';
  }
  return result;
}

/**
 * ツリー全体を再帰探索し、指定IDのコマンドノードを返します。
 */
export function findNodeById(
  commands: readonly CommandNode[],
  targetId: string,
): CommandNode | null {
  for (const cmd of commands) {
    if (cmd.id === targetId) return cmd;
    if (cmd.slots.body) {
      const found = findNodeById(cmd.slots.body, targetId);
      if (found) return found;
    }
    if (cmd.slots.elseBody) {
      const found = findNodeById(cmd.slots.elseBody, targetId);
      if (found) return found;
    }
  }
  return null;
}

/**
 * 指定IDのノードの親・スロットキー・インデックス・祖先ノード列を返します。
 */
export function findNodeLocation(
  commands: readonly CommandNode[],
  targetId: string,
  parentId: string | null = null,
  slotKey: SlotKey | null = null,
  ancestors: readonly CommandNode[] = [],
): NodeLocation | null {
  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i];
    if (!cmd) continue;
    if (cmd.id === targetId) {
      return { parentId, slotKey, index: i, ancestors };
    }
    const nextAncestors = [...ancestors, cmd];
    if (cmd.slots.body) {
      const found = findNodeLocation(
        cmd.slots.body,
        targetId,
        cmd.id,
        'body',
        nextAncestors,
      );
      if (found) return found;
    }
    if (cmd.slots.elseBody) {
      const found = findNodeLocation(
        cmd.slots.elseBody,
        targetId,
        cmd.id,
        'elseBody',
        nextAncestors,
      );
      if (found) return found;
    }
  }
  return null;
}

/**
 * 問題タブから該当行へジャンプする際などに使用する、祖先ノードIDの一覧を返します。
 */
export function collectAncestorIds(
  commands: readonly CommandNode[],
  targetId: string,
): readonly string[] {
  const loc = findNodeLocation(commands, targetId);
  return loc ? loc.ancestors.map((a) => a.id) : [];
}

/**
 * 現在の祖先コンテキストにおいて参照可能なすべての変数（ローカル優先＋グローバル）を収集します。
 * 仕様に基づき、親イベント／定義のローカル変数を上部に、プロジェクト変数を下部に配置します。
 */
export function getAvailableVariables(
  project: Project,
  ancestors: readonly CommandNode[],
): readonly ScopedVariableInfo[] {
  const locals: ScopedVariableInfo[] = [];
  const seenLocalIds = new Set<string>();

  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (!anc) continue;

    if (CommandRegistry.isBuiltinId(anc.commandId)) {
      const spec = CommandRegistry.getSpec(anc.commandId);
      if (spec?.localVars) {
        const isPerNodeLoop = anc.commandId === 'repeat' || anc.commandId === 'for_each';
        for (const lv of spec.localVars) {
          const varId = isPerNodeLoop ? `${anc.id}::${lv.id}` : lv.id;
          if (!seenLocalIds.has(varId)) {
            seenLocalIds.add(varId);
            const rawName = anc.builtinLocalNames?.[lv.id]?.trim() || lv.name;
            let lvVarType: VarType = 'scalar';
            let lvStructId: string | undefined;
            let lvEnumId: string | undefined;
            if (anc.commandId === 'for_each' && lv.id === 'item') {
              const arrArg = anc.arguments[0];
              if (arrArg && arrArg[0] === 'Variable') {
                const arrRef = resolveVarRef(project, ancestors.slice(0, i), arrArg[1]);
                if (arrRef?.structId) {
                  lvVarType = 'struct';
                  lvStructId = arrRef.structId;
                } else if (arrRef?.enumId) {
                  lvVarType = 'enum';
                  lvEnumId = arrRef.enumId;
                }
              }
            }
            locals.push({
              id: varId,
              name: rawName.startsWith('_') ? rawName : `_${rawName}`,
              varType: lvVarType,
              ...(lvStructId ? { structId: lvStructId } : {}),
              ...(lvEnumId ? { enumId: lvEnumId } : {}),
              readOnly: true,
              scope: 'local',
              sourceLabel: spec.name,
            });
          }
        }
      }

      let sourceLabel = spec?.name ?? anc.commandId;
      if (anc.commandId === 'define') {
        const defNameArg = anc.arguments[0];
        sourceLabel =
          defNameArg && defNameArg[0] === 'String' && defNameArg[1].trim()
            ? defNameArg[1]
            : '定義';
        for (const p of anc.params ?? []) {
          if (!seenLocalIds.has(p.id)) {
            seenLocalIds.add(p.id);
            locals.push({
              id: p.id,
              name: p.name || '引数',
              varType: p.varType ?? 'scalar',
              ...(p.structId ? { structId: p.structId } : {}),
              ...(p.enumId ? { enumId: p.enumId } : {}),
              readOnly: false,
              scope: 'local',
              sourceLabel,
            });
          }
        }
      }

      for (const lv of anc.localVars ?? []) {
        if (!seenLocalIds.has(lv.id)) {
          seenLocalIds.add(lv.id);
          const rawName = lv.name || 'ローカル変数';
          locals.push({
            id: lv.id,
            name: rawName.startsWith('_') ? rawName : `_${rawName}`,
            varType: lv.varType ?? 'scalar',
            ...(lv.structId ? { structId: lv.structId } : {}),
            ...(lv.enumId ? { enumId: lv.enumId } : {}),
            readOnly: false,
            scope: 'local',
            sourceLabel,
          });
        }
      }
    }
  }

  const globals: ScopedVariableInfo[] = project.variables.map((v) => ({
    id: v.id,
    name: v.name || '(名称未設定)',
    varType: v.varType ?? 'scalar',
    ...(v.structId ? { structId: v.structId } : {}),
    ...(v.enumId ? { enumId: v.enumId } : {}),
    readOnly: v.readOnly,
    scope: 'global',
    sourceLabel: 'プロジェクト変数',
  }));

  return [...locals, ...globals];
}

/**
 * マスター定義に基づいて初期状態のコマンドノードを生成します。
 * 仕様通り、すべてのパラメータ初期値は未設定（null）となります。
 */
export function createDefaultCommandNode(
  commandId: CommandId,
  project: Project,
  id: string = generateId(),
): CommandNode {
  if (CommandRegistry.isOriginalCallId(commandId)) {
    const defId = CommandRegistry.extractDefineId(commandId);
    const defNode = project.commands.find(
      (c) => c.commandId === 'define' && c.id === defId,
    );
    const paramCount = defNode?.params?.length ?? 0;
    const returnCount = defNode?.returns
      ? defNode.returns.length
      : Math.max(0, Math.floor(defNode?.returnCount ?? 0));
    return {
      id,
      commandId,
      arguments: Array.from({ length: paramCount }, () => null),
      slots: {},
      returnTargets: Array.from({ length: returnCount }, () => null),
    };
  }

  const spec = CommandRegistry.getSpec(commandId);
  const paramCount = spec ? spec.params.length : 0;
  const hasBody = spec?.slots.some((s) => s.key === 'body') ?? false;
  const slots: CommandSlots = hasBody
    ? {
        body: [],
        ...(commandId === 'if' || commandId === 'if_button' ? { elseBody: [] } : {}),
      }
    : {};

  const base: CommandNode = {
    id,
    commandId,
    arguments: Array.from({ length: paramCount }, () => null),
    slots,
  };

  if (commandId === 'define') {
    return {
      ...base,
      params: [],
      localVars: [],
      returns: [],
      returnCount: 0,
    };
  }
  return base;
}

/**
 * ツリー内の全配列に対して変換関数を再帰的に適用する内部ヘルパー
 * `if` コマンドの `elseBody` が未作成（undefined）の状態でも空配列として走査し、
 * 「そうでなければ」スロットへの新規挿入を確実に受け付けます。
 */
function mapCommandList(
  commands: readonly CommandNode[],
  fn: (list: readonly CommandNode[], parentId: string | null, slotKey: SlotKey | null) => readonly CommandNode[],
  parentId: string | null = null,
  slotKey: SlotKey | null = null,
): readonly CommandNode[] {
  const updatedList = fn(commands, parentId, slotKey);
  let changed = updatedList !== commands;

  const mapped = updatedList.map((cmd) => {
    let nextBody = cmd.slots.body;
    let nextElse = cmd.slots.elseBody;

    if (cmd.slots.body) {
      nextBody = mapCommandList(cmd.slots.body, fn, cmd.id, 'body');
    }
    if (cmd.slots.elseBody !== undefined || cmd.commandId === 'if' || cmd.commandId === 'if_button') {
      const baseElse = cmd.slots.elseBody ?? [];
      const resElse = mapCommandList(baseElse, fn, cmd.id, 'elseBody');
      if (resElse !== baseElse) {
        nextElse = resElse;
      }
    }

    if (nextBody !== cmd.slots.body || nextElse !== cmd.slots.elseBody) {
      changed = true;
      return {
        ...cmd,
        slots: {
          ...(nextBody !== undefined ? { body: nextBody } : {}),
          ...(nextElse !== undefined ? { elseBody: nextElse } : {}),
        },
      };
    }
    return cmd;
  });

  return changed ? mapped : commands;
}

/**
 * ツリー内の全コマンドノード（入れ子含む）に純粋変換を適用する内部ヘルパー
 */
function mapAllNodes(
  commands: readonly CommandNode[],
  transform: (node: CommandNode) => CommandNode,
): readonly CommandNode[] {
  let changed = false;
  const next = commands.map((cmd) => {
    let current = cmd;
    const nextBody = cmd.slots.body ? mapAllNodes(cmd.slots.body, transform) : undefined;
    const nextElse = cmd.slots.elseBody
      ? mapAllNodes(cmd.slots.elseBody, transform)
      : undefined;

    if (nextBody !== cmd.slots.body || nextElse !== cmd.slots.elseBody) {
      current = {
        ...current,
        slots: {
          ...(nextBody !== undefined ? { body: nextBody } : {}),
          ...(nextElse !== undefined ? { elseBody: nextElse } : {}),
        },
      };
    }

    const transformed = transform(current);
    if (transformed !== cmd) changed = true;
    return transformed;
  });

  return changed ? next : commands;
}

/**
 * 指定された親・スロット・位置へコマンドノード（複数可）を挿入した新しいProjectを返します。
 */
export function insertCommands(
  project: Project,
  nodesToInsert: readonly CommandNode[],
  parentId: string | null,
  slotKey: SlotKey | null,
  insertIndex?: number,
): Project {
  if (nodesToInsert.length === 0) return project;

  const nextCommands = mapCommandList(project.commands, (list, curParent, curSlot) => {
    if (curParent === parentId && curSlot === slotKey) {
      const idx =
        insertIndex === undefined
          ? list.length
          : Math.max(0, Math.min(insertIndex, list.length));
      return [...list.slice(0, idx), ...nodesToInsert, ...list.slice(idx)];
    }
    return list;
  });

  return nextCommands === project.commands
    ? project
    : { ...project, commands: nextCommands };
}

/**
 * 指定コマンドを同じ親・同じスロット内で1つ上（-1）または下（+1）へ移動します。
 */
export function moveCommand(
  project: Project,
  nodeId: string,
  direction: -1 | 1,
): Project {
  const nextCommands = mapCommandList(project.commands, (list) => {
    const idx = list.findIndex((c) => c.id === nodeId);
    if (idx === -1) return list;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= list.length) return list;

    const copy = [...list];
    const current = copy[idx];
    const target = copy[targetIdx];
    if (!current || !target) return list;
    copy[idx] = target;
    copy[targetIdx] = current;
    return copy;
  });

  return nextCommands === project.commands
    ? project
    : { ...project, commands: nextCommands };
}

/**
 * 仕様に基づく削除後の自動選択先（次の兄弟 → 前の兄弟 → 親ノード → null）を計算します。
 */
export function resolveNextSelectionAfterDelete(
  project: Project,
  targetId: string,
): string | null {
  const loc = findNodeLocation(project.commands, targetId);
  if (!loc) return null;

  let siblings: readonly CommandNode[] = project.commands;
  if (loc.parentId !== null) {
    const parent = findNodeById(project.commands, loc.parentId);
    if (parent && loc.slotKey) {
      siblings = parent.slots[loc.slotKey] ?? [];
    }
  }

  const nextSibling = siblings[loc.index + 1];
  if (nextSibling) return nextSibling.id;

  const prevSibling = siblings[loc.index - 1];
  if (prevSibling) return prevSibling.id;

  return loc.parentId;
}

/**
 * 指定IDのコマンドを削除した新しいProjectを返します。
 * オリジナル「定義（define）」を削除した場合は、ツリー全体の呼び出しコマンドも連鎖削除します。
 */
export function deleteCommand(project: Project, targetId: string): Project {
  const target = findNodeById(project.commands, targetId);
  if (!target) return project;

  const isDefine = target.commandId === 'define';
  const callCommandIdToPurge = isDefine ? `original:${target.id}` : null;

  const nextCommands = mapCommandList(project.commands, (list) => {
    const filtered = list.filter(
      (c) =>
        c.id !== targetId &&
        (callCommandIdToPurge === null || c.commandId !== callCommandIdToPurge),
    );
    return filtered.length === list.length ? list : filtered;
  });

  return { ...project, commands: nextCommands };
}

/**
 * 変数を削除し、ツリー全体のコマンド引数・returnTargetsにある該当変数への参照を未設定（null）へ戻します。
 */
export function deleteVariable(project: Project, variableId: string): Project {
  const nextVars = project.variables.filter((v) => v.id !== variableId);
  if (nextVars.length === project.variables.length) return project;

  const nextCommands = mapAllNodes(project.commands, (cmd) => {
    let argChanged = false;
    const nextArgs = cmd.arguments.map((arg) => {
      if (arg && arg[0] === 'Variable' && arg[1] === variableId) {
        argChanged = true;
        return null;
      }
      return arg;
    });

    let targetChanged = false;
    const nextReturnTargets = cmd.returnTargets?.map((rt) => {
      if (rt && rt[0] === 'Variable' && rt[1] === variableId) {
        targetChanged = true;
        return null;
      }
      return rt;
    });

    if (!argChanged && !targetChanged) return cmd;

    return {
      ...cmd,
      arguments: argChanged ? nextArgs : cmd.arguments,
      ...(targetChanged && nextReturnTargets ? { returnTargets: nextReturnTargets } : {}),
    };
  });

  return {
    ...project,
    variables: nextVars,
    commands: nextCommands,
  };
}

/**
 * オリジナル画像を削除し、ツリー全体のコマンド引数にある該当画像への参照を未設定（null）へ戻します。
 */
export function deleteCustomSprite(project: Project, spriteId: string): Project {
  const prevSprites = project.sprites ?? [];
  const nextSprites = prevSprites.filter((s) => s.id !== spriteId);
  if (nextSprites.length === prevSprites.length) return project;

  const nextCommands = mapAllNodes(project.commands, (cmd) => {
    let argChanged = false;
    const nextArgs = cmd.arguments.map((arg) => {
      if (arg && arg[0] === 'Sprite' && arg[1] === spriteId) {
        argChanged = true;
        return null;
      }
      return arg;
    });

    if (!argChanged) return cmd;
    return { ...cmd, arguments: nextArgs };
  });

  return {
    ...project,
    sprites: nextSprites,
    commands: nextCommands,
  };
}

/**
 * オリジナル定義（define）の仮引数リスト・ローカル変数リスト・戻り値個数を更新し、
 * ツリー内の全呼び出しコマンドの実引数・戻り値先および定義内の return コマンドを自動同期します。
 */
export function updateDefineSignature(
  project: Project,
  defineId: string,
  nextParams: readonly ParamDef[],
  nextLocalVars: readonly ParamDef[],
  nextReturns: readonly ParamDef[],
): Project {
  const defNode = project.commands.find(
    (c) => c.commandId === 'define' && c.id === defineId,
  );
  if (!defNode) return project;

  const normalizedReturnCount = nextReturns.length;

  const oldParams = defNode.params ?? [];
  const oldIndexByParamId = new Map<string, number>();
  oldParams.forEach((p, idx) => oldIndexByParamId.set(p.id, idx));

  const oldLocalVarIds = new Set((defNode.localVars ?? []).map((lv) => lv.id));

  const targetCallId = `original:${defineId}`;
  const validScopedIds = new Set([
    ...nextParams.map((p) => p.id),
    ...nextLocalVars.map((lv) => lv.id),
  ]);

  const syncDefineBody = (nodes: readonly CommandNode[]): readonly CommandNode[] =>
    mapAllNodes(nodes, (cmd) => {
      let nextArgs = cmd.arguments.map((arg) => {
        if (
          arg &&
          arg[0] === 'Variable' &&
          (oldIndexByParamId.has(arg[1]) || oldLocalVarIds.has(arg[1])) &&
          !validScopedIds.has(arg[1])
        ) {
          return null;
        }
        return arg;
      });

      const nextReturnTargets = cmd.returnTargets?.map((rt) => {
        if (
          rt &&
          rt[0] === 'Variable' &&
          (oldIndexByParamId.has(rt[1]) || oldLocalVarIds.has(rt[1])) &&
          !validScopedIds.has(rt[1])
        ) {
          return null;
        }
        return rt;
      });

      if (cmd.commandId === 'return') {
        const oldReturns = defNode.returns ?? [];
        const oldIdxByRetId = new Map<string, number>();
        oldReturns.forEach((r, idx) => oldIdxByRetId.set(r.id, idx));
        nextArgs = nextReturns.map((r, i) => {
          const oldIdx = oldIdxByRetId.get(r.id);
          const candidate =
            oldIdx !== undefined
              ? (nextArgs[oldIdx] ?? null)
              : oldReturns.length === 0
                ? (nextArgs[i] ?? null)
                : null;
          if (candidate && (r.varType ?? 'scalar') !== 'scalar' && candidate[0] !== 'Variable') {
            return null;
          }
          return candidate;
        });
      }

      return {
        ...cmd,
        arguments: nextArgs,
        ...(nextReturnTargets !== undefined ? { returnTargets: nextReturnTargets } : {}),
      };
    });

  const nextCommands = mapAllNodes(project.commands, (cmd) => {
    if (cmd.id === defineId && cmd.commandId === 'define') {
      const syncedBody = cmd.slots.body ? syncDefineBody(cmd.slots.body) : [];
      return {
        ...cmd,
        params: nextParams,
        localVars: nextLocalVars,
        returns: nextReturns,
        returnCount: normalizedReturnCount,
        slots: { body: syncedBody },
      };
    }

    if (cmd.commandId === targetCallId) {
      const syncedArgs: (ArgValue | null)[] = nextParams.map((p) => {
        const oldIdx = oldIndexByParamId.get(p.id);
        return oldIdx !== undefined ? (cmd.arguments[oldIdx] ?? null) : null;
      });
      const oldTargets = cmd.returnTargets ?? [];
      const oldReturns = defNode.returns ?? [];
      const oldIdxByRetId = new Map<string, number>();
      oldReturns.forEach((r, idx) => oldIdxByRetId.set(r.id, idx));
      const syncedTargets = nextReturns.map((r, i) => {
        const oldIdx = oldIdxByRetId.get(r.id);
        return oldIdx !== undefined
          ? (oldTargets[oldIdx] ?? null)
          : oldReturns.length === 0
            ? (oldTargets[i] ?? null)
            : null;
      });
      return {
        ...cmd,
        arguments: syncedArgs,
        returnTargets: syncedTargets,
      };
    }

    return cmd;
  });

  return { ...project, commands: nextCommands };
}

/**
 * コピーしたコマンドノード群を貼り付け先スコープ向けにディープクローンし、
 * 新規10文字IDの発行と、貼り付け先で無効なローカル変数参照の未設定化（null）を行います。
 */
/**
 * コンテナコマンド（イベント・制御・forEach等）のローカル変数リストを更新し、
 * 削除されたローカル変数への参照を子孫ノードから未設定（null）へ戻します。
 */
export function updateContainerLocalVars(
  project: Project,
  nodeId: string,
  nextLocalVars: readonly ParamDef[],
  nextBuiltinLocalNames?: Readonly<Record<string, string>>,
): Project {
  const target = findNodeById(project.commands, nodeId);
  if (!target) return project;

  const oldLocalIds = new Set((target.localVars ?? []).map((lv) => lv.id));
  const validLocalIds = new Set(nextLocalVars.map((lv) => lv.id));

  const clearRemovedRefs = (nodes: readonly CommandNode[]): readonly CommandNode[] =>
    mapAllNodes(nodes, (cmd) => {
      let changed = false;
      const nextArgs = cmd.arguments.map((arg) => {
        if (
          arg &&
          arg[0] === 'Variable' &&
          oldLocalIds.has(arg[1]) &&
          !validLocalIds.has(arg[1])
        ) {
          changed = true;
          return null;
        }
        return arg;
      });
      const nextReturnTargets = cmd.returnTargets?.map((rt) => {
        if (
          rt &&
          rt[0] === 'Variable' &&
          oldLocalIds.has(rt[1]) &&
          !validLocalIds.has(rt[1])
        ) {
          changed = true;
          return null;
        }
        return rt;
      });
      if (!changed) return cmd;
      return {
        ...cmd,
        arguments: nextArgs,
        ...(nextReturnTargets !== undefined ? { returnTargets: nextReturnTargets } : {}),
      };
    });

  const nextCommands = mapAllNodes(project.commands, (cmd) => {
    if (cmd.id !== nodeId) return cmd;
    const nextSlots: CommandSlots = {
      ...(cmd.slots.body !== undefined
        ? { body: clearRemovedRefs(cmd.slots.body) }
        : {}),
      ...(cmd.slots.elseBody !== undefined
        ? { elseBody: clearRemovedRefs(cmd.slots.elseBody) }
        : {}),
    };
    const cleanedNames: Record<string, string> = {};
    if (nextBuiltinLocalNames) {
      for (const [k, v] of Object.entries(nextBuiltinLocalNames)) {
        const trimmed = v.trim();
        if (trimmed) cleanedNames[k] = trimmed.slice(0, 50);
      }
    }
    const { builtinLocalNames: _oldNames, ...restCmd } = cmd;
    return {
      ...restCmd,
      localVars: nextLocalVars,
      ...(Object.keys(cleanedNames).length > 0
        ? { builtinLocalNames: cleanedNames }
        : {}),
      slots: nextSlots,
    };
  });

  return { ...project, commands: nextCommands };
}

export function cloneCommandsForPaste(
  sourceNodes: readonly CommandNode[],
  targetAncestors: readonly CommandNode[],
  project: Project,
): readonly CommandNode[] {
  const availableVars = getAvailableVariables(project, targetAncestors);
  const baseValidVarIds = new Set(availableVars.map((v) => v.id));

  const isValidVarRef = (
    ref: string,
    validVarIds: ReadonlySet<string>,
  ): boolean => {
    if (ref.startsWith(ENUM_REF_PREFIX)) {
      return resolveEnumMember(project.enums, ref) !== null;
    }
    if (validVarIds.has(ref)) return true;
    const dotIdx = ref.indexOf('.');
    if (dotIdx > 0) {
      return validVarIds.has(ref.slice(0, dotIdx));
    }
    return false;
  };

  const cloneRecursive = (
    node: CommandNode,
    validVarIds: ReadonlySet<string>,
  ): CommandNode => {
    const nextArgs = node.arguments.map((arg) => {
      if (arg && arg[0] === 'Variable' && !isValidVarRef(arg[1], validVarIds)) {
        return null;
      }
      return arg;
    });

    const nextReturnTargets = node.returnTargets?.map((rt) =>
      rt && !isValidVarRef(rt[1], validVarIds) ? null : rt,
    );

    const childValidIds = new Set(validVarIds);
    if (CommandRegistry.isBuiltinId(node.commandId)) {
      const spec = CommandRegistry.getSpec(node.commandId);
      for (const lv of spec?.localVars ?? []) {
        childValidIds.add(lv.id);
      }
    }
    for (const lv of node.localVars ?? []) {
      childValidIds.add(lv.id);
    }

    const nextSlots: CommandSlots = {
      ...(node.slots.body !== undefined
        ? { body: node.slots.body.map((c) => cloneRecursive(c, childValidIds)) }
        : {}),
      ...(node.slots.elseBody !== undefined
        ? { elseBody: node.slots.elseBody.map((c) => cloneRecursive(c, childValidIds)) }
        : {}),
    };

    return {
      ...node,
      id: generateId(),
      arguments: nextArgs,
      slots: nextSlots,
      ...(nextReturnTargets !== undefined ? { returnTargets: nextReturnTargets } : {}),
    };
  };

  return sourceNodes.map((n) => cloneRecursive(n, baseValidVarIds));
}
// ============================================================================
// 構造体（StructDef）ユーティリティ・循環参照チェック
// ============================================================================

/**
 * 構造体 `parentStructId` のメンバに `candidateChildStructId` を持たせると
 * 直接・間接の循環参照が発生するかを判定します。
 */
export function wouldCreateStructCycle(
  structs: readonly StructDef[],
  parentStructId: string,
  candidateChildStructId: string,
): boolean {
  if (parentStructId === candidateChildStructId) return true;
  const byId = new Map(structs.map((s) => [s.id, s]));
  const visited = new Set<string>();
  const stack: string[] = [candidateChildStructId];

  while (stack.length > 0) {
    const curId = stack.pop();
    if (!curId || visited.has(curId)) continue;
    if (curId === parentStructId) return true;
    visited.add(curId);
    const cur = byId.get(curId);
    if (!cur) continue;
    for (const f of cur.fields) {
      if (f.structId && !visited.has(f.structId)) {
        stack.push(f.structId);
      }
    }
  }
  return false;
}

/**
 * 指定された構造体 `parentStructId` のメンバ型として選択可能な他の構造体一覧を返します
 * （自分自身および循環参照になる構造体を除外）。
 */
export function getAllowedChildStructs(
  structs: readonly StructDef[],
  parentStructId: string,
): readonly StructDef[] {
  return structs.filter((s) => !wouldCreateStructCycle(structs, parentStructId, s.id));
}

/**
 * 変数・引数・メンバの型をUI表示用ラベルに変換します。
 */
export function formatVarTypeLabel(
  varType: VarType | undefined,
  structs: readonly StructDef[] | undefined,
  structId?: string,
  enums?: readonly EnumDef[] | undefined,
  enumId?: string,
): string {
  const vt: VarType = varType ?? 'scalar';
  const structName = structId
    ? (structs?.find((s) => s.id === structId)?.name.trim() || '未設定')
    : undefined;
  const enumName = enumId
    ? (enums?.find((e) => e.id === enumId)?.name.trim() || '未設定')
    : undefined;
  if (vt === 'enum') {
    return `列挙型(${enumName ?? '未設定'})`;
  }
  if (vt === 'struct') {
    return `構造体(${structName ?? '未設定'})`;
  }
  if (vt === 'array1d') {
    if (enumName) return `一次元(${enumName})`;
    return structName ? `一次元(${structName})` : '一次元';
  }
  if (vt === 'array2d') {
    if (enumName) return `二次元(${enumName})`;
    return structName ? `二次元(${structName})` : '二次元';
  }
  return '数値';
}

/**
 * 変数選択ダイアログ用の表記を生成します。
 * compact=false: 変数名[]一次元 / 変数名[][]二次元 / 変数名[]一次元(構造体名) / 変数名{構造体(構造体名)} / 変数名<列挙型(列挙型名)>
 * compact=true : 変数名[] / 変数名[][] / 変数名[]構造体名 / 変数名{構造体名} / 変数名<列挙型名>
 */
export function formatVarDisplayName(
  name: string,
  varType: VarType | undefined,
  structs: readonly StructDef[] | undefined,
  structId?: string,
  compact = false,
  enums?: readonly EnumDef[] | undefined,
  enumId?: string,
): string {
  const vt: VarType = varType ?? 'scalar';
  const structName = structId
    ? (structs?.find((s) => s.id === structId)?.name.trim() || '未設定')
    : undefined;
  const enumName = enumId
    ? (enums?.find((e) => e.id === enumId)?.name.trim() || '未設定')
    : undefined;
  if (vt === 'array1d') {
    const elemName = enumName ?? structName;
    if (compact) return elemName ? `${name}[]${elemName}` : `${name}[]`;
    return elemName ? `${name}[]一次元(${elemName})` : `${name}[]一次元`;
  }
  if (vt === 'array2d') {
    const elemName = enumName ?? structName;
    if (compact) return elemName ? `${name}[][]${elemName}` : `${name}[][]`;
    return elemName ? `${name}[][]二次元(${elemName})` : `${name}[][]二次元`;
  }
  if (vt === 'struct') {
    const sName = structName ?? '未設定';
    return compact ? `${name}{${sName}}` : `${name}{構造体(${sName})}`;
  }
  if (vt === 'enum') {
    const eName = enumName ?? '未設定';
    return compact ? `${name}<${eName}>` : `${name}<列挙型(${eName})>`;
  }
  return name;
}

/**
 * 列挙型を削除し、その型を参照していた変数・メンバ・定義コマンドの型を安全に解除します。
 */
export function deleteEnum(project: Project, enumId: string): Project {
  const prevEnums = project.enums ?? [];
  const nextEnums: EnumDef[] = prevEnums.filter((e) => e.id !== enumId);
  if (nextEnums.length === prevEnums.length) return project;

  const nextStructs: StructDef[] = (project.structs ?? []).map((s) => {
    let fieldChanged = false;
    const nextFields: StructFieldDef[] = s.fields.map((f) => {
      if (f.enumId === enumId) {
        fieldChanged = true;
        const { enumId: _drop, ...rest } = f;
        return f.varType === 'enum'
          ? { ...rest, varType: 'scalar' as const }
          : rest;
      }
      return f;
    });
    return fieldChanged ? { ...s, fields: nextFields } : s;
  });

  const sanitizeParam = (p: ParamDef): ParamDef => {
    if (p.enumId !== enumId) return p;
    const { enumId: _drop, ...rest } = p;
    return p.varType === 'enum' ? { ...rest, varType: 'scalar' as const } : rest;
  };

  const nextVars = project.variables.map((v) => {
    if (v.enumId !== enumId) return v;
    const { enumId: _drop, ...rest } = v;
    return v.varType === 'enum' ? { ...rest, varType: 'scalar' as const } : rest;
  });

  const nextCommands = mapAllNodes(project.commands, (cmd) => {
    const nextParams = cmd.params?.map(sanitizeParam);
    const nextLocalVars = cmd.localVars?.map(sanitizeParam);
    const nextReturns = cmd.returns?.map(sanitizeParam);
    return {
      ...cmd,
      ...(nextParams !== undefined ? { params: nextParams } : {}),
      ...(nextLocalVars !== undefined ? { localVars: nextLocalVars } : {}),
      ...(nextReturns !== undefined ? { returns: nextReturns } : {}),
    };
  });

  return {
    ...project,
    enums: nextEnums,
    structs: nextStructs,
    variables: nextVars,
    commands: nextCommands,
  };
}

/**
 * 構造体型を削除し、その型を参照していた変数・メンバ・定義コマンドの型を安全に解除します。
 */
export function deleteStruct(project: Project, structId: string): Project {
  const prevStructs = project.structs ?? [];
  const nextStructs: StructDef[] = prevStructs
    .filter((s) => s.id !== structId)
    .map((s) => {
      let fieldChanged = false;
      const nextFields: StructFieldDef[] = s.fields.map((f) => {
        if (f.structId === structId) {
          fieldChanged = true;
          const { structId: _drop, ...rest } = f;
          return f.varType === 'struct'
            ? { ...rest, varType: 'scalar' }
            : rest;
        }
        return f;
      });
      return fieldChanged ? { ...s, fields: nextFields } : s;
    });

  if (nextStructs.length === prevStructs.length) return project;

  const sanitizeParam = (p: ParamDef): ParamDef => {
    if (p.structId !== structId) return p;
    const { structId: _drop, ...rest } = p;
    return p.varType === 'struct' ? { ...rest, varType: 'scalar' as const } : rest;
  };

  const nextVars = project.variables.map((v) => {
    if (v.structId !== structId) return v;
    const { structId: _drop, ...rest } = v;
    return v.varType === 'struct' ? { ...rest, varType: 'scalar' as const } : rest;
  });

  const nextCommands = mapAllNodes(project.commands, (cmd) => {
    const nextParams = cmd.params?.map(sanitizeParam);
    const nextLocalVars = cmd.localVars?.map(sanitizeParam);
    const nextReturns = cmd.returns?.map(sanitizeParam);
    return {
      ...cmd,
      ...(nextParams !== undefined ? { params: nextParams } : {}),
      ...(nextLocalVars !== undefined ? { localVars: nextLocalVars } : {}),
      ...(nextReturns !== undefined ? { returns: nextReturns } : {}),
    };
  });

  return {
    ...project,
    structs: nextStructs,
    variables: nextVars,
    commands: nextCommands,
  };
}

/** 変数参照（通常ID または `rootId.fieldId1.fieldId2`）の解決結果 */
export const ENUM_REF_PREFIX = 'enum::';

export function formatEnumMemberRef(enumId: string, memberId: string): string {
  return `${ENUM_REF_PREFIX}${enumId}.${memberId}`;
}

export function parseEnumMemberRef(
  varRef: string,
): { readonly enumId: string; readonly memberId: string } | null {
  if (!varRef.startsWith(ENUM_REF_PREFIX)) return null;
  const body = varRef.slice(ENUM_REF_PREFIX.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= body.length - 1) return null;
  return {
    enumId: body.slice(0, dotIdx),
    memberId: body.slice(dotIdx + 1),
  };
}

export function resolveEnumMember(
  enums: readonly EnumDef[] | undefined,
  varRef: string,
): { readonly enumDef: EnumDef; readonly member: EnumMemberDef } | null {
  const parsed = parseEnumMemberRef(varRef);
  if (!parsed || !enums) return null;
  const enumDef = enums.find((e) => e.id === parsed.enumId);
  if (!enumDef) return null;
  const member = enumDef.members.find((m) => m.id === parsed.memberId);
  if (!member) return null;
  return { enumDef, member };
}

export interface ResolvedVarRef {
  readonly rootId: string;
  readonly fieldPath: readonly string[];
  readonly varType: VarType;
  readonly structId?: string;
  readonly enumId?: string;
  readonly readOnly: boolean;
  readonly displayName: string;
}

/**
 * 変数参照文字列（通常ID、構造体メンバパス、または `enum::enumId.memberId`）を解決します。
 */
export function resolveVarRef(
  project: Project,
  ancestors: readonly CommandNode[],
  varRef: string,
): ResolvedVarRef | null {
  const enumResolved = resolveEnumMember(project.enums, varRef);
  if (enumResolved) {
    const eName = enumResolved.enumDef.name.trim() || '列挙型';
    const mName = enumResolved.member.name.trim() || 'メンバ';
    return {
      rootId: varRef,
      fieldPath: [],
      varType: 'enum',
      enumId: enumResolved.enumDef.id,
      readOnly: true,
      displayName: `${eName}.${mName}`,
    };
  }
  if (varRef.startsWith(ENUM_REF_PREFIX)) return null;

  const parts = varRef.split('.');
  const rootId = parts[0];
  if (!rootId) return null;
  const fieldPath = parts.slice(1);

  const vars = getAvailableVariables(project, ancestors);
  const root = vars.find((v) => v.id === rootId);
  if (!root) return null;

  if (fieldPath.length === 0) {
    return {
      rootId,
      fieldPath,
      varType: root.varType,
      ...(root.structId ? { structId: root.structId } : {}),
      ...(root.enumId ? { enumId: root.enumId } : {}),
      readOnly: root.readOnly,
      displayName: root.name,
    };
  }

  const structs = project.structs ?? [];
  let curVarType: VarType = root.varType;
  let curStructId = root.structId;
  let curEnumId = root.enumId;
  const labelParts: string[] = [root.name];

  for (const fieldId of fieldPath) {
    if (curVarType !== 'struct' || !curStructId) return null;
    const st = structs.find((s) => s.id === curStructId);
    if (!st) return null;
    const f = st.fields.find((item) => item.id === fieldId);
    if (!f) return null;
    labelParts.push(f.name.trim() || 'メンバ');
    curVarType = f.varType;
    curStructId = f.structId;
    curEnumId = f.enumId;
  }

  return {
    rootId,
    fieldPath,
    varType: curVarType,
    ...(curStructId ? { structId: curStructId } : {}),
    ...(curEnumId ? { enumId: curEnumId } : {}),
    readOnly: root.readOnly,
    displayName: labelParts.join('.'),
  };
}

/**
 * 構造体型の中から、数値型（scalar）のリーフメンバパス一覧を収集します（ソートキー選択用）。
 */
export function collectNumericFieldPaths(
  structs: readonly StructDef[] | undefined,
  structId: string,
  maxDepth = 8,
): readonly { readonly path: string; readonly label: string }[] {
  if (!structs || maxDepth <= 0) return [];
  const result: { path: string; label: string }[] = [];
  const byId = new Map(structs.map((s) => [s.id, s]));

  const walk = (sid: string, prefixPath: string, prefixLabel: string, depth: number): void => {
    if (depth > maxDepth) return;
    const st = byId.get(sid);
    if (!st) return;
    for (const f of st.fields) {
      const fPath = prefixPath ? `${prefixPath}.${f.id}` : f.id;
      const fName = f.name.trim() || 'メンバ';
      const fLabel = prefixLabel ? `${prefixLabel}.${fName}` : fName;
      if (f.varType === 'scalar') {
        result.push({ path: fPath, label: fLabel });
      } else if (f.varType === 'struct' && f.structId) {
        walk(f.structId, fPath, fLabel, depth + 1);
      }
    }
  };

  walk(structId, '', '', 0);
  return result;
}

/**
 * ソートキーパス（例: `sf_pos.sf_x`）を構造体定義から表示ラベル（例: `位置.X`）に変換します。
 */
export function formatSortKeyLabel(
  structs: readonly StructDef[] | undefined,
  structId: string,
  keyPath: string,
): string | null {
  if (!structs || !keyPath) return null;
  const parts = keyPath.split('.');
  const labels: string[] = [];
  let curSid: string | undefined = structId;
  for (const fid of parts) {
    if (!curSid) return null;
    const st = structs.find((s) => s.id === curSid);
    if (!st) return null;
    const f = st.fields.find((item) => item.id === fid);
    if (!f) return null;
    labels.push(f.name.trim() || 'メンバ');
    curSid = f.structId;
  }
  return labels.join('.');
}
