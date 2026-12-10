import type {
  ArgValue,
  CommandNode,
  ComparisonSymbol,
  OperatorSymbol,
  Project,
} from "../domain/types.js";
import { CommandRegistry } from "../master/commands/index.js";
import type { BoardState } from "./board-state.js";
import {
  ExecutionAbortedError,
  ExecutionRuntimeError,
  type RuntimeContext,
} from "./runtime-context.js";

class ContinueSignal {
  readonly kind = "continue" as const;
}

class BreakSignal {
  readonly kind = "break" as const;
}

class EndEventSignal {
  readonly kind = "end" as const;
}

class ReturnSignal {
  readonly kind = "return" as const;
  readonly values: readonly number[];

  constructor(values: readonly number[]) {
    this.values = values;
  }
}

/** 待機コマンドの最小分割間隔（一時停止・中断への応答性確保用） */
const WAIT_TICK_MS = 16;

export interface InterpreterCallbacks {
  readonly project: Project;
  readonly board: BoardState;
  readonly isPaused: () => boolean;
  readonly onBoardUpdated: () => void;
}

/**
 * ブロックコマンドのAST（抽象構文木）を再帰実行するインタプリタ
 *
 * 設計意図:
 * - 描画反映（onBoardUpdated）は各コマンドごとではなく、`wait` の直前およびイベント終了時に
 *   まとめて1回だけ実行することで、1フレーム内の過剰な再描画を防ぎます。
 * - 「待つ（wait）」や一時停止が発生しない通常のコマンド列は同期パスで実行し、
 *   コマンドごとの Promise 生成・マイクロタスク待機のオーバーヘッドを排除しています。
 */
export class CommandInterpreter {
  private readonly board: BoardState;
  private readonly isPaused: () => boolean;
  private readonly onBoardUpdated: () => void;
  private readonly defineMap: ReadonlyMap<string, CommandNode>;
  private boardDirty = false;

  constructor(callbacks: InterpreterCallbacks) {
    this.board = callbacks.board;
    this.isPaused = callbacks.isPaused;
    this.onBoardUpdated = callbacks.onBoardUpdated;

    const map = new Map<string, CommandNode>();
    for (const cmd of callbacks.project.commands) {
      if (cmd.commandId === "define") {
        map.set(cmd.id, cmd);
      }
    }
    this.defineMap = map;
  }

  /**
   * 盤面に未描画の変更があれば `onBoardUpdated()` を1回だけ通知します。
   */
  private flushBoard(): void {
    if (!this.boardDirty) return;
    this.boardDirty = false;
    this.onBoardUpdated();
  }

  /**
   * イベント（開始／タップ／ゲームパッド／画面更新）を1回実行します。
   * `end` コマンド（EndEventSignal）を受信した場合はそのイベント全体を正常終了します。
   */
  async executeEvent(
    eventNode: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const body = eventNode.slots.body ?? [];
      await this.executeBlock(body, ctx, signal);
    } catch (err) {
      if (err instanceof EndEventSignal) {
        return;
      }
      throw err;
    } finally {
      this.flushBoard();
    }
  }

  /**
   * コマンド列（スロット内の配列）を上から順に実行します。
   * 非同期待機（wait / pause）が発生しない限り同期的に完走します。
   */
  private executeBlock(
    nodes: readonly CommandNode[],
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): void | Promise<void> {
    for (let i = 0; i < nodes.length; i++) {
      if (signal.aborted) {
        throw new ExecutionAbortedError();
      }
      const node = nodes[i];
      if (!node) continue;
      const res = this.executeNode(node, ctx, signal);
      if (res) {
        return this.continueBlockAsync(res, nodes, i + 1, ctx, signal);
      }
    }
  }

  private async continueBlockAsync(
    firstPromise: Promise<void>,
    nodes: readonly CommandNode[],
    startIndex: number,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): Promise<void> {
    await firstPromise;
    for (let i = startIndex; i < nodes.length; i++) {
      if (signal.aborted) {
        throw new ExecutionAbortedError();
      }
      const node = nodes[i];
      if (!node) continue;
      await this.executeNode(node, ctx, signal);
    }
  }

  /**
   * 単一のコマンドノードを実行します。
   */
  private executeNode(
    node: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): void | Promise<void> {
    if (signal.aborted) {
      throw new ExecutionAbortedError();
    }

    if (this.isPaused()) {
      return (async () => {
        await this.waitWhilePaused(signal);
        await this.executeNodeBody(node, ctx, signal);
      })();
    }

    return this.executeNodeBody(node, ctx, signal);
  }

  private executeNodeBody(
    node: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): void | Promise<void> {
    ctx.incrementStep(node.id);

    // 1. 自作コマンド呼び出し（original:<defineId>）
    if (CommandRegistry.isOriginalCallId(node.commandId)) {
      const defId = CommandRegistry.extractDefineId(node.commandId);
      const defNode = defId ? this.defineMap.get(defId) : undefined;
      if (!defNode) {
        throw new ExecutionRuntimeError(
          "呼び出し先のオリジナル定義が見つかりません。",
          node.id,
        );
      }

      // 実引数を呼び出し元スコープで数値評価して値渡し＋ローカル変数を0で初期化
      const locals = new Map<string, number>();
      const paramDefs = defNode.params ?? [];
      for (let i = 0; i < paramDefs.length; i++) {
        const pDef = paramDefs[i];
        if (!pDef) continue;
        const val = this.evaluateNumberArg(
          node.arguments[i] ?? null,
          ctx,
          node.id,
        );
        locals.set(pDef.id, val);
      }
      for (const lv of defNode.localVars ?? []) {
        locals.set(lv.id, 0);
      }

      ctx.pushScope(locals, node.id);
      let returnVals: readonly number[] = [];
      let syncCompleted = false;
      try {
        const res = this.executeBlock(defNode.slots.body ?? [], ctx, signal);
        if (res) {
          return this.finishOriginalCallAsync(res, node, defNode, ctx);
        }
        syncCompleted = true;
      } catch (err) {
        if (err instanceof ReturnSignal) {
          returnVals = err.values;
          syncCompleted = true;
        } else {
          ctx.popScope();
          throw err;
        }
      }
      if (syncCompleted) {
        ctx.popScope();
        this.assignReturnTargets(node, defNode, returnVals, ctx);
      }
      return;
    }

    // 2. 組み込みコマンドのディスパッチ
    switch (node.commandId) {
      // --- スプライト操作 ---
      case "show": {
        const spriteId = this.requireSpriteArg(
          node.arguments[0] ?? null,
          node.id,
        );
        const x = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        const y = this.evaluateNumberArg(
          node.arguments[2] ?? null,
          ctx,
          node.id,
        );
        this.board.show(x, y, spriteId);
        this.boardDirty = true;
        return;
      }
      case "delete": {
        const x = this.evaluateNumberArg(
          node.arguments[0] ?? null,
          ctx,
          node.id,
        );
        const y = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        this.board.deleteAt(x, y);
        this.boardDirty = true;
        return;
      }
      case "clear": {
        this.board.clear();
        this.boardDirty = true;
        return;
      }
      case "rotate": {
        const x = this.evaluateNumberArg(
          node.arguments[0] ?? null,
          ctx,
          node.id,
        );
        const y = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        const angle = this.evaluateNumberArg(
          node.arguments[2] ?? null,
          ctx,
          node.id,
        );
        this.board.rotateAt(x, y, angle);
        this.boardDirty = true;
        return;
      }
      case "flip_x": {
        const x = this.evaluateNumberArg(
          node.arguments[0] ?? null,
          ctx,
          node.id,
        );
        const y = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        this.board.flipXAt(x, y);
        this.boardDirty = true;
        return;
      }
      case "flip_y": {
        const x = this.evaluateNumberArg(
          node.arguments[0] ?? null,
          ctx,
          node.id,
        );
        const y = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        this.board.flipYAt(x, y);
        this.boardDirty = true;
        return;
      }
      case "scale": {
        const x = this.evaluateNumberArg(
          node.arguments[0] ?? null,
          ctx,
          node.id,
        );
        const y = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        const ratio = this.evaluateNumberArg(
          node.arguments[2] ?? null,
          ctx,
          node.id,
        );
        this.board.scaleAt(x, y, ratio);
        this.boardDirty = true;
        return;
      }
      case "invert": {
        const x = this.evaluateNumberArg(
          node.arguments[0] ?? null,
          ctx,
          node.id,
        );
        const y = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        this.board.invertAt(x, y);
        this.boardDirty = true;
        return;
      }

      // --- 計算 ---
      case "assignment": {
        const targetId = this.requireVarIdArg(
          node.arguments[0] ?? null,
          node.id,
        );
        const val = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        ctx.assignVar(targetId, val);
        return;
      }
      case "operation": {
        const targetId = this.requireVarIdArg(
          node.arguments[0] ?? null,
          node.id,
        );
        const left = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        const op = this.requireOperatorArg(node.arguments[2] ?? null, node.id);
        const right = this.evaluateNumberArg(
          node.arguments[3] ?? null,
          ctx,
          node.id,
        );
        const computed = this.computeArithmetic(left, op, right);
        ctx.assignVar(targetId, computed);
        return;
      }
      case "random": {
        const targetId = this.requireVarIdArg(
          node.arguments[0] ?? null,
          node.id,
        );
        const rawMin = this.evaluateNumberArg(
          node.arguments[1] ?? null,
          ctx,
          node.id,
        );
        const rawMax = this.evaluateNumberArg(
          node.arguments[2] ?? null,
          ctx,
          node.id,
        );
        const minInt = Math.ceil(rawMin);
        const maxInt = Math.floor(rawMax);
        const result =
          maxInt < minInt
            ? minInt
            : Math.floor(Math.random() * (maxInt - minInt + 1)) + minInt;
        ctx.assignVar(targetId, result);
        return;
      }

      // --- 制御 ---
      case "if": {
        const cond = this.evaluateCondition(node, ctx);
        if (cond) {
          return this.executeBlock(node.slots.body ?? [], ctx, signal);
        }
        if (node.slots.elseBody) {
          return this.executeBlock(node.slots.elseBody, ctx, signal);
        }
        return;
      }
      case "loop": {
        const body = node.slots.body ?? [];
        while (this.evaluateCondition(node, ctx)) {
          if (signal.aborted) throw new ExecutionAbortedError();
          ctx.incrementStep(node.id);
          try {
            const res = this.executeBlock(body, ctx, signal);
            if (res) {
              return this.continueLoopAsync(res, node, ctx, signal);
            }
          } catch (err) {
            if (err instanceof ContinueSignal) {
              continue;
            }
            if (err instanceof BreakSignal) {
              break;
            }
            throw err;
          }
        }
        return;
      }
      case "repeat": {
        const count = Math.floor(
          this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id),
        );
        const body = node.slots.body ?? [];
        for (let i = 0; i < count; i++) {
          if (signal.aborted) throw new ExecutionAbortedError();
          ctx.incrementStep(node.id);
          try {
            const res = this.executeBlock(body, ctx, signal);
            if (res) {
              return this.continueRepeatAsync(
                res,
                i + 1,
                count,
                node,
                ctx,
                signal,
              );
            }
          } catch (err) {
            if (err instanceof ContinueSignal) {
              continue;
            }
            if (err instanceof BreakSignal) {
              break;
            }
            throw err;
          }
        }
        return;
      }
      case "continue":
        throw new ContinueSignal();
      case "break":
        throw new BreakSignal();
      case "end":
        throw new EndEventSignal();
      case "wait": {
        const sec = this.evaluateNumberArg(
          node.arguments[0] ?? null,
          ctx,
          node.id,
        );
        if (sec > 0) {
          this.flushBoard();
          return this.sleepInterruptible(sec, signal);
        }
        return;
      }
      case "return": {
        const values = node.arguments.map((arg) =>
          this.evaluateNumberArg(arg ?? null, ctx, node.id),
        );
        throw new ReturnSignal(values);
      }

      // イベントや定義ノード単体が誤って呼ばれた場合は何もしない
      case "start":
      case "tap":
      case "gamepad":
      case "update":
      case "define":
        return;
    }
  }

  private async finishOriginalCallAsync(
    bodyPromise: Promise<void>,
    node: CommandNode,
    defNode: CommandNode,
    ctx: RuntimeContext,
  ): Promise<void> {
    let returnVals: readonly number[] = [];
    try {
      await bodyPromise;
    } catch (err) {
      if (err instanceof ReturnSignal) {
        returnVals = err.values;
      } else {
        throw err;
      }
    } finally {
      ctx.popScope();
    }
    this.assignReturnTargets(node, defNode, returnVals, ctx);
  }

  private assignReturnTargets(
    node: CommandNode,
    defNode: CommandNode,
    returnVals: readonly number[],
    ctx: RuntimeContext,
  ): void {
    const returnCount = Math.max(0, Math.floor(defNode.returnCount ?? 0));
    for (let i = 0; i < returnCount; i++) {
      const target = node.returnTargets?.[i];
      if (target) {
        ctx.assignVar(target[1], returnVals[i] ?? 0);
      }
    }
  }

  private async continueLoopAsync(
    firstPromise: Promise<void>,
    node: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): Promise<void> {
    const body = node.slots.body ?? [];
    try {
      await firstPromise;
    } catch (err) {
      if (err instanceof BreakSignal) {
        return;
      }
      if (!(err instanceof ContinueSignal)) {
        throw err;
      }
    }

    while (this.evaluateCondition(node, ctx)) {
      if (signal.aborted) throw new ExecutionAbortedError();
      ctx.incrementStep(node.id);
      try {
        await this.executeBlock(body, ctx, signal);
      } catch (err) {
        if (err instanceof ContinueSignal) {
          continue;
        }
        if (err instanceof BreakSignal) {
          break;
        }
        throw err;
      }
    }
  }

  private async continueRepeatAsync(
    firstPromise: Promise<void>,
    startIndex: number,
    count: number,
    node: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): Promise<void> {
    const body = node.slots.body ?? [];
    try {
      await firstPromise;
    } catch (err) {
      if (err instanceof BreakSignal) {
        return;
      }
      if (!(err instanceof ContinueSignal)) {
        throw err;
      }
    }

    for (let i = startIndex; i < count; i++) {
      if (signal.aborted) throw new ExecutionAbortedError();
      ctx.incrementStep(node.id);
      try {
        await this.executeBlock(body, ctx, signal);
      } catch (err) {
        if (err instanceof ContinueSignal) {
          continue;
        }
        if (err instanceof BreakSignal) {
          break;
        }
        throw err;
      }
    }
  }

  /**
   * 16ms刻みで中断可能かつ一時停止対応のスリープを実行します。
   */
  private async sleepInterruptible(
    seconds: number,
    signal: AbortSignal,
  ): Promise<void> {
    let remainingMs = seconds * 1000;
    let lastTick = performance.now();

    while (remainingMs > 0) {
      if (signal.aborted) {
        throw new ExecutionAbortedError();
      }
      const slice = this.isPaused()
        ? WAIT_TICK_MS
        : Math.min(WAIT_TICK_MS, remainingMs);

      await this.delayTick(slice, signal);

      const now = performance.now();
      const elapsed = now - lastTick;
      lastTick = now;

      if (!this.isPaused()) {
        remainingMs -= elapsed;
      }
    }
  }

  private async waitWhilePaused(signal: AbortSignal): Promise<void> {
    while (this.isPaused()) {
      if (signal.aborted) {
        throw new ExecutionAbortedError();
      }
      await this.delayTick(WAIT_TICK_MS, signal);
    }
  }

  private delayTick(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new ExecutionAbortedError());
        return;
      }
      const timerId = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);

      const onAbort = (): void => {
        clearTimeout(timerId);
        reject(new ExecutionAbortedError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  // ==========================================================================
  // 引数評価ヘルパー
  // ==========================================================================

  private evaluateNumberArg(
    arg: ArgValue | null,
    ctx: RuntimeContext,
    nodeId: string,
  ): number {
    if (!arg) {
      throw new ExecutionRuntimeError("未設定の数値引数があります。", nodeId);
    }
    if (arg[0] === "Number") {
      return arg[1];
    }
    if (arg[0] === "Variable") {
      return ctx.resolveVar(arg[1]);
    }
    throw new ExecutionRuntimeError(
      `数値として評価できない引数の型です: ${arg[0]}`,
      nodeId,
    );
  }

  private requireVarIdArg(arg: ArgValue | null, nodeId: string): string {
    if (!arg || arg[0] !== "Variable") {
      throw new ExecutionRuntimeError("代入先の変数が未設定です。", nodeId);
    }
    return arg[1];
  }

  private requireSpriteArg(arg: ArgValue | null, nodeId: string): string {
    if (!arg || arg[0] !== "Sprite") {
      throw new ExecutionRuntimeError("表示する画像が未設定です。", nodeId);
    }
    return arg[1];
  }

  private requireOperatorArg(
    arg: ArgValue | null,
    nodeId: string,
  ): OperatorSymbol {
    if (!arg || arg[0] !== "Operator") {
      throw new ExecutionRuntimeError("演算子が未設定です。", nodeId);
    }
    return arg[1];
  }

  private requireComparisonArg(
    arg: ArgValue | null,
    nodeId: string,
  ): ComparisonSymbol {
    if (!arg || arg[0] !== "Comparison") {
      throw new ExecutionRuntimeError("比較演算子が未設定です。", nodeId);
    }
    return arg[1];
  }

  private computeArithmetic(
    left: number,
    op: OperatorSymbol,
    right: number,
  ): number {
    let raw: number;
    switch (op) {
      case "+":
        raw = left + right;
        break;
      case "-":
        raw = left - right;
        break;
      case "*":
        raw = left * right;
        break;
      case "/":
        // 仕様: ゼロ除算・無限大・非数はエラーにせず 0 を代入
        raw = right === 0 ? 0 : left / right;
        break;
      case "%":
        raw = right === 0 ? 0 : left % right;
        break;
    }
    return Number.isFinite(raw) ? raw : 0;
  }

  private evaluateCondition(node: CommandNode, ctx: RuntimeContext): boolean {
    const left = this.evaluateNumberArg(
      node.arguments[0] ?? null,
      ctx,
      node.id,
    );
    const cmp = this.requireComparisonArg(node.arguments[1] ?? null, node.id);
    const right = this.evaluateNumberArg(
      node.arguments[2] ?? null,
      ctx,
      node.id,
    );

    switch (cmp) {
      case "==":
        return left === right;
      case "!=":
        return left !== right;
      case ">":
        return left > right;
      case "<":
        return left < right;
      case ">=":
        return left >= right;
      case "<=":
        return left <= right;
    }
  }
}
