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

    if (node.commandId === 'assignment') {
      const targetArg = node.arguments[0];
      let targetVarType: VarType = 'scalar';
      if (targetArg && targetArg[0] === 'Variable') {
        const varId = targetArg[1];
        const searchAncestors = ancestors ?? (enclosingDefine ? [enclosingDefine] : []);
        let found = false;
        for (let i = searchAncestors.length - 1; i >= 0 && !found; i--) {
          const anc = searchAncestors[i];
          if (!anc) continue;
          for (const lv of anc.localVars ?? []) {
            if (lv.id === varId) {
              targetVarType = lv.varType ?? 'scalar';
              found = true;
              break;
            }
          }
          if (!found && anc.commandId === 'define') {
            for (const p of anc.params ?? []) {
              if (p.id === varId) {
                targetVarType = p.varType ?? 'scalar';
                found = true;
                break;
              }
            }
          }
        }
        if (!found) {
          const gv = project.variables.find((v) => v.id === varId);
          if (gv) targetVarType = gv.varType ?? 'scalar';
        }
      }
      return [
        {
          name: '代入先',
          allowedTypes: ['Variable'],
          allowedVarTypes: ['scalar', 'array1d', 'array2d'],
          rejectReadOnly: true,
        },
        targetVarType === 'scalar'
          ? {
              name: '代入元',
              allowedTypes: ['Number', 'Variable'],
              allowedVarTypes: ['scalar'],
            }
          : {
              name: '代入元',
              allowedTypes: ['Variable'],
              allowedVarTypes: [targetVarType],
            },
      ];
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
