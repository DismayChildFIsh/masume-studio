import type {
  BuiltinCommandId,
  CommandId,
  CommandNode,
  CommandParamSpec,
  CommandSpec,
  OriginalCallCommandId,
  Project,
  VarType,
} from '../../domain/types.js';
import { ARRAY_COMMANDS } from './array-commands.js';
import { EVENT_COMMANDS } from './event-commands.js';
import { SPRITE_COMMANDS } from './sprite-commands.js';
import { CALC_AND_CONTROL_COMMANDS } from './calc-control.js';
import { resolveVarRef } from '../../domain/tree-ops.js';

/** コマンド配置時の階層コンテキスト */
export interface PlacementContext {
  readonly isTopLevel: boolean;
  readonly isInsideLoop: boolean;
  readonly isInsideDefine: boolean;
}

/** 自作コマンド呼び出し（original:<id>）の解決済みメタデータ */
export interface OriginalCallSpec {
  readonly commandId: OriginalCallCommandId;
  readonly defineNode: CommandNode;
  readonly name: string;
  readonly params: readonly CommandParamSpec[];
  readonly returnCount: number;
}

/**
 * 全23種の組み込みコマンド＋自作コマンド呼び出しを統合管理するレジストリ
 *
 * 設計意図（Registry パターン）:
 * コマンドの追加メニュー表示・静的バリデーション・ツリー初期構築がすべてこのレジストリを
 * 参照することで、各コマンドの配置制約や引数型定義がコードベース全体に重複するのを防ぎます。
 */
class CommandRegistryImpl {
  private readonly specs: readonly CommandSpec[];
  private readonly specMap: ReadonlyMap<BuiltinCommandId, CommandSpec>;

  constructor(specs: readonly CommandSpec[]) {
    const map = new Map<BuiltinCommandId, CommandSpec>();
    for (const spec of specs) {
      if (map.has(spec.id)) {
        throw new Error(`重複したコマンドIDが定義されています: ${spec.id}`);
      }
      map.set(spec.id, spec);
    }
    this.specs = specs;
    this.specMap = map;
  }

  /** 組み込みコマンドIDかどうかを判定する型ガード */
  isBuiltinId(id: string): id is BuiltinCommandId {
    return this.specMap.has(id as BuiltinCommandId);
  }

  /** 自作コマンド呼び出しID（original:<id>）かどうかを判定する */
  isOriginalCallId(id: string): id is OriginalCallCommandId {
    return id.startsWith('original:') && id.length > 'original:'.length;
  }

  /** original:<id> から定義ノードのIDを抽出する */
  extractDefineId(id: CommandId): string | null {
    if (!this.isOriginalCallId(id)) return null;
    return id.slice('original:'.length);
  }

  /** 組み込みコマンド定義を取得する */
  getSpec(id: BuiltinCommandId): CommandSpec | undefined {
    return this.specMap.get(id);
  }

  /** 全23種の組み込みコマンド定義を返す */
  getAllBuiltinSpecs(): readonly CommandSpec[] {
    return this.specs;
  }

  /**
   * 現在の配置コンテキストで追加可能な組み込みコマンド一覧を返す
   * - 最上位: top-only のみ
   * - ネスト内: nested、およびループ内なら loop-only、定義内なら define-only を含む
   */
  getAvailableBuiltinSpecs(ctx: PlacementContext): readonly CommandSpec[] {
    return this.specs.filter((spec) => {
      if (ctx.isTopLevel) {
        return spec.placement === 'top-only';
      }
      switch (spec.placement) {
        case 'top-only':
          return false;
        case 'nested':
          return true;
        case 'loop-only':
          return ctx.isInsideLoop;
        case 'define-only':
          return ctx.isInsideDefine;
      }
    });
  }

  /**
   * コマンドノードに対して有効なパラメータ仕様を動的に解決する
   * - `return` コマンドは、所属する `define` の `hasReturnValue` が true の場合のみ戻り値引数を持つ
   * - `original:<id>` は、対応する `define` ノードの `params` と1対1対応する引数を返す
   */
  resolveParams(
    node: CommandNode,
    project: Project,
    enclosingDefine?: CommandNode,
    ancestors?: readonly CommandNode[],
  ): readonly CommandParamSpec[] {
    if (node.commandId === 'return') {
      const returns = enclosingDefine?.returns;
      if (returns && returns.length > 0) {
        return returns.map((r, idx) => {
          const vt: VarType = r.varType ?? 'scalar';
          return {
            name: r.name || (returns.length === 1 ? '戻り値' : `戻り値${idx + 1}`),
            allowedTypes:
              vt === 'scalar'
                ? (['Number', 'Variable'] as const)
                : (['Variable'] as const),
            allowedVarTypes: [vt],
            ...(r.structId ? { requiredStructId: r.structId } : {}),
            ...(r.enumId ? { requiredEnumId: r.enumId } : {}),
          };
        });
      }
      if (returns) return [];
      const count = enclosingDefine?.returnCount ?? 0;
      if (count <= 0) return [];
      return Array.from({ length: count }, (_, idx) => ({
        name: count === 1 ? '戻り値' : `戻り値${idx + 1}`,
        allowedTypes: ['Number', 'Variable'] as const,
        allowedVarTypes: ['scalar'],
      }));
    }

    const searchAncestors = ancestors ?? (enclosingDefine ? [enclosingDefine] : []);

    if (node.commandId === 'assignment') {
      const targetArg = node.arguments[0];
      let targetResolved = false;
      let targetVarType: VarType = 'scalar';
      let targetStructId: string | undefined;
      let targetEnumId: string | undefined;
      if (targetArg && targetArg[0] === 'Variable') {
        const resolved = resolveVarRef(project, searchAncestors, targetArg[1]);
        if (resolved) {
          targetResolved = true;
          targetVarType = resolved.varType;
          targetStructId = resolved.structId;
          targetEnumId = resolved.enumId;
        }
      }
      return [
        {
          name: '代入先',
          allowedTypes: ['Variable'],
          allowedVarTypes: ['scalar', 'array1d', 'array2d', 'struct', 'enum'],
          rejectReadOnly: true,
        },
        !targetResolved
          ? {
              name: '代入元',
              allowedTypes: ['Number', 'Variable'],
              allowedVarTypes: ['scalar', 'enum'],
            }
          : targetVarType === 'scalar'
            ? {
                name: '代入元',
                allowedTypes: ['Number', 'Variable'],
                allowedVarTypes: ['scalar'],
              }
            : {
                name: '代入元',
                allowedTypes: ['Variable'],
                allowedVarTypes: [targetVarType],
                ...(targetStructId ? { requiredStructId: targetStructId } : {}),
                ...(targetEnumId ? { requiredEnumId: targetEnumId } : {}),
              },
      ];
    }

    if (node.commandId === 'if' || node.commandId === 'loop') {
      const baseSpec = this.specMap.get(node.commandId);
      if (baseSpec) {
        const leftArg = node.arguments[0];
        const leftRef =
          leftArg && leftArg[0] === 'Variable'
            ? resolveVarRef(project, searchAncestors, leftArg[1])
            : null;
        if (leftRef?.varType === 'enum' && leftRef.enumId) {
          return baseSpec.params.map((p, idx) => {
            if (idx === 0) {
              return { ...p, allowedVarTypes: ['scalar', 'enum'] as const };
            }
            if (idx === 2) {
              return {
                ...p,
                allowedTypes: ['Variable'] as const,
                allowedVarTypes: ['enum'] as const,
                requiredEnumId: leftRef.enumId,
              };
            }
            return p;
          });
        }
        return baseSpec.params.map((p, idx) =>
          idx === 0 || (!leftRef && idx === 2)
            ? { ...p, allowedVarTypes: ['scalar', 'enum'] as const }
            : p,
        );
      }
    }

    if (node.commandId === 'array_sort') {
      const baseSpec = this.specMap.get('array_sort');
      const arrArg = node.arguments[1];
      const arrRef =
        arrArg && arrArg[0] === 'Variable'
          ? resolveVarRef(project, searchAncestors, arrArg[1])
          : null;
      if (baseSpec && arrRef?.varType === 'array1d' && arrRef.structId) {
        return [
          ...baseSpec.params,
          {
            name: '基準メンバ',
            allowedTypes: ['String'],
            sortKeyStructId: arrRef.structId,
          },
        ];
      }
      return baseSpec ? baseSpec.params : [];
    }

    if (
      node.commandId === 'array_push' ||
      node.commandId === 'array_unshift' ||
      node.commandId === 'array_insert_at' ||
      node.commandId === 'array_fill' ||
      node.commandId === 'array_set_1d' ||
      node.commandId === 'array_set_2d' ||
      node.commandId === 'array_get_1d' ||
      node.commandId === 'array_get_2d' ||
      node.commandId === 'array_pop' ||
      node.commandId === 'array_shift' ||
      node.commandId === 'array_find_1d' ||
      node.commandId === 'array_find_2d' ||
      node.commandId === 'array_includes'
    ) {
      const baseSpec = this.specMap.get(node.commandId);
      if (!baseSpec) return [];
      const arrArgIndexMap: Readonly<Record<string, number>> = {
        array_push: 0,
        array_unshift: 0,
        array_insert_at: 0,
        array_fill: 0,
        array_set_1d: 0,
        array_set_2d: 0,
        array_get_1d: 1,
        array_get_2d: 1,
        array_pop: 1,
        array_shift: 1,
        array_find_1d: 2,
        array_find_2d: 3,
        array_includes: 2,
      };
      const elemArgIndexMap: Readonly<Record<string, number>> = {
        array_push: 1,
        array_unshift: 1,
        array_insert_at: 2,
        array_fill: 1,
        array_set_1d: 2,
        array_set_2d: 3,
        array_get_1d: 0,
        array_get_2d: 0,
        array_pop: 0,
        array_shift: 0,
        array_find_1d: 1,
        array_find_2d: 2,
        array_includes: 1,
      };
      const arrIdx = arrArgIndexMap[node.commandId] ?? 0;
      const elemIdx = elemArgIndexMap[node.commandId] ?? 1;
      const arrArg = node.arguments[arrIdx];
      const arrRef =
        arrArg && arrArg[0] === 'Variable'
          ? resolveVarRef(project, searchAncestors, arrArg[1])
          : null;
      if (arrRef?.structId) {
        return baseSpec.params.map((p, idx) =>
          idx === elemIdx
            ? {
                ...p,
                allowedTypes: ['Variable'] as const,
                allowedVarTypes: ['struct'] as const,
                requiredStructId: arrRef.structId,
              }
            : p,
        );
      }
      if (arrRef?.enumId) {
        return baseSpec.params.map((p, idx) =>
          idx === elemIdx
            ? {
                ...p,
                allowedTypes: ['Variable'] as const,
                allowedVarTypes: ['enum'] as const,
                requiredEnumId: arrRef.enumId,
              }
            : p,
        );
      }
      if (!arrRef) {
        return baseSpec.params.map((p, idx) =>
          idx === elemIdx
            ? {
                ...p,
                allowedVarTypes: ['scalar', 'struct', 'enum'] as const,
              }
            : p,
        );
      }
      return baseSpec.params;
    }

    if (this.isOriginalCallId(node.commandId)) {
      const defId = this.extractDefineId(node.commandId);
      const defNode = project.commands.find(
        (c) => c.commandId === 'define' && c.id === defId,
      );
      if (!defNode) return [];
      return (defNode.params ?? []).map((p) => {
        const vt: VarType = p.varType ?? 'scalar';
        return {
          name: p.name || '引数',
          allowedTypes: vt === 'scalar' ? (['Number', 'Variable'] as const) : (['Variable'] as const),
          allowedVarTypes: [vt],
          ...(p.structId ? { requiredStructId: p.structId } : {}),
          ...(p.enumId ? { requiredEnumId: p.enumId } : {}),
        };
      });
    }

    const spec = this.specMap.get(node.commandId as BuiltinCommandId);
    return spec ? spec.params : [];
  }

  /**
   * プロジェクト内の全 `define` ノードから追加可能な自作コマンド呼び出し仕様一覧を生成する
   */
  getOriginalCallSpecs(project: Project): readonly OriginalCallSpec[] {
    const result: OriginalCallSpec[] = [];
    for (const cmd of project.commands) {
      if (cmd.commandId !== 'define') continue;
      const nameArg = cmd.arguments[0];
      const name =
        nameArg && nameArg[0] === 'String' && nameArg[1].trim().length > 0
          ? nameArg[1]
          : '(名称未設定)';

      result.push({
        commandId: `original:${cmd.id}`,
        defineNode: cmd,
        name,
        params: (cmd.params ?? []).map((p) => {
          const vt: VarType = p.varType ?? 'scalar';
          return {
            name: p.name || '引数',
            allowedTypes: vt === 'scalar' ? (['Number', 'Variable'] as const) : (['Variable'] as const),
            allowedVarTypes: [vt],
            ...(p.structId ? { requiredStructId: p.structId } : {}),
            ...(p.enumId ? { requiredEnumId: p.enumId } : {}),
          };
        }),
        returnCount: cmd.returns
          ? cmd.returns.length
          : Math.max(0, Math.floor(cmd.returnCount ?? 0)),
      });
    }
    return result;
  }
}

const ALL_BUILTIN_COMMANDS: readonly CommandSpec[] = [
  ...EVENT_COMMANDS,
  ...SPRITE_COMMANDS,
  ...CALC_AND_CONTROL_COMMANDS,
  ...ARRAY_COMMANDS,
];

/** アプリ全体で共有するコマンドレジストリのシングルトンインスタンス */
export const CommandRegistry = new CommandRegistryImpl(ALL_BUILTIN_COMMANDS);
