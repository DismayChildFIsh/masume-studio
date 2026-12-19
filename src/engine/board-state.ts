/** 盤面の縦横マス数（16×16固定） */
export const BOARD_GRID_SIZE = 16;

/**
 * 1マスに配置されるスプライト1レイヤー分の外在的状態（Flyweightパターン）
 * 画像ピクセル配列そのものは持たず、SpriteCatalog の ID のみを参照します。
 */
export interface SpriteLayer {
  readonly spriteId: string;
  /** 時計回り角度（0〜359°に正規化） */
  rotationDeg: number;
  flipX: boolean;
  flipY: boolean;
  inverted: boolean;
  /** 拡大率（0以下で非表示、データ自体は保持） */
  scale: number;
}

/** 描画対象となる整数マス（0〜15）のエントリ */
export interface VisibleCellEntry {
  readonly x: number;
  readonly y: number;
  readonly layers: readonly SpriteLayer[];
}

function normalizeAngle(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

/**
 * 16×16盤面の状態と各マスのスプライトレイヤー配列を管理するクラス
 *
 * 仕様上のポイント:
 * - X・Yに負数・16以上・小数を指定してもエラーにせず内部状態としては保持します。
 * - 実際の描画対象（getVisibleEntries）は「X・Yともに 0〜15 の整数マス」のみに限定されます。
 */
export class BoardState {
  /** キー: `${x},${y}`、値: 背面から前面へのレイヤー配列 */
  private readonly cells = new Map<string, SpriteLayer[]>();

  private key(x: number, y: number): string {
    return `${x},${y}`;
  }

  /**
   * 指定座標にスプライトを表示します。
   * 既存画像がある場合は上書きせず、前面レイヤー（末尾）として重ねます。
   */
  show(x: number, y: number, spriteId: string): void {
    const k = this.key(x, y);
    let list = this.cells.get(k);
    if (!list) {
      list = [];
      this.cells.set(k, list);
    }
    list.push({
      spriteId,
      rotationDeg: 0,
      flipX: false,
      flipY: false,
      inverted: false,
      scale: 1,
    });
  }

  /**
   * 指定座標にあるすべての画像レイヤーを消去します。
   */
  deleteAt(x: number, y: number): void {
    this.cells.delete(this.key(x, y));
  }

  /**
   * 盤面上の全マスの画像を消去します。
   */
  clear(): void {
    this.cells.clear();
  }

  /**
   * 指定された矩形範囲（X1, Y1 〜 X2, Y2）内の全画像レイヤーを消去します。
   */
  clearRect(x1: number, y1: number, x2: number, y2: number): void {
    const rawMinX = Math.floor(Math.min(x1, x2));
    const rawMaxX = Math.floor(Math.max(x1, x2));
    const rawMinY = Math.floor(Math.min(y1, y2));
    const rawMaxY = Math.floor(Math.max(y1, y2));
    if (
      rawMaxX < 0 ||
      rawMinX >= BOARD_GRID_SIZE ||
      rawMaxY < 0 ||
      rawMinY >= BOARD_GRID_SIZE
    ) {
      return;
    }
    const minX = Math.max(0, rawMinX);
    const maxX = Math.min(BOARD_GRID_SIZE - 1, rawMaxX);
    const minY = Math.max(0, rawMinY);
    const maxY = Math.min(BOARD_GRID_SIZE - 1, rawMaxY);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        this.cells.delete(this.key(x, y));
      }
    }
  }

  /**
   * 指定座標の全レイヤーを現在角度から時計回りに加算回転します（0〜359°に正規化）。
   */
  rotateAt(x: number, y: number, deltaDeg: number): void {
    const list = this.cells.get(this.key(x, y));
    if (!list) return;
    for (const layer of list) {
      layer.rotationDeg = normalizeAngle(layer.rotationDeg + deltaDeg);
    }
  }

  /**
   * 指定座標の全レイヤーの左右反転状態をトグルします。
   */
  flipXAt(x: number, y: number): void {
    const list = this.cells.get(this.key(x, y));
    if (!list) return;
    for (const layer of list) {
      layer.flipX = !layer.flipX;
    }
  }

  /**
   * 指定座標の全レイヤーの上下反転状態をトグルします。
   */
  flipYAt(x: number, y: number): void {
    const list = this.cells.get(this.key(x, y));
    if (!list) return;
    for (const layer of list) {
      layer.flipY = !layer.flipY;
    }
  }

  /**
   * 指定座標の全レイヤーの色反転（白黒反転）状態をトグルします。
   */
  invertAt(x: number, y: number): void {
    const list = this.cells.get(this.key(x, y));
    if (!list) return;
    for (const layer of list) {
      layer.inverted = !layer.inverted;
    }
  }

  /**
   * 指定座標の全レイヤーの拡大率を上書き設定します。
   * 0以下でもデータ自体は削除せず保持し、描画側でスキップします。
   */
  scaleAt(x: number, y: number, scale: number): void {
    const list = this.cells.get(this.key(x, y));
    if (!list) return;
    for (const layer of list) {
      layer.scale = scale;
    }
  }

  /**
   * 描画対象（X・Yともに 0〜15 の整数座標）のマス一覧を返します。
   */
  getVisibleEntries(): readonly VisibleCellEntry[] {
    const visible: VisibleCellEntry[] = [];
    for (const [k, layers] of this.cells.entries()) {
      if (layers.length === 0) continue;
      const comma = k.indexOf(',');
      const x = Number(k.slice(0, comma));
      const y = Number(k.slice(comma + 1));
      if (
        Number.isInteger(x) &&
        Number.isInteger(y) &&
        x >= 0 &&
        x < BOARD_GRID_SIZE &&
        y >= 0 &&
        y < BOARD_GRID_SIZE
      ) {
        visible.push({ x, y, layers });
      }
    }
    return visible;
  }
}
