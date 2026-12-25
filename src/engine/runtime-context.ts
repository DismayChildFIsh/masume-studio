/** 1回のイベント実行あたりの最大ステップ数（無限ループ防止） */
export const MAX_EXECUTION_STEPS = 20000;

/** オリジナルコマンド等の最大呼び出しネスト深さ */
export const MAX_CALL_STACK_DEPTH = 64;

/** 実行時の構造体インスタンス */
export interface RuntimeStruct {
  [fieldId: string]: RuntimeValue;
}

/** 実行時の変数値（数値 / 1次元・2次元配列 / 構造体） */
export type RuntimeValue = number | RuntimeValue[] | RuntimeStruct;

export function isRuntimeStruct(val: unknown): val is RuntimeStruct {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function cloneRuntimeValue(val: RuntimeValue): RuntimeValue {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : 0;
  }
  if (Array.isArray(val)) {
    return val.map((item) => cloneRuntimeValue(item));
  }
  if (isRuntimeStruct(val)) {
    const out: RuntimeStruct = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = cloneRuntimeValue(v);
    }
    return out;
  }
  return 0;
}

/**
 * 数値・構造体・配列の深い同値比較を行います。
 */
export function deepEqualRuntimeValue(a: RuntimeValue, b: RuntimeValue): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return a === b;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const ai = a[i];
      const bi = b[i];
      if (ai === undefined || bi === undefined) return false;
      if (!deepEqualRuntimeValue(ai, bi)) return false;
    }
    return true;
  }
  if (isRuntimeStruct(a) && isRuntimeStruct(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!(k in b)) return false;
      const va = a[k];
      const vb = b[k];
      if (va === undefined || vb === undefined) return false;
      if (!deepEqualRuntimeValue(va, vb)) return false;
    }
    return true;
  }
  return false;
}

/**
 * 実行時エラー（ステップ上限超過・ネスト上限超過・不正状態）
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

interface ScopeFrame {
  readonly locals: Map<string, RuntimeValue>;
}

/**
 * 1回のイベント実行における変数スコープ・コールスタック・ステップ数を管理するクラス
 * 構造体メンバは `rootId.fieldId1.fieldId2` 形式のドット区切りパスで解決・更新します。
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

  incrementStep(nodeId: string): void {
    this.stepCount += 1;
    if (this.stepCount > MAX_EXECUTION_STEPS) {
      throw new ExecutionRuntimeError(
        `無限ループの可能性があります（実行ステップ上限 ${MAX_EXECUTION_STEPS} を超えました）。`,
        nodeId,
      );
    }
  }

  pushScope(locals: ReadonlyMap<string, RuntimeValue>, callerNodeId: string): void {
    if (this.callStack.length >= MAX_CALL_STACK_DEPTH) {
      throw new ExecutionRuntimeError(
        `呼び出しネスト上限（${MAX_CALL_STACK_DEPTH}段階）を超えました。`,
        callerNodeId,
      );
    }
    this.callStack.push({ locals: new Map(locals) });
  }

  popScope(): void {
    this.callStack.pop();
  }

  setTopScopeLocal(varId: string, val: RuntimeValue): void {
    const top = this.callStack[this.callStack.length - 1];
    if (top) {
      top.locals.set(varId, val);
    }
  }

  private getRootValue(rootId: string): RuntimeValue {
    for (let i = this.callStack.length - 1; i >= 0; i--) {
      const frame = this.callStack[i];
      if (frame && frame.locals.has(rootId)) {
        return frame.locals.get(rootId) ?? 0;
      }
    }
    return this.globals.get(rootId) ?? 0;
  }

  resolveValue(varId: string): RuntimeValue {
    const dotIdx = varId.indexOf('.');
    if (dotIdx === -1) {
      return this.getRootValue(varId);
    }
    const parts = varId.split('.');
    const rootId = parts[0];
    if (!rootId) return 0;
    let cur: RuntimeValue = this.getRootValue(rootId);
    for (let i = 1; i < parts.length; i++) {
      const key = parts[i];
      if (!key || !isRuntimeStruct(cur) || !(key in cur)) return 0;
      cur = cur[key] ?? 0;
    }
    return cur;
  }

  resolveVar(varId: string): number {
    const val = this.resolveValue(varId);
    return typeof val === 'number' && Number.isFinite(val) ? val : 0;
  }

  resolveArray1D(varId: string, nodeId: string): RuntimeValue[] {
    const val = this.resolveValue(varId);
    if (!Array.isArray(val) || (val.length > 0 && Array.isArray(val[0]))) {
      throw new ExecutionRuntimeError('1次元配列ではない変数が指定されました。', nodeId);
    }
    return val as RuntimeValue[];
  }

  resolveArray2D(varId: string, nodeId: string): RuntimeValue[][] {
    const val = this.resolveValue(varId);
    if (!Array.isArray(val) || (val.length > 0 && !Array.isArray(val[0]))) {
      throw new ExecutionRuntimeError('2次元配列ではない変数が指定されました。', nodeId);
    }
    return val as RuntimeValue[][];
  }

  assignVar(varId: string, value: RuntimeValue): void {
    const safeValue = cloneRuntimeValue(value);
    const dotIdx = varId.indexOf('.');
    if (dotIdx === -1) {
      for (let i = this.callStack.length - 1; i >= 0; i--) {
        const frame = this.callStack[i];
        if (frame && frame.locals.has(varId)) {
          frame.locals.set(varId, safeValue);
          return;
        }
      }
      this.globals.set(varId, safeValue);
      return;
    }

    const parts = varId.split('.');
    const rootId = parts[0];
    if (!rootId) return;
    let cur: RuntimeValue = this.getRootValue(rootId);
    for (let i = 1; i < parts.length - 1; i++) {
      const key = parts[i];
      if (!key || !isRuntimeStruct(cur)) return;
      if (!(key in cur) || !isRuntimeStruct(cur[key])) {
        cur[key] = {};
      }
      cur = cur[key] as RuntimeStruct;
    }
    const lastKey = parts[parts.length - 1];
    if (lastKey && isRuntimeStruct(cur)) {
      cur[lastKey] = safeValue;
    }
  }
}
