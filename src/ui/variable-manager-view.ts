import {
  createCopiedVariable,
  formatVarTypeLabel,
  generateId,
  getAllowedChildStructs,
} from '../domain/tree-ops.js';
import { VariableCopySelectModeState } from '../state/editor-modes.js';
import { CommandRegistry } from '../master/commands/index.js';
import type {
  CommandNode,
  EnumDef,
  EnumMemberDef,
  Project,
  StructDef,
  StructFieldDef,
  Variable,
  VarType,
} from '../domain/types.js';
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
  private selectedEnumId: string | null = null;
  private expandedEnumIds: Set<string> = new Set();
  private selectedStructId: string | null = null;
  private expandedStructIds: Set<string> = new Set();
  private expandedVariableIds: Set<string> = new Set();
  private pendingEnsureVisibleVarId: string | null = null;
  private pendingFocusVarId: string | null = null;
  private pendingFocusEnumId: string | null = null;
  private pendingFocusStructId: string | null = null;

  constructor(options: {
    store: ProjectStore;
    containerEl: HTMLElement;
    onJumpToNode?: (nodeId: string) => void;
  }) {
    this.store = options.store;
    this.containerEl = options.containerEl;
    this.onJumpToNode = options.onJumpToNode;

    this.store.subscribe((snapshot, reason) => {
      if (reason === 'reset') {
        this.expandedVariableIds.clear();
      } else {
        const aliveVarIds = new Set(snapshot.project.variables.map((v) => v.id));
        for (const id of Array.from(this.expandedVariableIds)) {
          if (!aliveVarIds.has(id)) {
            this.expandedVariableIds.delete(id);
          }
        }
      }
      if (
        this.selectedVariableId &&
        !snapshot.project.variables.some((v) => v.id === this.selectedVariableId)
      ) {
        this.selectedVariableId = null;
      }
      if (
        this.selectedEnumId &&
        !(snapshot.project.enums ?? []).some((e) => e.id === this.selectedEnumId)
      ) {
        this.selectedEnumId = null;
      }
      if (
        this.selectedStructId &&
        !(snapshot.project.structs ?? []).some((s) => s.id === this.selectedStructId)
      ) {
        this.selectedStructId = null;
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

    const enums = snapshot.project.enums ?? [];
    const structs = snapshot.project.structs ?? [];
    if (isCopyMode) {
      this.selectedEnumId = null;
      this.selectedStructId = null;
    }

    // 列挙型の定義セクション
    this.containerEl.appendChild(
      el(
        'div',
        { className: 'slot-header' },
        el('span', undefined, `列挙型の定義 (${enums.length})`),
        ...(isCopyMode
          ? []
          : [
              el(
                'button',
                {
                  className: 'slot-add-btn',
                  type: 'button',
                  onClick: () => this.addNewEnum(),
                },
                '＋ 列挙型を追加',
              ),
            ]),
      ),
    );

    if (enums.length === 0) {
      this.containerEl.appendChild(
        el(
          'div',
          { className: 'empty-hint' },
          '列挙型がありません。方向や状態などの選択肢をまとめたいときに追加できます。',
        ),
      );
    } else {
      for (let i = 0; i < enums.length; i++) {
        const en = enums[i];
        if (!en) continue;
        this.containerEl.appendChild(
          this.renderEnumCard(en, i, enums, isCopyMode),
        );
      }
    }

    // 構造体の型定義セクション
    this.containerEl.appendChild(
      el(
        'div',
        { className: 'slot-header' },
        el('span', undefined, `構造体の定義 (${structs.length})`),
        ...(isCopyMode
          ? []
          : [
              el(
                'button',
                {
                  className: 'slot-add-btn',
                  type: 'button',
                  onClick: () => this.addNewStruct(),
                },
                '＋ 構造体を追加',
              ),
            ]),
      ),
    );

    if (structs.length === 0) {
      this.containerEl.appendChild(
        el(
          'div',
          { className: 'empty-hint' },
          '構造体がありません。座標・HPなどをまとめたいときに追加できます。',
        ),
      );
    } else {
      for (let i = 0; i < structs.length; i++) {
        const st = structs[i];
        if (!st) continue;
        this.containerEl.appendChild(
          this.renderStructCard(st, i, structs, enums, isCopyMode),
        );
      }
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
            structs,
            enums,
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

    if (this.pendingFocusStructId) {
      const focusSid = this.pendingFocusStructId;
      this.pendingFocusStructId = null;
      requestAnimationFrame(() => {
        const input = this.containerEl.querySelector<HTMLInputElement>(
          `[data-struct-id="${CSS.escape(focusSid)}"] input[type="text"]`,
        );
        if (input) {
          input.focus({ preventScroll: true });
          input.select();
        }
      });
    }

    if (this.pendingFocusEnumId) {
      const focusId = this.pendingFocusEnumId;
      this.pendingFocusEnumId = null;
      requestAnimationFrame(() => {
        const input = this.containerEl.querySelector<HTMLInputElement>(
          `[data-enum-id="${CSS.escape(focusId)}"] input[type="text"]`,
        );
        if (input) {
          input.focus({ preventScroll: true });
          input.select();
        }
      });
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
    structs: readonly StructDef[],
    enums: readonly EnumDef[],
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
      ['struct', '構造体'],
      ['enum', '列挙型'],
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
      if (nextType === 'struct') {
        const fallbackSid =
          variable.structId && structs.some((s) => s.id === variable.structId)
            ? variable.structId
            : structs[0]?.id;
        const nextStructDef = fallbackSid
          ? structs.find((s) => s.id === fallbackSid)
          : undefined;
        const nextHasScalar = Boolean(
          nextStructDef && nextStructDef.fields.some((f) => f.varType === 'scalar'),
        );
        this.expandedVariableIds.add(variable.id);
        this.updateVariable(variable.id, {
          varType: nextType,
          structId: fallbackSid,
          enumId: undefined,
          ...(nextStructDef && !nextHasScalar ? { readOnly: false } : {}),
          ...(!nextStructDef ? { readOnly: false } : {}),
          ...(fallbackSid !== variable.structId ? { initialFields: undefined } : {}),
        });
      } else if (nextType === 'enum') {
        const fallbackEid =
          variable.enumId && enums.some((e) => e.id === variable.enumId)
            ? variable.enumId
            : enums[0]?.id;
        const nextEnumDef = fallbackEid
          ? enums.find((e) => e.id === fallbackEid)
          : undefined;
        const defaultMemberVal = nextEnumDef?.members[0]?.value ?? 0;
        this.expandedVariableIds.delete(variable.id);
        this.updateVariable(variable.id, {
          varType: nextType,
          structId: undefined,
          enumId: fallbackEid,
          initial: defaultMemberVal,
          initialFields: undefined,
          ...(!(nextEnumDef && nextEnumDef.members.length > 0) ? { readOnly: false } : {}),
        });
      } else if (nextType === 'scalar') {
        this.expandedVariableIds.delete(variable.id);
        this.updateVariable(variable.id, {
          varType: nextType,
          structId: undefined,
          enumId: undefined,
          initialFields: undefined,
        });
      } else {
        this.expandedVariableIds.delete(variable.id);
        this.updateVariable(variable.id, {
          varType: nextType,
          initialFields: undefined,
          readOnly: false,
        });
      }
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
    const makeStructSelect = (
      allowScalar: boolean,
      currentSid: string | undefined,
      onSelect: (sid: string | undefined) => void,
    ): HTMLSelectElement => {
      const sel = document.createElement('select');
      sel.className = 'var-type-select';
      sel.disabled = isCopyMode || (!allowScalar && structs.length === 0);
      if (allowScalar) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '数値';
        if (!currentSid) opt.selected = true;
        sel.appendChild(opt);
      } else if (structs.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '(構造体なし)';
        sel.appendChild(opt);
      }
      for (const s of structs) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.name.trim() || '(名称未設定)';
        if (currentSid === s.id) opt.selected = true;
        sel.appendChild(opt);
      }
      if (isCopyMode) {
        sel.style.pointerEvents = 'none';
      } else {
        sel.addEventListener('click', (ev) => ev.stopPropagation());
      }
      sel.addEventListener('change', () => {
        onSelect(sel.value ? sel.value : undefined);
      });
      return sel;
    };

    const makeArrayElemSelect = (
      currentSid: string | undefined,
      currentEid: string | undefined,
      onSelect: (sid: string | undefined, eid: string | undefined) => void,
    ): HTMLSelectElement => {
      const sel = document.createElement('select');
      sel.className = 'var-type-select';
      sel.disabled = isCopyMode;
      const scalarOpt = document.createElement('option');
      scalarOpt.value = '';
      scalarOpt.textContent = '数値';
      if (!currentSid && !currentEid) scalarOpt.selected = true;
      sel.appendChild(scalarOpt);
      for (const e of enums) {
        const opt = document.createElement('option');
        opt.value = `e:${e.id}`;
        opt.textContent = `列挙型: ${e.name.trim() || '(名称未設定)'}`;
        if (currentEid === e.id) opt.selected = true;
        sel.appendChild(opt);
      }
      for (const s of structs) {
        const opt = document.createElement('option');
        opt.value = `s:${s.id}`;
        opt.textContent = s.name.trim() || '(名称未設定)';
        if (currentSid === s.id) opt.selected = true;
        sel.appendChild(opt);
      }
      if (isCopyMode) {
        sel.style.pointerEvents = 'none';
      } else {
        sel.addEventListener('click', (ev) => ev.stopPropagation());
      }
      sel.addEventListener('change', () => {
        const val = sel.value;
        if (val.startsWith('e:')) {
          onSelect(undefined, val.slice(2));
        } else if (val.startsWith('s:')) {
          onSelect(val.slice(2), undefined);
        } else {
          onSelect(undefined, undefined);
        }
      });
      return sel;
    };

    const enumDefForVar =
      curType === 'enum' && variable.enumId
        ? enums.find((e) => e.id === variable.enumId)
        : undefined;

    if (curType === 'scalar') {
      initControls.push(
        el('span', { className: 'arg-label' }, '初期値:'),
        makeNumInput(variable.initial, -9999, 9999, 'any', '68px', (safe) => {
          this.updateVariable(variable.id, { initial: safe });
        }),
      );
    } else if (curType === 'enum') {
      const enumSel = document.createElement('select');
      enumSel.className = 'var-type-select';
      enumSel.disabled = isCopyMode || enums.length === 0;
      if (enums.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '(列挙型なし)';
        enumSel.appendChild(opt);
      }
      for (const e of enums) {
        const opt = document.createElement('option');
        opt.value = e.id;
        opt.textContent = e.name.trim() || '(名称未設定)';
        if (variable.enumId === e.id) opt.selected = true;
        enumSel.appendChild(opt);
      }
      if (isCopyMode) enumSel.style.pointerEvents = 'none';
      else enumSel.addEventListener('click', (ev) => ev.stopPropagation());
      enumSel.addEventListener('change', () => {
        const nextEid = enumSel.value || undefined;
        const nextEnum = nextEid ? enums.find((e) => e.id === nextEid) : undefined;
        this.updateVariable(variable.id, {
          enumId: nextEid,
          initial: nextEnum?.members[0]?.value ?? 0,
          ...(!(nextEnum && nextEnum.members.length > 0) ? { readOnly: false } : {}),
        });
      });
      initControls.push(el('span', { className: 'arg-label' }, '型:'), enumSel);

      if (enumDefForVar && enumDefForVar.members.length > 0) {
        const initSel = document.createElement('select');
        initSel.className = 'var-type-select';
        initSel.disabled = isCopyMode;
        for (const m of enumDefForVar.members) {
          const opt = document.createElement('option');
          opt.value = String(m.value);
          opt.textContent = `${m.name.trim() || '(未設定)'} (${m.value})`;
          if (Object.is(variable.initial, m.value)) opt.selected = true;
          initSel.appendChild(opt);
        }
        if (isCopyMode) initSel.style.pointerEvents = 'none';
        else initSel.addEventListener('click', (ev) => ev.stopPropagation());
        initSel.addEventListener('change', () => {
          const parsed = Number(initSel.value);
          this.updateVariable(variable.id, {
            initial: Number.isFinite(parsed) ? parsed : 0,
          });
        });
        initControls.push(el('span', { className: 'arg-label' }, '初期値:'), initSel);
      }
    } else if (curType === 'struct') {
      initControls.push(
        el('span', { className: 'arg-label' }, '型:'),
        makeStructSelect(false, variable.structId, (sid) => {
          const nextStructDef = sid ? structs.find((s) => s.id === sid) : undefined;
          const nextHasScalar = Boolean(
            nextStructDef && nextStructDef.fields.some((f) => f.varType === 'scalar'),
          );
          this.updateVariable(variable.id, {
            structId: sid,
            initialFields: undefined,
            ...(!nextHasScalar ? { readOnly: false } : {}),
          });
        }),
      );
    } else if (curType === 'array1d') {
      initControls.push(
        el('span', { className: 'arg-label' }, '要素:'),
        makeArrayElemSelect(variable.structId, variable.enumId, (sid, eid) => {
          this.updateVariable(variable.id, { structId: sid, enumId: eid });
        }),
        el('span', { className: 'arg-label' }, '要素数:'),
        makeNumInput(variable.initialLength ?? 0, 0, 10000, '1', '64px', (safe) => {
          this.updateVariable(variable.id, { initialLength: safe });
        }),
      );
    } else {
      initControls.push(
        el('span', { className: 'arg-label' }, '要素:'),
        makeArrayElemSelect(variable.structId, variable.enumId, (sid, eid) => {
          this.updateVariable(variable.id, { structId: sid, enumId: eid });
        }),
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

    const structDef =
      curType === 'struct' && variable.structId
        ? structs.find((s) => s.id === variable.structId)
        : undefined;
    const hasStructFields = Boolean(structDef && structDef.fields.length > 0);
    const hasStructScalarField = Boolean(
      structDef && structDef.fields.some((f) => f.varType === 'scalar'),
    );
    const isExpanded = hasStructFields && this.expandedVariableIds.has(variable.id);
    const showReadOnlyToggle =
      curType === 'scalar' ||
      (curType === 'struct' && hasStructScalarField) ||
      (curType === 'enum' && Boolean(enumDefForVar && enumDefForVar.members.length > 0));

    const expandBtn = hasStructFields
      ? el(
          'button',
          {
            className: 'struct-expand-btn',
            type: 'button',
            ariaLabel: isExpanded ? 'メンバを閉じる' : 'メンバを開く',
            onClick: (ev: MouseEvent) => {
              ev.stopPropagation();
              if (this.expandedVariableIds.has(variable.id)) {
                this.expandedVariableIds.delete(variable.id);
              } else {
                this.expandedVariableIds.add(variable.id);
              }
              this.render(this.store.getSnapshot());
            },
          },
          isExpanded ? '▼' : '▶',
        )
      : null;

    const readOnlyToggle = showReadOnlyToggle
      ? el(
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
        )
      : null;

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
      ...(expandBtn ? [expandBtn] : []),
      nameInput,
      typeSelect,
      ...initControls,
      ...(readOnlyToggle ? [readOnlyToggle] : []),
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

    if (isExpanded && structDef) {
      const fieldsWrap = el('div', { className: 'struct-fields-wrap' });
      fieldsWrap.appendChild(
        el('div', { className: 'slot-header' }, el('span', undefined, 'メンバ')),
      );
      for (let fi = 0; fi < structDef.fields.length; fi++) {
        const f = structDef.fields[fi];
        if (!f) continue;
        const fieldName = f.name.trim() || `メンバ${fi + 1}`;
        const typeLabel = formatVarTypeLabel(f.varType, structs, f.structId, enums, f.enumId);
        const fieldRowChildren: HTMLElement[] = [
          el('span', { className: 'cmd-title' }, fieldName),
          el('span', { className: 'arg-label' }, typeLabel),
        ];
        if (f.varType === 'scalar') {
          const curVal = variable.initialFields?.[f.id] ?? 0;
          fieldRowChildren.push(
            el('span', { className: 'arg-label' }, '初期値:'),
            makeNumInput(curVal, -9999, 9999, 'any', '68px', (safe) => {
              const nextMap: Record<string, number> = {
                ...(variable.initialFields ?? {}),
              };
              if (Object.is(safe, 0)) {
                delete nextMap[f.id];
              } else {
                nextMap[f.id] = safe;
              }
              this.updateVariable(variable.id, {
                initialFields: Object.keys(nextMap).length > 0 ? nextMap : undefined,
              });
            }),
          );
        }
        fieldsWrap.appendChild(
          el(
            'div',
            { className: 'cmd-row' },
            ...fieldRowChildren,
          ),
        );
      }
      wrap.appendChild(fieldsWrap);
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
    patch: {
      initial?: number;
      initialLength?: number;
      initialRows?: number;
      initialCols?: number;
      initialFields?: Readonly<Record<string, number>> | undefined;
      readOnly?: boolean;
      varType?: VarType;
      structId?: string | undefined;
      enumId?: string | undefined;
    },
  ): void {
    this.store.dispatch((prev) => ({
      ...prev,
      variables: prev.variables.map((v) => {
        if (v.id !== variableId) return v;
        const {
          structId: patchStructId,
          enumId: patchEnumId,
          initialFields: patchInitFields,
          ...restPatch
        } = patch;
        const base: Record<string, unknown> = { ...v, ...restPatch };
        if ('structId' in patch) {
          if (patchStructId === undefined) delete base['structId'];
          else base['structId'] = patchStructId;
        }
        if ('enumId' in patch) {
          if (patchEnumId === undefined) delete base['enumId'];
          else base['enumId'] = patchEnumId;
        }
        if ('initialFields' in patch) {
          if (patchInitFields === undefined) delete base['initialFields'];
          else base['initialFields'] = patchInitFields;
        }
        return base as unknown as Variable;
      }),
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
    const structs = project.structs ?? [];
    const enums = project.enums ?? [];
    const typeTag = (vt?: VarType, sid?: string, eid?: string): string =>
      vt && vt !== 'scalar' ? ` [${formatVarTypeLabel(vt, structs, sid, enums, eid)}]` : '';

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
              name: `${p.name || '引数'}${typeTag(p.varType, p.structId, p.enumId)}`,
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
            name: `${disp}${typeTag(lv.varType, lv.structId, lv.enumId)}`,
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

  private addNewEnum(): void {
    const newId = `en_${generateId()}`;
    this.selectedEnumId = newId;
    this.expandedEnumIds.add(newId);
    this.pendingFocusEnumId = newId;
    this.store.dispatch((prev) => {
      const prevEnums = prev.enums ?? [];
      const nextEnum: EnumDef = {
        id: newId,
        name: `列挙型${prevEnums.length + 1}`,
        members: [],
      };
      return {
        ...prev,
        enums: [...prevEnums, nextEnum],
      };
    });
  }

  private renderEnumCard(
    en: EnumDef,
    index: number,
    allEnums: readonly EnumDef[],
    isCopyMode: boolean,
  ): HTMLElement {
    const isSelected = !isCopyMode && this.selectedEnumId === en.id;
    const isExpanded = this.expandedEnumIds.has(en.id);
    const wrap = el('div', { className: 'cmd-node-wrap' });

    const expandBtn = el(
      'button',
      {
        className: 'struct-expand-btn',
        type: 'button',
        ariaLabel: isExpanded ? 'メンバを閉じる' : 'メンバを開く',
        onClick: (ev: MouseEvent) => {
          ev.stopPropagation();
          if (this.expandedEnumIds.has(en.id)) {
            this.expandedEnumIds.delete(en.id);
          } else {
            this.expandedEnumIds.add(en.id);
          }
          this.render(this.store.getSnapshot());
        },
      },
      isExpanded ? '▼' : '▶',
    );

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 50;
    nameInput.value = en.name;
    nameInput.placeholder = '列挙型名';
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
      this.updateEnum(en.id, (prev) => ({
        ...prev,
        name: nameInput.value.slice(0, 50),
      }));
    });

    const row = el(
      'div',
      {
        className: `cmd-row${isSelected ? ' is-selected' : ''}`,
        dataset: { enumId: en.id },
        onClick: () => {
          if (isCopyMode) return;
          this.selectedEnumId = isSelected ? null : en.id;
          this.render(this.store.getSnapshot());
        },
      },
      expandBtn,
      nameInput,
      el('span', { className: 'arg-label' }, `メンバ ${en.members.length}`),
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
            onClick: () => {
              this.expandedEnumIds.add(en.id);
              this.addEnumMember(en.id);
            },
          },
          '＋ 追加',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            disabled: index === 0,
            onClick: () => this.moveEnum(index, -1),
          },
          '▲ 上へ',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            disabled: index >= allEnums.length - 1,
            onClick: () => this.moveEnum(index, 1),
          },
          '▼ 下へ',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn is-danger',
            type: 'button',
            onClick: () => {
              this.selectedEnumId = null;
              this.expandedEnumIds.delete(en.id);
              this.store.deleteEnumById(en.id);
            },
          },
          '✖ 削除',
        ),
      );
      wrap.appendChild(toolbar);
    }

    if (isExpanded) {
      const membersWrap = el('div', { className: 'struct-fields-wrap' });
      const addGroup = isCopyMode
        ? null
        : en.members.length === 0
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
                  onClick: () => this.addEnumMember(en.id),
                },
                '＋ 追加',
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
                  onClick: () => this.addEnumMember(en.id, 0),
                },
                '⤒＋ 先頭に追加',
              ),
              el(
                'button',
                {
                  className: 'slot-add-btn',
                  type: 'button',
                  title: '末尾に追加',
                  ariaLabel: '末尾に追加',
                  onClick: () => this.addEnumMember(en.id),
                },
                '⤓＋ 末尾に追加',
              ),
            );
      membersWrap.appendChild(
        el(
          'div',
          { className: 'slot-header' },
          el('span', undefined, 'メンバ'),
          addGroup,
        ),
      );

      if (en.members.length === 0) {
        membersWrap.appendChild(
          el(
            'div',
            { className: 'empty-hint' },
            'メンバがありません。「＋ 追加」から追加できます。',
          ),
        );
      } else {
        for (let mi = 0; mi < en.members.length; mi++) {
          const m = en.members[mi];
          if (!m) continue;
          membersWrap.appendChild(
            this.renderEnumMemberRow(en, m, mi, isCopyMode),
          );
        }
      }
      wrap.appendChild(membersWrap);
    }

    return wrap;
  }

  private renderEnumMemberRow(
    en: EnumDef,
    member: EnumMemberDef,
    index: number,
    isCopyMode: boolean,
  ): HTMLElement {
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 50;
    nameInput.value = member.name;
    nameInput.placeholder = `メンバ${index + 1}`;
    nameInput.disabled = isCopyMode;
    nameInput.style.flex = '1 1 0';
    nameInput.style.minWidth = '0';
    nameInput.style.minHeight = '34px';
    nameInput.style.padding = '4px 6px';
    nameInput.addEventListener('change', () => {
      this.updateEnumMember(en.id, member.id, {
        name: nameInput.value.slice(0, 50),
      });
    });

    const valInput = document.createElement('input');
    valInput.type = 'number';
    valInput.min = '-9999';
    valInput.max = '9999';
    valInput.step = 'any';
    valInput.value = String(member.value);
    valInput.disabled = isCopyMode;
    valInput.style.width = '68px';
    valInput.style.minHeight = '34px';
    valInput.style.padding = '4px 6px';
    valInput.addEventListener('change', () => {
      const parsed = Number(valInput.value);
      const safe = Number.isFinite(parsed)
        ? Math.max(-9999, Math.min(9999, parsed))
        : 0;
      valInput.value = String(safe);
      this.updateEnumMember(en.id, member.id, { value: safe });
    });

    return el(
      'div',
      { className: 'struct-field-row' },
      nameInput,
      el('span', { className: 'arg-label' }, '値:'),
      valInput,
      el(
        'button',
        {
          className: 'row-tool-btn',
          type: 'button',
          disabled: isCopyMode || index === 0,
          onClick: () => this.moveEnumMember(en.id, index, -1),
        },
        '▲',
      ),
      el(
        'button',
        {
          className: 'row-tool-btn',
          type: 'button',
          disabled: isCopyMode || index >= en.members.length - 1,
          onClick: () => this.moveEnumMember(en.id, index, 1),
        },
        '▼',
      ),
      el(
        'button',
        {
          className: 'row-tool-btn is-danger',
          type: 'button',
          disabled: isCopyMode,
          onClick: () => this.deleteEnumMember(en.id, member.id),
        },
        '✖',
      ),
    );
  }

  private updateEnum(enumId: string, updater: (prev: EnumDef) => EnumDef): void {
    this.store.dispatch((prev) => ({
      ...prev,
      enums: (prev.enums ?? []).map((e) => (e.id === enumId ? updater(e) : e)),
    }));
  }

  private moveEnum(index: number, direction: -1 | 1): void {
    this.store.dispatch((prev) => {
      const list = [...(prev.enums ?? [])];
      const targetIdx = index + direction;
      if (targetIdx < 0 || targetIdx >= list.length) return prev;
      const a = list[index];
      const b = list[targetIdx];
      if (!a || !b) return prev;
      list[index] = b;
      list[targetIdx] = a;
      return { ...prev, enums: list };
    });
  }

  private addEnumMember(enumId: string, insertIndex?: number): void {
    this.updateEnum(enumId, (e) => {
      const nextMember: EnumMemberDef = {
        id: `em_${generateId()}`,
        name: `メンバ${e.members.length + 1}`,
        value: e.members.length,
      };
      const nextMembers = [...e.members];
      if (insertIndex !== undefined && insertIndex >= 0 && insertIndex <= nextMembers.length) {
        nextMembers.splice(insertIndex, 0, nextMember);
      } else {
        nextMembers.push(nextMember);
      }
      return { ...e, members: nextMembers };
    });
  }

  private updateEnumMember(
    enumId: string,
    memberId: string,
    patch: Partial<Pick<EnumMemberDef, 'name' | 'value'>>,
  ): void {
    this.updateEnum(enumId, (e) => ({
      ...e,
      members: e.members.map((m) => (m.id === memberId ? { ...m, ...patch } : m)),
    }));
  }

  private deleteEnumMember(enumId: string, memberId: string): void {
    this.updateEnum(enumId, (e) => ({
      ...e,
      members: e.members.filter((m) => m.id !== memberId),
    }));
  }

  private moveEnumMember(enumId: string, index: number, direction: -1 | 1): void {
    this.updateEnum(enumId, (e) => {
      const list = [...e.members];
      const targetIdx = index + direction;
      if (targetIdx < 0 || targetIdx >= list.length) return e;
      const a = list[index];
      const b = list[targetIdx];
      if (!a || !b) return e;
      list[index] = b;
      list[targetIdx] = a;
      return { ...e, members: list };
    });
  }

  private addNewStruct(): void {
    const newId = `st_${generateId()}`;
    this.selectedStructId = newId;
    this.expandedStructIds.add(newId);
    this.pendingFocusStructId = newId;
    this.store.dispatch((prev) => {
      const prevStructs = prev.structs ?? [];
      const nextStruct: StructDef = {
        id: newId,
        name: `構造体${prevStructs.length + 1}`,
        fields: [],
      };
      return {
        ...prev,
        structs: [...prevStructs, nextStruct],
      };
    });
  }

  private renderStructCard(
    st: StructDef,
    index: number,
    allStructs: readonly StructDef[],
    allEnums: readonly EnumDef[],
    isCopyMode: boolean,
  ): HTMLElement {
    const isSelected = !isCopyMode && this.selectedStructId === st.id;
    const isExpanded = this.expandedStructIds.has(st.id);
    const wrap = el('div', { className: 'cmd-node-wrap' });

    const expandBtn = el(
      'button',
      {
        className: 'struct-expand-btn',
        type: 'button',
        ariaLabel: isExpanded ? 'メンバを閉じる' : 'メンバを開く',
        onClick: (ev: MouseEvent) => {
          ev.stopPropagation();
          if (this.expandedStructIds.has(st.id)) {
            this.expandedStructIds.delete(st.id);
          } else {
            this.expandedStructIds.add(st.id);
          }
          this.render(this.store.getSnapshot());
        },
      },
      isExpanded ? '▼' : '▶',
    );

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 50;
    nameInput.value = st.name;
    nameInput.placeholder = '構造体名';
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
      this.updateStruct(st.id, (prev) => ({
        ...prev,
        name: nameInput.value.slice(0, 50),
      }));
    });

    const row = el(
      'div',
      {
        className: `cmd-row${isSelected ? ' is-selected' : ''}`,
        dataset: { structId: st.id },
        onClick: () => {
          if (isCopyMode) return;
          this.selectedStructId = isSelected ? null : st.id;
          this.render(this.store.getSnapshot());
        },
      },
      expandBtn,
      nameInput,
      el('span', { className: 'arg-label' }, `メンバ ${st.fields.length}`),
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
            onClick: () => {
              this.expandedStructIds.add(st.id);
              this.addStructField(st.id);
            },
          },
          '＋ 追加',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            disabled: index === 0,
            onClick: () => this.moveStruct(index, -1),
          },
          '▲ 上へ',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn',
            type: 'button',
            disabled: index >= allStructs.length - 1,
            onClick: () => this.moveStruct(index, 1),
          },
          '▼ 下へ',
        ),
        el(
          'button',
          {
            className: 'row-tool-btn is-danger',
            type: 'button',
            onClick: () => {
              this.selectedStructId = null;
              this.expandedStructIds.delete(st.id);
              this.store.deleteStructById(st.id);
            },
          },
          '✖ 削除',
        ),
      );
      wrap.appendChild(toolbar);
    }

    if (isExpanded) {
      const fieldsWrap = el('div', { className: 'struct-fields-wrap' });
      const allowedChildren = getAllowedChildStructs(allStructs, st.id);

      const addGroup = isCopyMode
        ? null
        : st.fields.length === 0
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
                  onClick: () => this.addStructField(st.id),
                },
                '＋ 追加',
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
                  onClick: () => this.addStructField(st.id, 0),
                },
                '⤒＋ 先頭に追加',
              ),
              el(
                'button',
                {
                  className: 'slot-add-btn',
                  type: 'button',
                  title: '末尾に追加',
                  ariaLabel: '末尾に追加',
                  onClick: () => this.addStructField(st.id),
                },
                '⤓＋ 末尾に追加',
              ),
            );
      fieldsWrap.appendChild(
        el(
          'div',
          { className: 'slot-header' },
          el('span', undefined, 'メンバ'),
          addGroup,
        ),
      );

      if (st.fields.length === 0) {
        fieldsWrap.appendChild(
          el(
            'div',
            { className: 'empty-hint' },
            'メンバがありません。「＋ 追加」から追加できます。',
          ),
        );
      } else {
        for (let fi = 0; fi < st.fields.length; fi++) {
          const f = st.fields[fi];
          if (!f) continue;
          fieldsWrap.appendChild(
            this.renderStructFieldRow(st, f, fi, allowedChildren, allEnums, isCopyMode),
          );
        }
      }
      wrap.appendChild(fieldsWrap);
    }

    return wrap;
  }

  private renderStructFieldRow(
    st: StructDef,
    field: StructFieldDef,
    index: number,
    allowedChildren: readonly StructDef[],
    allEnums: readonly EnumDef[],
    isCopyMode: boolean,
  ): HTMLElement {
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 50;
    nameInput.value = field.name;
    nameInput.placeholder = `メンバ${index + 1}`;
    nameInput.disabled = isCopyMode;
    nameInput.style.flex = '1 1 0';
    nameInput.style.minWidth = '0';
    nameInput.style.minHeight = '34px';
    nameInput.style.padding = '4px 6px';
    nameInput.addEventListener('change', () => {
      this.updateStructField(st.id, field.id, {
        name: nameInput.value.slice(0, 50),
      });
    });

    const typeSelect = document.createElement('select');
    typeSelect.className = 'var-type-select';
    typeSelect.disabled = isCopyMode;
    for (const [val, label] of [
      ['scalar', '数値'],
      ['array1d', '1次元'],
      ['array2d', '2次元'],
      ['struct', '構造体'],
      ['enum', '列挙型'],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if (field.varType === val) opt.selected = true;
      typeSelect.appendChild(opt);
    }
    typeSelect.addEventListener('change', () => {
      const nextType = typeSelect.value as VarType;
      if (nextType === 'struct') {
        const fallbackSid =
          field.structId && allowedChildren.some((c) => c.id === field.structId)
            ? field.structId
            : allowedChildren[0]?.id;
        this.updateStructField(st.id, field.id, {
          varType: nextType,
          structId: fallbackSid,
          enumId: undefined,
        });
      } else if (nextType === 'enum') {
        const fallbackEid =
          field.enumId && allEnums.some((e) => e.id === field.enumId)
            ? field.enumId
            : allEnums[0]?.id;
        this.updateStructField(st.id, field.id, {
          varType: nextType,
          structId: undefined,
          enumId: fallbackEid,
        });
      } else if (nextType === 'scalar') {
        this.updateStructField(st.id, field.id, {
          varType: nextType,
          structId: undefined,
          enumId: undefined,
        });
      } else {
        this.updateStructField(st.id, field.id, { varType: nextType });
      }
    });

    const extraControls: HTMLElement[] = [];
    if (field.varType === 'enum') {
      const eidSel = document.createElement('select');
      eidSel.className = 'var-type-select';
      eidSel.disabled = isCopyMode || allEnums.length === 0;
      if (allEnums.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '(列挙型なし)';
        eidSel.appendChild(opt);
      }
      for (const e of allEnums) {
        const opt = document.createElement('option');
        opt.value = e.id;
        opt.textContent = e.name.trim() || '(名称未設定)';
        if (field.enumId === e.id) opt.selected = true;
        eidSel.appendChild(opt);
      }
      eidSel.addEventListener('change', () => {
        this.updateStructField(st.id, field.id, {
          enumId: eidSel.value ? eidSel.value : undefined,
        });
      });
      extraControls.push(eidSel);
    } else if (field.varType === 'struct' || field.varType === 'array1d' || field.varType === 'array2d') {
      const allowScalar = field.varType !== 'struct';
      const sidSel = document.createElement('select');
      sidSel.className = 'var-type-select';
      sidSel.disabled = isCopyMode || (!allowScalar && allowedChildren.length === 0);
      if (allowScalar) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '数値';
        if (!field.structId && !field.enumId) opt.selected = true;
        sidSel.appendChild(opt);
        for (const e of allEnums) {
          const opt = document.createElement('option');
          opt.value = `e:${e.id}`;
          opt.textContent = `列挙型: ${e.name.trim() || '(名称未設定)'}`;
          if (field.enumId === e.id) opt.selected = true;
          sidSel.appendChild(opt);
        }
      } else if (allowedChildren.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '(選択可なし)';
        sidSel.appendChild(opt);
      }
      for (const c of allowedChildren) {
        const opt = document.createElement('option');
        opt.value = allowScalar ? `s:${c.id}` : c.id;
        opt.textContent = c.name.trim() || '(名称未設定)';
        if (field.structId === c.id) opt.selected = true;
        sidSel.appendChild(opt);
      }
      sidSel.addEventListener('change', () => {
        const val = sidSel.value;
        if (allowScalar && val.startsWith('e:')) {
          this.updateStructField(st.id, field.id, { structId: undefined, enumId: val.slice(2) });
        } else if (allowScalar && val.startsWith('s:')) {
          this.updateStructField(st.id, field.id, { structId: val.slice(2), enumId: undefined });
        } else if (allowScalar) {
          this.updateStructField(st.id, field.id, { structId: undefined, enumId: undefined });
        } else {
          this.updateStructField(st.id, field.id, { structId: val ? val : undefined });
        }
      });
      extraControls.push(sidSel);

      const makeFieldSizeInput = (
        value: number,
        maxVal: number,
        width: string,
        onCommit: (safe: number) => void,
      ): HTMLInputElement => {
        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'var-init-input';
        input.min = '0';
        input.max = String(maxVal);
        input.step = '1';
        input.value = String(value);
        input.disabled = isCopyMode;
        input.style.width = width;
        input.style.minHeight = '34px';
        input.style.padding = '4px 6px';
        input.addEventListener('change', () => {
          const parsed = Number(input.value);
          const safe = Number.isFinite(parsed)
            ? Math.max(0, Math.min(maxVal, Math.trunc(parsed)))
            : 0;
          input.value = String(safe);
          onCommit(safe);
        });
        return input;
      };

      if (field.varType === 'array1d') {
        extraControls.push(
          el('span', { className: 'arg-label' }, '要素数:'),
          makeFieldSizeInput(field.initialLength ?? 0, 1000, '60px', (safe) => {
            this.updateStructField(st.id, field.id, { initialLength: safe });
          }),
        );
      } else if (field.varType === 'array2d') {
        extraControls.push(
          el('span', { className: 'arg-label' }, '行数:'),
          makeFieldSizeInput(field.initialRows ?? 0, 100, '52px', (safe) => {
            this.updateStructField(st.id, field.id, { initialRows: safe });
          }),
          el('span', { className: 'arg-label' }, '列数:'),
          makeFieldSizeInput(field.initialCols ?? 0, 100, '52px', (safe) => {
            this.updateStructField(st.id, field.id, { initialCols: safe });
          }),
        );
      }
    }

    return el(
      'div',
      { className: 'struct-field-row' },
      nameInput,
      typeSelect,
      ...extraControls,
      el(
        'button',
        {
          className: 'row-tool-btn',
          type: 'button',
          disabled: isCopyMode || index === 0,
          onClick: () => this.moveStructField(st.id, index, -1),
        },
        '▲',
      ),
      el(
        'button',
        {
          className: 'row-tool-btn',
          type: 'button',
          disabled: isCopyMode || index >= st.fields.length - 1,
          onClick: () => this.moveStructField(st.id, index, 1),
        },
        '▼',
      ),
      el(
        'button',
        {
          className: 'row-tool-btn is-danger',
          type: 'button',
          disabled: isCopyMode,
          onClick: () => this.deleteStructField(st.id, field.id),
        },
        '✖',
      ),
    );
  }

  private updateStruct(structId: string, updater: (prev: StructDef) => StructDef): void {
    this.store.dispatch((prev) => ({
      ...prev,
      structs: (prev.structs ?? []).map((s) => (s.id === structId ? updater(s) : s)),
    }));
  }

  private moveStruct(index: number, direction: -1 | 1): void {
    this.store.dispatch((prev) => {
      const list = [...(prev.structs ?? [])];
      const targetIdx = index + direction;
      if (targetIdx < 0 || targetIdx >= list.length) return prev;
      const a = list[index];
      const b = list[targetIdx];
      if (!a || !b) return prev;
      list[index] = b;
      list[targetIdx] = a;
      return { ...prev, structs: list };
    });
  }

  private addStructField(structId: string, insertIndex?: number): void {
    this.updateStruct(structId, (s) => {
      const nextField: StructFieldDef = {
        id: `sf_${generateId()}`,
        name: `メンバ${s.fields.length + 1}`,
        varType: 'scalar',
      };
      const nextFields = [...s.fields];
      if (insertIndex !== undefined && insertIndex >= 0 && insertIndex <= nextFields.length) {
        nextFields.splice(insertIndex, 0, nextField);
      } else {
        nextFields.push(nextField);
      }
      return {
        ...s,
        fields: nextFields,
      };
    });
  }

  private updateStructField(
    structId: string,
    fieldId: string,
    patch: {
      name?: string;
      varType?: VarType;
      structId?: string | undefined;
      enumId?: string | undefined;
      initialLength?: number;
      initialRows?: number;
      initialCols?: number;
    },
  ): void {
    this.updateStruct(structId, (s) => ({
      ...s,
      fields: s.fields.map((f) => {
        if (f.id !== fieldId) return f;
        const { structId: patchSid, enumId: patchEid, ...restPatch } = patch;
        const base: Record<string, unknown> = { ...f, ...restPatch };
        if ('structId' in patch) {
          if (patchSid === undefined) delete base['structId'];
          else base['structId'] = patchSid;
        }
        if ('enumId' in patch) {
          if (patchEid === undefined) delete base['enumId'];
          else base['enumId'] = patchEid;
        }
        return base as unknown as StructFieldDef;
      }),
    }));
  }

  private deleteStructField(structId: string, fieldId: string): void {
    this.updateStruct(structId, (s) => ({
      ...s,
      fields: s.fields.filter((f) => f.id !== fieldId),
    }));
  }

  private moveStructField(structId: string, index: number, direction: -1 | 1): void {
    this.updateStruct(structId, (s) => {
      const list = [...s.fields];
      const targetIdx = index + direction;
      if (targetIdx < 0 || targetIdx >= list.length) return s;
      const a = list[index];
      const b = list[targetIdx];
      if (!a || !b) return s;
      list[index] = b;
      list[targetIdx] = a;
      return { ...s, fields: list };
    });
  }
}
