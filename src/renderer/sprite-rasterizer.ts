import type { CustomSprite } from '../domain/types.js';
import { SpriteCatalog } from '../master/sprites/index.js';

/** 1スプライトの論理解像度（8×8ドット） */
export const SPRITE_PIXEL_SIZE = 8;

/**
 * 8×8二値ドット絵のオフスクリーンキャッシュ生成器（Flyweight パターン）
 *
 * 学習用解説（なぜ Flyweight パターンを使うのか）:
 * 今後プリセット画像が大幅に増えても、16×16盤面の各マスがピクセル配列を複製して持つのではなく、
 * このクラスが「画像IDごとに1枚だけ」オフスクリーンCanvas（8×8px・純白ドット）を生成・共有します。
 * 盤面描画時はキャッシュ済みCanvasを `drawImage` で転送するだけなので、30FPSでも高速に動作します。
 */
export class SpriteRasterizer {
  private readonly cache = new Map<string, HTMLCanvasElement>();
  private readonly customSprites = new Map<string, readonly number[]>();

  /**
   * プロジェクト内のオリジナル画像一覧を同期し、変更・削除されたカスタム画像のキャッシュを破棄します。
   */
  setCustomSprites(sprites: readonly CustomSprite[] | undefined): void {
    for (const oldId of this.customSprites.keys()) {
      this.cache.delete(oldId);
      this.cache.delete(`${oldId}::inv`);
    }
    this.customSprites.clear();

    if (!sprites) return;
    for (const sp of sprites) {
      this.customSprites.set(sp.id, sp.pixels);
      this.cache.delete(sp.id);
      this.cache.delete(`${sp.id}::inv`);
    }
  }

  /**
   * 指定された画像IDに対応する 8×8 オフスクリーンCanvasを取得します（初回のみ生成）。
   * 未登録IDの場合は null を返します。
   */
  getSpriteCanvas(spriteId: string, inverted = false): HTMLCanvasElement | null {
    const cacheKey = inverted ? `${spriteId}::inv` : spriteId;
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const asset = SpriteCatalog.getById(spriteId);
    const pixels = asset ? asset.pixels : this.customSprites.get(spriteId);
    if (!pixels) return null;

    const canvas = document.createElement('canvas');
    canvas.width = SPRITE_PIXEL_SIZE;
    canvas.height = SPRITE_PIXEL_SIZE;

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.imageSmoothingEnabled = false;

    if (inverted) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, SPRITE_PIXEL_SIZE, SPRITE_PIXEL_SIZE);
      ctx.fillStyle = '#000000';
      for (let y = 0; y < SPRITE_PIXEL_SIZE; y++) {
        for (let x = 0; x < SPRITE_PIXEL_SIZE; x++) {
          if (pixels[y * SPRITE_PIXEL_SIZE + x] === 1) {
            ctx.fillRect(x, y, 1, 1);
          }
        }
      }
    } else {
      ctx.fillStyle = '#FFFFFF';
      for (let y = 0; y < SPRITE_PIXEL_SIZE; y++) {
        for (let x = 0; x < SPRITE_PIXEL_SIZE; x++) {
          if (pixels[y * SPRITE_PIXEL_SIZE + x] === 1) {
            ctx.fillRect(x, y, 1, 1);
          }
        }
      }
    }

    this.cache.set(cacheKey, canvas);
    return canvas;
  }

  /**
   * パラメータ入力モーダルなどのUI向けに、任意のサイズへ拡大したドット絵プレビューを描画します。
   */
  renderPreviewToCanvas(
    targetCanvas: HTMLCanvasElement,
    spriteId: string,
  ): void {
    const src = this.getSpriteCanvas(spriteId);
    const ctx = targetCanvas.getContext('2d');
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

    if (src) {
      ctx.drawImage(src, 0, 0, targetCanvas.width, targetCanvas.height);
    }
  }

  /** キャッシュをクリアします */
  clearCache(): void {
    this.cache.clear();
  }
}
