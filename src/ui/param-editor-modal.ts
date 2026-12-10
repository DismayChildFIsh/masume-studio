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
} from '../domain/types.js';
import { SpriteCatalog } from '../master/sprites/index.js';
import { SpriteRasterizer } from '../renderer/sprite-rasterizer.js';
import { clearElement, el } from './dom-helpers.js';

export interface CustomSpriteEntry {
  readonly id: string;
  readonly name: string;
  readonly pixels: Uint8Array;
}

const TYPE_TAB_LABELS: Readonly<Record<ArgType, string>> = {
  String: '文字',
  Number: '数値',
  Variable: '変数',
  Operator: '演算子',
  Comparison: '比較',
  Sprite: '画像',
  Gamepad: 'パッド',
};

const OPERATORS: readonly { sym: OperatorSymbol; label: string }[] = [
  { sym: '+', label: '+ (たす)' },
  { sym: '-', label: '- (ひく)' },
  { sym: '*', label: '* (かける)' },
  { sym: '/', label: '/ (わる)' },
  { sym: '%', label: '% (あまり)' },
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
      SpriteCatalog.getCategories()[0]?.id ?? 'character';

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
        rejectReadOnly: options.paramSpec.rejectReadOnly === true,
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
   * オリジナル定義（define）の仮引数・ローカル変数・戻り値個数を設定するモーダルを開きます。
   */
  openDefineSettings(options: {
    defineNode: CommandNode;
    onSave: (
      nextParams: readonly ParamDef[],
      nextLocalVars: readonly ParamDef[],
      nextReturnCount: number,
    ) => void;
  }): void {
    let params: ParamDef[] = [...(options.defineNode.params ?? [])];
    let localVars: ParamDef[] = [...(options.defineNode.localVars ?? [])];
    let returnCount = Math.max(
      0,
      Math.floor(options.defineNode.returnCount ?? 0),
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
        nameInput.style.flex = '1';
        nameInput.style.minHeight = '38px';
        nameInput.style.padding = '4px 8px';
        nameInput.addEventListener('input', () => {
          list[i] = { ...item, name: nameInput.value.slice(0, 50) };
        });

        const row = el(
          'div',
          { className: 'header-group' },
          nameInput,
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

      // 戻り値の個数設定（初期値 0）
      const retInput = document.createElement('input');
      retInput.type = 'number';
      retInput.min = '0';
      retInput.max = '16';
      retInput.step = '1';
      retInput.value = String(returnCount);
      retInput.style.width = '64px';
      retInput.style.minHeight = '36px';
      retInput.style.textAlign = 'center';
      retInput.addEventListener('change', () => {
        const parsed = Math.floor(Number(retInput.value));
        returnCount = Number.isFinite(parsed)
          ? Math.max(0, Math.min(16, parsed))
          : 0;
        render();
      });

      const retRow = el(
        'div',
        { className: 'toggle-row' },
        el('span', undefined, '戻り値の個数（Rバッジ）'),
        el(
          'div',
          { className: 'header-group' },
          el(
            'button',
            {
              className: 'row-tool-btn',
              type: 'button',
              disabled: returnCount <= 0,
              onClick: () => {
                returnCount = Math.max(0, returnCount - 1);
                render();
              },
            },
            '−',
          ),
          retInput,
          el(
            'button',
            {
              className: 'row-tool-btn',
              type: 'button',
              disabled: returnCount >= 16,
              onClick: () => {
                returnCount = Math.min(16, returnCount + 1);
                render();
              },
            },
            '＋',
          ),
        ),
      );
      card.appendChild(retRow);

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
              options.onSave(params, localVars, returnCount);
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
    rejectReadOnly: boolean;
    selectedSpriteCat: string;
    onChangeSpriteCat: (catId: string) => void;
    onCommit: (val: ArgValue) => void;
  }): HTMLElement {
    switch (opts.activeType) {
      case 'String': {
        const input = document.createElement('input');
        input.type = 'text';
        input.maxLength = 50;
        input.value =
          opts.currentValue && opts.currentValue[0] === 'String'
            ? opts.currentValue[1]
            : '';
        input.style.minHeight = '44px';
        input.style.padding = '8px 10px';
        input.style.fontSize = '16px';

        const submit = (): void => {
          opts.onCommit(['String', input.value.slice(0, 50)]);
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
        const filtered = opts.rejectReadOnly
          ? vars.filter((v) => !v.readOnly)
          : vars;

        const wrap = el('div', { className: 'sheet-grid' });
        if (filtered.length === 0) {
          wrap.appendChild(
            el(
              'div',
              { className: 'empty-hint' },
              opts.rejectReadOnly
                ? '書き込み可能な変数がありません。「変数」タブで追加してください。'
                : '利用可能な変数がありません。',
            ),
          );
          return wrap;
        }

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
              el('span', { className: 'cmd-pick-name' }, v.name),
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
        if (customSprites.length > 0) {
          catBar.appendChild(
            el(
              'button',
              {
                className: `cat-tab${opts.selectedSpriteCat === 'custom' ? ' is-active' : ''}`,
                type: 'button',
                onClick: () => opts.onChangeSpriteCat('custom'),
              },
              'カスタム',
            ),
          );
        }
        container.appendChild(catBar);

        // 4列コンパクトグリッドで表示
        const grid = el('div', { className: 'sprite-grid' });
        const currentSpriteId =
          opts.currentValue?.[0] === 'Sprite' ? opts.currentValue[1] : null;

        if (opts.selectedSpriteCat === 'custom') {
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
    pixels: Uint8Array,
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
