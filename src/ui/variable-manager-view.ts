import { createCopiedVariable, generateId } from '../domain/tree-ops.js';
import { VariableCopySelectModeState } from '../state/editor-modes.js';
import { CommandRegistry } from '../master/commands/index.js';
import type { CommandNode, Project, Variable, VarType } from '../domain/types.js';
import type { ProjectStore, StoreSnapshot } from '../state/project-store.js';
import { clearElement, createToggleSwitch, el } from './dom-helpers.js';

interface LocalVariableDisplay {
  readonly nodeId: string;
  readonly name: string;
  readonly owner: string;
}

/** 下端の浮遊「＋」ボタン(FAB)やフッター境界と重ならないための安全余白(px) */
const SCROLL_SAFE_BOTTOM_MARGIN = 84;
const SCROLL_SAFE_TOP_MARGIN = 8;

/**
 * 変数管理タブビュー（グローバル変数CRUD ＋ ローカル変数一覧表示）
 *
 * UI仕様:
 * - 各変数行をタップして選択した項目にだけ「上へ」「下へ」「削除」ツールバーを表示します。
 * - 「読取専用」の切り替えはトグルスイッチで行います。
 * - 変数追加・上移動・下移動時に画面外へ出た場合は、ツールバーを含めて自動スクロールします。
 * - ローカル変数行をタップすると、その変数が定義されているコマンド行へジャンプします。
 */
export class VariableManagerView {
  private readonly store: ProjectStore;
  private readonly containerEl: HTMLElement;
  private readonly onJumpToNode: ((nodeId: string) => void) | undefined;
  private selectedVariableId: string | null = null;
  private pendingEnsureVisibleVarId: string | null = null;
  private pendingFocusVarId: string | null = null;

  constructor(options: {
    store: ProjectStore;
    containerEl: HTMLElement;
    onJumpToNode?: (nodeId: string) => void;
  }) {
    this.store = options.store;
    this.containerEl = options.containerEl;
    this.onJumpToNode = options.onJumpToNode;

    this.store.subscribe((snapshot) => {
      if (
        this.selectedVariableId &&
        !snapshot.project.variables.some((v) => v.id === this.selectedVariableId)
      ) {
        this.selectedVariableId = null;
      }
      this.render(snapshot);
    });
    this.render(this.store.getSnapshot());
  }

  /**
   * 右下の「＋」ボタン等から呼び出される新規変数追加
   */
  addNewVariable(): void {
    const newId = `v_${generateId()}`;
    this.selectedVariableId = newId;
    this.pendingEnsureVisibleVarId = newId;
    this.pendingFocusVarId = newId;
    this.store.dispatch((prev) => {
      const nextNum = prev.variables.length + 1;
      const newVar: Variable = {
        id: newId,
        name: `変数${nextNum}`,
        initial: 0,
        readOnly: false,
      };
      return {
        ...prev,
        variables: [...prev.variables, newVar],
      };
    });
  }

  /**
   * 問題タブ等から指定されたプロジェクト変数へ移動・選択します。
   */
  scrollToAndSelectVariable(varId: string): void {
    this.selectedVariableId = varId;
    this.pendingEnsureVisibleVarId = varId;
    this.render(this.store.getSnapshot());
  }

  private render(snapshot: StoreSnapshot): void {
    clearElement(this.containerEl);
    const vars = snapshot.project.variables;
    const unusedVarIds = new Set(
      snapshot.diagnostics
        .filter((d) => d.target === 'variable' && d.variableId)
        .map((d) => d.variableId as string),
    );

    const copyState =
      snapshot.mode instanceof VariableCopySelectModeState ? snapshot.mode : null;
    const isCopyMode = copyState !== null;
    if (isCopyMode) {
      this.selectedVariableId = null;
    }

    const header = el(
      'div',
      { className: 'slot-header' },
      el('span', undefined, `プロジェクト変数 (${vars.length})`),
      ...(isCopyMode
        ? []
        : [
            el(
              'button',
              {
                className: 'slot-add-btn',
                type: 'button',
                onClick: () => this.addNewVariable(),
              },
              '＋ 変数を追加',
            ),
          ]),
    );
    this.containerEl.appendChild(header);

    if (vars.length === 0) {
      this.containerEl.appendChild(
        el(
          'div',
          { className: 'empty-hint' },
          '変数がありません。右下の「＋」ボタンから追加できます。',
        ),
      );
    } else {
      for (let i = 0; i < vars.length; i++) {
        const v = vars[i];
        if (!v) continue;
        this.containerEl.appendChild(
          this.renderVariableRow(
            v,
            i,
            vars.length,
            unusedVarIds.has(v.id),
            copyState,
          ),
        );
      }
    }

    // ローカル変数（タップイベントの X/Y や define の仮引数）の一覧（タップで定義元へジャンプ）
    const locals = this.collectLocalVariables(snapshot.project);
    if (locals.length > 0) {
      this.containerEl.appendChild(
        el(
          'div',
          { className: 'slot-header' },
          el('span', undefined, 'ローカル変数（タップで定義元コマンドへ移動）'),
        ),
      );
      for (const lv of locals) {
        this.containerEl.appendChild(
          el(
            'div',
            {
              className: `cmd-row${isCopyMode ? ' is-copy-disabled' : ''}`,
              ...(isCopyMode
                ? {}
                : {
                    onClick: () => {
                      this.onJumpToNode?.(lv.nodeId);
                    },
                  }),
            },
            el('span', { className: 'cmd-title' }, lv.name),
            el('span', { className: 'arg-label' }, `所属: ${lv.owner}`),
            ...(isCopyMode ? [] : [el('span', { className: 'help-hl' }, '→ 移動')]),
          ),
        );
      }
    }

    if (this.pendingEnsureVisibleVarId) {
      const targetId = this.pendingEnsureVisibleVarId;
      this.pendingEnsureVisibleVarId = null;
      this.ensureVariableVisible(targetId);
    }

    if (this.pendingFocusVarId) {
      const focusId = this.pendingFocusVarId;
      this.pendingFocusVarId = null;
      requestAnimationFrame(() => {
        const input = this.containerEl.querySelector<HTMLInputElement>(
          `[data-var-id="${CSS.escape(focusId)}"] input[type="text"]`,
        );
        if (input) {
          input.focus({ preventScroll: true });
          input.select();
        }
      });
    }
  }

  /**
   * 指定された変数行および直下のツールバーが画面外にある場合、安全領域内にスクロールします。
   */
  private ensureVariableVisible(varId: string): void {
    requestAnimationFrame(() => {
      const targetRow = this.containerEl.querySelector<HTMLElement>(
        `[data-var-id="${CSS.escape(varId)}"]`,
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
    return this.containerEl.parentElement;
  }

  private renderVariableRow(
    variable: Variable,
    index: number,
    totalCount: number,
    isUnused: boolean,
    copyState: VariableCopySelectModeState | null,
  ): HTMLElement {
    const isCopyMode = copyState !== null;
    const isCopyChecked = copyState ? copyState.selectedIds.has(variable.id) : false;
    const isSelected = !isCopyMode && this.selectedVariableId === variable.id;
    const wrap = el('div', { className: 'cmd-node-wrap' });

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 50;
    nameInput.value = variable.name;
    nameInput.placeholder = '変数名';
    nameInput.disabled = isCopyMode;
    nameInput.style.width = '112px';
    nameInput.style.minHeight = '36px';
    nameInput.style.padding = '4px 8px';
    if (isCopyMode) {
      nameInput.style.pointerEvents = 'none';
    } else {
      nameInput.addEventListener('click', (ev) => ev.stopPropagation());
    }
    nameInput.addEventListener('change', () => {
      const nextName = nameInput.value.slice(0, 50);
      this.renameVariableAndSync(variable.id, nextName);
    });

    const curType: VarType = variable.varType ?? 'scalar';
    const typeSelect = document.createElement('select');
    typeSelect.className = 'var-type-select';
    typeSelect.disabled = isCopyMode;
    for (const [val, label] of [
      ['scalar', '数値'],
      ['array1d', '1次元'],
      ['array2d', '2次元'],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if (curType === val) opt.selected = true;
      typeSelect.appendChild(opt);
    }
    if (isCopyMode) {
      typeSelect.style.pointerEvents = 'none';
    } else {
      typeSelect.addEventListener('click', (ev) => ev.stopPropagation());
    }
    typeSelect.addEventListener('change', () => {
      const nextType = typeSelect.value as VarType;
      this.updateVariable(variable.id, { varType: nextType });
    });

    const makeNumInput = (
      val: number,
      min: number,
      max: number,
      step: string,
      width: string,
      onCommit: (safe: number) => void,
    ): HTMLInputElement => {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = step;
      inp.value = String(val);
      inp.disabled = isCopyMode;
      inp.style.width = width;
      inp.style.minHeight = '36px';
      inp.style.padding = '4px 6px';
      if (isCopyMode) {
        inp.style.pointerEvents = 'none';
      } else {
        inp.addEventListener('click', (ev) => ev.stopPropagation());
      }
      inp.addEventListener('change', () => {
        const parsed = Number(inp.value);
        const safe = Number.isFinite(parsed)
          ? Math.max(min, Math.min(max, step === '1' ? Math.trunc(parsed) : parsed))
          : 0;
        inp.value = String(safe);
        onCommit(safe);
      });
      return inp;
    };

    const initControls: HTMLElement[] = [];
    if (curType === 'scalar') {
      initControls.push(
        el('span', { className: 'arg-label' }, '初期値:'),
        makeNumInput(variable.initial, -9999, 9999, 'any', '68px', (safe) => {
          this.updateVariable(variable.id, { initial: safe });
        }),
      );
    } else if (curType === 'array1d') {
      initControls.push(
        el('span', { className: 'arg-label' }, '要素数:'),
        makeNumInput(variable.initialLength ?? 0, 0, 10000, '1', '64px', (safe) => {
          this.updateVariable(variable.id, { initialLength: safe });
        }),
      );
    } else {
      initControls.push(
        el('span', { className: 'arg-label' }, '行数:'),
        makeNumInput(variable.initialRows ?? 0, 0, 1000, '1', '56px', (safe) => {
          this.updateVariable(variable.id, { initialRows: safe });
        }),
        el('span', { className: 'arg-label' }, '列数:'),
        makeNumInput(variable.initialCols ?? 0, 0, 1000, '1', '56px', (safe) => {
          this.updateVariable(variable.id, { initialCols: safe });
        }),
      );
    }

    const readOnlyToggle = el(
      'button',
      {
        className: 'arg-pill',
        type: 'button',
        disabled: isCopyMode,
        ...(isCopyMode
          ? {}
          : {
              onClick: (ev: MouseEvent) => {
                ev.stopPropagation();
                this.updateVariable(variable.id, { readOnly: !variable.readOnly });
              },
            }),
      },
      el('span', { className: 'arg-label' }, '読取専用'),
      createToggleSwitch({
        isOn: variable.readOnly,
        onLabel: 'ON',
        offLabel: 'OFF',
      }),
    );

    const row = el(
      'div',
      {
        className: `cmd-row${isSelected ? ' is-selected' : ''}${isUnused && !isCopyMode ? ' is-has-warning' : ''}${isCopyChecked ? ' is-copy-checked' : ''}`,
        dataset: { varId: variable.id },
        onClick: () => {
          if (isCopyMode) {
            this.store.toggleVariableCopySelection(variable.id);
            return;
          }
          this.selectedVariableId = isSelected ? null : variable.id;
          this.render(this.store.getSnapshot());
        },
      },
      ...(isCopyMode
        ? [
            el(
              'span',
              { className: `cmd-check-box${isCopyChecked ? ' is-checked' : ''}` },
              isCopyChecked ? '✓' : '',
            ),
          ]
        : []),
      nameInput,
      typeSelect,
      ...initControls,
      readOnlyToggle,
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
              this.pendingEnsureVisibleVarId = variable.id;
              this.moveVariable(index, -1);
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
              this.pendingEnsureVisibleVarId = variable.id;
              this.moveVariable(index, 1);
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
              this.duplicateVariable(index);
            },
          },
          '❐ コピー',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn is-danger',
            type: 'button',
            onClick: () => {
              this.selectedVariableId = null;
              this.store.deleteVariableById(variable.id);
            },
          },
          '✖ 削除',
        ),
      );
      wrap.appendChild(toolbar);
    }

    return wrap;
  }

  private renameVariableAndSync(variableId: string, nextName: string): void {
    this.store.dispatch((prev) => {
      const updatedVars = prev.variables.map((v) =>
        v.id === variableId ? { ...v, name: nextName } : v,
      );

      const validIds = new Set(updatedVars.map((v) => v.id));
      const syncRefs = (nodes: readonly CommandNode[]): readonly CommandNode[] =>
        nodes.map((node) => {
          const nextBody = node.slots.body ? syncRefs(node.slots.body) : undefined;
          const nextElse = node.slots.elseBody
            ? syncRefs(node.slots.elseBody)
            : undefined;
          return {
            ...node,
            arguments: node.arguments.map((arg) =>
              arg && arg[0] === 'Variable' && !validIds.has(arg[1]) ? arg : arg,
            ),
            slots: {
              ...(nextBody !== undefined ? { body: nextBody } : {}),
              ...(nextElse !== undefined ? { elseBody: nextElse } : {}),
            },
          };
        });

      return {
        ...prev,
        variables: updatedVars,
        commands: syncRefs(prev.commands),
      };
    });
  }

  private updateVariable(
    variableId: string,
    patch: Partial<Pick<Variable, 'initial' | 'initialLength' | 'initialRows' | 'initialCols' | 'readOnly' | 'varType'>>,
  ): void {
    this.store.dispatch((prev) => ({
      ...prev,
      variables: prev.variables.map((v) =>
        v.id === variableId ? { ...v, ...patch } : v,
      ),
    }));
  }

  private duplicateVariable(index: number): void {
    const vars = this.store.getSnapshot().project.variables;
    const source = vars[index];
    if (!source) return;
    const existingNames = new Set(vars.map((v) => v.name));
    const copied = createCopiedVariable(source, existingNames);
    this.selectedVariableId = copied.id;
    this.pendingEnsureVisibleVarId = copied.id;
    this.store.dispatch((prev) => {
      const nextVars = [...prev.variables];
      nextVars.splice(index + 1, 0, copied);
      return {
        ...prev,
        variables: nextVars,
      };
    });
  }

  private moveVariable(index: number, direction: -1 | 1): void {
    this.store.dispatch((prev) => {
      const targetIdx = index + direction;
      if (targetIdx < 0 || targetIdx >= prev.variables.length) return prev;
      const copy = [...prev.variables];
      const a = copy[index];
      const b = copy[targetIdx];
      if (!a || !b) return prev;
      copy[index] = b;
      copy[targetIdx] = a;
      return { ...prev, variables: copy };
    });
  }

  private collectLocalVariables(
    project: Project,
  ): readonly LocalVariableDisplay[] {
    const list: LocalVariableDisplay[] = [];
    const typeTag = (vt?: VarType): string =>
      vt === 'array1d' ? ' [1次元]' : vt === 'array2d' ? ' [2次元]' : '';

    const walk = (nodes: readonly CommandNode[]): void => {
      for (const cmd of nodes) {
        const spec = CommandRegistry.isBuiltinId(cmd.commandId)
          ? CommandRegistry.getSpec(cmd.commandId)
          : undefined;
        let owner = spec?.name ?? cmd.commandId;
        if (cmd.commandId === 'define') {
          const nameArg = cmd.arguments[0];
          owner =
            nameArg && nameArg[0] === 'String' && nameArg[1].trim()
              ? nameArg[1]
              : '定義(名称未設定)';
          for (const p of cmd.params ?? []) {
            list.push({
              nodeId: cmd.id,
              name: `${p.name || '引数'}${typeTag(p.varType)}`,
              owner,
            });
          }
        }
        if (spec?.localVars) {
          for (const lv of spec.localVars) {
            list.push({
              nodeId: cmd.id,
              name: lv.name.startsWith('_') ? lv.name : `_${lv.name}`,
              owner,
            });
          }
        }
        for (const lv of cmd.localVars ?? []) {
          const raw = lv.name || 'ローカル変数';
          const disp = raw.startsWith('_') ? raw : `_${raw}`;
          list.push({
            nodeId: cmd.id,
            name: `${disp}${typeTag(lv.varType)}`,
            owner,
          });
        }
        if (cmd.slots.body) walk(cmd.slots.body);
        if (cmd.slots.elseBody) walk(cmd.slots.elseBody);
      }
    };
    walk(project.commands);
    return list;
  }
}
