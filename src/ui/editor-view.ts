import {
  findNodeLocation,
  getAvailableVariables,
  resolveEnumMember,
  resolveVarRef,
} from '../domain/tree-ops.js';
import type {
  ArgValue,
  CommandNode,
  CommandParamSpec,
  Diagnostic,
  Project,
  ScopedVariableInfo,
  SlotKey,
} from '../domain/types.js';
import { CommandRegistry } from '../master/commands/index.js';
import { SpriteCatalog } from '../master/sprites/index.js';
import { SpriteRasterizer } from '../renderer/sprite-rasterizer.js';
import { CopySelectModeState, PasteModeState } from '../state/editor-modes.js';
import type { ProjectStore, StoreSnapshot } from '../state/project-store.js';
import { clearElement, el } from './dom-helpers.js';

export interface EditorViewCallbacks {
  readonly onOpenAddModal: (
    parentId: string | null,
    slotKey: SlotKey | null,
    insertIndex?: number,
  ) => void;
  readonly onOpenArgModal: (
    node: CommandNode,
    argIndex: number,
    paramSpec: CommandParamSpec,
    ancestors: readonly CommandNode[],
  ) => void;
  readonly onOpenReturnTargetModal: (
    node: CommandNode,
    targetIndex: number,
    ancestors: readonly CommandNode[],
  ) => void;
  readonly onOpenDefineModal: (defineNode: CommandNode) => void;
  readonly onOpenLocalVarsModal: (containerNode: CommandNode) => void;
}

/** 下端の浮遊「＋」ボタン(FAB)やフッター境界と重ならないための安全余白(px) */
const SCROLL_SAFE_BOTTOM_MARGIN = 84;
const SCROLL_SAFE_TOP_MARGIN = 8;

/**
 * コマンドツリーエディタビュー
 *
 * 学習用解説（Observer パターンと単方向データフロー）:
 * EditorView は `store.subscribe(...)` で状態変化を受け取り、コマンドツリーを描画します。
 * 引数変更・並べ替え・削除などの操作は直接 DOM を書き換えず、すべて `store` へ依頼し、
 * ストアからの通知を受けて再描画する単方向データフローになっています。
 */
export class EditorView {
  private readonly store: ProjectStore;
  private readonly containerEl: HTMLElement;
  private readonly callbacks: EditorViewCallbacks;
  private readonly rasterizer: SpriteRasterizer;
  private showArgumentNames: boolean;
  private showButtonNames: boolean;
  private flashedNodeId: string | null = null;

  /** 新規追加・上下移動時に画面外へ出たノードを可視領域へスクロールさせるための追跡状態 */
  private lastTotalNodeCount = 0;
  private pendingEnsureAdded = false;
  private pendingEnsureVisibleId: string | null = null;
  private pendingAnchorNodeId: string | null = null;

  constructor(options: {
    store: ProjectStore;
    containerEl: HTMLElement;
    showArgumentNames: boolean;
    showButtonNames?: boolean;
    rasterizer?: SpriteRasterizer;
    callbacks: EditorViewCallbacks;
  }) {
    this.store = options.store;
    this.containerEl = options.containerEl;
    this.showArgumentNames = options.showArgumentNames;
    this.showButtonNames = options.showButtonNames ?? true;
    this.rasterizer = options.rasterizer ?? new SpriteRasterizer();
    this.callbacks = options.callbacks;

    this.lastTotalNodeCount = this.countAllNodes(
      this.store.getSnapshot().project.commands,
    );

    // ストア変更を購読して自動再描画
    this.store.subscribe((snapshot, reason) => {
      const currentCount = this.countAllNodes(snapshot.project.commands);
      if (reason === 'reset') {
        this.pendingEnsureAdded = false;
        this.pendingEnsureVisibleId = null;
      } else if (reason === 'project' && currentCount > this.lastTotalNodeCount) {
        // insertNewCommand は project 更新直後に selection 通知で新ノードIDへ切り替わるため、
        // ここではフラグだけ立てて古い selectedNodeId に誤反応しないようにする
        this.pendingEnsureAdded = true;
      } else if (reason === 'project' && currentCount < this.lastTotalNodeCount) {
        this.pendingEnsureAdded = false;
      }
      this.lastTotalNodeCount = currentCount;

      this.render(snapshot);

      if (this.pendingEnsureVisibleId) {
        const targetId = this.pendingEnsureVisibleId;
        this.pendingEnsureVisibleId = null;
        this.ensureNodeVisible(targetId);
      } else if (
        reason === 'selection' &&
        this.pendingEnsureAdded &&
        snapshot.selectedNodeId
      ) {
        this.pendingEnsureAdded = false;
        this.ensureNodeVisible(snapshot.selectedNodeId);
      }
    });

    this.render(this.store.getSnapshot());
  }

  setShowArgumentNames(show: boolean): void {
    this.showArgumentNames = show;
    this.render(this.store.getSnapshot());
  }

  setShowButtonNames(show: boolean): void {
    this.showButtonNames = show;
    this.render(this.store.getSnapshot());
  }

  private formatActionLabel(symbol: string, label: string): string {
    return this.showButtonNames ? `${symbol} ${label}` : symbol;
  }

  /**
   * 問題タブや実行時エラー、オリジナルコマンド「参照」から該当コマンドへ移動・選択・強調表示します。
   */
  scrollToAndHighlightNode(nodeId: string): void {
    this.flashedNodeId = nodeId;
    this.store.focusNodeWithAncestors(nodeId);

    requestAnimationFrame(() => {
      const target = this.containerEl.querySelector<HTMLElement>(
        `[data-node-id="${CSS.escape(nodeId)}"]`,
      );
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      setTimeout(() => {
        if (this.flashedNodeId === nodeId) {
          this.flashedNodeId = null;
          target?.classList.remove('is-error-flash');
        }
      }, 2400);
    });
  }

  /**
   * 指定されたコマンド行および直下の行ツールバーが、スクロール領域の表示範囲
   * （右下FABやフッターに隠れない安全領域）に収まるようスクロールします。
   */
  private ensureNodeVisible(nodeId: string): void {
    requestAnimationFrame(() => {
      const targetRow = this.containerEl.querySelector<HTMLElement>(
        `[data-node-id="${CSS.escape(nodeId)}"]`,
      );
      if (!targetRow) return;

      const scrollParent = this.getScrollContainer();
      if (!scrollParent) {
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }

      const pRect = scrollParent.getBoundingClientRect();
      const rowRect = targetRow.getBoundingClientRect();

      // 直下に選択行ツールバー（.row-toolbar）が出ている場合はその下端までを含めて可視判定する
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
    return this.containerEl.parentElement;
  }

  private countAllNodes(nodes: readonly CommandNode[]): number {
    let total = 0;
    for (const node of nodes) {
      total += 1;
      if (node.slots.body) total += this.countAllNodes(node.slots.body);
      if (node.slots.elseBody) total += this.countAllNodes(node.slots.elseBody);
    }
    return total;
  }

  private render(snapshot: StoreSnapshot): void {
    this.rasterizer.setCustomSprites(snapshot.project.sprites);
    const scrollParent = this.getScrollContainer();
    const prevScrollTop = scrollParent ? scrollParent.scrollTop : 0;
    const anchorId = this.pendingAnchorNodeId;
    this.pendingAnchorNodeId = null;

    let prevAnchorTop: number | null = null;
    if (anchorId) {
      const prevAnchorEl = this.containerEl.querySelector<HTMLElement>(
        `[data-node-id="${CSS.escape(anchorId)}"]`,
      );
      if (prevAnchorEl) {
        prevAnchorTop = prevAnchorEl.getBoundingClientRect().top;
      }
    }

    if (snapshot.project.commands.length === 0) {
      clearElement(this.containerEl);
      this.containerEl.appendChild(
        el(
          'div',
          { className: 'empty-hint' },
          'まだコマンドがありません。右下の「＋」ボタンからイベント（開始・タップ等）を追加してください。',
        ),
      );
      return;
    }

    const diagMap = this.groupDiagnosticsByNode(snapshot.diagnostics);
    const copyState =
      snapshot.mode instanceof CopySelectModeState ? snapshot.mode : null;
    const autoCopyDescendants = copyState
      ? copyState.getAutoSelectedDescendantIds(snapshot.project)
      : new Set<string>();

    const rootList = this.renderCommandList(
      snapshot.project.commands,
      null,
      null,
      [],
      snapshot,
      diagMap,
      copyState,
      autoCopyDescendants,
    );
    this.containerEl.replaceChildren(rootList);

    if (scrollParent) {
      scrollParent.scrollTop = prevScrollTop;
      if (anchorId && prevAnchorTop !== null) {
        const nextAnchorEl = this.containerEl.querySelector<HTMLElement>(
          `[data-node-id="${CSS.escape(anchorId)}"]`,
        );
        if (nextAnchorEl) {
          const delta = nextAnchorEl.getBoundingClientRect().top - prevAnchorTop;
          if (delta !== 0) {
            scrollParent.scrollTop += delta;
          }
        }
      }
    }
  }

  private groupDiagnosticsByNode(
    diagnostics: readonly Diagnostic[],
  ): Map<string, Diagnostic[]> {
    const map = new Map<string, Diagnostic[]>();
    for (const d of diagnostics) {
      if (!d.nodeId) continue;
      let list = map.get(d.nodeId);
      if (!list) {
        list = [];
        map.set(d.nodeId, list);
      }
      list.push(d);
    }
    return map;
  }

  private renderCommandList(
    nodes: readonly CommandNode[],
    parentId: string | null,
    slotKey: SlotKey | null,
    ancestors: readonly CommandNode[],
    snapshot: StoreSnapshot,
    diagMap: ReadonlyMap<string, readonly Diagnostic[]>,
    copyState: CopySelectModeState | null,
    autoCopyDescendants: ReadonlySet<string>,
  ): HTMLElement {
    const listWrap = el('div', { className: 'cmd-list' });

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node) continue;

      const nodeWrap = el('div', { className: 'cmd-node-wrap' });
      const row = this.renderCommandRow(
        node,
        ancestors,
        snapshot,
        diagMap.get(node.id) ?? [],
        copyState,
        autoCopyDescendants,
      );
      nodeWrap.appendChild(row);

      if (
        snapshot.mode.kind === 'normal' &&
        snapshot.selectedNodeId === node.id
      ) {
        nodeWrap.appendChild(
          this.renderRowToolbar(node, parentId, slotKey, i, nodes.length),
        );
      }

      const hasBody = node.slots.body !== undefined;
      const isExpanded = snapshot.expandedIds.has(node.id);
      if (hasBody && isExpanded) {
        const nextAncestors = [...ancestors, node];
        nodeWrap.appendChild(
          this.renderSlotContainer(
            node,
            'body',
            this.getSlotLabel(node, 'body'),
            node.slots.body ?? [],
            nextAncestors,
            snapshot,
            diagMap,
            copyState,
            autoCopyDescendants,
          ),
        );

        if (node.commandId === 'if' || node.commandId === 'if_button') {
          nodeWrap.appendChild(
            this.renderSlotContainer(
              node,
              'elseBody',
              'そうでなければ',
              node.slots.elseBody ?? [],
              nextAncestors,
              snapshot,
              diagMap,
              copyState,
              autoCopyDescendants,
            ),
          );
        }
      }

      listWrap.appendChild(nodeWrap);
    }

    return listWrap;
  }

  private renderCommandRow(
    node: CommandNode,
    ancestors: readonly CommandNode[],
    snapshot: StoreSnapshot,
    nodeDiags: readonly Diagnostic[],
    copyState: CopySelectModeState | null,
    autoCopyDescendants: ReadonlySet<string>,
  ): HTMLElement {
    const isSelected = snapshot.selectedNodeId === node.id;
    const hasError = nodeDiags.some((d) => d.severity === 'error');
    const hasWarn = !hasError && nodeDiags.some((d) => d.severity === 'warning');
    const isFlashed = this.flashedNodeId === node.id;

    let copyClasses = '';
    if (copyState) {
      const selectable = copyState.isSelectable(node.id, snapshot.project);
      const checked =
        copyState.selectedIds.has(node.id) || autoCopyDescendants.has(node.id);
      if (checked) copyClasses += ' is-copy-checked';
      else if (!selectable) copyClasses += ' is-copy-disabled';
    }

    const row = el('div', {
      className:
        'cmd-row' +
        (isSelected ? ' is-selected' : '') +
        (hasError ? ' is-has-error' : hasWarn ? ' is-has-warning' : '') +
        (isFlashed ? ' is-error-flash' : '') +
        copyClasses,
      dataset: { nodeId: node.id },
      onClick: () => {
        this.store.tapCommandRow(node.id);
      },
    });

    if (node.slots.body !== undefined) {
      const expanded = snapshot.expandedIds.has(node.id);
      row.appendChild(
        el(
          'button',
          {
            className: 'cmd-toggle-btn',
            type: 'button',
            ariaLabel: expanded ? '折りたたむ' : '展開する',
            onClick: (ev) => {
              ev.stopPropagation();
              this.pendingAnchorNodeId = node.id;
              this.store.toggleExpand(node.id);
            },
          },
          expanded ? '▼' : '▶',
        ),
      );
    }

    if (copyState) {
      const checked =
        copyState.selectedIds.has(node.id) || autoCopyDescendants.has(node.id);
      row.appendChild(
        el(
          'span',
          { className: `cmd-check-box${checked ? ' is-checked' : ''}` },
          checked ? '✓' : '',
        ),
      );
    }

    const { title, hasReturnBadge, returnCount } = this.getCommandDisplayMeta(
      node,
      snapshot.project,
    );
    row.appendChild(el('span', { className: 'cmd-title' }, title));
    if (hasReturnBadge) {
      row.appendChild(el('span', { className: 'cmd-badge-r' }, 'R'));
    }

    const enclosingDefine = ancestors.find((a) => a.commandId === 'define');
    const paramSpecs = CommandRegistry.resolveParams(
      node,
      snapshot.project,
      enclosingDefine,
      ancestors,
    );
    const argAncestors =
      node.commandId === 'loop' ? [...ancestors, node] : ancestors;
    const availableVars = getAvailableVariables(snapshot.project, argAncestors);
    const varMap = new Map(availableVars.map((v) => [v.id, v]));
    const argsDisabled = !snapshot.mode.canEditArguments;

    if (
      paramSpecs.length > 0 ||
      (CommandRegistry.isOriginalCallId(node.commandId) && returnCount > 0)
    ) {
      const argsWrap = el('div', { className: 'cmd-args' });

      for (let i = 0; i < paramSpecs.length; i++) {
        const pSpec = paramSpecs[i];
        if (!pSpec) continue;
        const argVal = node.arguments[i] ?? null;

        if (
          !this.showArgumentNames &&
          i === 1 &&
          (node.commandId === 'assignment' ||
            node.commandId === 'operation' ||
            node.commandId === 'random')
        ) {
          argsWrap.appendChild(el('span', { className: 'arg-sym' }, '='));
        }

        argsWrap.appendChild(
          this.renderArgPill(
            pSpec.name,
            argVal,
            varMap,
            pSpec.warnOnlyWhenUnset === true,
            pSpec.optional === true,
            argsDisabled,
            () => this.callbacks.onOpenArgModal(node, i, pSpec, argAncestors),
            pSpec,
            argAncestors,
          ),
        );
      }

      if (CommandRegistry.isOriginalCallId(node.commandId) && returnCount > 0) {
        const defId = CommandRegistry.extractDefineId(node.commandId);
        const defNode = snapshot.project.commands.find(
          (c) => c.commandId === 'define' && c.id === defId,
        );
        if (!this.showArgumentNames) {
          argsWrap.appendChild(el('span', { className: 'arg-sym' }, '→'));
        }
        for (let rIdx = 0; rIdx < returnCount; rIdx++) {
          const retTarget = node.returnTargets?.[rIdx] ?? null;
          const retName =
            defNode?.returns?.[rIdx]?.name.trim() || `戻り値${rIdx + 1}`;
          argsWrap.appendChild(
            this.renderArgPill(
              retName,
              retTarget,
              varMap,
              false,
              true,
              argsDisabled,
              () =>
                this.callbacks.onOpenReturnTargetModal(node, rIdx, ancestors),
              undefined,
              ancestors,
            ),
          );
        }
      }

      row.appendChild(argsWrap);
    }

    const isExpanded = snapshot.expandedIds.has(node.id);
    const ownLocalItems = this.getOwnLocalVariableLabels(node, isExpanded);
    if (ownLocalItems.length > 0) {
      const localsWrap = el('div', { className: 'cmd-args' });
      const isDefineNode = node.commandId === 'define';
      for (const item of ownLocalItems) {
        if (isDefineNode) {
          localsWrap.appendChild(
            el(
              'button',
              {
                className: 'arg-pill',
                type: 'button',
                disabled: argsDisabled,
                title: '定義の引数・ローカル変数・戻り値を設定',
                onClick: (ev) => {
                  ev.stopPropagation();
                  this.callbacks.onOpenDefineModal(node);
                },
              },
              this.showArgumentNames
                ? el('span', { className: 'arg-label' }, item.kindLabel)
                : null,
              el('span', undefined, item.label),
            ),
          );
        } else {
          localsWrap.appendChild(
            el(
              'span',
              {
                className: 'arg-pill',
                title: 'スロット内で使用できるローカル変数',
              },
              this.showArgumentNames
                ? el('span', { className: 'arg-label' }, item.kindLabel)
                : null,
              el('span', undefined, item.label),
            ),
          );
        }
      }
      row.appendChild(localsWrap);
    }

    return row;
  }

  private renderArgPill(
    label: string,
    arg: ArgValue | null,
    varMap: ReadonlyMap<string, ScopedVariableInfo>,
    warnOnlyWhenUnset: boolean,
    optional: boolean,
    disabled: boolean,
    onOpen: () => void,
    paramSpec: CommandParamSpec | undefined,
    ancestors: readonly CommandNode[],
  ): HTMLButtonElement {
    const isUnset = arg === null;
    const statusClass = isUnset
      ? optional
        ? ''
        : warnOnlyWhenUnset
          ? ' is-warn-unset'
          : ' is-unset'
      : '';

    let spriteIconEl: HTMLCanvasElement | null = null;
    const customSprites = this.store.getSnapshot().project.sprites ?? [];
    if (
      arg &&
      arg[0] === 'Sprite' &&
      (SpriteCatalog.has(arg[1]) || customSprites.some((s) => s.id === arg[1]))
    ) {
      spriteIconEl = document.createElement('canvas');
      spriteIconEl.width = 16;
      spriteIconEl.height = 16;
      spriteIconEl.className = 'arg-sprite-icon';
      this.rasterizer.renderPreviewToCanvas(spriteIconEl, arg[1]);
    }

    const valueText = this.formatArgValue(arg, varMap, paramSpec, ancestors);
    const showText = !(spriteIconEl && !this.showArgumentNames);

    return el(
      'button',
      {
        className: `arg-pill${statusClass}`,
        type: 'button',
        disabled,
        onClick: (ev) => {
          ev.stopPropagation();
          onOpen();
        },
      },
      this.showArgumentNames
        ? el('span', { className: 'arg-label' }, `${label}:`)
        : null,
      spriteIconEl,
      showText ? el('span', undefined, valueText) : null,
    );
  }

  private formatArgValue(
    arg: ArgValue | null,
    varMap: ReadonlyMap<string, ScopedVariableInfo>,
    paramSpec?: CommandParamSpec,
    ancestors: readonly CommandNode[] = [],
  ): string {
    if (!arg) return '未設定';
    switch (arg[0]) {
      case 'String': {
        const raw = arg[1].trim();
        if (raw.length === 0) return '未設定';
        if (paramSpec?.sortKeyStructId) {
          const structs = this.store.getSnapshot().project.structs ?? [];
          const parts = raw.split('.');
          const names: string[] = [];
          let curStructId: string | undefined = paramSpec.sortKeyStructId;
          for (const part of parts) {
            const def = structs.find((s) => s.id === curStructId);
            const field = def?.fields.find((f) => f.id === part);
            if (!field) return '不明なメンバ';
            names.push(field.name.trim() || '(無名)');
            curStructId = field.structId;
          }
          return names.join('.');
        }
        return arg[1];
      }
      case 'Number':
        return String(arg[1]);
      case 'Variable': {
        const enumResolved = resolveEnumMember(
          this.store.getSnapshot().project.enums,
          arg[1],
        );
        if (enumResolved) {
          return `${enumResolved.enumDef.name.trim() || '列挙型'}.${enumResolved.member.name.trim() || 'メンバ'}`;
        }
        if (arg[1].includes('.')) {
          const resolved = resolveVarRef(this.store.getSnapshot().project, ancestors, arg[1]);
          return resolved ? resolved.displayName : '不明な変数';
        }
        const v = varMap.get(arg[1]);
        return v ? v.name : '不明な変数';
      }
      case 'Operator':
      case 'Comparison':
        return arg[1];
      case 'Sprite': {
        const s = SpriteCatalog.getById(arg[1]);
        if (s) return s.def.name;
        const cs = this.store.getSnapshot().project.sprites?.find((sp) => sp.id === arg[1]);
        return cs ? cs.name : arg[1];
      }
      case 'Gamepad': {
        const names: Record<string, string> = {
          Up: '▲',
          Down: '▼',
          Left: '◀',
          Right: '▶',
          A: 'A',
          B: 'B',
        };
        return names[arg[1]] ?? arg[1];
      }
      case 'SortOrder':
        return arg[1] === 'desc' ? '降順' : '昇順';
    }
  }

  private renderRowToolbar(
    node: CommandNode,
    parentId: string | null,
    slotKey: SlotKey | null,
    index: number,
    siblingCount: number,
  ): HTMLElement {
    const bar = el('div', { className: 'row-toolbar' });

    if (node.slots.body !== undefined) {
      bar.append(
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            title: '次に追加',
            ariaLabel: '次に追加',
            onClick: () => {
              this.callbacks.onOpenAddModal(parentId, slotKey, index + 1);
            },
          },
          this.formatActionLabel('↓＋', '次に追加'),
        ),
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            title: '子に追加',
            ariaLabel: '子に追加',
            onClick: () => {
              this.callbacks.onOpenAddModal(node.id, 'body');
            },
          },
          this.formatActionLabel('↳＋', '子に追加'),
        ),
      );
    } else {
      bar.appendChild(
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            title: '追加',
            ariaLabel: '追加',
            onClick: () => {
              this.callbacks.onOpenAddModal(parentId, slotKey, index + 1);
            },
          },
          this.formatActionLabel('＋', '追加'),
        ),
      );
    }

    if (CommandRegistry.isOriginalCallId(node.commandId)) {
      const defId = CommandRegistry.extractDefineId(node.commandId);
      if (defId) {
        bar.appendChild(
          el(
            'button',
            {
              className: 'row-tool-btn',
              type: 'button',
              onClick: () => {
                this.scrollToAndHighlightNode(defId);
              },
            },
            '参照',
          ),
        );
      }
    }

    if (node.slots.body !== undefined) {
      bar.appendChild(
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            title: '設定',
            ariaLabel: '設定',
            onClick: () => {
              if (node.commandId === 'define') {
                this.callbacks.onOpenDefineModal(node);
              } else {
                this.callbacks.onOpenLocalVarsModal(node);
              }
            },
          },
          this.formatActionLabel('⚙️', '設定'),
        ),
      );
    }

    bar.append(
      el(
        'button',
        {
          className: 'row-tool-btn',
          type: 'button',
          title: '上へ',
          ariaLabel: '上へ',
          disabled: index === 0,
          onClick: () => {
            this.pendingEnsureVisibleId = node.id;
            this.store.moveCommandBy(node.id, -1);
          },
        },
        this.formatActionLabel('▲', '上へ'),
      ),
      el(
        'button',
        {
          className: 'row-tool-btn',
          type: 'button',
          title: '下へ',
          ariaLabel: '下へ',
          disabled: index >= siblingCount - 1,
          onClick: () => {
            this.pendingEnsureVisibleId = node.id;
            this.store.moveCommandBy(node.id, 1);
          },
        },
        this.formatActionLabel('▼', '下へ'),
      ),
      el(
        'button',
        {
          className: 'row-tool-btn is-danger',
          type: 'button',
          title: '削除',
          ariaLabel: '削除',
          onClick: () => this.store.deleteCommandNode(node.id),
        },
        this.formatActionLabel('✖', '削除'),
      ),
    );

    return bar;
  }

  private renderSlotContainer(
    parentNode: CommandNode,
    slotKey: SlotKey,
    label: string,
    children: readonly CommandNode[],
    ancestors: readonly CommandNode[],
    snapshot: StoreSnapshot,
    diagMap: ReadonlyMap<string, readonly Diagnostic[]>,
    copyState: CopySelectModeState | null,
    autoCopyDescendants: ReadonlySet<string>,
  ): HTMLElement {
    const container = el('div', { className: 'slot-container' });

    const headerTitle = label;

    const actionBtn =
      snapshot.mode instanceof PasteModeState
        ? el(
            'button',
            {
              className: 'row-tool-btn is-paste',
              type: 'button',
              onClick: () => this.store.pasteAt(parentNode.id, slotKey),
            },
            '📋 ここに貼り付け',
          )
        : snapshot.mode.kind === 'normal'
          ? children.length === 0
            ? el(
                'div',
                { className: 'slot-add-group' },
                el(
                  'button',
                  {
                    className: 'slot-add-btn',
                    type: 'button',
                    title: '追加',
                    ariaLabel: '追加',
                    onClick: () =>
                      this.callbacks.onOpenAddModal(parentNode.id, slotKey),
                  },
                  this.formatActionLabel('＋', '追加'),
                ),
              )
            : el(
                'div',
                { className: 'slot-add-group' },
                el(
                  'button',
                  {
                    className: 'slot-add-btn',
                    type: 'button',
                    title: '先頭に追加',
                    ariaLabel: '先頭に追加',
                    onClick: () =>
                      this.callbacks.onOpenAddModal(parentNode.id, slotKey, 0),
                  },
                  this.formatActionLabel('⤒＋', '先頭に追加'),
                ),
                el(
                  'button',
                  {
                    className: 'slot-add-btn',
                    type: 'button',
                    title: '末尾に追加',
                    ariaLabel: '末尾に追加',
                    onClick: () =>
                      this.callbacks.onOpenAddModal(parentNode.id, slotKey),
                  },
                  this.formatActionLabel('⤓＋', '末尾に追加'),
                ),
              )
          : null;

    container.appendChild(
      el(
        'div',
        { className: 'slot-header' },
        el('span', undefined, headerTitle),
        actionBtn,
      ),
    );

    if (children.length > 0) {
      container.appendChild(
        this.renderCommandList(
          children,
          parentNode.id,
          slotKey,
          ancestors,
          snapshot,
          diagMap,
          copyState,
          autoCopyDescendants,
        ),
      );
    }

    return container;
  }

  private getOwnLocalVariableLabels(
    node: CommandNode,
    isExpanded: boolean,
  ): readonly { readonly kindLabel: string; readonly label: string }[] {
    if (node.commandId === 'define') {
      const paramItems = (node.params ?? []).map((p) => ({
        kindLabel: '引数:',
        label: p.name || '引数',
      }));
      const localItems = isExpanded
        ? (node.localVars ?? []).map((lv) => {
            const raw = lv.name || 'ローカル変数';
            return {
              kindLabel: '変数:',
              label: raw.startsWith('_') ? raw : `_${raw}`,
            };
          })
        : [];
      return [...paramItems, ...localItems];
    }
    if (!isExpanded) return [];
    const items: { kindLabel: string; label: string }[] = [];
    if (CommandRegistry.isBuiltinId(node.commandId)) {
      const spec = CommandRegistry.getSpec(node.commandId);
      for (const lv of spec?.localVars ?? []) {
        const rawName = node.builtinLocalNames?.[lv.id]?.trim() || lv.name;
        items.push({
          kindLabel: '変数:',
          label: rawName.startsWith('_') ? rawName : `_${rawName}`,
        });
      }
    }
    for (const lv of node.localVars ?? []) {
      const raw = lv.name || 'ローカル変数';
      items.push({
        kindLabel: '変数:',
        label: raw.startsWith('_') ? raw : `_${raw}`,
      });
    }
    return items;
  }

  private getSlotLabel(node: CommandNode, slotKey: SlotKey): string {
    if ((node.commandId === 'if' || node.commandId === 'if_button') && slotKey === 'body') return '条件成立時';
    if (CommandRegistry.isBuiltinId(node.commandId)) {
      const spec = CommandRegistry.getSpec(node.commandId);
      const found = spec?.slots.find((s) => s.key === slotKey);
      if (found) return found.label;
    }
    return '処理内容';
  }

  private getCommandDisplayMeta(
    node: CommandNode,
    project: Project,
  ): { title: string; hasReturnBadge: boolean; returnCount: number } {
    if (CommandRegistry.isOriginalCallId(node.commandId)) {
      const defId = CommandRegistry.extractDefineId(node.commandId);
      const defNode = project.commands.find(
        (c) => c.commandId === 'define' && c.id === defId,
      );
      const nameArg = defNode?.arguments[0];
      const name =
        nameArg && nameArg[0] === 'String' && nameArg[1].trim()
          ? nameArg[1]
          : '(名称未設定)';
      const returnCount = defNode?.returns
        ? defNode.returns.length
        : Math.max(0, Math.floor(defNode?.returnCount ?? 0));
      return {
        title: name,
        hasReturnBadge: returnCount > 0,
        returnCount,
      };
    }

    if (CommandRegistry.isBuiltinId(node.commandId)) {
      const spec = CommandRegistry.getSpec(node.commandId);
      const returnCount =
        node.commandId === 'define'
          ? node.returns
            ? node.returns.length
            : Math.max(0, Math.floor(node.returnCount ?? 0))
          : 0;
      return {
        title: spec ? spec.name : node.commandId,
        hasReturnBadge: returnCount > 0,
        returnCount,
      };
    }

    return { title: String(node.commandId), hasReturnBadge: false, returnCount: 0 };
  }

  getPlacementContextForParent(parentId: string | null): {
    isTopLevel: boolean;
    isInsideLoop: boolean;
    isInsideDefine: boolean;
  } {
    if (parentId === null) {
      return { isTopLevel: true, isInsideLoop: false, isInsideDefine: false };
    }
    const project = this.store.getSnapshot().project;
    const loc = findNodeLocation(project.commands, parentId);
    const parent = loc
      ? (loc.ancestors.length > 0
          ? [...loc.ancestors]
          : [])
      : [];
    const chainIds = new Set(parent.map((a) => a.id));
    chainIds.add(parentId);

    let isInsideLoop = false;
    let isInsideDefine = false;
    const checkNode = (list: readonly CommandNode[]): void => {
      for (const c of list) {
        if (chainIds.has(c.id)) {
          if (
            c.commandId === 'loop' ||
            c.commandId === 'repeat' ||
            c.commandId === 'for_each'
          ) {
            isInsideLoop = true;
          }
          if (c.commandId === 'define') {
            isInsideDefine = true;
          }
        }
        if (c.slots.body) checkNode(c.slots.body);
        if (c.slots.elseBody) checkNode(c.slots.elseBody);
      }
    };
    checkNode(project.commands);

    return { isTopLevel: false, isInsideLoop, isInsideDefine };
  }
}