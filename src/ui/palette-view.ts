import { createDefaultCommandNode } from '../domain/tree-ops.js';
import type {
  CommandCategory,
  CommandId,
  CommandSpec,
  SlotKey,
} from '../domain/types.js';
import {
  CommandRegistry,
  type OriginalCallSpec,
  type PlacementContext,
} from '../master/commands/index.js';
import type { ProjectStore, StoreSnapshot } from '../state/project-store.js';
import { clearElement, el } from './dom-helpers.js';
import type { EditorTabId } from './header-view.js';

const CATEGORY_LABELS: Readonly<Record<CommandCategory, string>> = {
  event: 'イベント',
  sprite: '画像',
  calc: '計算',
  array: '配列',
  control: '制御',
  original: 'オリジナル',
};

export interface PaletteViewCallbacks {
  readonly getPlacementContext: (parentId: string | null) => PlacementContext;
  readonly onPlayRequested: () => void;
  readonly onPlayBlockedByErrors: () => void;
  readonly onAddVariableRequested: () => void;
  readonly onAddSpriteRequested: () => void;
}

/**
 * 画面下部のフッター・クイック追加バー・FAB（＋ボタン）・コマンド選択ボトムシートを管理するビュー
 *
 * 学習用解説（Observer パターンによるモード連動）:
 * `ProjectStore` の状態変化を購読し、通常時は緑色の「▶ プレイ」ボタン＋クイック追加バー、
 * コピー選択時は「キャンセル / 確定」、ペースト時は「完了」へとフッターを自動切り替えします。
 */
export class PaletteView {
  private readonly store: ProjectStore;
  private readonly footerEl: HTMLElement;
  private readonly fabEl: HTMLButtonElement;
  private readonly paletteRootEl: HTMLElement;
  private readonly callbacks: PaletteViewCallbacks;

  private activeTab: EditorTabId = 'commands';
  private isSheetOpen = false;
  private targetParentId: string | null = null;
  private targetSlotKey: SlotKey | null = null;
  private targetInsertIndex: number | undefined = undefined;
  private selectedCategory: CommandCategory = 'event';

  constructor(options: {
    store: ProjectStore;
    footerEl: HTMLElement;
    fabEl: HTMLButtonElement;
    paletteRootEl: HTMLElement;
    callbacks: PaletteViewCallbacks;
  }) {
    this.store = options.store;
    this.footerEl = options.footerEl;
    this.fabEl = options.fabEl;
    this.paletteRootEl = options.paletteRootEl;
    this.callbacks = options.callbacks;

    this.fabEl.addEventListener('click', () => {
      if (this.activeTab === 'variables') {
        this.callbacks.onAddVariableRequested();
        return;
      }
      if (this.activeTab === 'sprites') {
        this.callbacks.onAddSpriteRequested();
        return;
      }
      this.openPicker(null, null, undefined);
    });

    this.store.subscribe((snapshot) => {
      this.renderFooterAndFab(snapshot);
    });

    this.renderFooterAndFab(this.store.getSnapshot());
  }

  setActiveTab(tab: EditorTabId): void {
    this.activeTab = tab;
    this.renderFooterAndFab(this.store.getSnapshot());
  }

  openPicker(
    parentId: string | null,
    slotKey: SlotKey | null,
    insertIndex?: number,
  ): void {
    this.targetParentId = parentId;
    this.targetSlotKey = slotKey;
    this.targetInsertIndex = insertIndex;
    this.isSheetOpen = true;

    const ctx = this.callbacks.getPlacementContext(parentId);
    this.selectedCategory = ctx.isTopLevel ? 'event' : 'sprite';
    this.renderBottomSheet();
  }

  closePicker(): void {
    this.isSheetOpen = false;
    clearElement(this.paletteRootEl);
  }

  private renderFooterAndFab(snapshot: StoreSnapshot): void {
    const showFab = snapshot.mode.showFab && this.activeTab !== 'issues';
    this.fabEl.hidden = !showFab;

    clearElement(this.footerEl);
    const footerConfig = snapshot.mode.getFooterConfig();

    if (footerConfig.kind === 'copy') {
      this.footerEl.append(
        el(
          'button',
          {
            className: 'footer-btn-secondary',
            type: 'button',
            onClick: () => this.store.cancelMode(),
          },
          'キャンセル',
        ),
        el(
          'button',
          {
            className: 'footer-btn-primary',
            type: 'button',
            disabled: !footerConfig.canConfirm,
            onClick: () => this.store.confirmCopyMode(),
          },
          `確定 (${footerConfig.selectedCount}件)`,
        ),
      );
      return;
    }

    if (footerConfig.kind === 'paste') {
      this.footerEl.append(
        el(
          'button',
          {
            className: 'footer-btn-secondary',
            type: 'button',
            onClick: () => this.store.cancelMode(),
          },
          `ペースト完了 (${footerConfig.clipboardCount}件)`,
        ),
      );
      return;
    }

    // 通常モード：クイック追加バー ＋ 緑の「▶ プレイ」ボタン
    const quickBar = this.renderQuickBar(snapshot);
    const playBtn = el(
      'button',
      {
        className: 'footer-play-btn',
        type: 'button',
        onClick: () => {
          if (!snapshot.canPlay) {
            this.callbacks.onPlayBlockedByErrors();
            return;
          }
          this.callbacks.onPlayRequested();
        },
      },
      '▶ プレイ',
    );

    this.footerEl.append(quickBar, playBtn);
  }

  private renderQuickBar(snapshot: StoreSnapshot): HTMLElement {
    const bar = el('div', { className: 'footer-quick-bar' });
    const selectedId = snapshot.selectedNodeId;

    if (!selectedId) {
      const quickTop: { id: CommandId; label: string }[] = [
        { id: 'start', label: '＋開始' },
        { id: 'update', label: '＋画面更新' },
        { id: 'tap', label: '＋タップ' },
      ];
      for (const item of quickTop) {
        bar.appendChild(
          el(
            'button',
            {
              className: 'quick-chip',
              type: 'button',
              onClick: () => {
                const node = createDefaultCommandNode(item.id, snapshot.project);
                this.store.insertNewCommand(node, null, null);
              },
            },
            item.label,
          ),
        );
      }
      return bar;
    }

    const quickNested: { id: CommandId; label: string }[] = [
      { id: 'show', label: '＋画像表示' },
      { id: 'if', label: '＋もし' },
      { id: 'wait', label: '＋待つ' },
    ];
    for (const item of quickNested) {
      bar.appendChild(
        el(
          'button',
          {
            className: 'quick-chip',
            type: 'button',
            onClick: () => {
              this.insertAtSelectedContext(item.id);
            },
          },
          item.label,
        ),
      );
    }

    return bar;
  }

  private insertAtSelectedContext(commandId: CommandId): void {
    const snapshot = this.store.getSnapshot();
    const selId = snapshot.selectedNodeId;
    if (!selId) return;

    const findParentSlot = (
      list: readonly typeof snapshot.project.commands[number][],
      pId: string | null,
      sKey: SlotKey | null,
    ): { parentId: string | null; slotKey: SlotKey | null; index: number } | null => {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!c) continue;
        if (c.id === selId) {
          if (c.slots.body !== undefined) {
            return { parentId: c.id, slotKey: 'body', index: c.slots.body.length };
          }
          return { parentId: pId, slotKey: sKey, index: i + 1 };
        }
        if (c.slots.body) {
          const found = findParentSlot(c.slots.body, c.id, 'body');
          if (found) return found;
        }
        if (c.slots.elseBody) {
          const found = findParentSlot(c.slots.elseBody, c.id, 'elseBody');
          if (found) return found;
        }
      }
      return null;
    };

    const target = findParentSlot(snapshot.project.commands, null, null);
    if (!target || target.parentId === null) return;

    const node = createDefaultCommandNode(commandId, snapshot.project);
    this.store.insertNewCommand(
      node,
      target.parentId,
      target.slotKey,
      target.index,
    );
  }

  private renderBottomSheet(): void {
    clearElement(this.paletteRootEl);
    if (!this.isSheetOpen) return;

    const snapshot = this.store.getSnapshot();
    const ctx = this.callbacks.getPlacementContext(this.targetParentId);
    const availableBuiltins = CommandRegistry.getAvailableBuiltinSpecs(ctx);
    const originalCalls = ctx.isTopLevel
      ? []
      : CommandRegistry.getOriginalCallSpecs(snapshot.project);

    const categories: CommandCategory[] = [];
    const order: CommandCategory[] = [
      'event',
      'sprite',
      'calc',
      'array',
      'control',
      'original',
    ];
    for (const cat of order) {
      const hasBuiltin = availableBuiltins.some((s) => s.category === cat);
      const hasOrig = cat === 'original' && originalCalls.length > 0;
      if (hasBuiltin || hasOrig) {
        categories.push(cat);
      }
    }

    if (!categories.includes(this.selectedCategory) && categories[0]) {
      this.selectedCategory = categories[0];
    }

    const backdrop = el('div', {
      className: 'sheet-backdrop',
      onClick: (ev) => {
        if (ev.target === backdrop) this.closePicker();
      },
    });

    const sheet = el('div', { className: 'bottom-sheet' });
    sheet.appendChild(
      el(
        'div',
        { className: 'sheet-header' },
        el(
          'span',
          undefined,
          ctx.isTopLevel ? 'イベント・定義を追加' : 'コマンドを追加',
        ),
        el(
          'button',
          {
            className: 'icon-btn',
            type: 'button',
            ariaLabel: '閉じる',
            onClick: () => this.closePicker(),
          },
          '✖',
        ),
      ),
    );

    const catBar = el('div', { className: 'sheet-categories' });
    for (const cat of categories) {
      catBar.appendChild(
        el(
          'button',
          {
            className: `cat-tab${this.selectedCategory === cat ? ' is-active' : ''}`,
            type: 'button',
            onClick: () => {
              this.selectedCategory = cat;
              this.renderBottomSheet();
            },
          },
          CATEGORY_LABELS[cat],
        ),
      );
    }
    sheet.appendChild(catBar);

    const grid = el('div', { className: 'sheet-grid' });
    const filteredBuiltins = availableBuiltins.filter(
      (s) => s.category === this.selectedCategory,
    );

    for (const spec of filteredBuiltins) {
      grid.appendChild(this.renderBuiltinPickBtn(spec));
    }

    if (this.selectedCategory === 'original') {
      for (const callSpec of originalCalls) {
        grid.appendChild(this.renderOriginalCallPickBtn(callSpec));
      }
    }

    sheet.appendChild(grid);
    backdrop.appendChild(sheet);
    this.paletteRootEl.appendChild(backdrop);
  }

  private renderBuiltinPickBtn(spec: CommandSpec): HTMLButtonElement {
    return el(
      'button',
      {
        className: 'cmd-pick-btn',
        type: 'button',
        onClick: () => this.pickCommand(spec.id),
      },
      el('span', { className: 'cmd-pick-name' }, spec.name),
      el('span', { className: 'cmd-pick-desc' }, spec.description),
    );
  }

  private renderOriginalCallPickBtn(spec: OriginalCallSpec): HTMLButtonElement {
    return el(
      'button',
      {
        className: 'cmd-pick-btn',
        type: 'button',
        onClick: () => this.pickCommand(spec.commandId),
      },
      el(
        'span',
        { className: 'cmd-pick-name' },
        spec.returnCount > 0 ? `${spec.name} [R]` : spec.name,
      ),
      el(
        'span',
        { className: 'cmd-pick-desc' },
        spec.params.length > 0
          ? `引数：${spec.params.map((p) => p.name).join('、')}`
          : '引数：なし',
      ),
    );
  }

  private pickCommand(commandId: CommandId): void {
    const project = this.store.getSnapshot().project;
    const node = createDefaultCommandNode(commandId, project);
    this.store.insertNewCommand(
      node,
      this.targetParentId,
      this.targetSlotKey,
      this.targetInsertIndex,
    );
    this.closePicker();
  }
}
