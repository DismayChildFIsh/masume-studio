import type {
  ArgValue,
  CommandNode,
  ComparisonSymbol,
  GamepadButton,
  OperatorSymbol,
  ParamDef,
  Project,
  SortOrder,
} from '../domain/types.js';
import { resolveEnumMember } from '../domain/tree-ops.js';
import { CommandRegistry } from '../master/commands/index.js';
import type { BoardState } from './board-state.js';
import {
  cloneRuntimeValue,
  deepEqualRuntimeValue,
  ExecutionAbortedError,
  ExecutionRuntimeError,
  isRuntimeStruct,
  type RuntimeContext,
  type RuntimeStruct,
  type RuntimeValue,
} from './runtime-context.js';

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
  readonly values: readonly RuntimeValue[];

  constructor(values: readonly RuntimeValue[]) {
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
  readonly isButtonPressed?: (button: GamepadButton) => boolean;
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
  private readonly project: Project;
  private readonly board: BoardState;
  private readonly isPaused: () => boolean;
  private readonly onBoardUpdated: () => void;
  private readonly isButtonPressed: (button: GamepadButton) => boolean;
  private readonly defineMap: ReadonlyMap<string, CommandNode>;
  private boardDirty = false;

  constructor(callbacks: InterpreterCallbacks) {
    this.project = callbacks.project;
    this.board = callbacks.board;
    this.isPaused = callbacks.isPaused;
    this.onBoardUpdated = callbacks.onBoardUpdated;
    this.isButtonPressed = callbacks.isButtonPressed ?? (() => false);

    const map = new Map<string, CommandNode>();
    for (const cmd of callbacks.project.commands) {
      if (cmd.commandId === 'define') {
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
  private buildLocalInitMap(
    localDefs: readonly ParamDef[] | undefined,
    extraLocals?: ReadonlyMap<string, RuntimeValue>,
  ): Map<string, RuntimeValue> {
    const map = new Map<string, RuntimeValue>(extraLocals);
    for (const lv of localDefs ?? []) {
      map.set(
        lv.id,
        lv.varType === 'struct'
          ? this.createDefaultStructValue(lv.structId)
          : lv.varType === 'array1d' || lv.varType === 'array2d'
            ? []
            : 0,
      );
    }
    return map;
  }

  private executeScopedBlock(
    ownerNode: CommandNode,
    nodes: readonly CommandNode[],
    ctx: RuntimeContext,
    signal: AbortSignal,
    extraLocals?: ReadonlyMap<string, RuntimeValue>,
  ): void | Promise<void> {
    const hasCustomLocals = (ownerNode.localVars?.length ?? 0) > 0;
    const hasExtra = extraLocals !== undefined && extraLocals.size > 0;
    if (!hasCustomLocals && !hasExtra) {
      return this.executeBlock(nodes, ctx, signal);
    }

    const locals = this.buildLocalInitMap(ownerNode.localVars, extraLocals);
    ctx.pushScope(locals, ownerNode.id);
    try {
      const res = this.executeBlock(nodes, ctx, signal);
      if (res) {
        return res.finally(() => {
          ctx.popScope();
        });
      }
      ctx.popScope();
    } catch (err) {
      ctx.popScope();
      throw err;
    }
  }

  async executeEvent(
    eventNode: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const body = eventNode.slots.body ?? [];
      await this.executeScopedBlock(eventNode, body, ctx, signal);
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
          '呼び出し先のオリジナル定義が見つかりません。',
          node.id,
        );
      }

      // 実引数を呼び出し元スコープで評価して値渡し＋ローカル変数を初期化
      const locals = new Map<string, RuntimeValue>();
      const paramDefs = defNode.params ?? [];
      for (let i = 0; i < paramDefs.length; i++) {
        const pDef = paramDefs[i];
        if (!pDef) continue;
        const vt = pDef.varType ?? 'scalar';
        if (vt === 'array1d') {
          const argVarId = this.requireVarIdArg(node.arguments[i] ?? null, node.id);
          const arr = ctx.resolveArray1D(argVarId, node.id);
          locals.set(pDef.id, cloneRuntimeValue(arr));
        } else if (vt === 'array2d') {
          const argVarId = this.requireVarIdArg(node.arguments[i] ?? null, node.id);
          const arr = ctx.resolveArray2D(argVarId, node.id);
          locals.set(pDef.id, cloneRuntimeValue(arr));
        } else if (vt === 'struct') {
          const argVarId = this.requireVarIdArg(node.arguments[i] ?? null, node.id);
          locals.set(pDef.id, cloneRuntimeValue(ctx.resolveValue(argVarId)));
        } else {
          const val = this.evaluateNumberArg(node.arguments[i] ?? null, ctx, node.id);
          locals.set(pDef.id, val);
        }
      }
      for (const lv of defNode.localVars ?? []) {
        locals.set(
          lv.id,
          lv.varType === 'struct'
            ? this.createDefaultStructValue(lv.structId)
            : lv.varType === 'array1d' || lv.varType === 'array2d'
              ? []
              : 0,
        );
      }

      ctx.pushScope(locals, node.id);
      let returnVals: readonly RuntimeValue[] = [];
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
      case 'show': {
        const spriteId = this.requireSpriteArg(node.arguments[0] ?? null, node.id);
        const x = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        this.board.show(x, y, spriteId);
        this.boardDirty = true;
        return;
      }
      case 'delete': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        this.board.deleteAt(x, y);
        this.boardDirty = true;
        return;
      }
      case 'clear': {
        this.board.clear();
        this.boardDirty = true;
        return;
      }
      case 'clear_rect': {
        const x1 = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y1 = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const x2 = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        const y2 = this.evaluateNumberArg(node.arguments[3] ?? null, ctx, node.id);
        this.board.clearRect(x1, y1, x2, y2);
        this.boardDirty = true;
        return;
      }
      case 'rotate': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const angle = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        this.board.rotateAt(x, y, angle);
        this.boardDirty = true;
        return;
      }
      case 'flip_x': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        this.board.flipXAt(x, y);
        this.boardDirty = true;
        return;
      }
      case 'flip_y': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        this.board.flipYAt(x, y);
        this.boardDirty = true;
        return;
      }
      case 'scale': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const ratio = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        this.board.scaleAt(x, y, ratio);
        this.boardDirty = true;
        return;
      }
      case 'invert': {
        const x = this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id);
        const y = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        this.board.invertAt(x, y);
        this.boardDirty = true;
        return;
      }
      case 'show_number': {
        const onesX = Math.floor(
          this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id),
        );
        const y = Math.floor(
          this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id),
        );
        const rawVal = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        const rawInt = Math.trunc(rawVal);
        const intVal = rawInt === 0 ? 0 : rawInt;
        const padWidth = Math.max(
          0,
          Math.floor(this.evaluateNumberArg(node.arguments[3] ?? null, ctx, node.id)),
        );
        const absStr = String(Math.abs(intVal));
        const padded = padWidth > 0 ? absStr.padStart(padWidth, '0') : absStr;
        const text = intVal < 0 ? `-${padded}` : padded;
        if (y >= 0 && y < 16) {
          for (let i = 0; i < text.length; i++) {
            const cx = onesX - (text.length - 1 - i);
            if (cx < 0 || cx >= 16) continue;
            const ch = text[i];
            if (!ch) continue;
            const spriteId = ch === '-' ? 'minus' : `number_${ch}`;
            this.board.show(cx, y, spriteId);
          }
          this.boardDirty = true;
        }
        return;
      }
      case 'show_text': {
        const startX = Math.floor(
          this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id),
        );
        const y = Math.floor(
          this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id),
        );
        const rawText = this.requireStringArg(node.arguments[2] ?? null, node.id).toUpperCase();
        if (y >= 0 && y < 16) {
          for (let i = 0; i < rawText.length; i++) {
            const cx = startX + i;
            if (cx < 0 || cx >= 16) continue;
            const ch = rawText[i];
            if (ch && ch >= 'A' && ch <= 'Z') {
              this.board.show(cx, y, `alphabet_${ch}`);
            }
          }
          this.boardDirty = true;
        }
        return;
      }

      // --- 計算 ---
      case 'assignment': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const srcArg = node.arguments[1] ?? null;
        if (srcArg && srcArg[0] === 'Variable') {
          const enumResolved = resolveEnumMember(this.project.enums, srcArg[1]);
          ctx.assignVar(targetId, enumResolved ? enumResolved.member.value : ctx.resolveValue(srcArg[1]));
        } else {
          const val = this.evaluateNumberArg(srcArg, ctx, node.id);
          ctx.assignVar(targetId, val);
        }
        return;
      }
      case 'operation': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const left = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const op = this.requireOperatorArg(node.arguments[2] ?? null, node.id);
        const right = this.evaluateNumberArg(node.arguments[3] ?? null, ctx, node.id);
        const computed = this.computeArithmetic(left, op, right);
        ctx.assignVar(targetId, computed);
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
        return;
      }
      case 'floor': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const res = Math.floor(val);
        ctx.assignVar(targetId, res === 0 ? 0 : res);
        return;
      }
      case 'ceil': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const res = Math.ceil(val);
        ctx.assignVar(targetId, res === 0 ? 0 : res);
        return;
      }
      case 'round': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const res = Math.round(val);
        ctx.assignVar(targetId, res === 0 ? 0 : res);
        return;
      }
      case 'trunc': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const res = Math.trunc(val);
        ctx.assignVar(targetId, res === 0 ? 0 : res);
        return;
      }
      case 'abs': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const res = Math.abs(val);
        ctx.assignVar(targetId, res === 0 ? 0 : res);
        return;
      }
      case 'sqrt': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        if (val < 0) {
          throw new ExecutionRuntimeError('負の数の平方根は計算できません。', node.id);
        }
        const res = Math.sqrt(val);
        ctx.assignVar(targetId, Number.isFinite(res) ? res : 0);
        return;
      }
      case 'min': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const v1 = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const v2 = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        ctx.assignVar(targetId, Math.min(v1, v2));
        return;
      }
      case 'max': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const v1 = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const v2 = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        ctx.assignVar(targetId, Math.max(v1, v2));
        return;
      }
      case 'clamp': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const a = this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id);
        const b = this.evaluateNumberArg(node.arguments[3] ?? null, ctx, node.id);
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        ctx.assignVar(targetId, Math.min(hi, Math.max(lo, val)));
        return;
      }
      case 'sign': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        const res = Math.sign(val);
        ctx.assignVar(targetId, res === 0 ? 0 : res);
        return;
      }
      case 'enum_to_number': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id);
        ctx.assignVar(targetId, val);
        return;
      }

      // --- 配列 ---
      case 'array_init_1d': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const len = Math.trunc(this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id));
        if (len < 0 || len > 10000) {
          throw new ExecutionRuntimeError('配列の要素数は 0〜10000 の範囲で指定してください。', node.id);
        }
        ctx.assignVar(targetId, new Array<number>(len).fill(0));
        return;
      }
      case 'array_init_2d': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const rows = Math.trunc(this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id));
        const cols = Math.trunc(this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id));
        if (rows < 0 || cols < 0 || rows > 1000 || cols > 1000 || rows * cols > 10000) {
          throw new ExecutionRuntimeError('2次元配列のサイズが範囲外です（最大合計10000要素）。', node.id);
        }
        const grid = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
        ctx.assignVar(targetId, grid);
        return;
      }
      case 'array_get_1d': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arrId = this.requireVarIdArg(node.arguments[1] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        const idx = Math.trunc(this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id));
        if (idx < 0 || idx >= arr.length) {
          throw new ExecutionRuntimeError(`配列の添字が範囲外です（${idx} / 長さ ${arr.length}）。`, node.id);
        }
        ctx.assignVar(targetId, arr[idx] ?? 0);
        return;
      }
      case 'array_get_2d': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arrId = this.requireVarIdArg(node.arguments[1] ?? null, node.id);
        const arr = ctx.resolveArray2D(arrId, node.id);
        const r = Math.trunc(this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id));
        const c = Math.trunc(this.evaluateNumberArg(node.arguments[3] ?? null, ctx, node.id));
        const row = arr[r];
        if (r < 0 || r >= arr.length || !row || c < 0 || c >= row.length) {
          throw new ExecutionRuntimeError(`2次元配列の添字が範囲外です（[${r}][${c}]）。`, node.id);
        }
        ctx.assignVar(targetId, row[c] ?? 0);
        return;
      }
      case 'array_set_1d': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        const idx = Math.trunc(this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id));
        const val = this.evaluateAnyArg(node.arguments[2] ?? null, ctx, node.id);
        if (idx < 0 || idx >= arr.length) {
          throw new ExecutionRuntimeError(`配列の添字が範囲外です（${idx} / 長さ ${arr.length}）。`, node.id);
        }
        arr[idx] = val;
        return;
      }
      case 'array_set_2d': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray2D(arrId, node.id);
        const r = Math.trunc(this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id));
        const c = Math.trunc(this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id));
        const val = this.evaluateAnyArg(node.arguments[3] ?? null, ctx, node.id);
        const row = arr[r];
        if (r < 0 || r >= arr.length || !row || c < 0 || c >= row.length) {
          throw new ExecutionRuntimeError(`2次元配列の添字が範囲外です（[${r}][${c}]）。`, node.id);
        }
        row[c] = val;
        return;
      }
      case 'array_get_row': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arrId = this.requireVarIdArg(node.arguments[1] ?? null, node.id);
        const arr = ctx.resolveArray2D(arrId, node.id);
        const r = Math.trunc(this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id));
        const row = arr[r];
        if (r < 0 || r >= arr.length || !row) {
          throw new ExecutionRuntimeError(`2次元配列の行が範囲外です（${r} / 行数 ${arr.length}）。`, node.id);
        }
        ctx.assignVar(targetId, [...row]);
        return;
      }
      case 'array_set_row': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray2D(arrId, node.id);
        const r = Math.trunc(this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id));
        const srcId = this.requireVarIdArg(node.arguments[2] ?? null, node.id);
        const srcRow = ctx.resolveArray1D(srcId, node.id);
        if (r < 0 || r >= arr.length) {
          throw new ExecutionRuntimeError(`2次元配列の行が範囲外です（${r} / 行数 ${arr.length}）。`, node.id);
        }
        arr[r] = [...srcRow];
        return;
      }
      case 'array_len': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arrId = this.requireVarIdArg(node.arguments[1] ?? null, node.id);
        const val = ctx.resolveValue(arrId);
        if (!Array.isArray(val)) {
          throw new ExecutionRuntimeError('配列ではない変数が指定されました。', node.id);
        }
        ctx.assignVar(targetId, val.length);
        return;
      }
      case 'array_find_1d': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const needle = this.evaluateAnyArg(node.arguments[1] ?? null, ctx, node.id);
        const arrId = this.requireVarIdArg(node.arguments[2] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        ctx.assignVar(targetId, arr.findIndex((item) => deepEqualRuntimeValue(item, needle)));
        return;
      }
      case 'array_find_2d': {
        const rowOutId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const colOutId = this.requireVarIdArg(node.arguments[1] ?? null, node.id);
        const needle = this.evaluateAnyArg(node.arguments[2] ?? null, ctx, node.id);
        const arrId = this.requireVarIdArg(node.arguments[3] ?? null, node.id);
        const arr = ctx.resolveArray2D(arrId, node.id);
        let foundR = -1;
        let foundC = -1;
        for (let r = 0; r < arr.length; r++) {
          const row = arr[r];
          if (!row) continue;
          const c = row.findIndex((item) => deepEqualRuntimeValue(item, needle));
          if (c >= 0) {
            foundR = r;
            foundC = c;
            break;
          }
        }
        ctx.assignVar(rowOutId, foundR);
        ctx.assignVar(colOutId, foundC);
        return;
      }
      case 'array_includes': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const needle = this.evaluateAnyArg(node.arguments[1] ?? null, ctx, node.id);
        const arrId = this.requireVarIdArg(node.arguments[2] ?? null, node.id);
        const val = ctx.resolveValue(arrId);
        if (!Array.isArray(val)) {
          throw new ExecutionRuntimeError('配列ではない変数が指定されました。', node.id);
        }
        let found = false;
        if (val.length > 0 && Array.isArray(val[0])) {
          for (const row of val as RuntimeValue[][]) {
            if (row.some((item) => deepEqualRuntimeValue(item, needle))) {
              found = true;
              break;
            }
          }
        } else {
          found = (val as RuntimeValue[]).some((item) => deepEqualRuntimeValue(item, needle));
        }
        ctx.assignVar(targetId, found ? 1 : 0);
        return;
      }
      case 'array_slice': {
        const targetId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const start = Math.trunc(this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id));
        const end = Math.trunc(this.evaluateNumberArg(node.arguments[2] ?? null, ctx, node.id));
        const arrId = this.requireVarIdArg(node.arguments[3] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        ctx.assignVar(targetId, arr.slice(start, end));
        return;
      }
      case 'array_push': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        if (arr.length >= 10000) {
          throw new ExecutionRuntimeError('配列の要素数上限（10000）を超えました。', node.id);
        }
        const val = this.evaluateAnyArg(node.arguments[1] ?? null, ctx, node.id);
        arr.push(val);
        return;
      }
      case 'array_pop': {
        const arrId = this.requireVarIdArg(node.arguments[1] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        if (arr.length === 0) {
          throw new ExecutionRuntimeError('空の配列から要素を取り出すことはできません。', node.id);
        }
        const popped = arr.pop() ?? 0;
        if (node.arguments[0]) {
          const targetId = this.requireVarIdArg(node.arguments[0], node.id);
          ctx.assignVar(targetId, popped);
        }
        return;
      }
      case 'array_unshift': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        if (arr.length >= 10000) {
          throw new ExecutionRuntimeError('配列の要素数上限（10000）を超えました。', node.id);
        }
        const val = this.evaluateAnyArg(node.arguments[1] ?? null, ctx, node.id);
        arr.unshift(val);
        return;
      }
      case 'array_shift': {
        const arrId = this.requireVarIdArg(node.arguments[1] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        if (arr.length === 0) {
          throw new ExecutionRuntimeError('空の配列から要素を取り出すことはできません。', node.id);
        }
        const shifted = arr.shift() ?? 0;
        if (node.arguments[0]) {
          const targetId = this.requireVarIdArg(node.arguments[0], node.id);
          ctx.assignVar(targetId, shifted);
        }
        return;
      }
      case 'array_sort': {
        const order = this.requireSortOrderArg(node.arguments[0] ?? null, node.id);
        const arrId = this.requireVarIdArg(node.arguments[1] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        const keyArg = node.arguments[2];
        const keyPath = keyArg && keyArg[0] === 'String' ? keyArg[1] : '';
        arr.sort((a, b) => {
          const av = this.readNumberByPath(a, keyPath);
          const bv = this.readNumberByPath(b, keyPath);
          return order === 'asc' ? av - bv : bv - av;
        });
        return;
      }
      case 'array_unique': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        const unique: RuntimeValue[] = [];
        for (const item of arr) {
          if (!unique.some((u) => deepEqualRuntimeValue(u, item))) {
            unique.push(cloneRuntimeValue(item));
          }
        }
        ctx.assignVar(arrId, unique);
        return;
      }
      case 'array_reverse': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        arr.reverse();
        return;
      }
      case 'array_remove_at': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        const idx = Math.trunc(this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id));
        if (idx < 0 || idx >= arr.length) {
          throw new ExecutionRuntimeError(`配列の添字が範囲外です（${idx} / 長さ ${arr.length}）。`, node.id);
        }
        arr.splice(idx, 1);
        return;
      }
      case 'array_insert_at': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const arr = ctx.resolveArray1D(arrId, node.id);
        if (arr.length >= 10000) {
          throw new ExecutionRuntimeError('配列の要素数上限（10000）を超えました。', node.id);
        }
        const idx = Math.trunc(this.evaluateNumberArg(node.arguments[1] ?? null, ctx, node.id));
        const val = this.evaluateAnyArg(node.arguments[2] ?? null, ctx, node.id);
        if (idx < 0 || idx > arr.length) {
          throw new ExecutionRuntimeError(`配列の挿入位置が範囲外です（${idx} / 長さ ${arr.length}）。`, node.id);
        }
        arr.splice(idx, 0, val);
        return;
      }
      case 'array_fill': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const val = this.evaluateAnyArg(node.arguments[1] ?? null, ctx, node.id);
        const raw = ctx.resolveValue(arrId);
        if (!Array.isArray(raw)) {
          throw new ExecutionRuntimeError('配列ではない変数が指定されました。', node.id);
        }
        if (raw.length > 0 && Array.isArray(raw[0])) {
          for (const row of raw as RuntimeValue[][]) {
            for (let c = 0; c < row.length; c++) {
              row[c] = cloneRuntimeValue(val);
            }
          }
        } else {
          const arr = raw as RuntimeValue[];
          for (let i = 0; i < arr.length; i++) {
            arr[i] = cloneRuntimeValue(val);
          }
        }
        return;
      }
      case 'for_each': {
        const arrId = this.requireVarIdArg(node.arguments[0] ?? null, node.id);
        const snapshot = [...ctx.resolveArray1D(arrId, node.id)];
        if (snapshot.length === 0) return;
        const body = node.slots.body ?? [];
        const initLocals = this.buildLocalInitMap(node.localVars);
        ctx.pushScope(initLocals, node.id);
        let handedOff = false;
        try {
          for (let i = 0; i < snapshot.length; i++) {
            if (signal.aborted) throw new ExecutionAbortedError();
            ctx.incrementStep(node.id);
            const itemVal = snapshot[i] ?? 0;
            ctx.setTopScopeLocal(`${node.id}::item`, itemVal);
            ctx.setTopScopeLocal(`${node.id}::index`, i);
            ctx.setTopScopeLocal('item', itemVal);
            ctx.setTopScopeLocal('index', i);
            try {
              const res = this.executeBlock(body, ctx, signal);
              if (res) {
                handedOff = true;
                return this.continueForEachAsync(res, i + 1, snapshot, node, ctx, signal);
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
        } finally {
          if (!handedOff) {
            ctx.popScope();
          }
        }
        return;
      }

      // --- 制御 ---
      case 'if': {
        const cond = this.evaluateCondition(node, ctx);
        if (cond) {
          return this.executeScopedBlock(node, node.slots.body ?? [], ctx, signal);
        }
        if (node.slots.elseBody) {
          return this.executeScopedBlock(node, node.slots.elseBody, ctx, signal);
        }
        return;
      }
      case 'if_button': {
        const button = this.requireGamepadArg(node.arguments[0] ?? null, node.id);
        if (this.isButtonPressed(button)) {
          return this.executeScopedBlock(node, node.slots.body ?? [], ctx, signal);
        }
        if (node.slots.elseBody) {
          return this.executeScopedBlock(node, node.slots.elseBody, ctx, signal);
        }
        return;
      }
      case 'loop': {
        const body = node.slots.body ?? [];
        const hasLocals = (node.localVars?.length ?? 0) > 0;
        const scopePushed = hasLocals;
        let handedOff = false;
        if (scopePushed) {
          ctx.pushScope(this.buildLocalInitMap(node.localVars), node.id);
        }
        try {
          while (this.evaluateCondition(node, ctx)) {
            if (signal.aborted) throw new ExecutionAbortedError();
            ctx.incrementStep(node.id);
            try {
              const res = this.executeBlock(body, ctx, signal);
              if (res) {
                handedOff = true;
                return this.continueLoopAsync(res, node, ctx, signal, scopePushed);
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
        } finally {
          if (scopePushed && !handedOff) {
            ctx.popScope();
          }
        }
        return;
      }
      case 'repeat': {
        const count = Math.floor(
          this.evaluateNumberArg(node.arguments[0] ?? null, ctx, node.id),
        );
        if (count <= 0) return;
        const body = node.slots.body ?? [];
        const initLocals = this.buildLocalInitMap(node.localVars);
        ctx.pushScope(initLocals, node.id);
        let handedOff = false;
        try {
          for (let i = 0; i < count; i++) {
            if (signal.aborted) throw new ExecutionAbortedError();
            ctx.incrementStep(node.id);
            ctx.setTopScopeLocal(`${node.id}::index`, i);
            ctx.setTopScopeLocal('index', i);
            try {
              const res = this.executeBlock(body, ctx, signal);
              if (res) {
                handedOff = true;
                return this.continueRepeatAsync(res, i + 1, count, node, ctx, signal);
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
        } finally {
          if (!handedOff) {
            ctx.popScope();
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
          this.flushBoard();
          return this.sleepInterruptible(sec, signal);
        }
        return;
      }
      case 'return': {
        const values: RuntimeValue[] = node.arguments.map((arg) => {
          if (arg && arg[0] === 'Variable') {
            const enumResolved = resolveEnumMember(this.project.enums, arg[1]);
            return enumResolved ? enumResolved.member.value : ctx.resolveValue(arg[1]);
          }
          return this.evaluateNumberArg(arg ?? null, ctx, node.id);
        });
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

  private async finishOriginalCallAsync(
    bodyPromise: Promise<void>,
    node: CommandNode,
    defNode: CommandNode,
    ctx: RuntimeContext,
  ): Promise<void> {
    let returnVals: readonly RuntimeValue[] = [];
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
    returnVals: readonly RuntimeValue[],
    ctx: RuntimeContext,
  ): void {
    const returns = defNode.returns;
    const returnCount = returns
      ? returns.length
      : Math.max(0, Math.floor(defNode.returnCount ?? 0));
    for (let i = 0; i < returnCount; i++) {
      const target = node.returnTargets?.[i];
      if (target) {
        const expectedType = returns?.[i]?.varType ?? 'scalar';
        const fallback: RuntimeValue =
          expectedType === 'struct'
            ? this.createDefaultStructValue(returns?.[i]?.structId)
            : expectedType === 'array1d' || expectedType === 'array2d'
              ? []
              : 0;
        ctx.assignVar(target[1], returnVals[i] ?? fallback);
      }
    }
  }

  private async continueLoopAsync(
    firstPromise: Promise<void>,
    node: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
    scopePushed: boolean,
  ): Promise<void> {
    const body = node.slots.body ?? [];
    try {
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
    } finally {
      if (scopePushed) {
        ctx.popScope();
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
        ctx.setTopScopeLocal(`${node.id}::index`, i);
        ctx.setTopScopeLocal('index', i);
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
    } finally {
      ctx.popScope();
    }
  }

  private async continueForEachAsync(
    firstPromise: Promise<void>,
    startIndex: number,
    snapshot: readonly RuntimeValue[],
    node: CommandNode,
    ctx: RuntimeContext,
    signal: AbortSignal,
  ): Promise<void> {
    const body = node.slots.body ?? [];
    try {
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

      for (let i = startIndex; i < snapshot.length; i++) {
        if (signal.aborted) throw new ExecutionAbortedError();
        ctx.incrementStep(node.id);
        const itemVal = snapshot[i] ?? 0;
        ctx.setTopScopeLocal(`${node.id}::item`, itemVal);
        ctx.setTopScopeLocal(`${node.id}::index`, i);
        ctx.setTopScopeLocal('item', itemVal);
        ctx.setTopScopeLocal('index', i);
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
    } finally {
      ctx.popScope();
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
      const enumResolved = resolveEnumMember(this.project.enums, arg[1]);
      if (enumResolved) return enumResolved.member.value;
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

  private requireStringArg(arg: ArgValue | null, nodeId: string): string {
    if (!arg || arg[0] !== 'String') {
      throw new ExecutionRuntimeError('文字列引数が未設定です。', nodeId);
    }
    return arg[1];
  }

  private requireSortOrderArg(arg: ArgValue | null, nodeId: string): SortOrder {
    if (!arg || arg[0] !== 'SortOrder') {
      throw new ExecutionRuntimeError('並び順が未設定です。', nodeId);
    }
    return arg[1];
  }

  private requireGamepadArg(arg: ArgValue | null, nodeId: string): GamepadButton {
    if (!arg || arg[0] !== 'Gamepad') {
      throw new ExecutionRuntimeError('ボタン引数が未設定です。', nodeId);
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
      case '^':
        raw = Math.pow(left, right);
        break;
    }
    return Number.isFinite(raw) ? raw : 0;
  }

  private createDefaultStructValue(structId: string | undefined, depth = 0): RuntimeStruct {
    const obj: RuntimeStruct = {};
    if (!structId || depth > 16) return obj;
    const def = (this.project.structs ?? []).find((s) => s.id === structId);
    if (!def) return obj;
    for (const f of def.fields) {
      if (f.varType === 'scalar') {
        obj[f.id] = 0;
      } else if (f.varType === 'struct') {
        obj[f.id] = this.createDefaultStructValue(f.structId, depth + 1);
      } else if (f.varType === 'array1d') {
        const len = Math.max(0, Math.min(1000, Math.trunc(f.initialLength ?? 0)));
        obj[f.id] = Array.from({ length: len }, () =>
          f.structId ? this.createDefaultStructValue(f.structId, depth + 1) : 0,
        );
      } else if (f.varType === 'array2d') {
        const rows = Math.max(0, Math.min(100, Math.trunc(f.initialRows ?? 0)));
        const cols = Math.max(0, Math.min(100, Math.trunc(f.initialCols ?? 0)));
        obj[f.id] = Array.from({ length: rows }, () =>
          Array.from({ length: cols }, () =>
            f.structId ? this.createDefaultStructValue(f.structId, depth + 1) : 0,
          ),
        );
      }
    }
    return obj;
  }

  private evaluateAnyArg(arg: ArgValue | null, ctx: RuntimeContext, nodeId: string): RuntimeValue {
    if (!arg) {
      throw new ExecutionRuntimeError('未設定の引数があります。', nodeId);
    }
    if (arg[0] === 'Number') {
      return Number.isFinite(arg[1]) ? arg[1] : 0;
    }
    if (arg[0] === 'Variable') {
      const enumResolved = resolveEnumMember(this.project.enums, arg[1]);
      if (enumResolved) return enumResolved.member.value;
      return cloneRuntimeValue(ctx.resolveValue(arg[1]));
    }
    throw new ExecutionRuntimeError('数値または変数ではない引数が指定されました。', nodeId);
  }

  private readNumberByPath(val: RuntimeValue, keyPath: string): number {
    let cur: RuntimeValue = val;
    if (keyPath) {
      for (const part of keyPath.split('.')) {
        if (!isRuntimeStruct(cur) || !(part in cur)) return 0;
        cur = cur[part] ?? 0;
      }
    }
    return typeof cur === 'number' && Number.isFinite(cur) ? cur : 0;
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