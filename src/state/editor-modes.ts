import { findNodeById, findNodeLocation } from '../domain/tree-ops.js';
import type { CommandNode, Project, SlotKey } from '../domain/types.js';

/** モードに応じたフッターボタン構成 */
export type FooterConfig =
  | { readonly kind: 'normal' }
  | { readonly kind: 'copy'; readonly selectedCount: number; readonly canConfirm: boolean }
  | { readonly kind: 'paste'; readonly clipboardCount: number };

/** コピー確定時の遷移結果 */
export type CopyConfirmOutcome =
  | { readonly action: 'none' }
  | { readonly action: 'duplicate-top-level'; readonly nodes: readonly CommandNode[] }
  | { readonly action: 'enter-paste'; readonly nodes: readonly CommandNode[] };

/**
 * エディタ編集モードの共通インターフェース（State パターン）
 *
 * 学習用解説（なぜ State パターンを使うのか）:
 * 「コマンド行をタップする」という同じ操作でも、通常モードでは行の選択、
 * コピー選択モードでは同一親・同スロットのチェック切替（引数編集ロック）、
 * ペーストモードでは貼付先選択と、モードごとに振る舞いが大きく変わります。
 * UI側に `if (mode === 'copy') ...` を散在させると誤操作ロック漏れが起きやすいため、
 * 許可操作・フッター構成・状態遷移ルールをモードオブジェクトに閉じ込めます。
 */
export interface EditorModeState {
  readonly kind: 'normal' | 'copy' | 'paste';
  readonly canEditArguments: boolean;
  readonly canSwitchTabs: boolean;
  readonly showFab: boolean;
  getFooterConfig(): FooterConfig;
}

/**
 * 1. 通常モード: 追加・編集・並替・削除・Undo/Redo・再生が可能
 */
export class NormalModeState implements EditorModeState {
  readonly kind = 'normal' as const;
  readonly canEditArguments = true;
  readonly canSwitchTabs = true;
  readonly showFab = true;

  getFooterConfig(): FooterConfig {
    return { kind: 'normal' };
  }
}

/**
 * 2. コピー選択モード: 最初に選んだコマンドと「同じ親・同じスロット」の行のみ複数選択可能
 */
export class CopySelectModeState implements EditorModeState {
  readonly kind = 'copy' as const;
  readonly canEditArguments = false;
  readonly canSwitchTabs = false;
  readonly showFab = false;

  readonly selectedIds: ReadonlySet<string>;
  readonly scopeParentId: string | null | undefined;
  readonly scopeSlotKey: SlotKey | null | undefined;

  constructor(
    selectedIds: ReadonlySet<string> = new Set(),
    scopeParentId: string | null | undefined = undefined,
    scopeSlotKey: SlotKey | null | undefined = undefined,
  ) {
    this.selectedIds = selectedIds;
    this.scopeParentId = scopeParentId;
    this.scopeSlotKey = scopeSlotKey;
  }

  getFooterConfig(): FooterConfig {
    return {
      kind: 'copy',
      selectedCount: this.selectedIds.size,
      canConfirm: this.selectedIds.size > 0,
    };
  }

  /**
   * 指定された行が現在のコピー選択スコープで選択可能かどうかを判定します。
   * 未選択状態（scopeParentId === undefined）ならどの行も選択可能です。
   */
  isSelectable(nodeId: string, project: Project): boolean {
    const loc = findNodeLocation(project.commands, nodeId);
    if (!loc) return false;
    if (this.scopeParentId === undefined) return true;
    return (
      loc.parentId === this.scopeParentId &&
      loc.slotKey === this.scopeSlotKey
    );
  }

  /**
   * 行のチェック状態をトグルした新しい CopySelectModeState を返します（不変更新）。
   * 最後の1件を解除した場合はスコープ制限もリセットされ、別階層から選び直せます。
   */
  toggleSelection(nodeId: string, project: Project): CopySelectModeState {
    if (!this.isSelectable(nodeId, project)) {
      return this;
    }

    const nextIds = new Set(this.selectedIds);
    if (nextIds.has(nodeId)) {
      nextIds.delete(nodeId);
      if (nextIds.size === 0) {
        return new CopySelectModeState(new Set(), undefined, undefined);
      }
      return new CopySelectModeState(
        nextIds,
        this.scopeParentId,
        this.scopeSlotKey,
      );
    }

    const loc = findNodeLocation(project.commands, nodeId);
    if (!loc) return this;

    nextIds.add(nodeId);
    return new CopySelectModeState(nextIds, loc.parentId, loc.slotKey);
  }

  /**
   * UI表示用: 選択されたノードの子孫ノードIDをすべて収集して返します。
   * 仕様「子孫は自動選択・展開されます」の描画に使用します。
   */
  getAutoSelectedDescendantIds(project: Project): ReadonlySet<string> {
    const descendants = new Set<string>();
    const collect = (node: CommandNode): void => {
      if (node.slots.body) {
        for (const child of node.slots.body) {
          descendants.add(child.id);
          collect(child);
        }
      }
      if (node.slots.elseBody) {
        for (const child of node.slots.elseBody) {
          descendants.add(child.id);
          collect(child);
        }
      }
    };

    for (const id of this.selectedIds) {
      const node = findNodeById(project.commands, id);
      if (node) collect(node);
    }
    return descendants;
  }

  /**
   * コピー確定時の動作を決定します。
   * - 最上位コマンド（scopeParentId === null）なら即座に末尾へ複製
   * - 階層内コマンドならペーストモードへ移行
   */
  confirm(project: Project): CopyConfirmOutcome {
    if (this.selectedIds.size === 0 || this.scopeParentId === undefined) {
      return { action: 'none' };
    }

    let siblings: readonly CommandNode[] = project.commands;
    if (this.scopeParentId !== null) {
      const parent = findNodeById(project.commands, this.scopeParentId);
      if (!parent || !this.scopeSlotKey) return { action: 'none' };
      siblings = parent.slots[this.scopeSlotKey] ?? [];
    }

    // ツリー上の並び順を保持したまま選択ノードを抽出
    const orderedNodes = siblings.filter((node) => this.selectedIds.has(node.id));
    if (orderedNodes.length === 0) return { action: 'none' };

    if (this.scopeParentId === null) {
      return { action: 'duplicate-top-level', nodes: orderedNodes };
    }
    return { action: 'enter-paste', nodes: orderedNodes };
  }
}

/**
 * 2b. 変数コピー選択モード: 変数タブで複数のプロジェクト変数を選択して末尾へ一括複製
 */
export class VariableCopySelectModeState implements EditorModeState {
  readonly kind = 'copy' as const;
  readonly canEditArguments = false;
  readonly canSwitchTabs = false;
  readonly showFab = false;

  readonly selectedIds: ReadonlySet<string>;

  constructor(selectedIds: ReadonlySet<string> = new Set()) {
    this.selectedIds = selectedIds;
  }

  getFooterConfig(): FooterConfig {
    return {
      kind: 'copy',
      selectedCount: this.selectedIds.size,
      canConfirm: this.selectedIds.size > 0,
    };
  }

  toggleSelection(varId: string): VariableCopySelectModeState {
    const nextIds = new Set(this.selectedIds);
    if (nextIds.has(varId)) {
      nextIds.delete(varId);
    } else {
      nextIds.add(varId);
    }
    return new VariableCopySelectModeState(nextIds);
  }
}

/**
 * 3. ペーストモード: コピーした階層内コマンド群を任意の場所へ繰り返し貼付可能
 */
export class PasteModeState implements EditorModeState {
  readonly kind = 'paste' as const;
  readonly canEditArguments = false;
  readonly canSwitchTabs = false;
  readonly showFab = true;

  readonly clipboardNodes: readonly CommandNode[];

  constructor(clipboardNodes: readonly CommandNode[]) {
    this.clipboardNodes = clipboardNodes;
  }

  getFooterConfig(): FooterConfig {
    return {
      kind: 'paste',
      clipboardCount: this.clipboardNodes.length,
    };
  }
}
