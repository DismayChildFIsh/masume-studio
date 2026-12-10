import type { SpriteAssetDef, SpriteCategoryDef } from "../../domain/types.js";
import { ALPHABET_SPRITES } from "./alphabet.js";
import { SPRITE_CATEGORIES } from "./categories.js";
import { CHARACTER_SPRITES } from "./characters.js";
import { EFFECT_SPRITES } from "./effects.js";
import { ITEM_SPRITES } from "./items.js";
import { NUMBER_SPRITES } from "./number.js";
import { SHAPE_SPRITES } from "./shapes.js";
import { SYMBOL_SPRITES } from "./symbols.js";
import { VEHICLE_SPRITES } from "./vehicles.js";

/**
 * コンパイル済み8×8ビットマップ（Flyweightパターン用の不変共有データ）
 * 要素数64の配列で、0 = 透明、1 = 純白 を表します。
 */
export interface CompiledSpriteAsset {
  readonly def: SpriteAssetDef;
  readonly pixels: Uint8Array;
}

/**
 * 8×8文字列パターンを長さ64の0/1配列へ変換する内部ヘルパー
 */
function compileBitmap8x8(rows: SpriteAssetDef["bitmap8x8"]): Uint8Array {
  const pixels = new Uint8Array(64);
  for (let y = 0; y < 8; y++) {
    const row = rows[y] ?? "";
    for (let x = 0; x < 8; x++) {
      pixels[y * 8 + x] = row[x] === "#" ? 1 : 0;
    }
  }
  return pixels;
}

/**
 * プリセット画像統合カタログ（Single Source of Truth）
 *
 * 設計意図（Flyweight + Registry パターン）:
 * 今後カテゴリや画像が増えても、categories.ts と各カテゴリの配列へ追記して
 * ALL_SPRITES に登録するだけで、UIのカテゴリタブ・選択リスト・JSON検証・Canvas描画へ自動反映されます。
 */
class SpriteCatalogImpl {
  private readonly categories: readonly SpriteCategoryDef[];
  private readonly spriteMap: ReadonlyMap<string, CompiledSpriteAsset>;
  private readonly spritesByCategory: ReadonlyMap<
    string,
    readonly CompiledSpriteAsset[]
  >;

  constructor(
    categories: readonly SpriteCategoryDef[],
    assets: readonly SpriteAssetDef[],
  ) {
    this.categories = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);

    const map = new Map<string, CompiledSpriteAsset>();
    const byCategory = new Map<string, CompiledSpriteAsset[]>();

    for (const cat of this.categories) {
      byCategory.set(cat.id, []);
    }

    for (const asset of assets) {
      if (map.has(asset.id)) {
        throw new Error(`重複したスプライトIDが定義されています: ${asset.id}`);
      }
      const compiled: CompiledSpriteAsset = {
        def: asset,
        pixels: compileBitmap8x8(asset.bitmap8x8),
      };
      map.set(asset.id, compiled);

      const list = byCategory.get(asset.categoryId);
      if (list) {
        list.push(compiled);
      } else {
        byCategory.set(asset.categoryId, [compiled]);
      }
    }

    this.spriteMap = map;
    this.spritesByCategory = byCategory;
  }

  /** 表示順（sortOrder）に並んだ全カテゴリを返す */
  getCategories(): readonly SpriteCategoryDef[] {
    return this.categories;
  }

  /** 指定カテゴリに属するコンパイル済み画像一覧を返す */
  getByCategory(categoryId: string): readonly CompiledSpriteAsset[] {
    return this.spritesByCategory.get(categoryId) ?? [];
  }

  /** 画像IDが登録済みかどうかを判定する（JSON正規化・静的検証用） */
  has(spriteId: string): boolean {
    return this.spriteMap.has(spriteId);
  }

  /** 画像IDからコンパイル済みアセットを取得する */
  getById(spriteId: string): CompiledSpriteAsset | undefined {
    return this.spriteMap.get(spriteId);
  }

  /** 登録されている全画像一覧を返す */
  getAll(): readonly CompiledSpriteAsset[] {
    return [...this.spriteMap.values()];
  }
}

/** 新しいカテゴリファイルを追加したら、ここへスプレッド構文で結合する */
const ALL_SPRITES: readonly SpriteAssetDef[] = [
  ...CHARACTER_SPRITES,
  ...SHAPE_SPRITES,
  ...VEHICLE_SPRITES,
  ...ITEM_SPRITES,
  ...EFFECT_SPRITES,
  ...NUMBER_SPRITES,
  ...ALPHABET_SPRITES,
  ...SYMBOL_SPRITES,
];

/** アプリ全体で共有するプリセット画像カタログのシングルトンインスタンス */
export const SpriteCatalog = new SpriteCatalogImpl(
  SPRITE_CATEGORIES,
  ALL_SPRITES,
);
