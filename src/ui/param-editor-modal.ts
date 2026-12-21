import { generateId, getAvailableVariables } from '../domain/tree-ops.js';
import type {
  ArgType,
  ArgValue,
  CommandNode,
  CommandParamSpec,
  ComparisonSymbol,
  GamepadButton,
  OperatorSymbol,
  ParamDef,
  Project,
  VarType,
} from '../domain/types.js';
import { CommandRegistry } from '../master/commands/index.js';
import { SpriteCatalog } from '../master/sprites/index.js';
import { SpriteRasterizer } from '../renderer/sprite-rasterizer.js';
import { clearElement, el } from './dom-helpers.js';

export interface CustomSpriteEntry {
  readonly id: string;
  readonly name: string;
  readonly pixels: readonly number[] | Uint8Array;
}

const TYPE_TAB_LABELS: Readonly<Record<ArgType, string>> = {
  String: '文字',
  Number: '数値',
  Variable: '変数',
  Operator: '演算子',
  Comparison: '比較',
  Sprite: '画像',
  Gamepad: 'パッド',
  SortOrder: '並び順',
};

const OPERATORS: readonly { sym: OperatorSymbol; label: string }[] = [
  { sym: '+', label: '+ (たす)' },
  { sym: '-', label: '- (ひく)' },
  { sym: '*', label: '* (かける)' },
  { sym: '/', label: '/ (わる)' },
  { sym: '%', label: '% (あまり)' },
  { sym: '^', label: '^ (べき乗)' },
];

const COMPARISONS: readonly { sym: ComparisonSymbol; label: string }[] = [
  { sym: '==', label: 'A == B（等しい）' },
  { sym: '!=', label: 'A != B（異なる）' },
  { sym: '<', label: 'A < B（より小さい）' },
  { sym: '<=', label: 'A <= B（以下）' },
  { sym: '>', label: 'A > B（より大きい）' },
  { sym: '>=', label: 'A >= B（以上）' },
];

/**
 * パラメータ入力ダイアログ（全7種）およびオリジナル定義設定モーダル
 *
 * 拡張性のポイント:
 * 画像選択タブは `SpriteCatalog.getCategories()` と `SpriteCatalog.getByCategory()` を
 * 動的に走査してタブと8×8プレビューを4列グリッドで生成するため、マスターに画像やカテゴリを
 * 追加するだけで自動的にUIへ反映されます。
 */
export class ParamEditorModal {
  private readonly modalRootEl: HTMLElement;
  private readonly rasterizer: SpriteRasterizer;
  private readonly getCustomSprites: () => readonly CustomSpriteEntry[];

  constructor(options: {
    modalRootEl: HTMLElement;
    rasterizer?: SpriteRasterizer;
    getCustomSprites?: () => readonly CustomSpriteEntry[];
  }) {
    this.modalRootEl = options.modalRootEl;
    this.rasterizer = options.rasterizer ?? new SpriteRasterizer();
    this.getCustomSprites = options.getCustomSprites ?? (() => []);
  }

  close(): void {
    this.modalRootEl.hidden = true;
    clearElement(this.modalRootEl);
  }

  /**
   * コマンドの引数編集モーダルを開きます。
   */
  openArgEditor(options: {
    project: Project;
    ancestors: readonly CommandNode[];
    paramSpec: CommandParamSpec;
    currentValue: ArgValue | null;
    onApply: (nextValue: ArgValue | null) => void;
  }): void {
    const allowed = options.paramSpec.allowedTypes;
    let activeType: ArgType =
      options.currentValue && allowed.includes(options.currentValue[0])
        ? options.currentValue[0]
        : (allowed[0] ?? 'Number');

    let selectedSpriteCat =
      options.currentValue?.[0] === 'Sprite' &&
      !SpriteCatalog.has(options.currentValue[1]) &&
      this.getCustomSprites().some((cs) => cs.id === options.currentValue?.[1])
        ? 'custom'
        : (SpriteCatalog.getCategories()[0]?.id ?? 'character');

    const render = (): void => {
      clearElement(this.modalRootEl);
      this.modalRootEl.hidden = false;

      const card = el('div', { className: 'modal-card' });
      card.appendChild(
        el(
          'div',
          { className: 'sheet-header' },
          el('span', undefined, `${options.paramSpec.name} の設定`),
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

      if (allowed.length > 1) {
        const tabs = el('div', { className: 'sheet-categories' });
        for (const t of allowed) {
          tabs.appendChild(
            el(
              'button',
              {
                className: `cat-tab${activeType === t ? ' is-active' : ''}`,
                type: 'button',
                onClick: () => {
                  activeType = t;
                  render();
                },
              },
              TYPE_TAB_LABELS[t],
            ),
          );
        }
        card.appendChild(tabs);
      }

      const body = this.buildTypeEditorBody({
        activeType,
        currentValue: options.currentValue,
        project: options.project,
        ancestors: options.ancestors,
        allowedVarTypes: options.paramSpec.allowedVarTypes ?? ['scalar'],
        rejectReadOnly: options.paramSpec.rejectReadOnly === true,
        alphabetOnly: options.paramSpec.alphabetOnly === true,
        selectedSpriteCat,
        onChangeSpriteCat: (catId) => {
          selectedSpriteCat = catId;
          render();
        },
        onCommit: (val) => {
          options.onApply(val);
          this.close();
        },
      });
      card.appendChild(body);

      card.appendChild(
        el(
          'button',
          {
            className: 'row-tool-btn is-danger',
            type: 'button',
            onClick: () => {
              options.onApply(null);
              this.close();
            },
          },
          '未設定に戻す',
        ),
      );

      this.modalRootEl.onclick = (ev) => {
        if (ev.target === this.modalRootEl) this.close();
      };
      this.modalRootEl.appendChild(card);
    };

    render();
  }

  /**
   * コンテナコマンド（イベント・制御・forEach等）のローカル変数を設定するモーダルを開きます。
   */
  openLocalVarsSettings(options: {
    title: string;
    node: CommandNode;
    onSave: (
      nextLocalVars: readonly ParamDef[],
      nextBuiltinLocalNames?: Readonly<Record<string, string>>,
    ) => void;
  }): void {
    const localVars: ParamDef[] = [...(options.node.localVars ?? [])];
    const builtinSpecLocals =
      (options.node.commandId === 'repeat' || options.node.commandId === 'for_each') &&
      CommandRegistry.isBuiltinId(options.node.commandId)
        ? (CommandRegistry.getSpec(options.node.commandId)?.localVars ?? [])
        : [];
    const builtinLocalNames: Record<string, string> = {
      ...(options.node.builtinLocalNames ?? {}),
    };

    const render = (): void => {
      clearElement(this.modalRootEl);
      this.modalRootEl.hidden = false;

      const card = el('div', { className: 'modal-card' });
      card.appendChild(
        el(
          'div',
          { className: 'sheet-header' },
          el('span', undefined, `${options.title} のローカル変数設定`),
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

      if (builtinSpecLocals.length > 0) {
        card.appendChild(
          el('div', { className: 'slot-header' }, '組み込みローカル変数（名前のみ変更可）'),
        );
        for (const blv of builtinSpecLocals) {
          const nameInput = document.createElement('input');
          nameInput.type = 'text';
          nameInput.maxLength = 50;
          nameInput.value = builtinLocalNames[blv.id] ?? blv.name;
          nameInput.placeholder = blv.name;
          nameInput.style.flex = '1 1 0';
          nameInput.style.minWidth = '0';
          nameInput.style.minHeight = '36px';
          nameInput.style.padding = '4px 8px';
          nameInput.addEventListener('input', () => {
            const val = nameInput.value.slice(0, 50);
            if (val.trim()) {
              builtinLocalNames[blv.id] = val;
            } else {
              delete builtinLocalNames[blv.id];
            }
          });
          card.appendChild(
            el(
              'div',
              { className: 'var-def-row' },
              el('span', { className: 'arg-label' }, '_'),
              nameInput,
            ),
          );
        }
        card.appendChild(
          el('div', { className: 'slot-header' }, '追加ローカル変数'),
        );
      }

      for (let i = 0; i < localVars.length; i++) {
        const item = localVars[i];
        if (!item) continue;

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.maxLength = 50;
        nameInput.value = item.name;
        nameInput.placeholder = `ローカル変数${i + 1}`;
        nameInput.style.flex = '1 1 0';
        nameInput.style.minWidth = '0';
        nameInput.style.minHeight = '36px';
        nameInput.style.padding = '4px 8px';
        nameInput.addEventListener('input', () => {
          localVars[i] = { ...localVars[i], name: nameInput.value.slice(0, 50) };
        });

        const typeSelect = document.createElement('select');
        typeSelect.className = 'var-type-select';
        const curType: VarType = item.varType ?? 'scalar';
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
        typeSelect.addEventListener('change', () => {
          const nextType = typeSelect.value as VarType;
          localVars[i] = { ...localVars[i], varType: nextType };
        });

        const row = el(
          'div',
          { className: 'var-def-row' },
          nameInput,
          typeSelect,
          el(
            'button',
            {
              className: 'row-tool-btn',
              type: 'button',
              disabled: i === 0,
              onClick: () => {
                const prev = localVars[i - 1];
                const cur = localVars[i];
                if (prev && cur) {
                  localVars[i - 1] = cur;
                  localVars[i] = prev;
                  render();
                }
              },
            },
            '▲',
          ),
          el(
            'button',
            {
              className: 'row-tool-btn',
              type: 'button',
              disabled: i >= localVars.length - 1,
              onClick: () => {
                const next = localVars[i + 1];
                const cur = localVars[i];
                if (next && cur) {
                  localVars[i + 1] = cur;
                  localVars[i] = next;
                  render();
                }
              },
            },
            '▼',
          ),
          el(
            'button',
            {
              className: 'row-tool-btn is-danger',
              type: 'button',
              onClick: () => {
                localVars.splice(i, 1);
                render();
              },
            },
            '✖',
          ),
        );
        card.appendChild(row);
      }

      card.appendChild(
        el(
          'button',
          {
            className: 'slot-add-btn',
            type: 'button',
            onClick: () => {
              localVars.push({
                id: generateId(),
                name: `ローカル変数${localVars.length + 1}`,
                allowedTypes: ['Number', 'Variable'],
              });
              render();
            },
          },
          '＋ ローカル変数を追加',
        ),
      );

      card.appendChild(
        el(
          'button',
          {
            className: 'footer-btn-primary',
            type: 'button',
            onClick: () => {
              options.onSave(
                localVars,
                builtinSpecLocals.length > 0 ? builtinLocalNames : undefined,
              );
              this.close();
            },
          },
          '決定',
        ),
      );

      this.modalRootEl.onclick = (ev) => {
        if (ev.target === this.modalRootEl) this.close();
      };
      this.modalRootEl.appendChild(card);
    };

    render();
  }

  /**
   * オリジナル定義（define）の仮引数・ローカル変数・戻り値を設定するモーダルを開きます。
   */
  openDefineSettings(options: {
    defineNode: CommandNode;
    onSave: (
      nextParams: readonly ParamDef[],
      nextLocalVars: readonly ParamDef[],
      nextReturns: readonly ParamDef[],
    ) => void;
  }): void {
    let params: ParamDef[] = [...(options.defineNode.params ?? [])];
    let localVars: ParamDef[] = [...(options.defineNode.localVars ?? [])];
    let returns: ParamDef[] = options.defineNode.returns
      ? [...options.defineNode.returns]
      : Array.from(
          { length: Math.max(0, Math.floor(options.defineNode.returnCount ?? 0)) },
          (_, idx) => ({
            id: generateId(),
            name: `戻り値${idx + 1}`,
            allowedTypes: ['Number', 'Variable'] as const,
          }),
        );

    const renderVarList = (
      card: HTMLElement,
      title: string,
      list: ParamDef[],
      placeholderPrefix: string,
      addLabel: string,
      rerender: () => void,
    ): void => {
      card.appendChild(el('div', { className: 'slot-header' }, title));
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item) continue;

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.maxLength = 50;
        nameInput.value = item.name;
        nameInput.placeholder = `${placeholderPrefix}${i + 1}`;
        nameInput.style.flex = '1 1 0';
        nameInput.style.minWidth = '0';
        nameInput.style.minHeight = '38px';
        nameInput.style.padding = '4px 8px';
        nameInput.addEventListener('input', () => {
          list[i] = { ...list[i], name: nameInput.value.slice(0, 50) };
        });

        const typeSelect = document.createElement('select');
        typeSelect.className = 'var-type-select';
        const curType: VarType = item.varType ?? 'scalar';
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
        typeSelect.addEventListener('change', () => {
          const nextType = typeSelect.value as VarType;
          list[i] = { ...list[i], varType: nextType };
        });

        const row = el(
          'div',
          { className: 'var-def-row' },
          nameInput,
          typeSelect,
          el(
            'button',
            {
              className: 'row-tool-btn',
              type: 'button',
              disabled: i === 0,
              onClick: () => {
                const prev = list[i - 1];
                const cur = list[i];
                if (prev && cur) {
                  list[i - 1] = cur;
                  list[i] = prev;
                  rerender();
                }
              },
            },
            '▲',
          ),
          el(
            'button',
            {
              className: 'row-tool-btn',
              type: 'button',
              disabled: i >= list.length - 1,
              onClick: () => {
                const next = list[i + 1];
                const cur = list[i];
                if (next && cur) {
                  list[i + 1] = cur;
                  list[i] = next;
                  rerender();
                }
              },
            },
            '▼',
          ),
          el(
            'button',
            {
              className: 'row-tool-btn is-danger',
              type: 'button',
              onClick: () => {
                list.splice(i, 1);
                rerender();
              },
            },
            '✖',
          ),
        );
        card.appendChild(row);
      }

      card.appendChild(
        el(
          'button',
          {
            className: 'slot-add-btn',
            type: 'button',
            onClick: () => {
              list.push({
                id: generateId(),
                name: `${placeholderPrefix}${list.length + 1}`,
                allowedTypes: ['Number', 'Variable'],
              });
              rerender();
            },
          },
          addLabel,
        ),
      );
    };

    const render = (): void => {
      clearElement(this.modalRootEl);
      this.modalRootEl.hidden = false;

      const card = el('div', { className: 'modal-card' });
      card.appendChild(
        el(
          'div',
          { className: 'sheet-header' },
          el('span', undefined, 'オリジナルコマンド設定'),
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

      renderVarList(
        card,
        '戻り値一覧（Rバッジ）',
        returns,
        '戻り値',
        '＋ 戻り値を追加',
        render,
      );

      renderVarList(
        card,
        '仮引数一覧',
        params,
        '引数',
        '＋ 仮引数を追加',
        render,
      );

      renderVarList(
        card,
        'ローカル変数一覧',
        localVars,
        'ローカル変数',
        '＋ ローカル変数を追加',
        render,
      );

      card.appendChild(
        el(
          'button',
          {
            className: 'footer-btn-primary',
            type: 'button',
            onClick: () => {
              options.onSave(params, localVars, returns);
              this.close();
            },
          },
          '決定',
        ),
      );

      this.modalRootEl.onclick = (ev) => {
        if (ev.target === this.modalRootEl) this.close();
      };
      this.modalRootEl.appendChild(card);
    };

    render();
  }

  private buildTypeEditorBody(opts: {
    activeType: ArgType;
    currentValue: ArgValue | null;
    project: Project;
    ancestors: readonly CommandNode[];
    allowedVarTypes: readonly VarType[];
    rejectReadOnly: boolean;
    alphabetOnly: boolean;
    selectedSpriteCat: string;
    onChangeSpriteCat: (catId: string) => void;
    onCommit: (val: ArgValue) => void;
  }): HTMLElement {
    switch (opts.activeType) {
      case 'String': {
        const input = document.createElement('input');
        input.type = 'text';
        input.maxLength = 50;
        const sanitizeAlphabet = (raw: string): string =>
          raw.replace(/[^A-Za-z ]/g, '').toUpperCase().slice(0, 50);
        const initialStr =
          opts.currentValue && opts.currentValue[0] === 'String'
            ? opts.currentValue[1]
            : '';
        input.value = opts.alphabetOnly ? sanitizeAlphabet(initialStr) : initialStr;
        if (opts.alphabetOnly) {
          input.placeholder = '例: GAME OVER（半角英字とスペース）';
          input.addEventListener('input', () => {
            const cleaned = sanitizeAlphabet(input.value);
            if (input.value !== cleaned) {
              input.value = cleaned;
            }
          });
        }
        input.style.minHeight = '44px';
        input.style.padding = '8px 10px';
        input.style.fontSize = '16px';

        const submit = (): void => {
          const val = opts.alphabetOnly
            ? sanitizeAlphabet(input.value)
            : input.value.slice(0, 50);
          opts.onCommit(['String', val]);
        };
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            submit();
          }
        });
        requestAnimationFrame(() => input.focus());

        return el(
          'div',
          { className: 'cmd-node-wrap' },
          input,
          el(
            'button',
            {
              className: 'footer-btn-primary',
              type: 'button',
              onClick: submit,
            },
            '決定',
          ),
        );
      }

      case 'Number': {
        const input = document.createElement('input');
        input.type = 'number';
        input.step = 'any';
        input.value =
          opts.currentValue && opts.currentValue[0] === 'Number'
            ? String(opts.currentValue[1])
            : '0';
        input.style.minHeight = '44px';
        input.style.padding = '8px 10px';
        input.style.fontSize = '16px';

        const submit = (): void => {
          const parsed = Number(input.value);
          const safe = Number.isFinite(parsed)
            ? Math.max(-9999, Math.min(9999, parsed))
            : 0;
          opts.onCommit(['Number', safe]);
        };
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            submit();
          }
        });
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });

        return el(
          'div',
          { className: 'cmd-node-wrap' },
          input,
          el(
            'button',
            {
              className: 'footer-btn-primary',
              type: 'button',
              onClick: submit,
            },
            '決定',
          ),
        );
      }

      case 'Variable': {
        const vars = getAvailableVariables(opts.project, opts.ancestors);
        const allowedVarTypes = opts.allowedVarTypes;
        const filtered = vars.filter(
          (v) =>
            allowedVarTypes.includes(v.varType) &&
            (!opts.rejectReadOnly || !v.readOnly),
        );

        const wrap = el('div', { className: 'sheet-grid' });
        if (filtered.length === 0) {
          wrap.appendChild(
            el(
              'div',
              { className: 'empty-hint' },
              '条件に合う変数・配列がありません。「変数」タブやローカル変数設定で追加してください。',
            ),
          );
          return wrap;
        }

        const typeTag = (vt: VarType): string =>
          vt === 'array1d' ? ' [1次元]' : vt === 'array2d' ? ' [2次元]' : '';

        for (const v of filtered) {
          const isCurrent =
            opts.currentValue?.[0] === 'Variable' &&
            opts.currentValue[1] === v.id;
          wrap.appendChild(
            el(
              'button',
              {
                className: `cmd-pick-btn${isCurrent ? ' is-selected' : ''}`,
                type: 'button',
                onClick: () => opts.onCommit(['Variable', v.id]),
              },
              el('span', { className: 'cmd-pick-name' }, `${v.name}${typeTag(v.varType)}`),
              el(
                'span',
                { className: 'cmd-pick-desc' },
                `${v.sourceLabel}${v.readOnly ? ' (読取専用)' : ''}`,
              ),
            ),
          );
        }
        return wrap;
      }

      case 'SortOrder': {
        const grid = el('div', { className: 'sheet-grid' });
        for (const item of [
          { val: 'asc' as const, label: '昇順（小さい順）' },
          { val: 'desc' as const, label: '降順（大きい順）' },
        ]) {
          grid.appendChild(
            el(
              'button',
              {
                className: 'cmd-pick-btn',
                type: 'button',
                onClick: () => opts.onCommit(['SortOrder', item.val]),
              },
              el('span', { className: 'cmd-pick-name' }, item.label),
            ),
          );
        }
        return grid;
      }

      case 'Operator': {
        const grid = el('div', { className: 'sheet-grid' });
        for (const op of OPERATORS) {
          grid.appendChild(
            el(
              'button',
              {
                className: 'cmd-pick-btn',
                type: 'button',
                onClick: () => opts.onCommit(['Operator', op.sym]),
              },
              el('span', { className: 'cmd-pick-name' }, op.label),
            ),
          );
        }
        return grid;
      }

      case 'Comparison': {
        const grid = el('div', { className: 'sheet-grid' });
        for (const cmp of COMPARISONS) {
          grid.appendChild(
            el(
              'button',
              {
                className: 'cmd-pick-btn',
                type: 'button',
                onClick: () => opts.onCommit(['Comparison', cmp.sym]),
              },
              el('span', { className: 'cmd-pick-name' }, cmp.label),
            ),
          );
        }
        return grid;
      }

      case 'Sprite': {
        const container = el('div', { className: 'cmd-node-wrap' });
        const cats = SpriteCatalog.getCategories();
        const customSprites = this.getCustomSprites();

        const catBar = el('div', { className: 'sheet-categories' });
        for (const c of cats) {
          catBar.appendChild(
            el(
              'button',
              {
                className: `cat-tab${opts.selectedSpriteCat === c.id ? ' is-active' : ''}`,
                type: 'button',
                onClick: () => opts.onChangeSpriteCat(c.id),
              },
              c.label,
            ),
          );
        }
        catBar.appendChild(
          el(
            'button',
            {
              className: `cat-tab${opts.selectedSpriteCat === 'custom' ? ' is-active' : ''}`,
              type: 'button',
              onClick: () => opts.onChangeSpriteCat('custom'),
            },
            'オリジナル',
          ),
        );
        container.appendChild(catBar);

        // 4列コンパクトグリッドで表示
        const grid = el('div', { className: 'sprite-grid' });
        const currentSpriteId =
          opts.currentValue?.[0] === 'Sprite' ? opts.currentValue[1] : null;

        if (opts.selectedSpriteCat === 'custom') {
          if (customSprites.length === 0) {
            container.appendChild(
              el(
                'div',
                { className: 'empty-hint' },
                '「画像」タブからオリジナル画像を追加できます。',
              ),
            );
            return container;
          }
          for (const cs of customSprites) {
            const preview = document.createElement('canvas');
            preview.width = 32;
            preview.height = 32;
            this.drawRawPixelsPreview(preview, cs.pixels);
            grid.appendChild(
              el(
                'button',
                {
                  className: `sprite-pick-btn${currentSpriteId === cs.id ? ' is-selected' : ''}`,
                  type: 'button',
                  onClick: () => opts.onCommit(['Sprite', cs.id]),
                },
                preview,
                el('span', { className: 'sprite-pick-name' }, cs.name),
              ),
            );
          }
        } else {
          for (const item of SpriteCatalog.getByCategory(opts.selectedSpriteCat)) {
            const preview = document.createElement('canvas');
            preview.width = 32;
            preview.height = 32;
            this.rasterizer.renderPreviewToCanvas(preview, item.def.id);
            grid.appendChild(
              el(
                'button',
                {
                  className: `sprite-pick-btn${currentSpriteId === item.def.id ? ' is-selected' : ''}`,
                  type: 'button',
                  onClick: () => opts.onCommit(['Sprite', item.def.id]),
                },
                preview,
                el('span', { className: 'sprite-pick-name' }, item.def.name),
              ),
            );
          }
        }
        container.appendChild(grid);
        return container;
      }

      case 'Gamepad': {
        const dpad = el('div', { className: 'dpad-area' });
        const buttons: { btn: GamepadButton; label: string; cls: string }[] = [
          { btn: 'Up', label: '▲', cls: 'dpad-up' },
          { btn: 'Left', label: '◀', cls: 'dpad-left' },
          { btn: 'Right', label: '▶', cls: 'dpad-right' },
          { btn: 'Down', label: '▼', cls: 'dpad-down' },
        ];
        for (const b of buttons) {
          const elBtn = el(
            'button',
            {
              className: `icon-btn ${b.cls}`,
              type: 'button',
              onClick: () => opts.onCommit(['Gamepad', b.btn]),
            },
            b.label,
          );
          dpad.appendChild(elBtn);
        }

        const ab = el(
          'div',
          { className: 'ab-area' },
          el(
            'button',
            {
              className: 'ab-btn ab-btn-b',
              type: 'button',
              onClick: () => opts.onCommit(['Gamepad', 'B']),
            },
            'B',
          ),
          el(
            'button',
            {
              className: 'ab-btn ab-btn-a',
              type: 'button',
              onClick: () => opts.onCommit(['Gamepad', 'A']),
            },
            'A',
          ),
        );

        return el('div', { className: 'virtual-pad' }, dpad, ab);
      }
    }
  }

  private drawRawPixelsPreview(
    canvas: HTMLCanvasElement,
    pixels: readonly number[] | Uint8Array,
  ): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#FFFFFF';
    const scale = canvas.width / 8;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        if (pixels[y * 8 + x] === 1) {
          ctx.fillRect(x * scale, y * scale, scale, scale);
        }
      }
    }
  }
}
