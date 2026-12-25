import type { EnumDef, Project, StructDef, Variable } from '../domain/types.js';
import { isRuntimeStruct, type RuntimeValue } from '../engine/runtime-context.js';

function formatEnumScalar(
  val: number,
  enums: readonly EnumDef[] | undefined,
  enumId?: string,
): string {
  if (enumId && enums) {
    const en = enums.find((e) => e.id === enumId);
    const mem = en?.members.find((m) => Object.is(m.value, val));
    if (mem) {
      return `${mem.name.trim() || 'メンバ'} (${formatScalar(val)})`;
    }
  }
  return formatScalar(val);
}

function formatWatchValue(
  val: RuntimeValue | undefined,
  structs: readonly StructDef[] | undefined,
  structId?: string,
  enums?: readonly EnumDef[] | undefined,
  enumId?: string,
): string {
  if (typeof val === 'number') return formatEnumScalar(val, enums, enumId);
  if (isRuntimeStruct(val)) {
    const def = structId ? structs?.find((s) => s.id === structId) : undefined;
    const entries = Object.entries(val).map(([k, v]) => {
      const field = def?.fields.find((f) => f.id === k);
      const label = field ? (field.name.trim() || k) : k;
      return `${label}: ${formatWatchValue(v, structs, field?.structId, enums, field?.enumId)}`;
    });
    return `{${entries.join(', ')}}`;
  }
  if (Array.isArray(val)) {
    return `[${val.map((item) => formatWatchValue(item, structs, structId, enums, enumId)).join(', ')}]`;
  }
  return '0';
}
import { clearElement, el } from './dom-helpers.js';

function formatScalar(val: number): string {
  if (!Number.isFinite(val)) return String(val);
  if (Number.isInteger(val)) return String(val);
  return String(Math.round(val * 10000) / 10000);
}

/**
 * プレイ中の変数ウォッチモーダル
 * - ゲームを一時停止せずに開いて、変数の現在値をリアルタイム確認できます。
 * - 瞳アイコンで選択した変数は、プレイ画面の左上にフロート表示されます。
 */
export class WatchModal {
  private readonly modalRootEl: HTMLElement;
  private rafId: number | null = null;
  private lastTick = 0;
  private readonly expandedArrayIds = new Set<string>();

  constructor(modalRootEl: HTMLElement) {
    this.modalRootEl = modalRootEl;
  }

  open(options: {
    project: Project;
    getGlobals: () => ReadonlyMap<string, RuntimeValue>;
    watchedIds: ReadonlySet<string>;
    onToggleWatch: (varId: string) => void;
    onClose?: () => void;
  }): void {
    this.stopLoop();
    const { project, getGlobals, watchedIds, onToggleWatch, onClose } = options;

    const valueEls = new Map<string, HTMLElement>();
    const detailEls = new Map<string, HTMLElement>();
    const eyeBtns = new Map<string, HTMLButtonElement>();

    const renderModal = (): void => {
      valueEls.clear();
      detailEls.clear();
      eyeBtns.clear();
      clearElement(this.modalRootEl);
      this.modalRootEl.hidden = false;

      const card = el('div', { className: 'modal-card watch-modal-card' });
      card.appendChild(
        el(
          'div',
          { className: 'sheet-header' },
          el('span', undefined, '変数ウォッチ'),
          el(
            'button',
            {
              className: 'icon-btn',
              type: 'button',
              ariaLabel: '閉じる',
              onClick: () => {
                this.close();
                onClose?.();
              },
            },
            '✖',
          ),
        ),
      );

      if (project.variables.length === 0) {
        card.appendChild(
          el(
            'div',
            { className: 'empty-hint' },
            '変数がありません。エディタの変数タブで追加できます。',
          ),
        );
      } else {
        const listEl = el('div', { className: 'watch-list' });
        for (const v of project.variables) {
          const isWatched = watchedIds.has(v.id);
          const isArray = v.varType === 'array1d' || v.varType === 'array2d' || v.varType === 'struct';
          const isExpanded = isArray && this.expandedArrayIds.has(v.id);

          const eyeBtn = el(
            'button',
            {
              className: `watch-eye-btn${isWatched ? ' is-active' : ''}`,
              type: 'button',
              ariaLabel: isWatched ? 'ウォッチ解除' : 'ウォッチに追加',
              onClick: () => {
                onToggleWatch(v.id);
                const nowWatched = watchedIds.has(v.id);
                eyeBtn.className = `watch-eye-btn${nowWatched ? ' is-active' : ''}`;
              },
            },
            '👁',
          );
          eyeBtns.set(v.id, eyeBtn);

          const valEl = el('span', { className: 'watch-val' }, '-');
          valueEls.set(v.id, valEl);

          const typeBadge =
            v.varType === 'array1d'
              ? el('span', { className: 'watch-type-badge' }, '1次元')
              : v.varType === 'array2d'
                ? el('span', { className: 'watch-type-badge' }, '2次元')
                : v.varType === 'struct'
                  ? el('span', { className: 'watch-type-badge' }, '構造体')
                  : null;

          const expandBtn = isArray
            ? el(
                'button',
                {
                  className: 'row-tool-btn watch-expand-btn',
                  type: 'button',
                  onClick: () => {
                    if (this.expandedArrayIds.has(v.id)) {
                      this.expandedArrayIds.delete(v.id);
                    } else {
                      this.expandedArrayIds.add(v.id);
                    }
                    renderModal();
                  },
                },
                isExpanded ? '▲' : '▼',
              )
            : null;

          const row = el(
            'div',
            { className: 'watch-row' },
            eyeBtn,
            el(
              'div',
              { className: 'watch-name-wrap' },
              el('span', { className: 'watch-name' }, v.name || '(無名)'),
              typeBadge,
            ),
            valEl,
            expandBtn,
          );

          const itemWrap = el('div', { className: 'watch-item' }, row);
          if (isExpanded) {
            const detailEl = el('div', { className: 'watch-array-detail' });
            detailEls.set(v.id, detailEl);
            itemWrap.appendChild(detailEl);
          }
          listEl.appendChild(itemWrap);
        }
        card.appendChild(listEl);
      }

      card.appendChild(
        el(
          'button',
          {
            className: 'footer-btn-primary',
            type: 'button',
            onClick: () => {
              this.close();
              onClose?.();
            },
          },
          '閉じる',
        ),
      );

      this.modalRootEl.onclick = (ev) => {
        if (ev.target === this.modalRootEl) {
          this.close();
          onClose?.();
        }
      };
      this.modalRootEl.appendChild(card);
      updateValues();
    };

    const updateValues = (): void => {
      const globals = getGlobals();
      for (const v of project.variables) {
        const val = globals.get(v.id);
        const valEl = valueEls.get(v.id);
        if (valEl) {
          valEl.textContent = this.formatSummary(v, val, project.structs, project.enums);
        }
        const detailEl = detailEls.get(v.id);
        if (detailEl) {
          this.renderArrayDetail(detailEl, v, val, project.structs, project.enums);
        }
      }
    };

    renderModal();

    const tick = (now: number): void => {
      if (this.modalRootEl.hidden) {
        this.rafId = null;
        return;
      }
      if (now - this.lastTick >= 100) {
        this.lastTick = now;
        updateValues();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.lastTick = performance.now();
    this.rafId = requestAnimationFrame(tick);
  }

  close(): void {
    this.stopLoop();
    this.modalRootEl.hidden = true;
    this.modalRootEl.onclick = null;
    clearElement(this.modalRootEl);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private formatSummary(
    v: Variable,
    val: RuntimeValue | undefined,
    structs: readonly StructDef[] | undefined,
    enums?: readonly EnumDef[] | undefined,
  ): string {
    if (v.varType === 'enum') {
      return typeof val === 'number' ? formatEnumScalar(val, enums, v.enumId) : '0';
    }
    if (v.varType === 'struct') {
      const stName = v.structId
        ? (structs?.find((s) => s.id === v.structId)?.name.trim() || '構造体')
        : '構造体';
      const count = isRuntimeStruct(val) ? Object.keys(val).length : 0;
      return `{${stName}: ${count}メンバ}`;
    }
    if (v.varType === 'array1d') {
      const arr = Array.isArray(val) ? val : [];
      return `[長さ: ${arr.length}]`;
    }
    if (v.varType === 'array2d') {
      const mat = Array.isArray(val) ? val : [];
      const rows = mat.length;
      const cols = rows > 0 && Array.isArray(mat[0]) ? mat[0].length : 0;
      return `[${rows}×${cols}]`;
    }
    return typeof val === 'number' ? formatScalar(val) : '0';
  }

  private renderArrayDetail(
    container: HTMLElement,
    v: Variable,
    val: RuntimeValue | undefined,
    structs: readonly StructDef[] | undefined,
    enums?: readonly EnumDef[] | undefined,
  ): void {
    clearElement(container);
    if (v.varType === 'struct') {
      if (!isRuntimeStruct(val)) {
        container.textContent = '{}';
        return;
      }
      const def = v.structId ? structs?.find((s) => s.id === v.structId) : undefined;
      const table = document.createElement('table');
      table.className = 'watch-table';
      const entries = Object.entries(val);
      for (const [k, fv] of entries) {
        const field = def?.fields.find((f) => f.id === k);
        const tr = document.createElement('tr');
        const th = document.createElement('th');
        th.textContent = field ? (field.name.trim() || k) : k;
        const td = document.createElement('td');
        td.textContent = formatWatchValue(fv, structs, field?.structId, enums, field?.enumId);
        tr.append(th, td);
        table.appendChild(tr);
      }
      container.appendChild(table);
      return;
    }
    if (v.varType === 'array1d') {
      const arr = Array.isArray(val) ? val : [];
      if (arr.length === 0) {
        container.textContent = '空の配列 []';
        return;
      }
      const table = document.createElement('table');
      table.className = 'watch-table';
      const headRow = document.createElement('tr');
      const valRow = document.createElement('tr');
      const limit = Math.min(arr.length, 64);
      for (let i = 0; i < limit; i++) {
        const th = document.createElement('th');
        th.textContent = String(i);
        headRow.appendChild(th);
        const td = document.createElement('td');
        const cell = arr[i];
        td.textContent = formatWatchValue(cell, structs, v.structId, enums, v.enumId);
        valRow.appendChild(td);
      }
      table.append(headRow, valRow);
      container.appendChild(table);
      if (arr.length > limit) {
        container.appendChild(
          el('div', { className: 'arg-label' }, `…他 ${arr.length - limit} 要素`),
        );
      }
      return;
    }

    if (v.varType === 'array2d') {
      const mat = Array.isArray(val) ? val : [];
      if (mat.length === 0) {
        container.textContent = '空の2次元配列 []';
        return;
      }
      const table = document.createElement('table');
      table.className = 'watch-table';
      const rowLimit = Math.min(mat.length, 24);
      for (let r = 0; r < rowLimit; r++) {
        const tr = document.createElement('tr');
        const rowVal = mat[r];
        const rowData = Array.isArray(rowVal) ? rowVal : [];
        const colLimit = Math.min(rowData.length, 24);
        for (let c = 0; c < colLimit; c++) {
          const td = document.createElement('td');
          const cell = rowData[c];
          td.textContent = formatWatchValue(cell, structs, v.structId, enums, v.enumId);
          tr.appendChild(td);
        }
        table.appendChild(tr);
      }
      container.appendChild(table);
      if (mat.length > rowLimit) {
        container.appendChild(
          el('div', { className: 'arg-label' }, `…他 ${mat.length - rowLimit} 行`),
        );
      }
    }
  }
}
