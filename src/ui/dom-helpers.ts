/**
 * 安全なDOM生成・タッチイベント制御ヘルパーモジュール
 *
 * 設計方針:
 * - `innerHTML` を使わず `document.createElement` と `textContent` で構築するため、
 *   ユーザーが入力した変数名やコマンド名によるXSSを構造的に防止します。
 */

export type DomChild = HTMLElement | Text | string | null | undefined | false;

export interface ElementProps {
  readonly className?: string;
  readonly id?: string;
  readonly type?: string;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly hidden?: boolean;
  readonly ariaLabel?: string;
  readonly dataset?: Readonly<Record<string, string>>;
  readonly onClick?: (ev: MouseEvent) => void;
}

/**
 * 型安全にHTML要素を生成するヘルパー関数
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: ElementProps,
  ...children: DomChild[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  if (props) {
    if (props.className !== undefined) node.className = props.className;
    if (props.id !== undefined) node.id = props.id;
    if (props.title !== undefined) node.title = props.title;
    if (props.hidden !== undefined) node.hidden = props.hidden;
    if (props.ariaLabel !== undefined) {
      node.setAttribute('aria-label', props.ariaLabel);
    }
    if (props.type !== undefined && 'type' in node) {
      (node as HTMLButtonElement | HTMLInputElement).type = props.type;
    }
    if (props.disabled !== undefined && 'disabled' in node) {
      (node as HTMLButtonElement | HTMLInputElement).disabled = props.disabled;
    }
    if (props.dataset) {
      for (const [k, v] of Object.entries(props.dataset)) {
        node.dataset[k] = v;
      }
    }
    if (props.onClick) {
      (node as HTMLElement).addEventListener('click', props.onClick);
    }
  }

  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string') {
      node.appendChild(document.createTextNode(child));
    } else {
      node.appendChild(child);
    }
  }

  return node;
}

/**
 * 視覚的に分かりやすいON/OFFトグルスイッチ要素を生成する共通ヘルパー
 */
export function createToggleSwitch(options: {
  readonly isOn: boolean;
  readonly onLabel?: string;
  readonly offLabel?: string;
}): HTMLElement {
  const labelText = options.isOn
    ? (options.onLabel ?? 'ON')
    : (options.offLabel ?? 'OFF');

  return el(
    'span',
    { className: `toggle-switch${options.isOn ? ' is-on' : ''}` },
    el('span', { className: 'toggle-state-text' }, labelText),
    el(
      'span',
      { className: 'toggle-track' },
      el('span', { className: 'toggle-thumb' }),
    ),
  );
}

/**
 * 要素の子ノードをすべて安全に削除します
 */
export function clearElement(element: HTMLElement): void {
  element.replaceChildren();
}

/**
 * スマホでの長押しコンテキストメニュー・選択誤爆を抑止します。
 * ただし文字・数値入力欄（INPUT / TEXTAREA）の内部だけは例外として許可します。
 */
export function installMobileTouchGuards(root: HTMLElement = document.body): void {
  root.addEventListener('contextmenu', (ev) => {
    const target = ev.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    ev.preventDefault();
  });
}

/**
 * JSONファイル（project.json）をブラウザからダウンロードさせます
 */
export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
