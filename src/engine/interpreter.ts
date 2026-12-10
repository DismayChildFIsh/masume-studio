import type {
  ArgValue,
  CommandNode,
  ComparisonSymbol,
  OperatorSymbol,
  Project,
} from '../domain/types.js';
import { CommandRegistry } from '../master/commands/index.js';
import type { BoardState } from './board-state.js';
import {
  ExecutionAbortedError,
  ExecutionRuntimeError,
  type RuntimeContext,
} from './runtime-context.js';

// ============================================================================
// 制御フロー用シグナル（Interpreter パターンの非ローカル脱出機構）
// ============================================================================

class ContinueSignal {
  readonly kind = 'continue' as const;
}

class BreakSignal {
  readonly kind = 'break' as const;
}

class EndEventSignal {
  readonly kind = 'end' as const;
}

class ReturnSignal {
  readonly kind = 'return' as const;
  readonly values: readonly number[];

  constructor(values: readonly number[]) {
    this.values = values;
  }
}

/** 待機ティック間隔（仕様: 最大16ms刻みで待機） */
const WAIT_TICK_MS = 16;

/**
 * コマンドツリーを解釈実行する非同期インタプリタ（Interpreter パターン）
 *
 * 学習用解説（非同期制御と一時停止の両立）:
 * 「待つ（wait）」コマンドはブラウザをフリーズさせずに時間を止めるため `async/await` で実装します。
 * 単純な `setTimeout(sec * 1000)` を使うと「一時停止中にタイマーが進んでしまう」「停止ボタンを
 * 押しても裏で次のコマンドが動いてしまう」というバグが起きるため、16ms以下の短いティックを
 * 刻みながら「一時停止中なら残り時間を減らさない」「AbortSignal で即中断する」仕組みにしています。
 */
export class CommandInterpreter {
  private readonly board: BoardState;
  private readonly defineMap: ReadonlyMap<string, CommandNode>;
  private readonly isPaused: () => boolean;
  private readonly onBoardUpdated: () => void;

  constructor(options: {
    project: Project;
    board: BoardState;
    isPaused: () => boolean;
    onBoardUpdated: () => void;
  }) {
    this.board = options.board;
    this.isPaused = options.isPaused;
    this.onBoardUpdated = options.onBoardUpdated;

    const map = new Map<string, CommandNode>();
    for (const cmd of options.project.commands) {
      if (cmd.commandId === 'define') {
        map.set(cmd.id, cmd);
      }
    }
    this.defineMap = map;
  }

  /**
   * 1つのイベントルートコマンド（start, tap, gamepad, update）を実行します。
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
    }
  }

  /**
   * コマンド列（スロット内の配列）を上から順に実行します。
   */
  private async executeBlock(
    nodes: readonly CommandNode[],
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): Promise<void> {
    for (const node of nodes) {
      if (signal.aborted) {
        throw new ExecutionAbortedError();
      }
      await this.executeNode(node, ctx, signal);
    }
  }

  /**
   * 単一のコマンドノードを実行します。
   */
  private async executeNode(
    node: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) {
      throw new ExecutionAbortedError();
    }

    // 一時停止中に別の経路からステップが進まないよう待機
    await this.waitWhilePaused(signal);
    ctx.incrementStep(node.id);

    // 1. 自作コマンド呼び出し（original:<defineId>）
    if (CommandRegistry.isOriginalCallId(node.commandId)) {
      const defId = CommandRegistry.extractDefineId(node.commandId);
      const defNode = defId ? this.defineMap.get(defId) : undefined;
      if (!defNode) {
        throw new ExecutionRuntimeError(
          '呼び出し先のオリジナル定義が見つかりません。',
          node.id,
        );
      }

      // 実引数を呼び出し元スコープで数値評価して値渡し＋ローカル変数を0で初期化
      const locals = new Map<string, number>();
      const paramDefs = defNode.params ?? [];
      for (let i = 0; i < paramDefs.length; i++) {
        const pDef = paramDefs[i];
        if (!pDef) continue;
        const val = this.evaluateNumberArg(node.arguments[i] ?? null, ctx, node.id);
        locals.set(pDef.id, val);
      }
      for (const lv of defNode.localVars ?? []) {
        locals.set(lv.id, 0);
      }

      ctx.pushScope(locals, node.id);
      let returnVals: readonly number[] = [];
      try {
        await this.executeBlock(defNode.slots.body ?? [], ctx, signal);
      } catch (err) {
        if (err instanceof ReturnSignal) {
          returnVals = err.values;
        } else {
          throw err;
        }
      } finally {
        ctx.popScope();
      }

      const returnCount = Math.max(0, Math.floor(defNode.returnCount ?? 0));
      for (let i = 0; i < returnCount; i++) {
        const target = node.returnTargets?.[i];
        if (target) {
          ctx.assignVar(target[1], returnVals[i] ?? 0);
        }
      }
      this.onBoardUpdated();
      return;
    }

    // 2. 組み込みコマンドのディスパッチ
    switch (node.commandId) {
      // --- スプライト操作 ---
      case 'show': {
        const spriteId = this.requireSpriteArg(node.arguments[0] ?? null, node.id);
        const x = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        this.board.show(x, y, spriteId);
        this.onBoardUpdated();
        return;
      }
      case 'delete': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        this.board.deleteAt(x, y);
        this.onBoardUpdated();
        return;
      }
      case 'clear': {
        this.board.clear();
        this.onBoardUpdated();
        return;
      }
      case 'rotate': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const angle = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        this.board.rotateAt(x, y, angle);
        this.onBoardUpdated();
        return;
      }
      case 'flip_x': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        this.board.flipXAt(x, y);
        this.onBoardUpdated();
        return;
      }
      case 'flip_y': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        this.board.flipYAt(x, y);
        this.onBoardUpdated();
        return;
      }
      case 'scale': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const ratio = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        this.board.scaleAt(x, y, ratio);
        this.onBoardUpdated();
        return;
      }
      case 'invert': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        this.board.invertAt(x, y);
        this.onBoardUpdated();
        return;
      }

      // --- 計算 ---
      case 'assignment': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        ctx.assignVar(targetId, val);
        this.onBoardUpdated();
        return;
      }
      case 'operation': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const left = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const op = this.requireOperatorArg(node.arguments[2] ?? null, node.id);
        const right = this.evaluateNumberArg(node.arguments[3] ?? null, ctx, node.id);
        const computed = this.computeArithmetic(left, op, right);
        ctx.assignVar(targetId, computed);
        this.onBoardUpdated();
        return;
      }
      case 'random': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const rawMin = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const rawMax = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        const minInt = Math.ceil(rawMin);
        const maxInt = Math.floor(rawMax);
        const result =
          maxInt < minInt
            ? minInt
            : Math.floor(Math.random() * (maxInt - minInt + 1)) + minInt;
        ctx.assignVar(targetId, result);
        this.onBoardUpdated();
        return;
      }

      // --- 制御 ---
      case 'if': {
        const cond = this.evaluateCondition(node, ctx);
        if (cond) {
          await this.executeBlock(node.slots.body ?? [], ctx, signal);
        } else if (node.slots.elseBody) {
          await this.executeBlock(node.slots.elseBody, ctx, signal);
        }
        return;
      }
      case 'loop': {
        while (this.evaluateCondition(node, ctx)) {
          if (signal.aborted) throw new ExecutionAbortedError();
          ctx.incrementStep(node.id);
          try {
            await this.executeBlock(node.slots.body ?? [], ctx, signal);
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
      case 'repeat': {
        const count = Math.floor(
          this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id),
        );
        for (let i = 0; i < count; i++) {
          if (signal.aborted) throw new ExecutionAbortedError();
          ctx.incrementStep(node.id);
          try {
            await this.executeBlock(node.slots.body ?? [], ctx, signal);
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
      case 'continue':
        throw new ContinueSignal();
      case 'break':
        throw new BreakSignal();
      case 'end':
        throw new EndEventSignal();
      case 'wait': {
        const sec = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        if (sec > 0) {
          await this.sleepInterruptible(sec, signal);
        }
        return;
      }
      case 'return': {
        const values = node.arguments.map((arg) =>
          this.evaluateNumberArg(arg ?? null, ctx, node.id),
        );
        throw new ReturnSignal(values);
      }

      // イベントや定義ノード単体が誤って呼ばれた場合は何もしない
      case 'start':
      case 'tap':
      case 'gamepad':
      case 'update':
      case 'define':
        return;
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
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);

      const onAbort = (): void => {
        clearTimeout(timerId);
        reject(new ExecutionAbortedError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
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
      throw new ExecutionRuntimeError('未設定の数値引数があります。', nodeId);
    }
    if (arg[0] === 'Number') {
      return arg[1];
    }
    if (arg[0] === 'Variable') {
      return ctx.resolveVar(arg[1]);
    }
    throw new ExecutionRuntimeError(
      `数値として評価できない引数の型です: ${arg[0]}`,
      nodeId,
    );
  }

  private requireVarIdArg(arg: ArgValue | null, nodeId: string): string {
    if (!arg || arg[0] !== 'Variable') {
      throw new ExecutionRuntimeError('代入先の変数が未設定です。', nodeId);
    }
    return arg[1];
  }

  private requireSpriteArg(arg: ArgValue | null, nodeId: string): string {
    if (!arg || arg[0] !== 'Sprite') {
      throw new ExecutionRuntimeError('表示する画像が未設定です。', nodeId);
    }
    return arg[1];
  }

  private requireOperatorArg(arg: ArgValue | null, nodeId: string): OperatorSymbol {
    if (!arg || arg[0] !== 'Operator') {
      throw new ExecutionRuntimeError('演算子が未設定です。', nodeId);
    }
    return arg[1];
  }

  private requireComparisonArg(
    arg: ArgValue | null,
    nodeId: string,
  ): ComparisonSymbol {
    if (!arg || arg[0] !== 'Comparison') {
      throw new ExecutionRuntimeError('比較演算子が未設定です。', nodeId);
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
      case '+':
        raw = left + right;
        break;
      case '-':
        raw = left - right;
        break;
      case '*':
        raw = left * right;
        break;
      case '/':
        // 仕様: ゼロ除算・無限大・非数はエラーにせず 0 を代入
        raw = right === 0 ? 0 : left / right;
        break;
      case '%':
        raw = right === 0 ? 0 : left % right;
        break;
    }
    return Number.isFinite(raw) ? raw : 0;
  }

  private evaluateCondition(node: CommandNode, ctx: RuntimeContext): boolean {
    const left = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
    const cmp = this.requireComparisonArg(node.arguments[1] ?? null, node.id);
    const right = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);

    switch (cmp) {
      case '==':
        return left === right;
      case '!=':
        return left !== right;
      case '>':
        return left > right;
      case '<':
        return left < right;
      case '>=':
        return left >= right;
      case '<=':
        return left <= right;
    }
  }
}