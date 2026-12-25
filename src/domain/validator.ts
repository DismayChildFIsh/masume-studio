import { CommandRegistry } from '../master/commands/index.js';
import { SpriteCatalog } from '../master/sprites/index.js';
import { ENUM_REF_PREFIX, getAvailableVariables, resolveEnumMember } from './tree-ops.js';
import type {
  ArgType,
  ArgValue,
  CommandNode,
  CommandParamSpec,
  EnumDef,
  ComparisonSymbol,
  Diagnostic,
  GamepadButton,
  OperatorSymbol,
  ParamDef,
  Project,
  ScopedVariableInfo,
  StructDef,
  VarType,
} from './types.js';

const VALID_OPERATORS = new Set<OperatorSymbol>(['+', '-', '*', '/', '%', '^']);
const VALID_COMPARISONS = new Set<ComparisonSymbol>([
  '==',
  '!=',
  '>',
  '<',
  '>=',
  '<=',
]);
const VALID_GAMEPAD_BUTTONS = new Set<GamepadButton>([
  'A',
  'B',
  'Up',
  'Down',
  'Left',
  'Right',
]);

const MAX_STRING_LENGTH = 50;
const MIN_NUMBER = -9999;
const MAX_NUMBER = 9999;

/**
 * プロジェクト全体の静的検証を実行し、問題タブ表示および再生可否判定用の診断一覧を返します。
 * - エラー（severity: 'error'）が1件以上ある場合はゲーム再生不可
 * - 警告（severity: 'warning'）のみの場合はゲーム再生可能
 */
export function validateProject(project: Project): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  // 定義（define）ノードの索引と、使用状況の追跡セットを事前構築
  const defineMap = new Map<string, CommandNode>();
  for (const cmd of project.commands) {
    if (cmd.commandId === 'define') {
      defineMap.set(cmd.id, cmd);
    }
  }
  const customSpriteMap = new Map<string, string>(
    (project.sprites ?? []).map((s) => [s.id, s.name]),
  );
  const calledDefineIds = new Set<string>();
  const usedVariableIds = new Set<string>();
  const nodesWithLocalVars: CommandNode[] = [];

  const visitList = (
    nodes: readonly CommandNode[],
    ancestors: readonly CommandNode[],
  ): void => {
    const isTopLevel = ancestors.length === 0;
    const isInsideLoop = ancestors.some(
      (a) =>
        a.commandId === 'loop' ||
        a.commandId === 'repeat' ||
        a.commandId === 'for_each',
    );
    const enclosingDefine = ancestors.find((a) => a.commandId === 'define');
    const isInsideDefine = enclosingDefine !== undefined;

    const availableVars = getAvailableVariables(project, ancestors);
    const varMap = new Map<string, ScopedVariableInfo>(
      availableVars.map((v) => [v.id, v]),
    );

    for (const node of nodes) {
      // 1. コマンド種別の存在チェックと配置制約チェック
      if (CommandRegistry.isOriginalCallId(node.commandId)) {
        if (isTopLevel) {
          diagnostics.push({
            severity: 'error',
            nodeId: node.id,
            commandId: node.commandId,
            message: '自作コマンド呼び出しはイベントや定義の内部にのみ配置できます。',
            target: 'node',
          });
        }
        const defId = CommandRegistry.extractDefineId(node.commandId);
        if (defId) {
          calledDefineIds.add(defId);
        }
        const defNode = defId ? defineMap.get(defId) : undefined;
        if (!defNode) {
          diagnostics.push({
            severity: 'error',
            nodeId: node.id,
            commandId: node.commandId,
            message: '呼び出し先のオリジナル定義が見つかりません。',
            target: 'node',
          });
        } else {
          const returns = defNode.returns;
          const returnCount = returns
            ? returns.length
            : Math.max(0, Math.floor(defNode.returnCount ?? 0));
          if (returnCount > 0) {
            validateReturnTargets(node, returns, returnCount, varMap, project.structs, project.enums, diagnostics);
          }
        }
      } else if (CommandRegistry.isBuiltinId(node.commandId)) {
        const spec = CommandRegistry.getSpec(node.commandId);
        if (spec) {
          if (spec.placement === 'top-only' && !isTopLevel) {
            diagnostics.push({
              severity: 'error',
              nodeId: node.id,
              commandId: node.commandId,
              message: `「${spec.name}」は最上位にのみ配置できます。`,
              target: 'node',
            });
          } else if (spec.placement !== 'top-only' && isTopLevel) {
            diagnostics.push({
              severity: 'error',
              nodeId: node.id,
              commandId: node.commandId,
              message: `「${spec.name}」は最上位には配置できません。`,
              target: 'node',
            });
          } else if (spec.placement === 'loop-only' && !isInsideLoop) {
            diagnostics.push({
              severity: 'error',
              nodeId: node.id,
              commandId: node.commandId,
              message: `「${spec.name}」は繰り返しコマンドの内部にのみ配置できます。`,
              target: 'node',
            });
          } else if (spec.placement === 'define-only' && !isInsideDefine) {
            diagnostics.push({
              severity: 'error',
              nodeId: node.id,
              commandId: node.commandId,
              message: `「${spec.name}」はオリジナル定義の内部にのみ配置できます。`,
              target: 'node',
            });
          }
        }
      } else {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `未対応のコマンドIDです: ${String(node.commandId)}`,
          target: 'node',
        });
      }

      // 変数使用状況の記録（引数および戻り値格納先）
      for (const arg of node.arguments) {
        if (arg && arg[0] === 'Variable') {
          if (!arg[1].startsWith(ENUM_REF_PREFIX)) {
            usedVariableIds.add(arg[1].split('.')[0] ?? arg[1]);
          }
        }
      }
      for (const rt of node.returnTargets ?? []) {
        if (rt && rt[0] === 'Variable') {
          if (!rt[1].startsWith(ENUM_REF_PREFIX)) {
            usedVariableIds.add(rt[1].split('.')[0] ?? rt[1]);
          }
        }
      }

      if ((node.localVars?.length ?? 0) > 0 && node.commandId !== 'define') {
        nodesWithLocalVars.push(node);
      }

      // 2. パラメータ（arguments）の検証
      const paramSpecs = CommandRegistry.resolveParams(
        node,
        project,
        enclosingDefine,
        ancestors,
      );
      const argVarMap =
        node.commandId === 'loop' && (node.localVars?.length ?? 0) > 0
          ? new Map<string, ScopedVariableInfo>(
              getAvailableVariables(project, [...ancestors, node]).map((v) => [v.id, v]),
            )
          : varMap;
      for (let i = 0; i < paramSpecs.length; i++) {
        const paramSpec = paramSpecs[i];
        if (!paramSpec) continue;
        const argVal = node.arguments[i] ?? null;
        validateArgument(node, i, argVal, paramSpec, argVarMap, project.structs, project.enums, customSpriteMap, diagnostics);
      }

      // 2.5. 列挙型の比較演算子制限（== / != のみ許可）
      if (node.commandId === 'if' || node.commandId === 'loop') {
        const leftArg = node.arguments[0];
        const cmpArg = node.arguments[1];
        if (leftArg && leftArg[0] === 'Variable') {
          const leftInfo = lookupVarInMap(argVarMap, project.structs, leftArg[1], project.enums);
          if (leftInfo?.varType === 'enum' && cmpArg && cmpArg[0] === 'Comparison') {
            if (cmpArg[1] !== '==' && cmpArg[1] !== '!=') {
              diagnostics.push({
                severity: 'error',
                nodeId: node.id,
                commandId: node.commandId,
                message: '列挙型の比較には「==」または「!=」のみ使用できます。',
                target: 'arg',
                argIndex: 1,
              });
            }
          }
        }
      }

      // 3. 子スロットの再帰検証
      const nextAncestors = [...ancestors, node];
      if (node.slots.body) {
        visitList(node.slots.body, nextAncestors);
      }
      if (node.slots.elseBody) {
        visitList(node.slots.elseBody, nextAncestors);
      }
    }
  };

  visitList(project.commands, []);

  // 4. どこからも呼ばれていないオリジナル定義（define）の警告
  for (const [defId, defNode] of defineMap) {
    if (!calledDefineIds.has(defId)) {
      const nameArg = defNode.arguments[0];
      const defName =
        nameArg && nameArg[0] === 'String' && nameArg[1].trim()
          ? nameArg[1].trim()
          : '(名称未設定)';
      diagnostics.push({
        severity: 'warning',
        nodeId: defNode.id,
        commandId: defNode.commandId,
        message: `定義「${defName}」はどこからも呼び出されていません。`,
        target: 'node',
      });
    }
  }

  // 5. 未使用のローカル変数の警告（定義＋その他コンテナ）
  for (const cNode of nodesWithLocalVars) {
    const cName = CommandRegistry.isBuiltinId(cNode.commandId)
      ? (CommandRegistry.getSpec(cNode.commandId)?.name ?? cNode.commandId)
      : cNode.commandId;
    for (const lv of cNode.localVars ?? []) {
      if (!usedVariableIds.has(lv.id)) {
        const disp = lv.name.startsWith('_') ? lv.name : `_${lv.name || 'ローカル変数'}`;
        diagnostics.push({
          severity: 'warning',
          nodeId: cNode.id,
          commandId: cNode.commandId,
          message: `「${cName}」のローカル変数「${disp}」はどこからも使用されていません。`,
          target: 'node',
        });
      }
    }
    const counts = new Map<string, number>();
    for (const lv of cNode.localVars ?? []) {
      const t = lv.name.trim();
      const k = !t ? '' : t.startsWith('_') ? t : `_${t}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const warned = new Set<string>();
    for (const lv of cNode.localVars ?? []) {
      const t = lv.name.trim();
      const k = !t ? '' : t.startsWith('_') ? t : `_${t}`;
      if ((counts.get(k) ?? 0) > 1 && !warned.has(k)) {
        warned.add(k);
        const disp = k || '(名称未設定)';
        diagnostics.push({
          severity: 'warning',
          nodeId: cNode.id,
          commandId: cNode.commandId,
          message: `「${cName}」のローカル変数「${disp}」の名前が重複しています。`,
          target: 'node',
        });
      }
    }
  }

  for (const def of defineMap.values()) {
    const defNameArg = def.arguments[0];
    const defName =
      defNameArg && defNameArg[0] === 'String' && defNameArg[1].trim()
        ? defNameArg[1].trim()
        : '(名称未設定)';
    for (const lv of def.localVars ?? []) {
      if (!usedVariableIds.has(lv.id)) {
        const disp = lv.name.startsWith('_') ? lv.name : `_${lv.name || 'ローカル変数'}`;
        diagnostics.push({
          severity: 'warning',
          nodeId: def.id,
          commandId: 'define',
          message: `定義「${defName}」のローカル変数「${disp}」はどこからも使用されていません。`,
          target: 'node',
        });
      }
    }
  }

  // 6. 定義（define）の引数名・ローカル変数名の重複警告
  for (const def of defineMap.values()) {
    const defNameArg = def.arguments[0];
    const defName =
      defNameArg && defNameArg[0] === 'String' && defNameArg[1].trim()
        ? defNameArg[1].trim()
        : '(名称未設定)';

    const paramCounts = new Map<string, number>();
    for (const param of def.params ?? []) {
      const key = param.name.trim();
      paramCounts.set(key, (paramCounts.get(key) ?? 0) + 1);
    }
    const warnedParams = new Set<string>();
    for (const param of def.params ?? []) {
      const key = param.name.trim();
      if ((paramCounts.get(key) ?? 0) > 1 && !warnedParams.has(key)) {
        warnedParams.add(key);
        const disp = key || '(名称未設定)';
        diagnostics.push({
          severity: 'warning',
          nodeId: def.id,
          commandId: 'define',
          message: `定義「${defName}」の引数「${disp}」の名前が重複しています。`,
          target: 'node',
        });
      }
    }

    const normalizeLocalVarKey = (raw: string): string => {
      const trimmed = raw.trim();
      if (!trimmed) return '';
      return trimmed.startsWith('_') ? trimmed : `_${trimmed}`;
    };
    const localVarCounts = new Map<string, number>();
    for (const lv of def.localVars ?? []) {
      const key = normalizeLocalVarKey(lv.name);
      localVarCounts.set(key, (localVarCounts.get(key) ?? 0) + 1);
    }
    const warnedLocals = new Set<string>();
    for (const lv of def.localVars ?? []) {
      const key = normalizeLocalVarKey(lv.name);
      if ((localVarCounts.get(key) ?? 0) > 1 && !warnedLocals.has(key)) {
        warnedLocals.add(key);
        const disp = key || '(名称未設定)';
        diagnostics.push({
          severity: 'warning',
          nodeId: def.id,
          commandId: 'define',
          message: `定義「${defName}」のローカル変数「${disp}」の名前が重複しています。`,
          target: 'node',
        });
      }
    }
  }

  // 7. プロジェクト変数名の重複警告
  const projectVarNameCounts = new Map<string, number>();
  for (const v of project.variables) {
    const key = v.name.trim();
    projectVarNameCounts.set(key, (projectVarNameCounts.get(key) ?? 0) + 1);
  }
  for (const v of project.variables) {
    const key = v.name.trim();
    if ((projectVarNameCounts.get(key) ?? 0) > 1) {
      const varName = key || '(名称未設定)';
      diagnostics.push({
        severity: 'warning',
        nodeId: '',
        commandId: 'define',
        message: `プロジェクト変数「${varName}」の名前が重複しています。`,
        target: 'variable',
        variableId: v.id,
      });
    }
  }

  // 8. どこからも使用されていないプロジェクト変数の警告
  for (const v of project.variables) {
    if (!usedVariableIds.has(v.id)) {
      const varName = v.name.trim() ? v.name : '(名称未設定)';
      diagnostics.push({
        severity: 'warning',
        nodeId: '',
        commandId: 'define',
        message: `プロジェクト変数「${varName}」はどこからも使用されていません。`,
        target: 'variable',
        variableId: v.id,
      });
    }
  }

  // 9. 構造体の定義のチェック（メンバなし＝エラー、未使用＝警告）
  const structs = project.structs ?? [];
  if (structs.length > 0) {
    const usedStructIds = new Set<string>();
    for (const st of structs) {
      for (const f of st.fields) {
        if (f.structId && f.structId !== st.id) {
          usedStructIds.add(f.structId);
        }
      }
    }
    for (const v of project.variables) {
      if (v.structId) {
        usedStructIds.add(v.structId);
      }
    }
    const collectStructRefs = (nodes: readonly CommandNode[]): void => {
      for (const n of nodes) {
        for (const list of [n.params, n.localVars, n.returns]) {
          if (!list) continue;
          for (const p of list) {
            if (p.structId) {
              usedStructIds.add(p.structId);
            }
          }
        }
        for (const slot of Object.values(n.slots)) {
          if (slot) collectStructRefs(slot);
        }
      }
    };
    collectStructRefs(project.commands);

    for (const st of structs) {
      const stName = st.name.trim() ? st.name : '(名称未設定)';
      if (st.fields.length === 0) {
        diagnostics.push({
          severity: 'error',
          nodeId: '',
          commandId: 'define',
          message: `構造体の定義「${stName}」にメンバがありません。`,
          target: 'variable',
        });
      }
      if (!usedStructIds.has(st.id)) {
        diagnostics.push({
          severity: 'warning',
          nodeId: '',
          commandId: 'define',
          message: `構造体の定義「${stName}」はどこからも使用されていません。`,
          target: 'variable',
        });
      }
    }
  }

  // 7. オリジナル画像名の重複チェック（警告）
  const spriteNameCounts = new Map<string, number>();
  for (const sp of project.sprites ?? []) {
    const key = sp.name.trim();
    spriteNameCounts.set(key, (spriteNameCounts.get(key) ?? 0) + 1);
  }
  for (const sp of project.sprites ?? []) {
    const key = sp.name.trim();
    if ((spriteNameCounts.get(key) ?? 0) > 1) {
      const disp = key || '(名称未設定)';
      diagnostics.push({
        severity: 'warning',
        nodeId: '',
        commandId: 'start',
        message: `画像「${disp}」の名前が重複しています。`,
        target: 'sprite',
        spriteId: sp.id,
      });
    }
  }

  // 6. 列挙型の定義チェック（メンバが空／どこからも未使用）
  const enums = project.enums ?? [];
  if (enums.length > 0) {
    const usedEnumIds = new Set<string>();
    for (const v of project.variables) {
      if (v.enumId) usedEnumIds.add(v.enumId);
    }
    for (const st of project.structs ?? []) {
      for (const f of st.fields) {
        if (f.enumId) usedEnumIds.add(f.enumId);
      }
    }
    const scanEnumRefs = (nodes: readonly CommandNode[]): void => {
      for (const cmd of nodes) {
        for (const p of cmd.params ?? []) {
          if (p.enumId) usedEnumIds.add(p.enumId);
        }
        for (const lv of cmd.localVars ?? []) {
          if (lv.enumId) usedEnumIds.add(lv.enumId);
        }
        for (const r of cmd.returns ?? []) {
          if (r.enumId) usedEnumIds.add(r.enumId);
        }
        for (const arg of cmd.arguments) {
          if (arg && arg[0] === 'Variable') {
            const er = resolveEnumMember(enums, arg[1]);
            if (er) usedEnumIds.add(er.enumDef.id);
          }
        }
        if (cmd.slots.body) scanEnumRefs(cmd.slots.body);
        if (cmd.slots.elseBody) scanEnumRefs(cmd.slots.elseBody);
      }
    };
    scanEnumRefs(project.commands);

    for (const en of enums) {
      const eName = en.name.trim() || '(名称未設定)';
      if (en.members.length === 0) {
        diagnostics.push({
          severity: 'error',
          nodeId: '',
          commandId: 'define',
          message: `列挙型の定義「${eName}」にメンバがありません。`,
          target: 'variable',
        });
      } else if (!usedEnumIds.has(en.id)) {
        diagnostics.push({
          severity: 'warning',
          nodeId: '',
          commandId: 'define',
          message: `列挙型の定義「${eName}」はどこからも使用されていません。`,
          target: 'variable',
        });
      }
    }
  }

  return diagnostics;
}

/**
 * 診断結果の中に再生を阻害するエラー（error）が含まれるかを返します。
 */
export function hasBlockingErrors(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === 'error');
}

function lookupVarInMap(
  varMap: ReadonlyMap<string, ScopedVariableInfo>,
  structs: readonly StructDef[] | undefined,
  varRef: string,
  enums?: readonly EnumDef[] | undefined,
): ScopedVariableInfo | undefined {
  const enumResolved = resolveEnumMember(enums, varRef);
  if (enumResolved) {
    const eName = enumResolved.enumDef.name.trim() || '列挙型';
    const mName = enumResolved.member.name.trim() || 'メンバ';
    return {
      id: varRef,
      name: `${eName}.${mName}`,
      varType: 'enum',
      enumId: enumResolved.enumDef.id,
      readOnly: true,
      scope: 'global',
      sourceLabel: '列挙型',
    };
  }
  if (varRef.startsWith(ENUM_REF_PREFIX)) return undefined;

  const direct = varMap.get(varRef);
  if (direct) return direct;
  if (!varRef.includes('.')) return undefined;
  const parts = varRef.split('.');
  const rootId = parts[0];
  if (!rootId) return undefined;
  const root = varMap.get(rootId);
  if (!root) return undefined;
  let curType: VarType = root.varType;
  let curStructId: string | undefined = root.structId;
  let curEnumId: string | undefined = root.enumId;
  const names: string[] = [root.name];
  for (let i = 1; i < parts.length; i++) {
    if (curType !== 'struct' || !curStructId) return undefined;
    const def = structs?.find((s) => s.id === curStructId);
    const field = def?.fields.find((f) => f.id === parts[i]);
    if (!field) return undefined;
    curType = field.varType;
    curStructId = field.structId;
    curEnumId = field.enumId;
    names.push(field.name.trim() || 'メンバ');
  }
  return {
    id: varRef,
    name: names.join('.'),
    varType: curType,
    ...(curStructId ? { structId: curStructId } : {}),
    ...(curEnumId ? { enumId: curEnumId } : {}),
    readOnly: root.readOnly,
    scope: root.scope,
    sourceLabel: root.sourceLabel,
  };
}

function validateReturnTargets(
  node: CommandNode,
  returns: readonly ParamDef[] | undefined,
  returnCount: number,
  varMap: ReadonlyMap<string, ScopedVariableInfo>,
  structs: readonly StructDef[] | undefined,
  enums: readonly EnumDef[] | undefined,
  diagnostics: Diagnostic[],
): void {
  const targets = node.returnTargets ?? [];
  const typeNameMap: Record<VarType, string> = {
    scalar: '数値',
    array1d: '1次元配列',
    array2d: '2次元配列',
    struct: '構造体',
    enum: '列挙型',
  };

  for (let i = 0; i < returnCount; i++) {
    const target = targets[i] ?? null;
    const retDef = returns?.[i];
    const retLabel = retDef?.name.trim() || `戻り値${i + 1}`;
    if (!target) {
      // 未設定のスロットは受け取らずに破棄するためエラーにしない
      continue;
    }

    const varInfo = lookupVarInMap(varMap, structs, target[1], enums);
    if (!varInfo) {
      diagnostics.push({
        severity: 'error',
        nodeId: node.id,
        commandId: node.commandId,
        message: `「${retLabel}」の格納先に指定された変数が存在しないかスコープ外です。`,
        target: 'returnTarget',
        argIndex: i,
      });
      continue;
    }

    if (varInfo.readOnly) {
      diagnostics.push({
        severity: 'error',
        nodeId: node.id,
        commandId: node.commandId,
        message: `読取専用の変数「${varInfo.name}」には「${retLabel}」を代入できません。`,
        target: 'returnTarget',
        argIndex: i,
      });
    }

    const expectedType: VarType = retDef?.varType ?? 'scalar';
    if (varInfo.varType !== expectedType) {
      diagnostics.push({
        severity: 'error',
        nodeId: node.id,
        commandId: node.commandId,
        message: `「${retLabel}」の格納先には${typeNameMap[expectedType]}型の変数を指定してください。`,
        target: 'returnTarget',
        argIndex: i,
      });
    } else if (expectedType === 'enum' && retDef?.enumId && varInfo.enumId !== retDef.enumId) {
      const reqEnumName = enums?.find((e) => e.id === retDef.enumId)?.name.trim() || '列挙型';
      diagnostics.push({
        severity: 'error',
        nodeId: node.id,
        commandId: node.commandId,
        message: `「${retLabel}」の格納先には列挙型「${reqEnumName}」の変数を指定してください。`,
        target: 'returnTarget',
        argIndex: i,
      });
    }
  }
}

function validateArgument(
  node: CommandNode,
  argIndex: number,
  arg: ArgValue | null,
  spec: CommandParamSpec,
  varMap: ReadonlyMap<string, ScopedVariableInfo>,
  structs: readonly StructDef[] | undefined,
  enums: readonly EnumDef[] | undefined,
  customSpriteMap: ReadonlyMap<string, string>,
  diagnostics: Diagnostic[],
): void {
  if (arg === null) {
    if (spec.optional) return;
    diagnostics.push({
      severity: spec.warnOnlyWhenUnset ? 'warning' : 'error',
      nodeId: node.id,
      commandId: node.commandId,
      message: spec.warnOnlyWhenUnset
        ? `「${spec.name}」が設定されていません。`
        : `引数「${spec.name}」が未設定です。`,
      target: 'arg',
      argIndex,
    });
    return;
  }

  const [argType, rawValue] = arg;

  if (!spec.allowedTypes.includes(argType as ArgType)) {
    diagnostics.push({
      severity: 'error',
      nodeId: node.id,
      commandId: node.commandId,
      message: `引数「${spec.name}」に許可されていない型（${argType}）が指定されています。`,
      target: 'arg',
      argIndex,
    });
    return;
  }

  switch (argType) {
    case 'String': {
      if (typeof rawValue !== 'string' || rawValue.length > MAX_STRING_LENGTH) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `「${spec.name}」は50文字以内の文字列である必要があります。`,
          target: 'arg',
          argIndex,
        });
      } else if (spec.alphabetOnly && !/^[A-Za-z ]*$/.test(rawValue)) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」には半角英字とスペースのみ指定できます。`,
          target: 'arg',
          argIndex,
        });
      } else if (spec.warnOnlyWhenUnset && rawValue.trim().length === 0) {
        diagnostics.push({
          severity: 'warning',
          nodeId: node.id,
          commandId: node.commandId,
          message: `「${spec.name}」が空欄です。`,
          target: 'arg',
          argIndex,
        });
      }
      break;
    }

    case 'Number': {
      if (
        typeof rawValue !== 'number' ||
        !Number.isFinite(rawValue) ||
        rawValue < MIN_NUMBER ||
        rawValue > MAX_NUMBER
      ) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」は ${MIN_NUMBER}〜${MAX_NUMBER} の数値である必要があります。`,
          target: 'arg',
          argIndex,
        });
      }
      break;
    }

    case 'Variable': {
      const varInfo = lookupVarInMap(varMap, structs, rawValue, enums);
      const allowedVarTypes: readonly VarType[] = spec.allowedVarTypes ?? ['scalar'];
      if (!varInfo) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」に指定された変数が存在しないかスコープ外です。`,
          target: 'arg',
          argIndex,
        });
      } else if (!allowedVarTypes.includes(varInfo.varType)) {
        const typeLabel = (vt: VarType): string =>
          vt === 'array1d'
            ? '1次元配列'
            : vt === 'array2d'
              ? '2次元配列'
              : vt === 'struct'
                ? '構造体'
                : vt === 'enum'
                  ? '列挙型'
                  : '数値変数';
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」には${allowedVarTypes.map(typeLabel).join('または')}を指定してください。`,
          target: 'arg',
          argIndex,
        });
      } else if (spec.requiredEnumId && varInfo.enumId !== spec.requiredEnumId) {
        const reqEnumName = enums?.find((e) => e.id === spec.requiredEnumId)?.name.trim() || '列挙型';
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」には列挙型「${reqEnumName}」の値を指定してください。`,
          target: 'arg',
          argIndex,
        });
      } else if (spec.rejectReadOnly && varInfo.readOnly) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `読取専用の変数「${varInfo.name}」は「${spec.name}」に指定できません。`,
          target: 'arg',
          argIndex,
        });
      }
      break;
    }

    case 'Operator': {
      if (!VALID_OPERATORS.has(rawValue)) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」に不正な演算子が指定されています。`,
          target: 'arg',
          argIndex,
        });
      }
      break;
    }

    case 'Comparison': {
      if (!VALID_COMPARISONS.has(rawValue)) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」に不正な比較演算子が指定されています。`,
          target: 'arg',
          argIndex,
        });
      }
      break;
    }

    case 'Sprite': {
      if (!SpriteCatalog.has(rawValue) && !customSpriteMap.has(rawValue)) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」に未登録の画像ID（${rawValue}）が指定されています。`,
          target: 'arg',
          argIndex,
        });
      }
      break;
    }

    case 'SortOrder': {
      if (rawValue !== 'asc' && rawValue !== 'desc') {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」に不正な並び順が指定されています。`,
          target: 'arg',
          argIndex,
        });
      }
      break;
    }

    case 'Gamepad': {
      if (!VALID_GAMEPAD_BUTTONS.has(rawValue)) {
        diagnostics.push({
          severity: 'error',
          nodeId: node.id,
          commandId: node.commandId,
          message: `引数「${spec.name}」に不正なボタンが指定されています。`,
          target: 'arg',
          argIndex,
        });
      }
      break;
    }
  }
}
