import type { CustomSprite } from '../domain/types.js';
import type { ProjectStore, StoreSnapshot } from '../state/project-store.js';
import { clearElement, el } from './dom-helpers.js';

/** 下端の浮遊「＋」ボタン(FAB)やフッター境界と重ならないための安全余白(px) */
const SCROLL_SAFE_BOTTOM_MARGIN = 84;
const SCROLL_SAFE_TOP_MARGIN = 8;

export interface SpriteManagerViewCallbacks {
  readonly onAddSprite: () => void;
  readonly onEditSprite: (spriteId: string) => void;
}

/**
 * オリジナル画像管理タブビュー（8×8ドット絵の一覧・並べ替え・編集・削除）
 */
export class SpriteManagerView {
  private readonly store: ProjectStore;
  private readonly containerEl: HTMLElement;
  private readonly callbacks: SpriteManagerViewCallbacks;
  private selectedSpriteId: string | null = null;
  private pendingEnsureVisibleSpriteId: string | null = null;

  constructor(options: {
    store: ProjectStore;
    containerEl: HTMLElement;
    callbacks: SpriteManagerViewCallbacks;
  }) {
    this.store = options.store;
    this.containerEl = options.containerEl;
    this.callbacks = options.callbacks;

    this.store.subscribe((snapshot) => {
      const sprites = snapshot.project.sprites ?? [];
      if (
        this.selectedSpriteId &&
        !sprites.some((s) => s.id === this.selectedSpriteId)
      ) {
        this.selectedSpriteId = null;
      }
      this.render(snapshot);
    });
    this.render(this.store.getSnapshot());
  }

  /**
   * 新規追加・変更後に該当画像を選択して画面内へスクロールします。
   */
  scrollToAndSelectSprite(spriteId: string): void {
    this.selectedSpriteId = spriteId;
    this.pendingEnsureVisibleSpriteId = spriteId;
    this.render(this.store.getSnapshot());
  }

  private render(snapshot: StoreSnapshot): void {
    clearElement(this.containerEl);
    const sprites = snapshot.project.sprites ?? [];
    const warnedSpriteIds = new Set(
      snapshot.diagnostics
        .filter((d) => d.target === 'sprite' && d.spriteId)
        .map((d) => d.spriteId as string),
    );

    const header = el(
      'div',
      { className: 'slot-header' },
      el('span', undefined, `オリジナル画像 (${sprites.length})`),
      el(
        'button',
        {
          className: 'slot-add-btn',
          type: 'button',
          onClick: () => this.callbacks.onAddSprite(),
        },
        '＋ 画像を追加',
      ),
    );
    this.containerEl.appendChild(header);

    if (sprites.length === 0) {
      this.containerEl.appendChild(
        el(
          'div',
          { className: 'empty-hint' },
          'オリジナル画像がありません。右下の「＋」ボタンから追加できます。',
        ),
      );
    } else {
      for (let i = 0; i < sprites.length; i++) {
        const sp = sprites[i];
        if (!sp) continue;
        this.containerEl.appendChild(
          this.renderSpriteRow(
            sp,
            i,
            sprites.length,
            warnedSpriteIds.has(sp.id),
          ),
        );
      }
    }

    if (this.pendingEnsureVisibleSpriteId) {
      const targetId = this.pendingEnsureVisibleSpriteId;
      this.pendingEnsureVisibleSpriteId = null;
      this.ensureSpriteVisible(targetId);
    }
  }

  private renderSpriteRow(
    sprite: CustomSprite,
    index: number,
    totalCount: number,
    hasWarning: boolean,
  ): HTMLElement {
    const isSelected = this.selectedSpriteId === sprite.id;
    const wrap = el('div', { className: 'cmd-node-wrap' });

    const preview = document.createElement('canvas');
    preview.width = 32;
    preview.height = 32;
    preview.className = 'sprite-manager-preview';
    this.drawPreview(preview, sprite.pixels);

    const row = el(
      'div',
      {
        className: `cmd-row${isSelected ? ' is-selected' : ''}${hasWarning ? ' is-has-warning' : ''}`,
        dataset: { spriteId: sprite.id },
        onClick: () => {
          this.selectedSpriteId = isSelected ? null : sprite.id;
          this.render(this.store.getSnapshot());
        },
      },
      preview,
      el('span', { className: 'cmd-title' }, sprite.name || '(名称未設定)'),
    );
    wrap.appendChild(row);

    if (isSelected) {
      const toolbar = el(
        'div',
        { className: 'row-toolbar' },
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            disabled: index === 0,
            onClick: () => {
              this.pendingEnsureVisibleSpriteId = sprite.id;
              this.moveSprite(index, -1);
            },
          },
          '▲ 上へ',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            disabled: index >= totalCount - 1,
            onClick: () => {
              this.pendingEnsureVisibleSpriteId = sprite.id;
              this.moveSprite(index, 1);
            },
          },
          '▼ 下へ',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            onClick: () => {
              this.callbacks.onEditSprite(sprite.id);
            },
          },
          '✎ 変更',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn is-danger',
            type: 'button',
            onClick: () => {
              this.selectedSpriteId = null;
              this.store.deleteCustomSpriteById(sprite.id);
            },
          },
          '✖ 削除',
        ),
      );
      wrap.appendChild(toolbar);
    }

    return wrap;
  }

  private drawPreview(
    canvas: HTMLCanvasElement,
    pixels: readonly number[],
  ): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const cellW = canvas.width / 8;
    const cellH = canvas.height / 8;
    ctx.fillStyle = '#FFFFFF';
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        if (pixels[y * 8 + x] === 1) {
          ctx.fillRect(x * cellW, y * cellH, cellW, cellH);
        }
      }
    }
  }

  private moveSprite(index: number, dir: -1 | 1): void {
    const targetIdx = index + dir;
    this.store.dispatch((prev) => {
      const list = [...(prev.sprites ?? [])];
      if (targetIdx < 0 || targetIdx >= list.length) return prev;
      const item = list[index];
      if (!item) return prev;
      list.splice(index, 1);
      list.splice(targetIdx, 0, item);
      return { ...prev, sprites: list };
    });
  }

  private ensureSpriteVisible(spriteId: string): void {
    requestAnimationFrame(() => {
      const targetRow = this.containerEl.querySelector<HTMLElement>(
        `[data-sprite-id="${CSS.escape(spriteId)}"]`,
      );
      if (!targetRow) return;

      const scrollParent = this.getScrollContainer();
      if (!scrollParent) {
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }

      const pRect = scrollParent.getBoundingClientRect();
      const rowRect = targetRow.getBoundingClientRect();

      const nextEl = targetRow.nextElementSibling;
      const toolbarRect =
        nextEl instanceof HTMLElement && nextEl.classList.contains('row-toolbar')
          ? nextEl.getBoundingClientRect()
          : null;

      const itemTop = rowRect.top;
      const itemBottom = toolbarRect ? toolbarRect.bottom : rowRect.bottom;

      const safeTop = pRect.top + SCROLL_SAFE_TOP_MARGIN;
      const safeBottom = pRect.bottom - SCROLL_SAFE_BOTTOM_MARGIN;

      if (itemTop < safeTop) {
        scrollParent.scrollBy({
          top: itemTop - safeTop,
          behavior: 'smooth',
        });
      } else if (itemBottom > safeBottom) {
        const neededDown = itemBottom - safeBottom;
        const maxDownWithoutClippingTop = Math.max(0, itemTop - safeTop);
        scrollParent.scrollBy({
          top: Math.min(neededDown, maxDownWithoutClippingTop),
          behavior: 'smooth',
        });
      }
    });
  }

  private getScrollContainer(): HTMLElement | null {
    const style = window.getComputedStyle(this.containerEl);
    if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
      return this.containerEl;
    }
    let parent = this.containerEl.parentElement;
    while (parent) {
      const ps = window.getComputedStyle(parent);
      if (ps.overflowY === 'auto' || ps.overflowY === 'scroll') {
        return parent;
      }
      parent = parent.parentElement;
    }
    return null;
  }
}
