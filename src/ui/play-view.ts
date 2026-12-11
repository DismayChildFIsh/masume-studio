import type { GamepadButton, Project } from '../domain/types.js';
import { BOARD_GRID_SIZE } from '../engine/board-state.js';
import {
  GameRunner,
  type RunnerErrorInfo,
  type RunnerStatus,
} from '../engine/game-runner.js';
import { encodeProjectToHash, MAX_SHARE_BYTES, shareProjectUrl } from '../io/url-share.js';
import { CanvasRenderer } from '../renderer/canvas-renderer.js';
import { clearElement, el } from './dom-helpers.js';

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

  constructor(options: {
    screenEl: HTMLElement;
    headerEl: HTMLElement;
    canvasEl: HTMLCanvasElement;
    padEl: HTMLElement;
    callbacks: PlayViewCallbacks;
  }) {
    this.screenEl = options.screenEl;
    this.headerEl = options.headerEl;
    this.canvasEl = options.canvasEl;
    this.padEl = options.padEl;
    this.callbacks = options.callbacks;

    this.renderer = new CanvasRenderer(this.canvasEl);
    this.runner = new GameRunner({
      onRender: (board) => this.renderer.render(board),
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
    this.screenEl.hidden = false;
    this.clearPadVisualState();
    void this.runner.start(project);
  }

  /**
   * ゲームを停止し、プレイ画面を閉じます。
   */
  close(): void {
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