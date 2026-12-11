import { CommandRegistry } from '../master/commands/index.js';
import type {
  ArgValue,
  CommandId,
  CommandNode,
  CommandSlots,
  NodeLocation,
  ParamDef,
  Project,
  ScopedVariableInfo,
  SlotKey,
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
    initial: source.initial,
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
        for (const lv of spec.localVars) {
          if (!seenLocalIds.has(lv.id)) {
            seenLocalIds.add(lv.id);
            locals.push({
              id: lv.id,
              name: lv.name.startsWith('_') ? lv.name : `_${lv.name}`,
              readOnly: true,
              scope: 'local',
              sourceLabel: spec.name,
            });
          }
        }
      }
      if (anc.commandId === 'define') {
        const defNameArg = anc.arguments[0];
        const defLabel =
          defNameArg && defNameArg[0] === 'String' && defNameArg[1].trim()
            ? defNameArg[1]
            : '定義';
        for (const p of anc.params ?? []) {
          if (!seenLocalIds.has(p.id)) {
            seenLocalIds.add(p.id);
            locals.push({
              id: p.id,
              name: p.name || '引数',
              readOnly: false,
              scope: 'local',
              sourceLabel: defLabel,
            });
          }
        }
        for (const lv of anc.localVars ?? []) {
          if (!seenLocalIds.has(lv.id)) {
            seenLocalIds.add(lv.id);
            const rawName = lv.name || 'ローカル変数';
            locals.push({
              id: lv.id,
              name: rawName.startsWith('_') ? rawName : `_${rawName}`,
              readOnly: false,
              scope: 'local',
              sourceLabel: defLabel,
            });
          }
        }
      }
    }
  }

  const globals: ScopedVariableInfo[] = project.variables.map((v) => ({
    id: v.id,
    name: v.name || '(名称未設定)',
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
    const returnCount = Math.max(0, Math.floor(defNode?.returnCount ?? 0));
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
        ...(commandId === 'if' ? { elseBody: [] } : {}),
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
    if (cmd.slots.elseBody !== undefined || cmd.commandId === 'if') {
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
 * オリジナル定義（define）の仮引数リスト・ローカル変数リスト・戻り値個数を更新し、
 * ツリー内の全呼び出しコマンドの実引数・戻り値先および定義内の return コマンドを自動同期します。
 */
export function updateDefineSignature(
  project: Project,
  defineId: string,
  nextParams: readonly ParamDef[],
  nextLocalVars: readonly ParamDef[],
  nextReturnCount: number,
): Project {
  const defNode = project.commands.find(
    (c) => c.commandId === 'define' && c.id === defineId,
  );
  if (!defNode) return project;

  const normalizedReturnCount = Math.max(0, Math.floor(nextReturnCount));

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
        nextArgs = Array.from(
          { length: normalizedReturnCount },
          (_, i) => nextArgs[i] ?? null,
        );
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
      const syncedTargets = Array.from(
        { length: normalizedReturnCount },
        (_, i) => oldTargets[i] ?? null,
      );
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
export function cloneCommandsForPaste(
  sourceNodes: readonly CommandNode[],
  targetAncestors: readonly CommandNode[],
  project: Project,
): readonly CommandNode[] {
  const availableVars = getAvailableVariables(project, targetAncestors);
  const validVarIds = new Set(availableVars.map((v) => v.id));

  const cloneRecursive = (node: CommandNode): CommandNode => {
    const nextArgs = node.arguments.map((arg) => {
      if (arg && arg[0] === 'Variable' && !validVarIds.has(arg[1])) {
        return null;
      }
      return arg;
    });

    const nextReturnTargets = node.returnTargets?.map((rt) =>
      rt && !validVarIds.has(rt[1]) ? null : rt,
    );

    const nextSlots: CommandSlots = {
      ...(node.slots.body !== undefined
        ? { body: node.slots.body.map(cloneRecursive) }
        : {}),
      ...(node.slots.elseBody !== undefined
        ? { elseBody: node.slots.elseBody.map(cloneRecursive) }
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

  return sourceNodes.map(cloneRecursive);
}