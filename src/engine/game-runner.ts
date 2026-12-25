import type { CommandNode, GamepadButton, Project } from '../domain/types.js';
import { BoardState } from './board-state.js';
import { CommandInterpreter } from './interpreter.js';
import {
  ExecutionAbortedError,
  ExecutionRuntimeError,
  RuntimeContext,
  type RuntimeValue,
  type RuntimeStruct,
} from './runtime-context.js';

/** ゲーム実行状態 */
export type RunnerStatus = 'idle' | 'running' | 'paused';

/** 実行時エラー通知ペイロード */
export interface RunnerErrorInfo {
  readonly nodeId: string;
  readonly message: string;
}

/** 30FPS 固定フレーム間隔（約33.333ms） */
const FRAME_INTERVAL_MS = 1000 / 30;

/**
 * ゲーム全体の30FPSループ・イベント発火・ポーズ/停止・入力エッジ検出を司るランナー
 *
 * 設計意図:
 * - 実行開始時に受け取る `Project` は不変スナップショットとして読み取り専用で扱います。
 * - 変数値は `globals` マップに複製して保持するため、ゲームを何度実行してもエディタ側の
 *   プロジェクト初期値は汚染されません。
 */
export class GameRunner {
  private status: RunnerStatus = 'idle';
  private project: Project | null = null;
  private board = new BoardState();
  private globals = new Map<string, RuntimeValue>();
  private interpreter: CommandInterpreter | null = null;
  private abortController: AbortController | null = null;

  private rafId: number | null = null;
  private lastFrameTime = 0;
  private lastUpdateTime: number | null = null;
  private accumulatorMs = 0;
  private isUpdateEventRunning = false;

  /** 押しっぱなし連発を防ぐための現在押下中ボタン集合 */
  private readonly pressedButtons = new Set<GamepadButton>();

  private readonly onRender: (board: BoardState) => void;
  private readonly onStatusChange: (status: RunnerStatus) => void;
  private readonly onError: (error: RunnerErrorInfo) => void;

  constructor(callbacks: {
    onRender: (board: BoardState) => void;
    onStatusChange?: (status: RunnerStatus) => void;
    onError: (error: RunnerErrorInfo) => void;
  }) {
    this.onRender = callbacks.onRender;
    this.onStatusChange = callbacks.onStatusChange ?? (() => {});
    this.onError = callbacks.onError;
  }

  getStatus(): RunnerStatus {
    return this.status;
  }

  getBoard(): BoardState {
    return this.board;
  }

  /**
   * プロジェクトの実行を開始します。
   * 仕様: 「開始」イベント直後に30FPSの「画面更新」ループが始動します。
   */
  async start(project: Project): Promise<void> {
    this.stop();

    this.project = project;
    this.board = new BoardState();
    const structs = project.structs ?? [];
    const makeDefaultStruct = (
      sid: string | undefined,
      depth = 0,
      initialFields?: Readonly<Record<string, number>>,
    ): RuntimeStruct => {
      const obj: RuntimeStruct = {};
      if (!sid || depth > 16) return obj;
      const def = structs.find((s) => s.id === sid);
      if (!def) return obj;
      for (const f of def.fields) {
        if (f.varType === 'scalar') {
          const initVal = depth === 0 && initialFields ? initialFields[f.id] : undefined;
          obj[f.id] = typeof initVal === 'number' && Number.isFinite(initVal) ? initVal : 0;
        } else if (f.varType === 'struct') {
          obj[f.id] = makeDefaultStruct(f.structId, depth + 1);
        } else if (f.varType === 'array1d') {
          const flen = Math.max(0, Math.min(1000, Math.trunc(f.initialLength ?? 0)));
          obj[f.id] = Array.from({ length: flen }, () =>
            f.structId ? makeDefaultStruct(f.structId, depth + 1) : 0,
          );
        } else if (f.varType === 'array2d') {
          const frows = Math.max(0, Math.min(100, Math.trunc(f.initialRows ?? 0)));
          const fcols = Math.max(0, Math.min(100, Math.trunc(f.initialCols ?? 0)));
          obj[f.id] = Array.from({ length: frows }, () =>
            Array.from({ length: fcols }, () =>
              f.structId ? makeDefaultStruct(f.structId, depth + 1) : 0,
            ),
          );
        }
      }
      return obj;
    };

    this.globals = new Map(
      project.variables.map((v): [string, RuntimeValue] => {
        if (v.varType === 'struct') {
          return [v.id, makeDefaultStruct(v.structId, 0, v.initialFields)];
        }
        if (v.varType === 'array1d') {
          const len = Math.max(0, Math.min(10000, Math.trunc(v.initialLength ?? 0)));
          return [
            v.id,
            Array.from({ length: len }, () =>
              v.structId ? makeDefaultStruct(v.structId) : 0,
            ),
          ];
        }
        if (v.varType === 'array2d') {
          const rows = Math.max(0, Math.min(1000, Math.trunc(v.initialRows ?? 0)));
          const rawCols = Math.max(0, Math.min(1000, Math.trunc(v.initialCols ?? 0)));
          const cols = rows > 0 && rows * rawCols > 10000 ? Math.floor(10000 / rows) : rawCols;
          return [
            v.id,
            Array.from({ length: rows }, () =>
              Array.from({ length: cols }, () =>
                v.structId ? makeDefaultStruct(v.structId) : 0,
              ),
            ),
          ];
        }
        return [v.id, v.initial];
      }),
    );
    this.pressedButtons.clear();
    this.isUpdateEventRunning = false;
    this.accumulatorMs = 0;
    this.lastUpdateTime = null;

    const controller = new AbortController();
    this.abortController = controller;

    this.interpreter = new CommandInterpreter({
      project,
      board: this.board,
      isPaused: () => this.status === 'paused',
      onBoardUpdated: () => this.onRender(this.board),
      isButtonPressed: (btn) => this.pressedButtons.has(btn),
    });

    this.setStatus('running');
    this.onRender(this.board);

    // 1. 「開始」イベントを上から順に実行
    const startEvents = this.getTopEvents('start');
    for (const ev of startEvents) {
      if (controller.signal.aborted) return;
      const ok = await this.runEventSafely(ev, undefined, controller.signal);
      if (!ok) return;
    }

    // 2. 開始イベント中に停止されていなければ 30FPS ループを開始
    if (!controller.signal.aborted && this.status !== 'idle') {
      this.lastFrameTime = performance.now();
      this.scheduleNextTick();
    }
  }

  /** 一時停止（タイマーと画面更新ループを停止） */
  pause(): void {
    if (this.status !== 'running') return;
    this.setStatus('paused');
    this.lastUpdateTime = null;
    this.releaseAllInputs();
  }

  /** 再開 */
  resume(): void {
    if (this.status !== 'paused') return;
    this.lastFrameTime = performance.now();
    this.setStatus('running');
  }

  /** 完全停止（待機中イベントをAbortSignalで即中断し、入力を全解除） */
  stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.isUpdateEventRunning = false;
    this.lastUpdateTime = null;
    this.releaseAllInputs();
    this.interpreter = null;
    this.project = null;
    if (this.status !== 'idle') {
      this.setStatus('idle');
    }
  }

  /**
   * 盤面タップ入力を処理します（実行中かつ非一時停止時のみ有効）。
   * 固有変数 X, Y に 0〜15 の整数座標を渡して全「タップ」イベントを実行します。
   */
  handleBoardTap(x: number, y: number): void {
    if (this.status !== 'running' || !this.abortController) return;
    const clampedX = Math.max(0, Math.min(15, Math.floor(x)));
    const clampedY = Math.max(0, Math.min(15, Math.floor(y)));

    const locals = new Map<string, number>([
      ['X', clampedX],
      ['Y', clampedY],
    ]);
    const signal = this.abortController.signal;

    for (const ev of this.getTopEvents('tap')) {
      void this.runEventSafely(ev, locals, signal);
    }
  }

  /**
   * ゲームパッド／キーボードの押下エッジを処理します。
   * 仕様: 押された瞬間に1回実行（押しっぱなし連発なし）。
   */
  pressButton(button: GamepadButton): void {
    if (this.status !== 'running' || !this.abortController) return;
    if (this.pressedButtons.has(button)) return;
    this.pressedButtons.add(button);

    const signal = this.abortController.signal;
    for (const ev of this.getTopEvents('gamepad')) {
      const targetArg = ev.arguments[0];
      if (targetArg && targetArg[0] === 'Gamepad' && targetArg[1] === button) {
        void this.runEventSafely(ev, undefined, signal);
      }
    }
  }

  /** ボタン離上 */
  releaseButton(button: GamepadButton): void {
    this.pressedButtons.delete(button);
  }

  /** ウィンドウのフォーカス喪失時などに全押下状態を解除します */
  releaseAllInputs(): void {
    this.pressedButtons.clear();
  }

  // ==========================================================================
  // 内部ループ・エラーハンドリング
  // ==========================================================================

  private setStatus(next: RunnerStatus): void {
    this.status = next;
    this.onStatusChange(next);
  }

  private getTopEvents(commandId: 'start' | 'tap' | 'gamepad' | 'update'): readonly CommandNode[] {
    if (!this.project) return [];
    return this.project.commands.filter((c) => c.commandId === commandId);
  }

  private scheduleNextTick(): void {
    this.rafId = requestAnimationFrame((now) => this.onFrame(now));
  }

  private onFrame(now: number): void {
    if (this.status === 'idle' || !this.abortController) return;

    const delta = Math.max(0, now - this.lastFrameTime);
    this.lastFrameTime = now;

    if (this.status === 'running') {
      // 端数時間は次フレームへ持ち越し（最大3フレーム分までに丸めてスパイク防止）
      this.accumulatorMs = Math.min(
        this.accumulatorMs + delta,
        FRAME_INTERVAL_MS * 3,
      );

      if (this.accumulatorMs >= FRAME_INTERVAL_MS) {
        this.accumulatorMs -= FRAME_INTERVAL_MS;
        this.triggerUpdateEvents();
      }
    }

    this.scheduleNextTick();
  }

  private triggerUpdateEvents(): void {
    // 仕様: 前回処理が未完了のフレームはスキップ
    if (this.isUpdateEventRunning || !this.abortController) return;

    const updateEvents = this.getTopEvents('update');
    if (updateEvents.length === 0) return;

    const now = performance.now();
    const dt =
      this.lastUpdateTime === null
        ? 0
        : Math.min(0.2, Math.max(0, (now - this.lastUpdateTime) / 1000));
    this.lastUpdateTime = now;
    const locals = new Map<string, RuntimeValue>([['dt', dt]]);

    const signal = this.abortController.signal;
    this.isUpdateEventRunning = true;

    void (async () => {
      try {
        for (const ev of updateEvents) {
          if (signal.aborted || this.status === 'idle') break;
          const ok = await this.runEventSafely(ev, locals, signal);
          if (!ok) break;
        }
      } finally {
        this.isUpdateEventRunning = false;
      }
    })();
  }

  getGlobals(): ReadonlyMap<string, RuntimeValue> {
    return this.globals;
  }

  private async runEventSafely(
    eventNode: CommandNode,
    locals: ReadonlyMap<string, RuntimeValue> | undefined,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!this.interpreter) return false;
    const ctx = new RuntimeContext(this.globals, locals);

    try {
      await this.interpreter.executeEvent(eventNode, ctx, signal);
      return true;
    } catch (err) {
      if (err instanceof ExecutionAbortedError) {
        return false;
      }
      if (err instanceof ExecutionRuntimeError) {
        // 仕様: 制限超過や実行時エラー発生時はゲームループ停止と押下キー全解除を行い、原因箇所を通知
        this.stop();
        this.onError({
          nodeId: err.nodeId,
          message: err.message,
        });
        return false;
      }
      this.stop();
      this.onError({
        nodeId: eventNode.id,
        message: err instanceof Error ? err.message : '予期しない実行エラーが発生しました。',
      });
      return false;
    }
  }
}
