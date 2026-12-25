import type { GamepadButton, Project } from '../domain/types.js';
import { BOARD_GRID_SIZE } from '../engine/board-state.js';
import {
  GameRunner,
  type RunnerErrorInfo,
  type RunnerStatus,
} from '../engine/game-runner.js';
import { encodeProjectToHash, MAX_SHARE_BYTES, shareProjectUrl } from '../io/url-share.js';
import { isRuntimeStruct, type RuntimeValue } from '../engine/runtime-context.js';
import { CanvasRenderer } from '../renderer/canvas-renderer.js';
import { clearElement, el } from './dom-helpers.js';
import { WatchModal } from './watch-modal.js';

export interface PlayViewCallbacks {
  readonly onExitPlay: () => void;
  readonly onShowRuntimeError: (error: RunnerErrorInfo) => void;
  readonly onNotifyMessage: (title: string, message: string) => void;
  readonly onOpenHelp?: () => void;
}

const KEY_TO_BUTTON: Readonly<Record<string, GamepadButton>> = {
  ArrowUp: 'Up',
  KeyW: 'Up',
  ArrowDown: 'Down',
  KeyS: 'Down',
  ArrowLeft: 'Left',
  KeyA: 'Left',
  ArrowRight: 'Right',
  KeyD: 'Right',
  KeyJ: 'A',
  KeyZ: 'A',
  KeyK: 'B',
  KeyX: 'B',
};

/**
 * プレイ画面ビュー（128×128 Canvas・仮想パッド・キーボード入力・再生制御）
 */
export class PlayView {
  private readonly screenEl: HTMLElement;
  private readonly headerEl: HTMLElement;
  private readonly canvasEl: HTMLCanvasElement;
  private readonly padEl: HTMLElement;
  private readonly callbacks: PlayViewCallbacks;

  private readonly renderer: CanvasRenderer;
  private readonly runner: GameRunner;
  private currentProject: Project | null = null;
  private runnerStatus: RunnerStatus = 'idle';

  private activeDpadPointerId: number | null = null;
  private activeDpadDir: GamepadButton | null = null;
  private dpadBtnEls = new Map<GamepadButton, HTMLElement>();

  private readonly activeAbPointers = new Map<number, GamepadButton>();
  private abBtnEls = new Map<GamepadButton, HTMLButtonElement>();

  private readonly watchModal: WatchModal;
  private readonly watchOverlayEl: HTMLElement;
  private readonly watchOverlayHandleEl: HTMLElement;
  private readonly watchOverlayBodyEl: HTMLElement;
  private readonly watchOverlayResizeEl: HTMLElement;
  private readonly watchStageEl: HTMLElement;
  private readonly watchedVarIds = new Set<string>();
  private readonly watchItemValEls = new Map<string, HTMLElement>();
  private watchItemKey = '';
  private watchRafId: number | null = null;
  private lastWatchTick = 0;

  constructor(options: {
    screenEl: HTMLElement;
    headerEl: HTMLElement;
    canvasEl: HTMLCanvasElement;
    padEl: HTMLElement;
    modalRootEl: HTMLElement;
    callbacks: PlayViewCallbacks;
  }) {
    this.screenEl = options.screenEl;
    this.headerEl = options.headerEl;
    this.canvasEl = options.canvasEl;
    this.padEl = options.padEl;
    this.callbacks = options.callbacks;

    this.watchModal = new WatchModal(options.modalRootEl);
    this.watchOverlayHandleEl = el(
      'div',
      { className: 'watch-overlay-handle', ariaLabel: 'ウォッチリストを移動' },
      el('span', { className: 'watch-overlay-grip' }, '⋮⋮'),
      el('span', { className: 'watch-overlay-title' }, 'ウォッチリスト'),
    );
    this.watchOverlayBodyEl = el('div', { className: 'watch-overlay-body' });
    this.watchOverlayResizeEl = el(
      'div',
      { className: 'watch-overlay-resize', ariaLabel: 'サイズ変更' },
      '◢',
    );
    this.watchOverlayEl = el(
      'div',
      { className: 'watch-overlay', hidden: true },
      this.watchOverlayHandleEl,
      this.watchOverlayBodyEl,
      this.watchOverlayResizeEl,
    );
    this.watchStageEl =
      (this.canvasEl.closest('.play-stage') as HTMLElement | null) ?? this.screenEl;
    this.watchStageEl.appendChild(this.watchOverlayEl);
    this.bindWatchOverlayInteractions();

    this.renderer = new CanvasRenderer(this.canvasEl);
    this.runner = new GameRunner({
      onRender: (board) => {
        this.renderer.render(board);
        this.renderWatchOverlay();
      },
      onStatusChange: (status) => {
        this.runnerStatus = status;
        this.renderHeader();
      },
      onError: (err) => {
        this.clearPadVisualState();
        this.callbacks.onShowRuntimeError(err);
      },
    });

    this.bindCanvasTap();
    this.buildVirtualPad();
    this.bindKeyboardAndFocusGuards();
    this.renderHeader();
  }

  /**
   * 指定されたプロジェクトでプレイ画面を開き、ゲームを実行開始します。
   */
  openAndStart(project: Project): void {
    this.currentProject = project;
    const validVarIds = new Set(project.variables.map((v) => v.id));
    for (const id of [...this.watchedVarIds]) {
      if (!validVarIds.has(id)) this.watchedVarIds.delete(id);
    }
    this.renderer.setCustomSprites(project.sprites);
    this.screenEl.hidden = false;
    this.clearPadVisualState();
    this.renderHeader();
    this.renderWatchOverlay();
    this.syncWatchLoop();
    void this.runner.start(project);
  }

  /**
   * ゲームを停止し、プレイ画面を閉じます。
   */
  close(): void {
    this.watchModal.close();
    this.stopWatchLoop();
    this.watchOverlayEl.hidden = true;
    this.runner.stop();
    this.clearPadVisualState();
    this.screenEl.hidden = true;
  }

  private renderHeader(): void {
    clearElement(this.headerEl);
    const isPaused = this.runnerStatus === 'paused';
    const isIdle = this.runnerStatus === 'idle';

    const leftGroup = el(
      'div',
      { className: 'header-group' },
      el(
        'button',
        {
          className: 'icon-btn',
          type: 'button',
          ariaLabel: 'エディタへ戻る',
          onClick: () => {
            this.close();
            this.callbacks.onExitPlay();
          },
        },
        '← 戻る',
      ),
    );

    const centerGroup = el(
      'div',
      { className: 'header-group play-header-center' },
      el(
        'button',
        {
          className: 'icon-btn play-restart-btn',
          type: 'button',
          ariaLabel: '最初からやり直す',
          disabled: this.currentProject === null,
          onClick: () => {
            if (!this.currentProject) return;
            this.clearPadVisualState();
            void this.runner.start(this.currentProject);
          },
        },
        '↻',
        el('span', { className: 'play-restart-label' }, 'リスタート'),
      ),
    );

    const rightGroup = el(
      'div',
      { className: 'header-group' },
      el(
        'button',
        {
          className: 'icon-btn',
          type: 'button',
          ariaLabel: isIdle ? '再生' : isPaused ? '再開' : '一時停止',
          onClick: () => {
            if (isIdle && this.currentProject) {
              void this.runner.start(this.currentProject);
            } else if (isPaused) {
              this.runner.resume();
            } else {
              this.runner.pause();
            }
          },
        },
        isIdle || isPaused ? '▶' : 'Ⅱ',
      ),
      el(
        'button',
        {
          className: `icon-btn${this.renderer.isGridVisible() ? ' is-active' : ''}`,
          type: 'button',
          ariaLabel: 'グリッド表示',
          onClick: () => {
            this.renderer.setGridVisible(!this.renderer.isGridVisible());
            this.renderer.render(this.runner.getBoard());
            this.renderHeader();
          },
        },
        '▦',
      ),
      el(
        'button',
        {
          className: `icon-btn${this.watchedVarIds.size > 0 ? ' is-active' : ''}`,
          type: 'button',
          ariaLabel: '変数ウォッチ',
          onClick: () => this.openWatchModal(),
        },
        '👁',
      ),
      el(
        'button',
        {
          className: 'icon-btn',
          type: 'button',
          ariaLabel: '共有',
          onClick: () => void this.handleShare(),
        },
        '🔗',
      ),
      el(
        'button',
        {
          className: 'icon-btn',
          type: 'button',
          ariaLabel: 'ヘルプ',
          onClick: () => this.callbacks.onOpenHelp?.(),
        },
        '？',
      ),
    );

    this.headerEl.append(leftGroup, centerGroup, rightGroup);
  }

  private openWatchModal(): void {
    if (!this.currentProject) return;
    this.watchModal.open({
      project: this.currentProject,
      getGlobals: () => this.runner.getGlobals(),
      watchedIds: this.watchedVarIds,
      onToggleWatch: (varId) => {
        if (this.watchedVarIds.has(varId)) {
          this.watchedVarIds.delete(varId);
        } else {
          this.watchedVarIds.add(varId);
        }
        this.renderWatchOverlay();
        this.renderHeader();
        this.syncWatchLoop();
      },
      onClose: () => {
        this.renderWatchOverlay();
        this.syncWatchLoop();
      },
    });
  }

  private syncWatchLoop(): void {
    if (this.screenEl.hidden || this.watchedVarIds.size === 0) {
      this.stopWatchLoop();
      return;
    }
    if (this.watchRafId !== null) return;
    const tick = (now: number): void => {
      if (this.screenEl.hidden || this.watchedVarIds.size === 0) {
        this.watchRafId = null;
        return;
      }
      if (now - this.lastWatchTick >= 100) {
        this.lastWatchTick = now;
        this.renderWatchOverlay();
      }
      this.watchRafId = requestAnimationFrame(tick);
    };
    this.lastWatchTick = performance.now();
    this.watchRafId = requestAnimationFrame(tick);
  }

  private stopWatchLoop(): void {
    if (this.watchRafId !== null) {
      cancelAnimationFrame(this.watchRafId);
      this.watchRafId = null;
    }
  }

  private bindWatchOverlayInteractions(): void {
    // 1. タイトルバーのドラッグでフロート全体を移動（ヘッダー下のステージ内）
    let moveState: {
      pointerId: number;
      startX: number;
      startY: number;
      originLeft: number;
      originTop: number;
    } | null = null;

    this.watchOverlayHandleEl.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const stageRect = this.watchStageEl.getBoundingClientRect();
      const rect = this.watchOverlayEl.getBoundingClientRect();
      moveState = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        originLeft: rect.left - stageRect.left,
        originTop: rect.top - stageRect.top,
      };
      this.watchOverlayHandleEl.setPointerCapture(ev.pointerId);
    });

    this.watchOverlayHandleEl.addEventListener('pointermove', (ev) => {
      if (!moveState || ev.pointerId !== moveState.pointerId) return;
      ev.preventDefault();
      const stageRect = this.watchStageEl.getBoundingClientRect();
      const rect = this.watchOverlayEl.getBoundingClientRect();
      const maxLeft = Math.max(0, stageRect.width - rect.width);
      const maxTop = Math.max(0, stageRect.height - rect.height);
      const nextLeft = Math.max(
        0,
        Math.min(maxLeft, moveState.originLeft + (ev.clientX - moveState.startX)),
      );
      const nextTop = Math.max(
        0,
        Math.min(maxTop, moveState.originTop + (ev.clientY - moveState.startY)),
      );
      this.watchOverlayEl.style.left = `${nextLeft}px`;
      this.watchOverlayEl.style.top = `${nextTop}px`;
    });

    const endMove = (ev: PointerEvent): void => {
      if (!moveState || ev.pointerId !== moveState.pointerId) return;
      try {
        this.watchOverlayHandleEl.releasePointerCapture(ev.pointerId);
      } catch {
        // 既に解除済みなら無視
      }
      moveState = null;
    };
    this.watchOverlayHandleEl.addEventListener('pointerup', endMove);
    this.watchOverlayHandleEl.addEventListener('pointercancel', endMove);

    // 2. 右下ハンドルのドラッグでフロートサイズを変更
    let resizeState: {
      pointerId: number;
      startX: number;
      startY: number;
      originW: number;
      originH: number;
      originLeft: number;
      originTop: number;
    } | null = null;

    this.watchOverlayResizeEl.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const stageRect = this.watchStageEl.getBoundingClientRect();
      const rect = this.watchOverlayEl.getBoundingClientRect();
      resizeState = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        originW: rect.width,
        originH: rect.height,
        originLeft: rect.left - stageRect.left,
        originTop: rect.top - stageRect.top,
      };
      this.watchOverlayResizeEl.setPointerCapture(ev.pointerId);
    });

    this.watchOverlayResizeEl.addEventListener('pointermove', (ev) => {
      if (!resizeState || ev.pointerId !== resizeState.pointerId) return;
      ev.preventDefault();
      const stageRect = this.watchStageEl.getBoundingClientRect();
      const minW = 120;
      const minH = 56;
      const maxW = Math.max(minW, stageRect.width - resizeState.originLeft);
      const maxH = Math.max(minH, stageRect.height - resizeState.originTop);
      const nextW = Math.max(
        minW,
        Math.min(maxW, resizeState.originW + (ev.clientX - resizeState.startX)),
      );
      const nextH = Math.max(
        minH,
        Math.min(maxH, resizeState.originH + (ev.clientY - resizeState.startY)),
      );
      this.watchOverlayEl.style.width = `${nextW}px`;
      this.watchOverlayEl.style.height = `${nextH}px`;
    });

    const endResize = (ev: PointerEvent): void => {
      if (!resizeState || ev.pointerId !== resizeState.pointerId) return;
      try {
        this.watchOverlayResizeEl.releasePointerCapture(ev.pointerId);
      } catch {
        // 既に解除済みなら無視
      }
      resizeState = null;
    };
    this.watchOverlayResizeEl.addEventListener('pointerup', endResize);
    this.watchOverlayResizeEl.addEventListener('pointercancel', endResize);

    // オーバーレイ上のタップが裏の盤面タップへ漏れないようにする
    this.watchOverlayEl.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
    });
  }

  private formatWatchOverlayValue(
    varType: string | undefined,
    val: RuntimeValue | undefined,
    structId?: string,
    enumId?: string,
  ): string {
    const structs = this.currentProject?.structs;
    const enums = this.currentProject?.enums;
    const fmtNum = (n: number): string => {
      if (!Number.isFinite(n)) return String(n);
      return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
    };
    const fmtEnum = (n: number, eid?: string): string => {
      if (eid && enums) {
        const en = enums.find((e) => e.id === eid);
        const mem = en?.members.find((m) => Object.is(m.value, n));
        if (mem) return `${mem.name.trim() || 'メンバ'}(${fmtNum(n)})`;
      }
      return fmtNum(n);
    };
    const fmtAny = (item: RuntimeValue | undefined, sid?: string, eid?: string): string => {
      if (typeof item === 'number') return fmtEnum(item, eid);
      if (isRuntimeStruct(item)) {
        const def = sid ? structs?.find((s) => s.id === sid) : undefined;
        const parts = Object.entries(item).map(([k, v]) => {
          const field = def?.fields.find((f) => f.id === k);
          const label = field ? (field.name.trim() || k) : k;
          return `${label}:${fmtAny(v, field?.structId, field?.enumId)}`;
        });
        return `{${parts.join(',')}}`;
      }
      if (Array.isArray(item)) {
        return `[${item.map((x) => fmtAny(x, sid, eid)).join(',')}]`;
      }
      return '0';
    };
    if (varType === 'enum') {
      return typeof val === 'number' ? fmtEnum(val, enumId) : '0';
    }
    if (varType === 'struct') {
      return fmtAny(val, structId);
    }
    if (varType === 'array1d') {
      const arr = Array.isArray(val) ? val : [];
      return `[${arr.map((n) => fmtAny(n, structId, enumId)).join(',')}]`;
    }
    if (varType === 'array2d') {
      const mat = Array.isArray(val) ? val : [];
      if (mat.length === 0) return '[]';
      return mat
        .map((row) =>
          Array.isArray(row)
            ? `[${row.map((n) => fmtAny(n, structId)).join(',')}]`
            : '[]',
        )
        .join('\n');
    }
    return typeof val === 'number' ? fmtNum(val) : '0';
  }

  private renderWatchOverlay(): void {
    if (
      this.screenEl.hidden ||
      !this.currentProject ||
      this.watchedVarIds.size === 0
    ) {
      this.watchOverlayEl.hidden = true;
      return;
    }

    const watchedVars = this.currentProject.variables.filter((v) =>
      this.watchedVarIds.has(v.id),
    );
    if (watchedVars.length === 0) {
      this.watchOverlayEl.hidden = true;
      return;
    }

    const nextKey = watchedVars
      .map((v) => `${v.id}:${v.name}:${v.varType ?? 'scalar'}`)
      .join('|');

    if (nextKey !== this.watchItemKey) {
      this.watchItemKey = nextKey;
      this.watchItemValEls.clear();
      clearElement(this.watchOverlayBodyEl);
      for (const v of watchedVars) {
        const is2d = v.varType === 'array2d';
        const valEl = el('span', {
          className: `watch-overlay-val${is2d ? ' is-matrix' : ''}`,
        });
        this.watchItemValEls.set(v.id, valEl);
        this.watchOverlayBodyEl.appendChild(
          el(
            'div',
            { className: `watch-overlay-item${is2d ? ' is-matrix' : ''}` },
            el('span', { className: 'watch-overlay-name' }, `${v.name || '(無名)'}:`),
            valEl,
          ),
        );
      }
    }

    const globals = this.runner.getGlobals();
    for (const v of watchedVars) {
      const valEl = this.watchItemValEls.get(v.id);
      if (!valEl) continue;
      const nextText = this.formatWatchOverlayValue(v.varType, globals.get(v.id), v.structId, v.enumId);
      if (valEl.textContent !== nextText) {
        valEl.textContent = nextText;
      }
    }
    this.watchOverlayEl.hidden = false;
  }

  private bindCanvasTap(): void {
    this.canvasEl.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      const rect = this.canvasEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const relX = (ev.clientX - rect.left) / rect.width;
      const relY = (ev.clientY - rect.top) / rect.height;
      const gridX = Math.max(
        0,
        Math.min(BOARD_GRID_SIZE - 1, Math.floor(relX * BOARD_GRID_SIZE)),
      );
      const gridY = Math.max(
        0,
        Math.min(BOARD_GRID_SIZE - 1, Math.floor(relY * BOARD_GRID_SIZE)),
      );
      this.runner.handleBoardTap(gridX, gridY);
    });
  }

  private buildVirtualPad(): void {
    clearElement(this.padEl);
    this.dpadBtnEls.clear();
    this.abBtnEls.clear();

    const dpadArea = el('div', { className: 'dpad-area' });
    const upEl = el('div', { className: 'dpad-btn dpad-up' }, '▲');
    const leftEl = el('div', { className: 'dpad-btn dpad-left' }, '◀');
    const centerEl = el('div', { className: 'dpad-center' });
    const rightEl = el('div', { className: 'dpad-btn dpad-right' }, '▶');
    const downEl = el('div', { className: 'dpad-btn dpad-down' }, '▼');

    this.dpadBtnEls.set('Up', upEl);
    this.dpadBtnEls.set('Left', leftEl);
    this.dpadBtnEls.set('Right', rightEl);
    this.dpadBtnEls.set('Down', downEl);

    dpadArea.append(upEl, leftEl, centerEl, rightEl, downEl);

    const resolveDirection = (
      ev: PointerEvent,
    ): GamepadButton | null => {
      const rect = dpadArea.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = ev.clientX - cx;
      const dy = ev.clientY - cy;
      if (dx * dx + dy * dy < 100) return null;
      if (Math.abs(dx) > Math.abs(dy)) {
        return dx > 0 ? 'Right' : 'Left';
      }
      return dy > 0 ? 'Down' : 'Up';
    };

    const updateDpadDirection = (nextDir: GamepadButton | null): void => {
      if (nextDir === this.activeDpadDir) return;
      if (this.activeDpadDir) {
        this.dpadBtnEls.get(this.activeDpadDir)?.classList.remove('is-pressed');
        this.runner.releaseButton(this.activeDpadDir);
      }
      this.activeDpadDir = nextDir;
      if (nextDir) {
        this.dpadBtnEls.get(nextDir)?.classList.add('is-pressed');
        this.runner.pressButton(nextDir);
      }
    };

    dpadArea.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      if (this.activeDpadPointerId !== null) return;
      this.activeDpadPointerId = ev.pointerId;
      dpadArea.setPointerCapture(ev.pointerId);
      updateDpadDirection(resolveDirection(ev));
    });

    dpadArea.addEventListener('pointermove', (ev) => {
      if (ev.pointerId !== this.activeDpadPointerId) return;
      ev.preventDefault();
      updateDpadDirection(resolveDirection(ev));
    });

    const endDpad = (ev: PointerEvent): void => {
      if (ev.pointerId !== this.activeDpadPointerId) return;
      this.activeDpadPointerId = null;
      updateDpadDirection(null);
    };
    dpadArea.addEventListener('pointerup', endDpad);
    dpadArea.addEventListener('pointercancel', endDpad);

    const abArea = el('div', { className: 'ab-area' });
    const btnB = this.createAbButton('B', 'ab-btn ab-btn-b');
    const btnA = this.createAbButton('A', 'ab-btn ab-btn-a');
    abArea.append(btnB, btnA);

    this.padEl.append(dpadArea, abArea);
  }

  private createAbButton(
    button: 'A' | 'B',
    className: string,
  ): HTMLButtonElement {
    const btnEl = el('button', { className, type: 'button' }, button);
    this.abBtnEls.set(button, btnEl);

    btnEl.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.activeAbPointers.set(ev.pointerId, button);
      btnEl.setPointerCapture(ev.pointerId);
      btnEl.classList.add('is-pressed');
      this.runner.pressButton(button);
    });

    const releaseAb = (ev: PointerEvent): void => {
      if (!this.activeAbPointers.has(ev.pointerId)) return;
      this.activeAbPointers.delete(ev.pointerId);
      btnEl.classList.remove('is-pressed');
      this.runner.releaseButton(button);
    };

    btnEl.addEventListener('pointerup', releaseAb);
    btnEl.addEventListener('pointercancel', releaseAb);
    return btnEl;
  }

  private bindKeyboardAndFocusGuards(): void {
    window.addEventListener('keydown', (ev) => {
      if (this.screenEl.hidden) return;
      const mapped = KEY_TO_BUTTON[ev.code];
      if (!mapped) return;
      ev.preventDefault();
      this.setVisualButtonPressed(mapped, true);
      this.runner.pressButton(mapped);
    });

    window.addEventListener('keyup', (ev) => {
      const mapped = KEY_TO_BUTTON[ev.code];
      if (!mapped) return;
      this.setVisualButtonPressed(mapped, false);
      this.runner.releaseButton(mapped);
    });

    window.addEventListener('blur', () => {
      this.clearPadVisualState();
      this.runner.releaseAllInputs();
    });
  }

  private setVisualButtonPressed(btn: GamepadButton, pressed: boolean): void {
    const dEl = this.dpadBtnEls.get(btn);
    if (dEl) dEl.classList.toggle('is-pressed', pressed);
    const aEl = this.abBtnEls.get(btn);
    if (aEl) aEl.classList.toggle('is-pressed', pressed);
  }

  private clearPadVisualState(): void {
    this.activeDpadPointerId = null;
    this.activeDpadDir = null;
    this.activeAbPointers.clear();
    for (const elBtn of this.dpadBtnEls.values()) {
      elBtn.classList.remove('is-pressed');
    }
    for (const elBtn of this.abBtnEls.values()) {
      elBtn.classList.remove('is-pressed');
    }
  }

  private async handleShare(): Promise<void> {
    if (!this.currentProject) return;
    const encoded = await encodeProjectToHash(this.currentProject);
    if (encoded.isOverLimit) {
      this.callbacks.onNotifyMessage(
        'URL共有の上限超過',
        `データサイズが ${encoded.byteLength} B となり、上限（${MAX_SHARE_BYTES} B）を超えています。エディタのメニュー「保存」をご利用ください。`,
      );
      return;
    }
    const baseUrl = window.location.href.split('#')[0] ?? window.location.href;
    const shareUrl = `${baseUrl}${encoded.hash}`;
    const outcome = await shareProjectUrl(shareUrl);
    if (outcome.method === 'clipboard') {
      this.callbacks.onNotifyMessage(
        '共有URLをコピーしました',
        'クリップボードにゲームの共有URLをコピーしました。',
      );
    } else if (outcome.method === 'manual') {
      this.callbacks.onNotifyMessage('共有URL', outcome.url);
    }
  }
}