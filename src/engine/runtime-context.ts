/** 1回のイベント実行あたりの最大ステップ数（無限ループ防止） */
export const MAX_EXECUTION_STEPS = 20000;

/** オリジナルコマンド等の最大呼び出しネスト深さ */
export const MAX_CALL_STACK_DEPTH = 64;

/** 実行時の変数値（数値 / 1次元配列 / 2次元配列） */
export type RuntimeValue = number | number[] | number[][];

export function cloneRuntimeValue(val: RuntimeValue): RuntimeValue {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : 0;
  }
  if (val.length === 0) return [];
  if (Array.isArray(val[0])) {
    return (val as number[][]).map((row) =>
      row.map((n) => (Number.isFinite(n) ? n : 0)),
    );
  }
  return (val as number[]).map((n) => (Number.isFinite(n) ? n : 0));
}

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
  readonly locals: Map<string, RuntimeValue>;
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
  private readonly globals: Map<string, RuntimeValue>;
  private readonly callStack: ScopeFrame[] = [];
  private stepCount = 0;

  constructor(
    globals: Map<string, RuntimeValue>,
    initialLocals?: ReadonlyMap<string, RuntimeValue>,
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
   * サブルーチン／コンテナ呼び出し時にローカルスコープを積みます。
   * ネスト深さが上限（64段階）を超えた場合は即座に停止エラーを投げます。
   */
  pushScope(locals: ReadonlyMap<string, RuntimeValue>, callerNodeId: string): void {
    if (this.callStack.length >= MAX_CALL_STACK_DEPTH) {
      throw new ExecutionRuntimeError(
        `呼び出しネスト上限（${MAX_CALL_STACK_DEPTH}段階）を超えました。`,
        callerNodeId,
      );
    }
    this.callStack.push({ locals: new Map(locals) });
  }

  /** スコープ終了時に現在のローカルスコープを破棄します */
  popScope(): void {
    this.callStack.pop();
  }

  /**
   * 現在の最上位スコープのローカル変数（ループの添字・要素など）を更新します。
   */
  setTopScopeLocal(varId: string, val: RuntimeValue): void {
    const top = this.callStack[this.callStack.length - 1];
    if (top) {
      top.locals.set(varId, val);
    }
  }

  /**
   * 変数の値（数値または配列）をそのまま解決します。
   */
  resolveValue(varId: string): RuntimeValue {
    for (let i = this.callStack.length - 1; i >= 0; i--) {
      const frame = this.callStack[i];
      if (frame && frame.locals.has(varId)) {
        return frame.locals.get(varId) ?? 0;
      }
    }
    return this.globals.get(varId) ?? 0;
  }

  /**
   * 数値変数の値を解決します。未定義や非数値は 0 を返します。
   */
  resolveVar(varId: string): number {
    const val = this.resolveValue(varId);
    return typeof val === 'number' && Number.isFinite(val) ? val : 0;
  }

  /**
   * 1次元配列変数の実体参照を取得します。
   */
  resolveArray1D(varId: string, nodeId: string): number[] {
    const val = this.resolveValue(varId);
    if (!Array.isArray(val) || (val.length > 0 && Array.isArray(val[0]))) {
      throw new ExecutionRuntimeError('1次元配列ではない変数が指定されました。', nodeId);
    }
    return val as number[];
  }

  /**
   * 2次元配列変数の実体参照を取得します。
   */
  resolveArray2D(varId: string, nodeId: string): number[][] {
    const val = this.resolveValue(varId);
    if (!Array.isArray(val) || (val.length > 0 && !Array.isArray(val[0]))) {
      throw new ExecutionRuntimeError('2次元配列ではない変数が指定されました。', nodeId);
    }
    return val as number[][];
  }

  /**
   * 変数へ値を代入します（配列の場合は値コピーを行います）。
   */
  assignVar(varId: string, value: RuntimeValue): void {
    const safeValue = cloneRuntimeValue(value);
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
