import type { CommandSpec } from '../../domain/types.js';

/**
 * スプライトカテゴリの組み込みコマンド定義（8種）
 * すべてイベント・制御・定義などのネスト内（nested）に配置します。
 */
export const SPRITE_COMMANDS: readonly CommandSpec[] = [
  {
    id: 'show',
    category: 'sprite',
    name: '画像表示',
    placement: 'nested',
    params: [
      { name: '画像', allowedTypes: ['Sprite'] },
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定座標に画像を表示します。すでに画像がある場合は前面レイヤーとして重ねます。',
  },
  {
    id: 'show_number',
    category: 'sprite',
    name: '数字表示',
    placement: 'nested',
    params: [
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
      { name: '値', allowedTypes: ['Number', 'Variable'] },
      { name: '桁数', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '整数化した数値を指定座標（1桁目）から左方向へ数字画像で表示します（負数は先頭にマイナス記号）。',
  },
  {
    id: 'show_text',
    category: 'sprite',
    name: '文字表示',
    placement: 'nested',
    params: [
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
      { name: '文字列', allowedTypes: ['String'], alphabetOnly: true },
    ],
    slots: [],
    description: '英字を大文字のアルファベット画像で横に表示します（半角スペース可）。',
  },
  {
    id: 'clear',
    category: 'sprite',
    name: '画面クリア',
    placement: 'nested',
    params: [],
    slots: [],
    description: '画面上の全画像を消去します。',
  },
  {
    id: 'delete',
    category: 'sprite',
    name: '消去',
    placement: 'nested',
    params: [
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定座標にあるすべての画像レイヤーを消去します。',
  },
  {
    id: 'clear_rect',
    category: 'sprite',
    name: '範囲消去',
    placement: 'nested',
    params: [
      { name: 'X1', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y1', allowedTypes: ['Number', 'Variable'] },
      { name: 'X2', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y2', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定した矩形範囲（X1,Y1〜X2,Y2）の画像を消去します。',
  },
  {
    id: 'rotate',
    category: 'sprite',
    name: '回転',
    placement: 'nested',
    params: [
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
      { name: '角度', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定したマスにある画像を、角度を指定して時計回りに回転させます。（0〜359°に正規化）',
  },
  {
    id: 'flip_x',
    category: 'sprite',
    name: '左右反転',
    placement: 'nested',
    params: [
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定したマスの画像を左右反転させます。',
  },
  {
    id: 'flip_y',
    category: 'sprite',
    name: '上下反転',
    placement: 'nested',
    params: [
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定したマスの画像を上下反転させます。',
  },
  {
    id: 'scale',
    category: 'sprite',
    name: '拡大縮小',
    placement: 'nested',
    params: [
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
      { name: '倍率', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定したマスの画像を、指定した倍率で拡大・縮小させます。（0以下は非表示）',
  },
  {
    id: 'invert',
    category: 'sprite',
    name: '色反転',
    placement: 'nested',
    params: [
      { name: 'X', allowedTypes: ['Number', 'Variable'] },
      { name: 'Y', allowedTypes: ['Number', 'Variable'] },
    ],
    slots: [],
    description: '指定したマスの画像の白黒を反転させます。',
  },
] as const;
