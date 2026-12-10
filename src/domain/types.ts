/**
 * 白黒ブロックゲーム制作Webアプリ — 不変ドメイン型定義
 *
 * 設計方針:
 * - すべてのデータ構造を `readonly` で定義し、コンパイルレベルで意図しない破壊的変更を防止します。
 * - 履歴管理（Mementoパターン）と実行エンジン（GameRunner）がこの不変スナップショットを安全に共有できます。
 */

/** プロジェクトスキーマバージョン（現在は 1 固定） */
export type ProjectSchemaVersion = 1;

/** パラメータ入力ダイアログおよびデータ上で扱う7種類の型名 */
export type ArgType =
  | 'String'
  | 'Number'
  | 'Variable'
  | 'Operator'
  | 'Comparison'
  | 'Sprite'
  | 'Gamepad';

/** 四則演算子（演算コマンド用） */
export type OperatorSymbol = '+' | '-' | '*' | '/' | '%';

/** 比較演算子（条件分岐・条件ループ用） */
export type ComparisonSymbol = '==' | '!=' | '>' | '<' | '>=' | '<=';

/** ゲームパッドのボタン識別子 */
export type GamepadButton = 'A' | 'B' | 'Up' | 'Down' | 'Left' | 'Right';

/**
 * コマンド引数の値表現（[型名, 値] の2要素タプル）
 * 未設定状態は配列要素として `null` で表します。
 */
export type ArgValue =
  | readonly ['String', string]
  | readonly ['Number', number]
  | readonly ['Variable', string]
  | readonly ['Operator', OperatorSymbol]
  | readonly ['Comparison', ComparisonSymbol]
  | readonly ['Sprite', string]
  | readonly ['Gamepad', GamepadButton];

/** グローバル変数定義 */
export interface Variable {
  readonly id: string;
  readonly name: string;
  readonly initial: number;
  readonly readOnly: boolean;
}

/** オリジナル定義（define）の仮引数定義 */
export interface ParamDef {
  readonly id: string;
  readonly name: string;
  readonly allowedTypes: readonly ('Number' | 'Variable')[];
}

/** 組み込みコマンドID（全23種） */
export type BuiltinCommandId =
  // イベント（4種）
  | 'start'
  | 'tap'
  | 'gamepad'
  | 'update'
  // スプライト（8種）
  | 'show'
  | 'delete'
  | 'clear'
  | 'rotate'
  | 'flip_x'
  | 'flip_y'
  | 'scale'
  | 'invert'
  // 計算（3種）
  | 'assignment'
  | 'operation'
  | 'random'
  // 制御（8種）
  | 'if'
  | 'loop'
  | 'repeat'
  | 'continue'
  | 'break'
  | 'end'
  | 'wait'
  | 'return'
  // オリジナル（1種）
  | 'define';

/** オリジナルコマンド呼び出しID */
export type OriginalCallCommandId = `original:${string}`;

/** プロジェクト内で使用可能なすべてのコマンドID */
export type CommandId = BuiltinCommandId | OriginalCallCommandId;

/** 子コマンドを格納するスロットキー */
export type SlotKey = 'body' | 'elseBody';

/** コマンドノードの子スロット */
export interface CommandSlots {
  readonly body?: readonly CommandNode[];
  readonly elseBody?: readonly CommandNode[];
}

/** コマンドツリーの1ノード */
export interface CommandNode {
  readonly id: string;
  readonly commandId: CommandId;
  readonly arguments: readonly (ArgValue | null)[];
  readonly slots: CommandSlots;
  /** define コマンド固有：仮引数リスト */
  readonly params?: readonly ParamDef[];
  /** define コマンド固有：ローカル変数リスト */
  readonly localVars?: readonly ParamDef[];
  /** define コマンド固有：戻り値の個数（0以上、初期値0） */
  readonly returnCount?: number;
  /** 自作コマンド呼び出し（original:<id>）固有：戻り値格納先の変数リスト */
  readonly returnTargets?: readonly (readonly ['Variable', string] | null)[];
}

/** プロジェクト全体のルートデータ構造 */
export interface Project {
  readonly version: ProjectSchemaVersion;
  readonly variables: readonly Variable[];
  readonly commands: readonly CommandNode[];
}

// ============================================================================
// マスターデータ定義用の型
// ============================================================================

/** プリセット画像のカテゴリ定義 */
export interface SpriteCategoryDef {
  readonly id: string;
  readonly label: string;
  readonly sortOrder: number;
}

/** プリセット画像（8×8ドット絵）のマスター定義 */
export interface SpriteAssetDef {
  readonly id: string;
  readonly categoryId: string;
  readonly name: string;
  /**
   * 8行×8文字の2値パターン。
   * '.' = 透明（黒背景）、'#' = 純白ドット
   */
  readonly bitmap8x8: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
}

/** コマンドのカテゴリ（UI分類用） */
export type CommandCategory = 'event' | 'sprite' | 'calc' | 'control' | 'original';

/** コマンドの配置可能階層ルール */
export type PlacementRule = 'top-only' | 'nested' | 'loop-only' | 'define-only';

/** コマンドのパラメータ仕様 */
export interface CommandParamSpec {
  readonly name: string;
  readonly allowedTypes: readonly ArgType[];
  /** true の場合、読取専用変数（readOnly: true）の指定をエラーとする */
  readonly rejectReadOnly?: boolean;
  /** 未設定（null）時にエラーではなく警告扱いとする場合 true（defineの名前など） */
  readonly warnOnlyWhenUnset?: boolean;
}

/** イベント等が提供する固有ローカル変数 */
export interface LocalVarSpec {
  readonly id: string;
  readonly name: string;
}

/** コマンドが持つスロット仕様 */
export interface SlotSpec {
  readonly key: SlotKey;
  readonly label: string;
  readonly optional?: boolean;
}

/** 組み込みコマンドの宣言的マスター定義 */
export interface CommandSpec {
  readonly id: BuiltinCommandId;
  readonly category: CommandCategory;
  readonly name: string;
  readonly placement: PlacementRule;
  readonly params: readonly CommandParamSpec[];
  readonly slots: readonly SlotSpec[];
  readonly localVars?: readonly LocalVarSpec[];
  readonly description: string;
}

// ============================================================================
// 静的検証・ツリー操作用の補助型
// ============================================================================

/** 問題タブに表示する診断メッセージの深刻度 */
export type DiagnosticSeverity = 'error' | 'warning';

/** 静的検証の診断結果1件 */
export interface Diagnostic {
  readonly severity: DiagnosticSeverity;
  readonly nodeId: string;
  readonly commandId: CommandId;
  readonly message: string;
  readonly target: 'node' | 'arg' | 'returnTarget' | 'variable';
  readonly argIndex?: number;
  readonly variableId?: string;
}

/** ツリー内のノード位置情報 */
export interface NodeLocation {
  readonly parentId: string | null;
  readonly slotKey: SlotKey | null;
  readonly index: number;
  readonly ancestors: readonly CommandNode[];
}

/** スコープ内で選択可能な変数情報（UIの変数選択タブや検証で使用） */
export interface ScopedVariableInfo {
  readonly id: string;
  readonly name: string;
  readonly readOnly: boolean;
  readonly scope: 'local' | 'global';
  readonly sourceLabel: string;
}
