import type { CommandSpec } from '../../domain/types.js';

/**
 * イベントカテゴリの組み込みコマンド定義（4種）
 * すべて最上位（top-only）にのみ配置可能です。
 */
export const EVENT_COMMANDS: readonly CommandSpec[] = [
  {
    id: 'start',
    category: 'event',
    name: '開始',
    placement: 'top-only',
    params: [],
    slots: [{ key: 'body', label: '実行内容' }],
    description: 'プレイ開始直後に1度だけ実行します。',
  },
  {
    id: 'tap',
    category: 'event',
    name: 'タップ',
    placement: 'top-only',
    params: [],
    slots: [{ key: 'body', label: '実行内容' }],
    localVars: [
      { id: 'X', name: 'X' },
      { id: 'Y', name: 'Y' },
    ],
    description: 'プレイ中に画面がタップされた瞬間に実行し、タップ座標（0〜15）をローカル変数 _X, _Y に渡します。',
  },
  {
    id: 'gamepad',
    category: 'event',
    name: 'ゲームパッド',
    placement: 'top-only',
    params: [
      {
        name: 'ボタン',
        allowedTypes: ['Gamepad'],
      },
    ],
    slots: [{ key: 'body', label: '実行内容' }],
    description: '引数で指定したボタン（上/下/左/右/A/B）が押された瞬間に1回実行します。',
  },
  {
    id: 'update',
    category: 'event',
    name: '画面更新',
    placement: 'top-only',
    params: [],
    slots: [{ key: 'body', label: '実行内容' }],
    localVars: [{ id: 'dt', name: 'dt' }],
    description: '約1/30秒（30FPS）ごとに繰り返し実行し、前フレームからの経過時間（秒）をローカル変数 _dt に渡します。',
  },
] as const;
