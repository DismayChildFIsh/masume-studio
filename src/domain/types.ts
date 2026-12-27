/**
 * 白黒ブロックゲーム制作Webアプリ — 不変ドメイン型定義
 *
 * 設計方針:
 * - すべてのデータ構造を `readonly` で定義し、コンパイルレベルで意図しない破壊的変更を防止します。
 * - 履歴管理（Mementoパターン）と実行エンジン（GameRunner）がこの不変スナップショットを安全に共有できます。
 */

/** プロジェクトスキーマバージョン（現在は 1 固定） */
export type ProjectSchemaVersion = 1;

/** 変数のデータ型 */
export type VarType = 'scalar' | 'array1d' | 'array2d' | 'struct' | 'enum';

/** 配列ソートの並び順 */
export type SortOrder = 'asc' | 'desc';

/** パラメータ入力ダイアログおよびデータ上で扱う型名 */
export type ArgType =
  | 'String'
  | 'Number'
  | 'Variable'
  | 'Operator'
  | 'Comparison'
  | 'Sprite'
  | 'Gamepad'
  | 'SortOrder';

/** 四則演算子（演算コマンド用） */
export type OperatorSymbol = '+' | '-' | '*' | '/' | '%' | '^';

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
  | readonly ['Gamepad', GamepadButton]
  | readonly ['SortOrder', SortOrder];

/** 列挙型のメンバ定義 */
export interface EnumMemberDef {
  readonly id: string;
  readonly name: string;
  readonly value: number;
}

/** 列挙型の定義 */
export interface EnumDef {
  readonly id: string;
  readonly name: string;
  readonly members: readonly EnumMemberDef[];
}

/** グローバル変数定義 */
/** 構造体のメンバ定義 */
export interface StructFieldDef {
  readonly id: string;
  readonly name: string;
  readonly varType: VarType;
  /** varType が 'struct' または構造体要素の配列の場合の構造体型ID */
  readonly structId?: string;
  /** varType が 'enum' または列挙型要素の配列の場合の列挙型ID */
  readonly enumId?: string;
  readonly initialLength?: number;
  readonly initialRows?: number;
  readonly initialCols?: number;
}

/** 構造体の型定義 */
export interface StructDef {
  readonly id: string;
  readonly name: string;
  readonly fields: readonly StructFieldDef[];
}

export interface Variable {
  readonly id: string;
  readonly name: string;
  readonly varType?: VarType;
  /** varType が 'struct' または構造体要素の配列の場合の構造体型ID */
  readonly structId?: string;
  /** varType が 'enum' または列挙型要素の配列の場合の列挙型ID */
  readonly enumId?: string;
  readonly initial: number;
  readonly initialLength?: number;
  readonly initialRows?: number;
  readonly initialCols?: number;
  /** varType が 'struct' のときの1段目数値メンバの初期値マップ（fieldId -> number） */
  readonly initialFields?: Readonly<Record<string, number>>;
  readonly readOnly: boolean;
}

/** オリジナル定義（define）およびコンテナローカル変数の定義 */
export interface ParamDef {
  readonly id: string;
  readonly name: string;
  readonly varType?: VarType;
  /** varType が 'struct' または構造体要素の配列の場合の構造体型ID */
  readonly structId?: string;
  /** varType が 'enum' または列挙型要素の配列の場合の列挙型ID */
  readonly enumId?: string;
  readonly allowedTypes: readonly ('Number' | 'Variable')[];
}

/** 組み込みコマンドID（全23種） */
export type BuiltinCommandId =
  // イベント（4種）
  | 'start'
  | 'tap'
  | 'gamepad'
  | 'update'
  // スプライト（11種）
  | 'show'
  | 'delete'
  | 'clear'
  | 'clear_rect'
  | 'rotate'
  | 'flip_x'
  | 'flip_y'
  | 'scale'
  | 'invert'
  | 'show_number'
  | 'show_text'
  // 計算（13種）
  | 'assignment'
  | 'operation'
  | 'random'
  | 'floor'
  | 'ceil'
  | 'round'
  | 'trunc'
  | 'abs'
  | 'sqrt'
  | 'min'
  | 'max'
  | 'clamp'
  | 'sign'
  | 'enum_to_number'
  // 制御（9種）
  | 'if'
  | 'if_button'
  | 'loop'
  | 'repeat'
  | 'continue'
  | 'break'
  | 'end'
  | 'wait'
  | 'return'
  // 配列（24種）
  | 'array_init_1d'
  | 'array_init_2d'
  | 'array_get_1d'
  | 'array_get_2d'
  | 'array_set_1d'
  | 'array_set_2d'
  | 'array_get_row'
  | 'array_set_row'
  | 'array_len'
  | 'array_find_1d'
  | 'array_find_2d'
  | 'array_includes'
  | 'array_slice'
  | 'array_push'
  | 'array_pop'
  | 'array_unshift'
  | 'array_shift'
  | 'array_sort'
  | 'array_unique'
  | 'array_reverse'
  | 'array_remove_at'
  | 'array_insert_at'
  | 'array_fill'
  | 'for_each'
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
  /** コンテナコマンド固有：ローカル変数リスト */
  readonly localVars?: readonly ParamDef[];
  /** repeat / for_each 固有：組み込みローカル変数の表示名オーバーライド（キー: 'index' | 'item'） */
  readonly builtinLocalNames?: Readonly<Record<string, string>>;
  /** define コマンド固有：戻り値一覧（名前・型付き） */
  readonly returns?: readonly ParamDef[];
  /** define コマンド固有：戻り値の個数（0以上、後方互換用） */
  readonly returnCount?: number;
  /** 自作コマンド呼び出し（original:<id>）固有：戻り値格納先の変数リスト */
  readonly returnTargets?: readonly (readonly ['Variable', string] | null)[];
}

/** ユーザー作成のオリジナル8×8ドット絵 */
export interface CustomSprite {
  readonly id: string;
  readonly name: string;
  /** 64要素（8×8）の2値ピクセル（0 = 黒透明 / 1 = 純白） */
  readonly pixels: readonly number[];
}

/** プロジェクト全体のルートデータ構造 */
export interface Project {
  readonly version: ProjectSchemaVersion;
  readonly variables: readonly Variable[];
  readonly enums?: readonly EnumDef[];
  readonly structs?: readonly StructDef[];
  readonly sprites?: readonly CustomSprite[];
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
export type CommandCategory = 'event' | 'sprite' | 'calc' | 'array' | 'control' | 'original';

/** コマンドの配置可能階層ルール */
export type PlacementRule = 'top-only' | 'nested' | 'loop-only' | 'define-only';

/** コマンドのパラメータ仕様 */
export interface CommandParamSpec {
  readonly name: string;
  readonly allowedTypes: readonly ArgType[];
  /** Variable 選択時に許可する変数型（省略時は ['scalar']） */
  readonly allowedVarTypes?: readonly VarType[];
  /** Variable 選択時に必須となる構造体型ID（代入・配列操作・引数チェック用） */
  readonly requiredStructId?: string;
  /** Variable 選択時に必須となる列挙型ID（代入・比較・配列操作・引数チェック用） */
  readonly requiredEnumId?: string;
  /** 指定時、その構造体の数値メンバパスを選ぶソートキー選択UIを表示（array_sort用） */
  readonly sortKeyStructId?: string;
  /** true の場合、未設定（null）でもエラー・警告にしない */
  readonly optional?: boolean;
  /** true の場合、読取専用変数（readOnly: true）の指定をエラーとする */
  readonly rejectReadOnly?: boolean;
  /** 未設定（null）時にエラーではなく警告扱いとする場合 true（defineの名前など） */
  readonly warnOnlyWhenUnset?: boolean;
  /** true の場合、半角英字とスペースのみ入力を許可（文字表示コマンド用） */
  readonly alphabetOnly?: boolean;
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
  readonly target: 'node' | 'arg' | 'returnTarget' | 'variable' | 'sprite';
  readonly argIndex?: number;
  readonly variableId?: string;
  readonly spriteId?: string;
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
  readonly varType: VarType;
  readonly structId?: string;
  readonly enumId?: string;
  readonly readOnly: boolean;
  readonly scope: 'local' | 'global';
  readonly sourceLabel: string;
}
