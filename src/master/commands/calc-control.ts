import type { CommandSpec } from '../../domain/types.js';

/**
 * 計算・制御・オリジナル定義カテゴリの組み込みコマンド定義（12種）
 * イベント（4種）＋スプライト（7種）と合わせて全23種類の組み込みコマンドを構成します。
 */
export const CALC_AND_CONTROL_COMMANDS: readonly CommandSpec[] = [
  // --- 計算カテゴリ（3種） ---
  {
    id: 'assignment',
    category: 'calc',
    name: '代入',
    placement: 'nested',
    params: [
      { name: '代入先', allowedTypes: ['Variable'], rejectReadOnly: true },
      { name: '代入元', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '代入元の値を代入先変数へ格納します。',
  },
  {
    id: 'operation',
    category: 'calc',
    name: '演算',
    placement: 'nested',
    params: [
      { name: '代入先', allowedTypes: ['Variable'], rejectReadOnly: true },
      { name: '左辺', allowedTypes: ['Number', 'Variable'] },
      { name: '演算子', allowedTypes: ['Operator'] },
      { name: '右辺', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '四則演算・剰余（%）の結果を代入します（ゼロ除算や無限大・非数は 0 として処理）。',
  },
  {
    id: 'random',
    category: 'calc',
    name: '乱数',
    placement: 'nested',
    params: [
      { name: '代入先', allowedTypes: ['Variable'], rejectReadOnly: true },
      { name: '最小値', allowedTypes: ['Number', 'Variable'] },
      { name: '最大値', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: 'ceil(最小値)〜floor(最大値) の整数乱数を生成して代入します。',
  },

  // --- 制御カテゴリ（8種） ---
  {
    id: 'if',
    category: 'control',
    name: 'もし～ならば',
    placement: 'nested',
    params: [
      { name: '左辺', allowedTypes: ['Number', 'Variable'] },
      { name: '比較演算子', allowedTypes: ['Comparison'] },
      { name: '右辺', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [
      { key: 'body', label: '条件成立時' },
      { key: 'elseBody', label: 'そうでなければ', optional: true },
    ],
    description: '条件成立時は「条件成立時」、不成立時は「そうでなければ」の中を実行します。',
  },
  {
    id: 'loop',
    category: 'control',
    name: '繰り返し',
    placement: 'nested',
    params: [
      { name: '左辺', allowedTypes: ['Number', 'Variable'] },
      { name: '比較演算子', allowedTypes: ['Comparison'] },
      { name: '右辺', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [{ key: 'body', label: '繰り返し内容' }],
    description: '条件式が成立している間、中を実行します。',
  },
  {
    id: 'repeat',
    category: 'control',
    name: '回数繰り返し',
    placement: 'nested',
    params: [
      { name: '回数', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [{ key: 'body', label: '繰り返し内容' }],
    description: 'floor(回数) 回だけ中を実行します（0以下では実行しません）。',
  },
  {
    id: 'continue',
    category: 'control',
    name: '次の繰り返しへ',
    placement: 'loop-only',
    params: [],
    slots: [],
    description: 'continueと同じ。直近のループの残り処理をスキップし、次の反復の先頭へ進みます。',
  },
  {
    id: 'break',
    category: 'control',
    name: '繰り返しを抜ける',
    placement: 'loop-only',
    params: [],
    slots: [],
    description: 'breakと同じ。直近のループを即座に終了して外へ抜けます。',
  },
  {
    id: 'end',
    category: 'control',
    name: '処理終了',
    placement: 'nested',
    params: [],
    slots: [],
    description: '現在のイベント処理全体を即座に終了します（ゲーム自体は終了しません）。',
  },
  {
    id: 'wait',
    category: 'control',
    name: '待つ',
    placement: 'nested',
    params: [
      { name: '秒数', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定秒数だけ最大16ms刻みで待機します（一時停止中はカウント停止）。',
  },
  {
    id: 'return',
    category: 'control',
    name: '戻る',
    placement: 'define-only',
    // 注: 戻り値引数の有無は所属する define ノードの hasReturnValue に応じて動的に解決されます
    params: [],
    slots: [],
    description: 'オリジナルコマンドを終了して呼び出し元へ復帰します（戻り値が設定されている場合は値を返却）。',
  },

  // --- オリジナルカテゴリ（1種） ---
  {
    id: 'define',
    category: 'original',
    name: '定義',
    placement: 'top-only',
    params: [
      { name: '名前', allowedTypes: ['String'], warnOnlyWhenUnset: true },
    ],
    slots: [{ key: 'body', label: '処理内容' }],
    description: 'サブルーチンを定義します。⚙️ 設定で引数・ローカル変数・戻り値を設定し、オリジナルコマンドとして配置できます。',
  },
] as const;
