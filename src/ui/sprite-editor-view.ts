import { generateId } from '../domain/tree-ops.js';
import type { CustomSprite } from '../domain/types.js';
import { clearElement, el } from './dom-helpers.js';

/**
 * 8×8白黒ドット絵エディタビュー
 *
 * 機能:
 * - 8×8グリッドのタップ／ドラッグによる2値ドット描画（0=黒透明 / 1=純白）
 * - 左右反転・上下反転・全クリア
 * - 新規オリジナル画像の追加および既存オリジナル画像の変更保存
 */
export class SpriteEditorView {
  private readonly modalRootEl: HTMLElement;
  private readonly onSave: (sprite: CustomSprite, isEdit: boolean) => void;
  private workingPixels = new Uint8Array(64);
  private editingId: string | null = null;
  private editingName = 'オリジナル1';
  private isDrawing = false;
  private drawValue: 0 | 1 = 1;
  private boundEndDraw: (() => void) | null = null;

  constructor(options: {
    modalRootEl: HTMLElement;
    onSave: (sprite: CustomSprite, isEdit: boolean) => void;
  }) {
    this.modalRootEl = options.modalRootEl;
    this.onSave = options.onSave;
  }

  open(existingSprites: readonly CustomSprite[], targetSpriteId?: string): void {
    const existing = targetSpriteId
      ? existingSprites.find((s) => s.id === targetSpriteId)
      : undefined;

    if (existing) {
      this.editingId = existing.id;
      this.editingName = existing.name;
      this.workingPixels = new Uint8Array(64);
      for (let i = 0; i < 64; i++) {
        this.workingPixels[i] = existing.pixels[i] === 1 ? 1 : 0;
      }
    } else {
      this.editingId = null;
      this.editingName = `オリジナル${existingSprites.length + 1}`;
      this.workingPixels = new Uint8Array(64);
    }
    this.render();
  }

  close(): void {
    this.isDrawing = false;
    if (this.boundEndDraw) {
      window.removeEventListener('pointerup', this.boundEndDraw);
      window.removeEventListener('pointercancel', this.boundEndDraw);
      this.boundEndDraw = null;
    }
    this.modalRootEl.hidden = true;
    clearElement(this.modalRootEl);
  }

  private render(): void {
    if (this.boundEndDraw) {
      window.removeEventListener('pointerup', this.boundEndDraw);
      window.removeEventListener('pointercancel', this.boundEndDraw);
      this.boundEndDraw = null;
    }
    clearElement(this.modalRootEl);
    this.modalRootEl.hidden = false;

    const card = el('div', { className: 'modal-card' });
    card.appendChild(
      el(
        'div',
        { className: 'sheet-header' },
        el(
          'span',
          undefined,
          this.editingId ? 'オリジナル画像を変更' : 'オリジナル画像を追加',
        ),
        el(
          'button',
          {
            className: 'icon-btn',
            type: 'button',
            ariaLabel: '閉じる',
            onClick: () => this.close(),
          },
          '✖',
        ),
      ),
    );

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 50;
    nameInput.value = this.editingName;
    nameInput.placeholder = '画像名';
    nameInput.style.minHeight = '40px';
    nameInput.style.padding = '6px 10px';
    nameInput.addEventListener('input', () => {
      this.editingName = nameInput.value.slice(0, 50);
    });
    card.appendChild(nameInput);

    // 8×8インタラクティブグリッド
    const grid = document.createElement('div');
    grid.style.display = 'grid';
    grid.style.gridTemplateColumns = 'repeat(8, 1fr)';
    grid.style.gap = '2px';
    grid.style.width = '256px';
    grid.style.height = '256px';
    grid.style.margin = '0 auto';
    grid.style.background = '#334155';
    grid.style.padding = '2px';
    grid.style.touchAction = 'none';

    const cellEls: HTMLDivElement[] = [];
    const syncCells = (): void => {
      for (let i = 0; i < 64; i++) {
        const cell = cellEls[i];
        if (!cell) continue;
        cell.style.background =
          this.workingPixels[i] === 1 ? '#FFFFFF' : '#000000';
      }
    };

    for (let i = 0; i < 64; i++) {
      const cell = document.createElement('div');
      cell.dataset['idx'] = String(i);
      cell.style.cursor = 'pointer';
      cell.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        this.isDrawing = true;
        this.drawValue = this.workingPixels[i] === 1 ? 0 : 1;
        this.workingPixels[i] = this.drawValue;
        syncCells();
      });
      cellEls.push(cell);
      grid.appendChild(cell);
    }

    grid.addEventListener('pointermove', (ev) => {
      if (!this.isDrawing) return;
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      if (target instanceof HTMLElement && target.dataset['idx'] !== undefined) {
        const idx = Number(target.dataset['idx']);
        if (Number.isInteger(idx) && idx >= 0 && idx < 64) {
          this.workingPixels[idx] = this.drawValue;
          syncCells();
        }
      }
    });

    this.boundEndDraw = (): void => {
      this.isDrawing = false;
    };
    window.addEventListener('pointerup', this.boundEndDraw);
    window.addEventListener('pointercancel', this.boundEndDraw);

    syncCells();
    card.appendChild(grid);

    // 反転・クリア操作ボタン
    const tools = el(
      'div',
      { className: 'row-toolbar' },
      el(
        'button',
        {
          className: 'row-tool-btn',
          type: 'button',
          onClick: () => {
            this.flipHorizontal();
            syncCells();
          },
        },
        '左右反転',
      ),
      el(
        'button',
        {
          className: 'row-tool-btn',
          type: 'button',
          onClick: () => {
            this.flipVertical();
            syncCells();
          },
        },
        '上下反転',
      ),
      el(
        'button',
        {
          className: 'row-tool-btn is-danger',
          type: 'button',
          onClick: () => {
            this.workingPixels.fill(0);
            syncCells();
          },
        },
        'クリア',
      ),
    );
    card.appendChild(tools);

    // 追加・保存ボタン
    card.appendChild(
      el(
        'button',
        {
          className: 'footer-btn-primary',
          type: 'button',
          onClick: () => {
            const isEdit = this.editingId !== null;
            const id = this.editingId ?? `sp_${generateId()}`;
            const safeName = this.editingName.trim() || 'オリジナル画像';
            const sprite: CustomSprite = {
              id,
              name: safeName,
              pixels: Array.from(this.workingPixels),
            };
            this.close();
            this.onSave(sprite, isEdit);
          },
        },
        this.editingId ? '保存' : '追加',
      ),
    );

    this.modalRootEl.onclick = (ev) => {
      if (ev.target === this.modalRootEl) this.close();
    };
    this.modalRootEl.appendChild(card);
  }

  private flipHorizontal(): void {
    const next = new Uint8Array(64);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        next[y * 8 + (7 - x)] = this.workingPixels[y * 8 + x] ?? 0;
      }
    }
    this.workingPixels = next;
  }

  private flipVertical(): void {
    const next = new Uint8Array(64);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        next[(7 - y) * 8 + x] = this.workingPixels[y * 8 + x] ?? 0;
      }
    }
    this.workingPixels = next;
  }
}
