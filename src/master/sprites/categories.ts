import type { SpriteCategoryDef } from "../../domain/types.js";

/**
 * プリセット画像カテゴリ定義マスター
 *
 * 拡張ガイド:
 * 新しいカテゴリ（例: 動物・アイテム・背景パーツなど）を追加する場合は、
 * この配列に 1 オブジェクト追加するだけでパラメータ入力モーダルのカテゴリタブへ自動反映されます。
 */
export const SPRITE_CATEGORIES: readonly SpriteCategoryDef[] = [
  {
    id: "character",
    label: "キャラクター",
    sortOrder: 1,
  },
  {
    id: "shape",
    label: "図形",
    sortOrder: 2,
  },
  {
    id: "vehicle",
    label: "乗り物",
    sortOrder: 3,
  },
  {
    id: "item",
    label: "アイテム",
    sortOrder: 4,
  },
  {
    id: "effect",
    label: "エフェクト",
    sortOrder: 5,
  },
  {
    id: "number",
    label: "数字",
    sortOrder: 5,
  },
  {
    id: "alphabet",
    label: "アルファベット",
    sortOrder: 6,
  },
  {
    id: "symbol",
    label: "シンボル",
    sortOrder: 7,
  },
] as const;
