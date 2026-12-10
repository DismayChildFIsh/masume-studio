/** 1回のイベント実行あたりの最大ステップ数（無限ループ防止） */
export const MAX_EXECUTION_STEPS = 20000;

/** オリジナルコマンド等の最大呼び出しネスト深さ */
export const MAX_CALL_STACK_DEPTH = 64;

/**
 * 実行時エラー（ステップ上限超過・ネスト上限超過・不正状態）
 * UI側で「該当コマンドを編集」ボタンから原因行へ直接ジャンプできるよう nodeId を保持します。
 */
export class ExecutionRuntimeError extends Error {
  readonly nodeId: string;

  constructor(message: string, nodeId: string) {
    super(message);
    this.name = 'ExecutionRuntimeError';
    this.nodeId = nodeId;
  }
}

/** 停止ボタン（AbortSignal）による安全な強制中断を表す内部エラー */
export class ExecutionAbortedError extends Error {
  constructor() {
    super('実行が停止されました。');
    this.name = 'ExecutionAbortedError';
  }
}

/** 1つのサブルーチン／イベントスコープを表すフレーム */
interface ScopeFrame {
  readonly locals: Map<string, number>;
}

/**
 * 1回のイベント実行における変数スコープ・コールスタック・ステップ数を管理するクラス
 *
 * 設計意図:
 * - グローバル変数（globals）は GameRunner が所有し、全イベントで共有します。
 * - コールスタックとステップ数はイベント実行単位（RuntimeContext）で分離することで、
 *   「開始」と「タップ」など複数イベントが並行して `wait` しても互いのローカル変数が混ざりません。
 */
export class RuntimeContext {
  private readonly globals: Map<string, number>;
  private readonly callStack: ScopeFrame[] = [];
  private stepCount = 0;

  constructor(
    globals: Map<string, number>,
    initialLocals?: ReadonlyMap<string, number>,
  ) {
    this.globals = globals;
    if (initialLocals && initialLocals.size > 0) {
      this.callStack.push({ locals: new Map(initialLocals) });
    }
  }

  /**
   * 実行ステップ数を1加算し、上限（20,000ステップ）を超えた場合は即座に停止エラーを投げます。
   */
  incrementStep(nodeId: string): void {
    this.stepCount += 1;
    if (this.stepCount > MAX_EXECUTION_STEPS) {
      throw new ExecutionRuntimeError(
        `無限ループの可能性があります（実行ステップ上限 ${MAX_EXECUTION_STEPS} を超えました）。`,
        nodeId,
      );
    }
  }

  /**
   * サブルーチン呼び出し時にローカルスコープを積みます。
   * ネスト深さが上限（64段階）を超えた場合は即座に停止エラーを投げます。
   */
  pushScope(locals: ReadonlyMap<string, number>, callerNodeId: string): void {
    if (this.callStack.length >= MAX_CALL_STACK_DEPTH) {
      throw new ExecutionRuntimeError(
        `オリジナルコマンドの呼び出しネスト上限（${MAX_CALL_STACK_DEPTH}段階）を超えました。`,
        callerNodeId,
      );
    }
    this.callStack.push({ locals: new Map(locals) });
  }

  /** サブルーチン終了時に現在のローカルスコープを破棄します */
  popScope(): void {
    this.callStack.pop();
  }

  /**
   * 変数の値を解決します。
   * 仕様: 「現在のローカル変数 → 下位スコープ → グローバル変数」の順で探索し、未定義は 0 を返します。
   */
  resolveVar(varId: string): number {
    for (let i = this.callStack.length - 1; i >= 0; i--) {
      const frame = this.callStack[i];
      if (frame && frame.locals.has(varId)) {
        return frame.locals.get(varId) ?? 0;
      }
    }
    return this.globals.get(varId) ?? 0;
  }

  /**
   * 変数へ値を代入します。
   * ローカルスコープに存在する変数であればそのローカル変数を更新し、それ以外はグローバル変数を更新します。
   */
  assignVar(varId: string, value: number): void {
    const safeValue = Number.isFinite(value) ? value : 0;
    for (let i = this.callStack.length - 1; i >= 0; i--) {
      const frame = this.callStack[i];
      if (frame && frame.locals.has(varId)) {
        frame.locals.set(varId, safeValue);
        return;
      }
    }
    this.globals.set(varId, safeValue);
  }
}
