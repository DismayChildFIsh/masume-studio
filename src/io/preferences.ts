/**
 * 端末ローカル設定の永続化モジュール
 *
 * 仕様:
 * 制作中のゲームデータ本体は localStorage には保存せず、
 * UIの表示設定（引数名・操作ボタン名の表示/省略）のみを端末に保存します。
 */

const STORAGE_KEY_SHOW_ARG_NAMES = 'bw_block_game.show_arg_names';
const STORAGE_KEY_SHOW_BTN_NAMES = 'bw_block_game.show_btn_names';
const STORAGE_KEY_SHOW_VAR_TYPE_NAMES = 'bw_block_game.show_var_type_names';

export interface UserPreferences {
  readonly showArgumentNames: boolean;
  readonly showButtonNames: boolean;
  readonly showVarTypeNames: boolean;
}

const DEFAULT_PREFERENCES: UserPreferences = {
  showArgumentNames: true,
  showButtonNames: true,
  showVarTypeNames: true,
};

/**
 * 保存されている端末設定を読み込みます。
 * プライベートブラウズ等で localStorage が利用不可の場合はデフォルト値を返します。
 */
export function loadPreferences(): UserPreferences {
  try {
    if (typeof localStorage === 'undefined') {
      return DEFAULT_PREFERENCES;
    }
    const rawArg = localStorage.getItem(STORAGE_KEY_SHOW_ARG_NAMES);
    const rawBtn = localStorage.getItem(STORAGE_KEY_SHOW_BTN_NAMES);
    const rawVarType = localStorage.getItem(STORAGE_KEY_SHOW_VAR_TYPE_NAMES);
    return {
      showArgumentNames: rawArg === null ? DEFAULT_PREFERENCES.showArgumentNames : rawArg !== 'false',
      showButtonNames: rawBtn === null ? DEFAULT_PREFERENCES.showButtonNames : rawBtn !== 'false',
      showVarTypeNames: rawVarType === null ? DEFAULT_PREFERENCES.showVarTypeNames : rawVarType !== 'false',
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

/**
 * 「引数名を表示」設定を localStorage に保存します。
 */
export function saveShowArgumentNames(show: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY_SHOW_ARG_NAMES, show ? 'true' : 'false');
  } catch {
    // ストレージ容量超過やアクセス拒否時は無視してメモリ上での動作を継続
  }
}

/**
 * 「操作ボタン名を表示」設定を localStorage に保存します。
 */
export function saveShowButtonNames(show: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY_SHOW_BTN_NAMES, show ? 'true' : 'false');
  } catch {
    // ストレージ容量超過やアクセス拒否時は無視してメモリ上での動作を継続
  }
}

/**
 * 「変数型名を表示」設定を localStorage に保存します。
 */
export function saveShowVarTypeNames(show: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY_SHOW_VAR_TYPE_NAMES, show ? 'true' : 'false');
  } catch {
    // ストレージ容量超過やアクセス拒否時は無視してメモリ上での動作を継続
  }
}
