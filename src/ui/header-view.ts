import { loadPreferences, saveShowArgumentNames, saveShowButtonNames, saveShowVarTypeNames } from '../io/preferences.js';
import { importProjectFromJson, serializeProject } from '../io/project-serializer.js';
import {
  encodeProjectToHash,
  MAX_SHARE_BYTES,
  shareProjectUrl,
} from '../io/url-share.js';
import type { ProjectStore, StoreSnapshot } from '../state/project-store.js';
import {
  clearElement,
  createToggleSwitch,
  downloadTextFile,
  el,
} from './dom-helpers.js';

export type EditorTabId = 'commands' | 'variables' | 'sprites' | 'issues';

export interface HeaderViewCallbacks {
  readonly onTabChange: (tab: EditorTabId) => void;
  readonly onToggleArgumentNames: (show: boolean) => void;
  readonly onToggleButtonNames: (show: boolean) => void;
  readonly onToggleVarTypeNames: (show: boolean) => void;
  readonly onConfirmNewProject: (proceed: () => void) => void;
  readonly onConfirmReturnHome: (proceed: () => void) => void;
  readonly onNotifyMessage: (title: string, message: string) => void;
  readonly onOpenHelp: () => void;
}

/**
 * エディタ画面の上部ヘッダー・タブバー・メニューポップオーバーを管理するビュー
 *
 * 学習用解説（Observer パターンによる自動同期）:
 * このクラスはコンストラクタで `store.subscribe(...)` を登録します。
 * そのため、ツリー編集・Undo/Redo・モード変更がどこで起きても、自動的に
 * Undo/Redoボタンの活性状態・問題バッジ件数・URL共有バイト数（/ 3000 B）が最新化されます。
 */
export class HeaderView {
  private readonly store: ProjectStore;
  private readonly headerEl: HTMLElement;
  private readonly tabsEl: HTMLElement;
  private readonly menuEl: HTMLElement;
  private readonly callbacks: HeaderViewCallbacks;

  private activeTab: EditorTabId = 'commands';
  private showArgumentNames: boolean;
  private showButtonNames: boolean;
  private showVarTypeNames: boolean;
  private isMenuOpen = false;
  private lastByteLength = 0;
  private lastIsOverLimit = false;
  private encodeSeq = 0;

  private readonly fileInputEl: HTMLInputElement;

  constructor(options: {
    store: ProjectStore;
    headerEl: HTMLElement;
    tabsEl: HTMLElement;
    menuEl: HTMLElement;
    callbacks: HeaderViewCallbacks;
  }) {
    this.store = options.store;
    this.headerEl = options.headerEl;
    this.tabsEl = options.tabsEl;
    this.menuEl = options.menuEl;
    this.callbacks = options.callbacks;
    const prefs = loadPreferences();
    this.showArgumentNames = prefs.showArgumentNames;
    this.showButtonNames = prefs.showButtonNames;
    this.showVarTypeNames = prefs.showVarTypeNames;

    // 非表示のJSONファイル選択入力
    this.fileInputEl = document.createElement('input');
    this.fileInputEl.type = 'file';
    this.fileInputEl.accept = '.json,application/json';
    this.fileInputEl.hidden = true;
    document.body.appendChild(this.fileInputEl);
    this.fileInputEl.addEventListener('change', () => {
      void this.handleFileSelected();
    });

    // メニュー外タップで閉じる
    document.addEventListener('click', (ev) => {
      if (!this.isMenuOpen) return;
      const target = ev.target as Node | null;
      if (
        target &&
        !this.menuEl.contains(target) &&
        !this.headerEl.contains(target)
      ) {
        this.closeMenu();
      }
    });

    // Observer登録：ストアの変更を購読してヘッダーとタブを自動更新
    this.store.subscribe((snapshot, reason) => {
      this.render(snapshot);
      if (reason === 'project' || reason === 'reset') {
        void this.syncUrlAndByteCount(snapshot);
      }
    });

    const initial = this.store.getSnapshot();
    this.render(initial);
    void this.syncUrlAndByteCount(initial);
  }

  getActiveTab(): EditorTabId {
    return this.activeTab;
  }

  setActiveTab(tab: EditorTabId): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.callbacks.onTabChange(tab);
    this.render(this.store.getSnapshot());
  }

  getShowArgumentNames(): boolean {
    return this.showArgumentNames;
  }

  getShowButtonNames(): boolean {
    return this.showButtonNames;
  }

  getShowVarTypeNames(): boolean {
    return this.showVarTypeNames;
  }

  private render(snapshot: StoreSnapshot): void {
    this.renderHeader(snapshot);
    this.renderTabs(snapshot);
    this.renderMenu();
  }

  private renderHeader(snapshot: StoreSnapshot): void {
    clearElement(this.headerEl);
    const isCopyOrPaste = snapshot.mode.kind !== 'normal';

    // 左グループ：メニュー＋コピー
    const leftGroup = el(
      'div',
      { className: 'header-group' },
      el(
        'button',
        {
          className: `icon-btn${this.isMenuOpen ? ' is-active' : ''}`,
          type: 'button',
          ariaLabel: 'メニュー',
          onClick: (ev) => {
            ev.stopPropagation();
            this.isMenuOpen = !this.isMenuOpen;
            this.renderMenu();
            this.renderHeader(this.store.getSnapshot());
          },
        },
        '☰',
      ),
      el(
        'button',
        {
          className: `icon-btn${snapshot.mode.kind === 'copy' ? ' is-active' : ''}`,
          type: 'button',
          ariaLabel: 'コピー',
          disabled:
            snapshot.mode.kind === 'paste' ||
            this.activeTab === 'sprites' ||
            (this.activeTab === 'variables'
              ? snapshot.project.variables.length === 0
              : snapshot.project.commands.length === 0),
          onClick: () => {
            this.closeMenu();
            if (snapshot.mode.kind === 'copy') {
              this.store.cancelMode();
            } else if (this.activeTab === 'variables') {
              this.store.enterVariableCopyMode();
            } else {
              this.setActiveTab('commands');
              this.store.enterCopyMode();
            }
          },
        },
        '❐',
      ),
    );

    // 中央グループ：元に戻す・やり直す
    const centerGroup = el(
      'div',
      { className: 'header-group' },
      el(
        'button',
        {
          className: 'icon-btn',
          type: 'button',
          ariaLabel: '元に戻す',
          disabled: !snapshot.canUndo || isCopyOrPaste,
          onClick: () => {
            this.closeMenu();
            this.store.undo();
          },
        },
        '⤺',
      ),
      el(
        'button',
        {
          className: 'icon-btn',
          type: 'button',
          ariaLabel: 'やり直す',
          disabled: !snapshot.canRedo || isCopyOrPaste,
          onClick: () => {
            this.closeMenu();
            this.store.redo();
          },
        },
        '⤻',
      ),
    );

    // 右グループ：共有＋ヘルプ（？）
    const rightGroup = el(
      'div',
      { className: 'header-group' },
      el(
        'button',
        {
          className: `icon-btn${this.lastIsOverLimit ? ' is-over-limit' : ''}`,
          type: 'button',
          ariaLabel: '共有',
          onClick: (ev) => {
            ev.stopPropagation();
            this.closeMenu();
            void this.handleShareClick();
          },
        },
        '🔗',
      ),
      el(
        'button',
        {
          className: 'icon-btn',
          type: 'button',
          ariaLabel: 'ヘルプ',
          onClick: (ev) => {
            ev.stopPropagation();
            this.closeMenu();
            this.callbacks.onOpenHelp();
          },
        },
        '？',
      ),
    );

    this.headerEl.append(leftGroup, centerGroup, rightGroup);
  }

  private renderTabs(snapshot: StoreSnapshot): void {
    clearElement(this.tabsEl);
    const tabsDisabled = !snapshot.mode.canSwitchTabs;

    const errorCount = snapshot.diagnostics.filter(
      (d) => d.severity === 'error',
    ).length;
    const warnCount = snapshot.diagnostics.filter(
      (d) => d.severity === 'warning',
    ).length;

    const issueBadges: (HTMLElement | null)[] = [
      errorCount > 0
        ? el('span', { className: 'badge badge-error' }, String(errorCount))
        : null,
      warnCount > 0
        ? el('span', { className: 'badge badge-warn' }, String(warnCount))
        : null,
    ];

    const tabList = el(
      'div',
      { className: 'tab-list' },
      el(
        'button',
        {
          className: `tab-btn${this.activeTab === 'commands' ? ' is-active' : ''}`,
          type: 'button',
          disabled: tabsDisabled,
          onClick: () => this.setActiveTab('commands'),
        },
        'コマンド',
      ),
      el(
        'button',
        {
          className: `tab-btn${this.activeTab === 'variables' ? ' is-active' : ''}`,
          type: 'button',
          disabled: tabsDisabled,
          onClick: () => this.setActiveTab('variables'),
        },
        '変数',
      ),
      el(
        'button',
        {
          className: `tab-btn${this.activeTab === 'sprites' ? ' is-active' : ''}`,
          type: 'button',
          disabled: tabsDisabled,
          onClick: () => this.setActiveTab('sprites'),
        },
        '画像',
      ),
      el(
        'button',
        {
          className: `tab-btn${this.activeTab === 'issues' ? ' is-active' : ''}`,
          type: 'button',
          disabled: tabsDisabled,
          onClick: () => this.setActiveTab('issues'),
        },
        '問題',
        ...issueBadges,
      ),
    );

    const sizeMeter = el(
      'div',
      {
        className: `size-meter${this.lastIsOverLimit ? ' is-over-limit' : ''}`,
        title: 'URL共有用データサイズ',
      },
      `${this.lastByteLength} / ${MAX_SHARE_BYTES} B`,
    );

    this.tabsEl.append(tabList, sizeMeter);
  }

  private renderMenu(): void {
    this.menuEl.hidden = !this.isMenuOpen;
    if (!this.isMenuOpen) return;

    clearElement(this.menuEl);
    this.menuEl.append(
      el(
        'button',
        {
          className: 'menu-item',
          type: 'button',
          onClick: () => {
            this.closeMenu();
            this.callbacks.onConfirmNewProject(() => {
              this.store.createNewProject();
              this.setActiveTab('commands');
            });
          },
        },
        '新規作成',
      ),
      el(
        'button',
        {
          className: 'menu-item',
          type: 'button',
          onClick: () => {
            this.closeMenu();
            const json = serializeProject(this.store.getSnapshot().project, true);
            downloadTextFile('project.json', json);
          },
        },
        '保存（project.json）',
      ),
      el(
        'button',
        {
          className: 'menu-item',
          type: 'button',
          onClick: () => {
            this.closeMenu();
            this.fileInputEl.value = '';
            this.fileInputEl.click();
          },
        },
        '開く（JSON読込）',
      ),
      el('div', { className: 'menu-divider' }),
      el(
        'button',
        {
          className: 'menu-item',
          type: 'button',
          onClick: (ev) => {
            ev.stopPropagation();
            this.showArgumentNames = !this.showArgumentNames;
            saveShowArgumentNames(this.showArgumentNames);
            this.callbacks.onToggleArgumentNames(this.showArgumentNames);
            this.renderMenu();
          },
        },
        el('span', undefined, '引数名を省略'),
        createToggleSwitch({ isOn: !this.showArgumentNames }),
      ),
      el(
        'button',
        {
          className: 'menu-item',
          type: 'button',
          onClick: (ev) => {
            ev.stopPropagation();
            this.showButtonNames = !this.showButtonNames;
            saveShowButtonNames(this.showButtonNames);
            this.callbacks.onToggleButtonNames(this.showButtonNames);
            this.renderMenu();
          },
        },
        el('span', undefined, '操作ボタン名を省略'),
        createToggleSwitch({ isOn: !this.showButtonNames }),
      ),
      el(
        'button',
        {
          className: 'menu-item',
          type: 'button',
          onClick: (ev) => {
            ev.stopPropagation();
            this.showVarTypeNames = !this.showVarTypeNames;
            saveShowVarTypeNames(this.showVarTypeNames);
            this.callbacks.onToggleVarTypeNames(this.showVarTypeNames);
            this.renderMenu();
          },
        },
        el('span', undefined, '変数型を省略'),
        createToggleSwitch({ isOn: !this.showVarTypeNames }),
      ),
      el('div', { className: 'menu-divider' }),
      el(
        'button',
        {
          className: 'menu-item',
          type: 'button',
          onClick: () => {
            this.closeMenu();
            this.callbacks.onConfirmReturnHome(() => {
              window.location.href = '../';
            });
          },
        },
        'ホームへ戻る',
      ),
    );
  }

  private closeMenu(): void {
    if (!this.isMenuOpen) return;
    this.isMenuOpen = false;
    this.menuEl.hidden = true;
    this.renderHeader(this.store.getSnapshot());
  }

  private async handleFileSelected(): Promise<void> {
    const file = this.fileInputEl.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const res = importProjectFromJson(text);
      if (!res.ok) {
        this.callbacks.onNotifyMessage('読込エラー', res.error);
        return;
      }
      this.store.loadProject(res.project);
      this.setActiveTab('commands');
    } catch {
      this.callbacks.onNotifyMessage(
        '読込エラー',
        'ファイルの読み取りに失敗しました。',
      );
    }
  }

  private async syncUrlAndByteCount(snapshot: StoreSnapshot): Promise<void> {
    const seq = ++this.encodeSeq;
    const encoded = await encodeProjectToHash(snapshot.project);
    if (seq !== this.encodeSeq) return;

    this.lastByteLength = encoded.byteLength;
    this.lastIsOverLimit = encoded.isOverLimit;

    if (!encoded.isOverLimit && typeof history !== 'undefined') {
      try {
        history.replaceState(null, '', encoded.hash);
      } catch {
        window.location.hash = encoded.hash;
      }
    }
    this.render(this.store.getSnapshot());
  }

  private async handleShareClick(): Promise<void> {
    const encoded = await encodeProjectToHash(this.store.getSnapshot().project);
    if (encoded.isOverLimit) {
      this.callbacks.onNotifyMessage(
        'URL共有の上限超過',
        `データサイズが ${encoded.byteLength} B となり、上限（${MAX_SHARE_BYTES} B）を超えています。メニューの「保存（project.json）」をご利用ください。`,
      );
      return;
    }

    const baseUrl = window.location.href.split('#')[0] ?? window.location.href;
    const shareUrl = `${baseUrl}${encoded.hash}`;
    const outcome = await shareProjectUrl(shareUrl);
    if (outcome.method === 'clipboard') {
      this.callbacks.onNotifyMessage(
        '共有URLをコピーしました',
        'クリップボードにゲームの共有URLをコピーしました。',
      );
    } else if (outcome.method === 'manual') {
      this.callbacks.onNotifyMessage('共有URL', outcome.url);
    }
  }
}
