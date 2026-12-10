import type { Project } from '../domain/types.js';

/**
 * Undo / Redo 履歴管理クラス（Memento パターン）
 *
 * 学習用解説（なぜ Memento パターンを使うのか）:
 * 本アプリでは「変数を1つ削除するとツリー全体の参照が未設定に戻る」「定義を削除すると
 * 呼び出しコマンドが連鎖削除される」など、1回の操作でツリー全体が広範囲に変化します。
 * 逆操作を記録する方式では元に戻すロジックが破綻しやすいため、不変（イミュータブル）な
 * Project オブジェクトそのものをスナップショット（Memento）として最大50世代保存します。
 */
export class HistoryManager {
  private readonly maxDepth: number;
  private undoStack: Project[] = [];
  private redoStack: Project[] = [];

  constructor(maxDepth = 50) {
    this.maxDepth = maxDepth;
  }

  /** Undo が実行可能かどうか */
  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** Redo が実行可能かどうか */
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** 現在の Undo 履歴件数 */
  get undoCount(): number {
    return this.undoStack.length;
  }

  /** 現在の Redo 履歴件数 */
  get redoCount(): number {
    return this.redoStack.length;
  }

  /**
   * 編集前の状態を履歴に記録します。
   * - 参照が同一、または構造的に変化がない場合は履歴に積みません（仕様準拠）。
   * - 新規編集が記録された時点で Redo 履歴は破棄されます。
   * - 上限（50世代）を超えた場合は最も古い履歴を削除します。
   */
  record(prev: Project, next: Project): boolean {
    if (prev === next) return false;
    if (JSON.stringify(prev) === JSON.stringify(next)) return false;

    this.undoStack.push(prev);
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    return true;
  }

  /**
   * 1つ前の状態を取り出し、現在の状態を Redo スタックへ退避します。
   */
  undo(current: Project): Project | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(current);
    return prev;
  }

  /**
   * やり直し用の状態を取り出し、現在の状態を Undo スタックへ戻します。
   */
  redo(current: Project): Project | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(current);
    return next;
  }

  /**
   * プロジェクト新規作成・読込時に履歴を完全にリセットします。
   */
  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
