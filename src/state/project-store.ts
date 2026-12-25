import {
  cloneCommandsForPaste,
  createCopiedVariable,
  collectAncestorIds,
  deleteCommand,
  deleteCustomSprite,
  deleteEnum,
  deleteStruct,
  deleteVariable,
  findNodeById,
  findNodeLocation,
  insertCommands,
  moveCommand,
  resolveNextSelectionAfterDelete,
  updateContainerLocalVars,
  updateDefineSignature,
} from '../domain/tree-ops.js';
import type {
  CommandNode,
  Diagnostic,
  ParamDef,
  Project,
  SlotKey,
} from '../domain/types.js';
import { hasBlockingErrors, validateProject } from '../domain/validator.js';
import {
  CopySelectModeState,
  NormalModeState,
  PasteModeState,
  VariableCopySelectModeState,
  type EditorModeState,
} from './editor-modes.js';
import { HistoryManager } from './history-manager.js';

/** 状態変化の種類（UI側が必要最小限の再描画判断を行うためのメタ情報） */
export type StoreChangeReason =
  | 'project'
  | 'selection'
  | 'expand'
  | 'mode'
  | 'reset';

/** ストアの状態スナップショット */
export interface StoreSnapshot {
  readonly project: Project;
  readonly selectedNodeId: string | null;
  readonly expandedIds: ReadonlySet<string>;
  readonly mode: EditorModeState;
  readonly diagnostics: readonly Diagnostic[];
  readonly canPlay: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export type StoreListener = (
  snapshot: StoreSnapshot,
  reason: StoreChangeReason,
) => void;

/** 空の新規プロジェクトを生成します */
export function createEmptyProject(): Project {
  return {
    version: 1,
    variables: [],
    enums: [],
    structs: [],
    sprites: [],
    commands: [],
  };
}

/**
 * プロジェクト全体の中央ストア（Observer / Pub-Sub パターン）
 *
 * 学習用解説（なぜ Observer パターンを使うのか）:
 * フレームワークなしの素のTypeScriptでは、データの変更に伴って「コマンドツリー」「問題タブ件数」
 * 「Undo/Redoボタン活性状態」「URL共有バイト数」「URLハッシュ自動同期」など複数箇所を
 * 同時に更新する必要があります。ストアが直接DOM関数を呼ぶのではなく、変更イベントを
 * 購読者（Observer）へ一斉通知する構成にすることで、状態層とUI層を疎結合に保てます。
 */
export class ProjectStore {
  private project: Project;
  private selectedNodeId: string | null = null;
  private expandedIds: Set<string> = new Set();
  private mode: EditorModeState = new NormalModeState();
  private diagnostics: readonly Diagnostic[];
  private readonly history = new HistoryManager(50);
  private readonly listeners = new Set<StoreListener>();

  constructor(initialProject: Project = createEmptyProject()) {
    this.project = initialProject;
    this.diagnostics = validateProject(initialProject);
  }

  /** 現在の状態スナップショットを取得します */
  getSnapshot(): StoreSnapshot {
    return {
      project: this.project,
      selectedNodeId: this.selectedNodeId,
      expandedIds: this.expandedIds,
      mode: this.mode,
      diagnostics: this.diagnostics,
      canPlay: !hasBlockingErrors(this.diagnostics),
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
    };
  }

  /** 状態変更を購読します。戻り値の関数を呼ぶと購読解除できます */
  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(reason: StoreChangeReason): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot, reason);
    }
  }

  /**
   * 不変データ更新を実行し、差分がある場合のみ履歴に記録して購読者へ通知します。
   */
  dispatch(updater: (prev: Project) => Project): boolean {
    const next = updater(this.project);
    const recorded = this.history.record(this.project, next);
    if (!recorded) return false;

    this.project = next;
    this.diagnostics = validateProject(next);

    if (this.selectedNodeId && !findNodeById(next.commands, this.selectedNodeId)) {
      this.selectedNodeId = null;
    }
    this.notify('project');
    return true;
  }

  /** 新規プロジェクトで初期化します */
  createNewProject(): void {
    this.loadProject(createEmptyProject());
  }

  /** インポートまたはURL復元したプロジェクトを読み込み、履歴とUI状態をリセットします */
  loadProject(nextProject: Project): void {
    this.history.clear();
    this.project = nextProject;
    this.selectedNodeId = null;
    this.expandedIds = new Set();
    this.mode = new NormalModeState();
    this.diagnostics = validateProject(nextProject);
    this.notify('reset');
  }

  /** 1つ前の状態へ戻します */
  undo(): boolean {
    const prev = this.history.undo(this.project);
    if (!prev) return false;
    this.project = prev;
    this.diagnostics = validateProject(prev);
    if (this.selectedNodeId && !findNodeById(prev.commands, this.selectedNodeId)) {
      this.selectedNodeId = null;
    }
    this.notify('project');
    return true;
  }

  /** やり直しを実行します */
  redo(): boolean {
    const next = this.history.redo(this.project);
    if (!next) return false;
    this.project = next;
    this.diagnostics = validateProject(next);
    if (this.selectedNodeId && !findNodeById(next.commands, this.selectedNodeId)) {
      this.selectedNodeId = null;
    }
    this.notify('project');
    return true;
  }

  // ==========================================================================
  // ドメイン操作のファサードメソッド
  // ==========================================================================

  /** 新規コマンドを挿入し、親および追加ノード自身（子コマンドを持てる場合）を自動展開した上で新規ノードを選択状態にします */
  insertNewCommand(
    node: CommandNode,
    parentId: string | null,
    slotKey: SlotKey | null,
    insertIndex?: number,
  ): void {
    const changed = this.dispatch((prev) =>
      insertCommands(prev, [node], parentId, slotKey, insertIndex),
    );
    if (changed) {
      if (parentId) this.expandedIds.add(parentId);
      if (node.slots.body !== undefined) {
        this.expandedIds.add(node.id);
      }
      this.selectedNodeId = node.id;
      this.notify('selection');
    }
  }

  /** コマンドを同じ親・スロット内で上下移動します */
  moveCommandBy(nodeId: string, direction: -1 | 1): void {
    this.dispatch((prev) => moveCommand(prev, nodeId, direction));
  }

  /** コマンドを削除し、仕様に従って次の選択先へ自動移動します */
  deleteCommandNode(nodeId: string): void {
    const nextSelected = resolveNextSelectionAfterDelete(this.project, nodeId);
    const changed = this.dispatch((prev) => deleteCommand(prev, nodeId));
    if (changed) {
      this.selectedNodeId =
        nextSelected && findNodeById(this.project.commands, nextSelected)
          ? nextSelected
          : null;
      this.notify('selection');
    }
  }

  /** 変数を削除し、全参照を自動リセットします */
  deleteVariableById(variableId: string): void {
    this.dispatch((prev) => deleteVariable(prev, variableId));
  }

  /** 構造体型を削除し、参照元の型を安全に解除します */
  deleteEnumById(enumId: string): void {
    this.dispatch((prev) => deleteEnum(prev, enumId));
  }

  deleteStructById(structId: string): void {
    this.dispatch((prev) => deleteStruct(prev, structId));
  }

  /** オリジナル画像を削除し、全参照を自動リセットします */
  deleteCustomSpriteById(spriteId: string): void {
    this.dispatch((prev) => deleteCustomSprite(prev, spriteId));
  }

  /** コンテナコマンドのローカル変数リストを更新します */
  updateContainerLocalVars(
    nodeId: string,
    nextLocalVars: readonly ParamDef[],
    nextBuiltinLocalNames?: Readonly<Record<string, string>>,
  ): void {
    this.dispatch((prev) =>
      updateContainerLocalVars(prev, nodeId, nextLocalVars, nextBuiltinLocalNames),
    );
  }

  /** オリジナル定義の仮引数・ローカル変数・戻り値個数を更新し、全呼び出し側を自動同期します */
  updateDefine(
    defineId: string,
    nextParams: readonly ParamDef[],
    nextLocalVars: readonly ParamDef[],
    nextReturns: readonly ParamDef[],
  ): void {
    this.dispatch((prev) =>
      updateDefineSignature(
        prev,
        defineId,
        nextParams,
        nextLocalVars,
        nextReturns,
      ),
    );
  }

  // ==========================================================================
  // 選択・折りたたみ・問題箇所ジャンプ（履歴には積まない独立状態）
  // ==========================================================================

  selectNode(nodeId: string | null): void {
    if (this.selectedNodeId === nodeId) return;
    this.selectedNodeId = nodeId;
    this.notify('selection');
  }

  toggleExpand(nodeId: string): void {
    if (this.expandedIds.has(nodeId)) {
      this.expandedIds.delete(nodeId);
    } else {
      this.expandedIds.add(nodeId);
    }
    this.notify('expand');
  }

  /**
   * 問題タブまたは実行時エラーから該当コマンド行へジャンプする際に呼び出します。
   * 該当ノードのすべての親を自動展開し、選択状態にします。
   */
  focusNodeWithAncestors(nodeId: string): void {
    const ancestors = collectAncestorIds(this.project.commands, nodeId);
    for (const ancId of ancestors) {
      this.expandedIds.add(ancId);
    }
    this.selectedNodeId = findNodeById(this.project.commands, nodeId)
      ? nodeId
      : null;
    this.notify('expand');
    this.notify('selection');
  }

  // ==========================================================================
  // モード遷移（State パターン連携）
  // ==========================================================================

  /** コピー選択モードへ移行します */
  enterCopyMode(): void {
    if (this.mode.kind === 'copy') return;
    this.selectedNodeId = null;
    this.mode = new CopySelectModeState();
    this.notify('mode');
  }

  /** 変数タブのコピー選択モードへ移行します */
  enterVariableCopyMode(): void {
    if (this.mode.kind === 'copy') return;
    this.selectedNodeId = null;
    this.mode = new VariableCopySelectModeState();
    this.notify('mode');
  }

  /** 変数コピー選択モード中に変数行のチェック状態をトグルします */
  toggleVariableCopySelection(varId: string): void {
    if (!(this.mode instanceof VariableCopySelectModeState)) return;
    this.mode = this.mode.toggleSelection(varId);
    this.notify('mode');
  }

  /** コマンド行タップ時の振る舞いを現在のモードに応じて処理します */
  tapCommandRow(nodeId: string): void {
    if (this.mode instanceof CopySelectModeState) {
      const nextMode = this.mode.toggleSelection(nodeId, this.project);
      if (nextMode !== this.mode) {
        // 仕様: 選択されたノードの子孫を自動展開する
        const descendants = nextMode.getAutoSelectedDescendantIds(this.project);
        if (nextMode.selectedIds.has(nodeId)) {
          this.expandedIds.add(nodeId);
          for (const dId of descendants) {
            this.expandedIds.add(dId);
          }
        }
        this.mode = nextMode;
        this.notify('mode');
      }
      return;
    }

    if (this.mode instanceof NormalModeState) {
      this.selectNode(this.selectedNodeId === nodeId ? null : nodeId);
    }
  }

  /** コピー選択を確定し、最上位なら即時複製・階層内ならペーストモードへ移行します */
  confirmCopyMode(): void {
    if (this.mode instanceof VariableCopySelectModeState) {
      const selectedIds = this.mode.selectedIds;
      const selectedVars = this.project.variables.filter((v) =>
        selectedIds.has(v.id),
      );
      if (selectedVars.length === 0) return;

      const usedNames = new Set(this.project.variables.map((v) => v.name));
      const clonedVars = selectedVars.map((v) => {
        const copied = createCopiedVariable(v, usedNames);
        usedNames.add(copied.name);
        return copied;
      });
      this.mode = new NormalModeState();
      this.dispatch((prev) => ({
        ...prev,
        variables: [...prev.variables, ...clonedVars],
      }));
      this.notify('mode');
      return;
    }

    if (!(this.mode instanceof CopySelectModeState)) return;
    const outcome = this.mode.confirm(this.project);

    if (outcome.action === 'none') return;

    if (outcome.action === 'duplicate-top-level') {
      const cloned = cloneCommandsForPaste(outcome.nodes, [], this.project);
      this.mode = new NormalModeState();
      this.dispatch((prev) => insertCommands(prev, cloned, null, null));
      this.notify('mode');
      return;
    }

    this.mode = new PasteModeState(outcome.nodes);
    this.notify('mode');
  }

  /** ペーストモード中に指定位置へ繰り返し貼り付けます */
  pasteAt(
    parentId: string | null,
    slotKey: SlotKey | null,
    insertIndex?: number,
  ): void {
    if (!(this.mode instanceof PasteModeState)) return;
    let targetAncestors: readonly CommandNode[] = [];
    if (parentId !== null) {
      const loc = findNodeLocation(this.project.commands, parentId);
      const parentNode = findNodeById(this.project.commands, parentId);
      if (loc && parentNode) {
        targetAncestors = [...loc.ancestors, parentNode];
      } else if (parentNode) {
        targetAncestors = [parentNode];
      }
    }

    const cloned = cloneCommandsForPaste(
      this.mode.clipboardNodes,
      targetAncestors,
      this.project,
    );
    const changed = this.dispatch((prev) =>
      insertCommands(prev, cloned, parentId, slotKey, insertIndex),
    );
    if (changed && parentId) {
      this.expandedIds.add(parentId);
      this.notify('expand');
    }
  }

  /** コピーモードまたはペーストモードをキャンセルして通常モードへ戻ります */
  cancelMode(): void {
    if (this.mode.kind === 'normal') return;
    this.mode = new NormalModeState();
    this.notify('mode');
  }
}