import type { CustomSprite } from '../domain/types.js';
import { BOARD_GRID_SIZE, type BoardState } from '../engine/board-state.js';
import { SPRITE_PIXEL_SIZE, SpriteRasterizer } from './sprite-rasterizer.js';

/** 盤面の論理解像度（16マス × 8ドット = 128px） */
export const LOGICAL_CANVAS_SIZE = BOARD_GRID_SIZE * SPRITE_PIXEL_SIZE;

/**
 * 128×128論理解像度の白黒ドット絵盤面レンダラー
 *
 * 仕様上の重要ポイント:
 * - 背景は純黒（#000000）、スプライトは純白（#FFFFFF）の2値表現のみを使用します。
 * - ドット絵がぼやけないよう、描画ごとに `imageSmoothingEnabled = false` を強制します。
 * - 各レイヤーは「マス中心基準」で 回転 → 反転・拡縮 の順に変換して重ね描きします。
 */
export class CanvasRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly rasterizer: SpriteRasterizer;
  private gridVisible = false;

  constructor(
    canvas: HTMLCanvasElement,
    rasterizer: SpriteRasterizer = new SpriteRasterizer(),
  ) {
    this.canvas = canvas;
    this.canvas.width = LOGICAL_CANVAS_SIZE;
    this.canvas.height = LOGICAL_CANVAS_SIZE;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D描画コンテキストの取得に失敗しました。');
    }
    this.ctx = ctx;
    this.rasterizer = rasterizer;
  }

  /** プロジェクトのオリジナル画像をラスタライザへ同期します */
  setCustomSprites(sprites: readonly CustomSprite[] | undefined): void {
    this.rasterizer.setCustomSprites(sprites);
  }

  /** グリッド表示のオン／オフを設定します */
  setGridVisible(visible: boolean): void {
    this.gridVisible = visible;
  }

  /** 現在のグリッド表示状態を返します */
  isGridVisible(): boolean {
    return this.gridVisible;
  }

  /**
   * 現在の BoardState をキャンバスへ描画します。
   */
  render(board: BoardState): void {
    const ctx = this.ctx;

    // 1. アンチエイリアス無効化を徹底し、純黒で全体をクリア
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, LOGICAL_CANVAS_SIZE, LOGICAL_CANVAS_SIZE);

    // 2. 0〜15の整数マスにあるレイヤーを背面から順に描画
    const halfSprite = SPRITE_PIXEL_SIZE / 2;
    const entries = board.getVisibleEntries();

    for (const entry of entries) {
      const centerX = entry.x * SPRITE_PIXEL_SIZE + halfSprite;
      const centerY = entry.y * SPRITE_PIXEL_SIZE + halfSprite;

      for (const layer of entry.layers) {
        if (layer.scale <= 0) continue;

        const spriteCanvas = this.rasterizer.getSpriteCanvas(layer.spriteId, layer.inverted);
        if (!spriteCanvas) continue;

        ctx.save();
        ctx.imageSmoothingEnabled = false;

        // マス中心へ原点を移動して 回転 → 反転・拡縮 を適用
        ctx.translate(centerX, centerY);
        if (layer.rotationDeg !== 0) {
          ctx.rotate((layer.rotationDeg * Math.PI) / 180);
        }
        const scaleX = layer.flipX ? -layer.scale : layer.scale;
        const scaleY = layer.flipY ? -layer.scale : layer.scale;
        if (scaleX !== 1 || scaleY !== 1) {
          ctx.scale(scaleX, scaleY);
        }

        ctx.drawImage(spriteCanvas, -halfSprite, -halfSprite);
        ctx.restore();
      }
    }

    // 3. グリッド線（有効時のみ 16×16 マス境界を描画）
    if (this.gridVisible) {
      this.drawGrid(ctx);
    }
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let i = 1; i < BOARD_GRID_SIZE; i++) {
      const pos = i * SPRITE_PIXEL_SIZE + 0.5;
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, LOGICAL_CANVAS_SIZE);
      ctx.moveTo(0, pos);
      ctx.lineTo(LOGICAL_CANVAS_SIZE, pos);
    }

    ctx.stroke();
    ctx.restore();
  }
}
