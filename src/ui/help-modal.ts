import type { CommandCategory, CommandSpec, Project } from "../domain/types.js";
import type { RunnerErrorInfo } from "../engine/game-runner.js";
import { CommandRegistry } from "../master/commands/index.js";
import { clearElement, el, type DomChild } from "./dom-helpers.js";

type HelpMainTab = "guide" | "commands" | "specs";

/**
 * サンプルプロジェクト定義（あとで差し替え・URLハッシュ指定しやすい構成）
 *
 * 拡張ガイド:
 * 本番のサンプルへ差し替える際は、各オブジェクトの `hash` に共有URLの `#v1.xxxx` を
 * 貼り付ける（または `project` にJSONを記述する）だけで動作します。
 */
export interface SampleProjectDef {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** 共有URLのハッシュ（例: '#v1....'）。指定されている場合はこちらを優先して読み込みます */
  readonly hash?: string;
  /** 組み込みの初期サンプルデータ */
  readonly project: Project;
}

export const SAMPLE_PROJECTS: readonly SampleProjectDef[] = [
  {
    id: "sample-move",
    title: "サンプル1：ボールを落とさないゲーム",
    description:
      "左右キーとA/Bボタンでバーを動かして、ボールを受け止めるゲーム",
    hash: "#v1.hZZbU9tGFMe1si0sa1G2gFOLpKnaJk0fm3v73r52tDYJ5AkMNuDEXGIgvEYyyRBMahlsC4jBuU3CJBPChGTS3D_MIps85SUfoLNaxcgM0854Rnt-x3v-Z8_ZIxtEAgLRnxF9hm8RiT7jfGYDov3qYa382jYLICDa-S225gW4c71E9I3t97fq7zeEtvrL-U_638R4QoyHJLtFjI9-SIzXJFsk2Xcke7PD31bPf7Ar63auRPQc0ZfrZpYXWutm9sRuGGqebDZPNZunm80zzebZZvNcw_S3u0Kfrj3fuTvvHsKhJ_elp_alp_elZ_alZ_el5_ZSoY0Yz50a3am_NLbf3Pj8riqItHTGFjHuoW85ABTuYKsSqZtZom_Ys6u1SpWdamf9qb2xAlsjmlmUUEqji7KELjmLJQlddhYrEko7i4qERpzFmoRGNY4D0BvMByRZuSr0hQJo0fJHOkPx9PhwvD852fvnohWKLFrFALKaHX9ZVihiUUel2fFHxQpFKlaxnRO4QxxUk0lQkJWkOOj7jvuZa-cklDQPB4egOjREHUNBC0hoqECdvIhAZ7CfF1vZ4xvQGRzgRcgeMvjFD2g13OtXf_TWzpWCUMUJoMkKFk0Q5mQFBy0Q5iSUwFCNWnxCVqKhAlCDUQnFsKzEHCPGAZHtr5U2feFaeZPoFtFnvBf7KL39N3MNm-hPiG4QI8eaUS89tvOvjtKx-L8v7eZcy-frxbd-CWkJWrSJsXQq0TuYSqe1KlS1BFjaSzkOtPTYbx7V1pdpFBa1dvtFrbzZ8iPUeBz9AWogJitYMIGsRIV-IKGrfdSOOfaAY0MVYxD9qUPDgFODGgcElplPcEeG3UhYq1yzHzxi7GCrEravrxP9IT2ImSXGAkufl5BWQKLFHwlqUNU0UOAaAT1JOt9tdZLkoBrVfAtQja3yUVnRQgsAqrEYX5BQVxyq5xd9tIHB8z4JdfXRA12AKr7AY6h2W7zjivJQ7e4GlHTzUaj2rPFYVnrEGJBQT0xWuoQ-ANXuKt_9_WGtuwfsZhR0j3jESWveXjPqt18Q_cn2P3NEnydGzr69VitttrOsP90x6sbri6zibMszO79l35qzZ284zZ0hRo7ouc_vqu5U1uaWiDG387FIdItJNZXxa_taLjba2OZejuJbO5vfubtef_CmRVY0oQD8kc7WgVRmIJ10-p9MYFouYYE6AvHx8XSSgUUKpMlMKj46lE72To0zXKTYPzEZzzC7RO2WRCo-Mjbqhio7oQYyYxMTDFgUwOFkPDPZ0OR8bvH2Jk_Hr40YT0n2PslmSVa3Zx_YGyuB_a8iD9Uup38JoYuXUHTgGOe5mNRrgl1v_zHuaIcW9bTO_x-3k_Vm3X72wf5YIfoyMXLe4d19aXo32fmy_cHyQRWXfZozE4VwEAMAvdMK9k7BIeb9OuDrLBsWy-1bGA2PsUaFUWqcdSiMLl1hTQmjyxnWjjBKT7AuhNHIJCt_GI1O8c0pcLuXxPu2d8UkNIyZmIRSmIlJ6BJmYhK6jJmYhNKYiUloBDMxCY1ijnfr65bXo8aOtkdtrKE23lC70lDLNNQmGmqTDbUpjxoLTtUONH7j7Lk79Q3akelpUICqNh1YoVtN513PceCAffM50e8Tvbr9fpkYc02b2eiEAmjVDKA1M4CqJg3h_3K8Q1sFHFTxdOALVDXsXzneoa05BAdWjnfgKg3OC7XSpv3UOlDbyBFjrhGWvsOYhwkA-ZAmOrMZHJ0a6U9men_FpgMXvPCECxe98KQLi154yoUlLzztwrIXnnGh5YVnXbjkhedcuOyFv1GoaOKKF_6OzcbRv843d1BUwt7_bMS45wy4xUN1cJAvyMqgZAIJDRb-BQ",
    project: {} as Project,
  },
  {
    id: "sample-tap",
    title: "サンプル2：15パズル",
    description:
      "盤面をタップしたり十字キーでパネルを動かし、アルファベットを順番通りに並べるゲーム。",
    hash: "#v1.dZddVxvHGcd3VtLuil2WMWFBa1J3sdPEtDfxa5LLNHXrtk68LxLGVzbG-BUD5cW41I4tKU0x2JVWSAiQQCQlhNSx7FNODpjY5raX-Q7LSjg3uckH6JkZrdgV7jkc5v_8Zl_--8zMMyNwwM9a8QUr9uwQ7ajDfkcdYRx1lHPUsTpHHRcc9Z7oqPehoz5o9HOVJ7_bVJWHmqvycKgqj-ytyqNvVuWxfVV5XPE3lL_ZKM--sKJFwpTAnkqnFS122htfl1ZmGTc76zDGij6xop_RbNCKfob_xgO-rfUJGv2f9Ad89toyE_DZiVUuIFmxNSv-Lyset-IZK_7Izi2UMk__C5gg7nhuxVdZwYptWrElKz5uxR8FGmvu2Fp_TAcEK5614t9asaWt9cf-AFP-Lra18TnDNJa__t6ezFixR1Zs2YqvWvFxprH83YNX0X96WGvNQ3c6Y5tMq33_oZ1bqLmkNP3MTppvtPqAyFBvUqI8xnwa8If21nX1DlzputAzfO6jTMETn5r2xiey3vjDGW-szxbQU__Geaia8l4VmfLGRtobn6xx8WHNW0_P1rx1zhv_No9d3Pb9hhKUlraWNmCKcktb3V8BD8fuoK47kueGsLngfWHKG6tTNXGm5vppb_xJ1hufmPHGp2a98emcN9bzNe-rGYZITUKMmmE4iRPEdQ0O9o-eGxnIeaJ8IQjzHjJfYEPzBSnvd8OFAhtaKPzoee7HyaTXt-mNO1Le-MQUigPd_b39fenkO_BuBoe9_d3Xc8l3YIuSBwC8BRvfoIMiOMDdpIMN4AA3QgchOMDdooN7wAFulA4KAE8qsI-ig_VV3VwvC_a9JSuWshPT9sssFGWVMYHEnUciBSSuC4kpIHEXkEgDietGIgMk7iIS00DiepDIAom7hMQMkLjLSMwCibuCxByQuKtI5IDEXUMiDyTuOhLzQOJ6kVgAEncDiQKQuD4kFoHE9QPAlDP_thNrLqvbK4_t4lzFKg_Pa8QrD7s0YpaHFzTilofdGrHLw4sa8cvDHo0Y5uEljTjm4WWNWObhFY145uFVjZjm4TWNuObhdY3Y5mGvRnzz8IZGjPOwTyPOedivUXTFus--t4TsN5CiacVSpUSinP6-kXyBdxVoOvka72IkdMpLPyI07aW_IzTjpScInfbS3xOa9dI_EDrjpScJnfXSPxI656V_IjTnpX8mNO-lpwid99KPCV3w0k8ILXjpaUIXvVTV9LqQpqdEeYy9DX4BNZ3yoZFgK5sYW9m48MiUc0uv5r-sjoyfh5EUD9W_8FAbhMFFRlB0HZiyoAOjNWSomqCEI4G02Bpmhmh0naBoGpgCgqKqYEpQIhFgUhRT-yrXfGgsTcxYsYntzbQVnbWikz89L7S5UNYeX7KLc-X0intLaq6XpcocihZLC4vltTnit0VQdJU2BcXQgImy0N0_2Ncz2Hu1r0c3iHd_aG9wpO_iLui5lA3phpT3C4ph0LV31PbtvnGbRk_ddWMQktftvov0GMYud-hxP1J0bf5o0AnONgdlAa-iTXxOGGfwXgQkiodjt3nYn-ThwGKDPMbeAU2c-Ws0vO3kOGAnnmzHX5ANvFrxDm6tT2ytT9pry3ZitV3goTrEQ22Ih_oQD40hUR7gURlRh0V5oA4te21YUMIDKNnhcCAtymEmCXioY7oTG8OSomq64acC0tb6hBV95Pbw0_OCtLU--Rpqry2_jiZWd9NgdY4018uNlSr-96-s2INSbtOKjvtlQQXaXjig7YUqyopKOcUUBF_du_cquknubXWnwIquuB_C8bBj-Jd-v6aHDbTIRoAoa8wQLSiRATrNw44hRG8CUdYrFFTpKEDZqFxrOvQWEGXDubZCO5ghoHARiesAgCEDxIRw2tbdH03WSQhn7nUd2P5rO1BWX9NRSYfk_uJqftFEs4sPSuNJkug9onyeNYFEiXIXm8LtBXYKt91sGrcX2Qxue9hp3F5is7i9zM7g9go7i9ur7Bxur7E53F5n87jtZedxe4NdwG0fW8ATu3-Rh2OfNtfL-9wHXrfr0tTDrRd5vK_f8bWhgcfjBATl7l1g7qcoJ6_A87FWtEAygbcntKTiVjxLEsWLeBFJ1K-aVA3oaIQT2JXODACJelvQaSP8tjBARzrQiEaA2BrmOmhBOROmO3jYeRPJDjrMw84RNBE6gNhqcBFEDTrCw85bSEZog4edozB4BrQJnYAS5TN15o5tuq7qqnNHnmVdZvEQwmpMCmRnLThbV_5mo9K3I88KlUmBf39UUoTzXL07OmnF7pOXVIuGgAo9nUJVn06JshpMAolLiLLmCLUuXyFEtDdpU0Bvb1KnAK6FvrSghHWkw2FgSlwY_J8P9QW3XmS2v3hQzhWRssez5VyxMm3R0q0YwyZJkayaZLBJU1A0NZBGGwT5T-vIgD8tQU2nnYJAKiueA8-s2KoV-3L7i5Xy0kZ9e5Mq_dAA9IMhXUsKiqEGpB8a8G5ntjcZP-90GIGfq3jOjecIPhgytCRFB6svqLfXlsuPnlRKPM2UMk_tx9mGUnHSik1Ur0KnPtJDDNWhEpJEOz3XN3LjQs_guXfJ7m-62SHXKcphh11nKIcdcZ2gHHbUdX5y2DHX6clhx11nJ4e95zo5Oex917nJYR84hxGUdrRDKfb9_1ixiXIxe9B-mihlnpZjz-zxf1ixidLDFSu63O7HA6i5BlCTOB3QjL22vP1yg7ETq9svN4DPznzeHCRLGf10Xiytf2sX5-gmzmxApYEWlBalRQFmE2eS4fb8uKUbZJUZZupDmpkW5Zb9lXJ_E-yhcHgThyNOOIrDW054C4ejYA_VJmhA5WHLfo2iaOfHeDRbrTaVhfY_",
    project: {} as Project,
  },
];

const MAIN_TABS: readonly { id: HelpMainTab; label: string }[] = [
  { id: "guide", label: "基本の使い方" },
  { id: "commands", label: "コマンド一覧" },
  { id: "specs", label: "画面・仕様" },
];

const CATEGORY_ORDER: readonly { id: CommandCategory; label: string }[] = [
  { id: "event", label: "イベント (4種)" },
  { id: "sprite", label: "スプライト (8種)" },
  { id: "calc", label: "計算 (3種)" },
  { id: "control", label: "制御 (8種)" },
  { id: "original", label: "オリジナル (1種)" },
];

const PLACEMENT_LABELS: Readonly<Record<CommandSpec["placement"], string>> = {
  "top-only": "最上位のみ",
  nested: "ネスト内",
  "loop-only": "ループ内のみ",
  "define-only": "定義内のみ",
};

/**
 * 3タブ構成のヘルプモーダル（基本の使い方／コマンド一覧／盤面・仕様）および汎用ダイアログ
 *
 * 視覚設計のポイント:
 * - 単色のテキスト羅列を避け、サイト概要ヒーロー・ステップ番号バッジ・キーワード色分け・
 *   キーキャップ表示・サンプルプロジェクトカードを組み合わせて読みやすさを高めています。
 */
export class HelpModal {
  private readonly modalRootEl: HTMLElement;
  private activeMainTab: HelpMainTab = "guide";
  private activeCategory: CommandCategory = "event";

  constructor(modalRootEl: HTMLElement) {
    this.modalRootEl = modalRootEl;
  }

  close(): void {
    this.modalRootEl.hidden = true;
    clearElement(this.modalRootEl);
  }

  /**
   * 3タブ構成のヘルプモーダルを開きます。
   */
  openReference(onSelectSample?: (sample: SampleProjectDef) => void): void {
    const allSpecs = CommandRegistry.getAllBuiltinSpecs();

    const render = (): void => {
      clearElement(this.modalRootEl);
      this.modalRootEl.hidden = false;

      const card = el("div", { className: "modal-card" });
      card.appendChild(
        el(
          "div",
          { className: "sheet-header" },
          el("span", undefined, "ヘルプ・リファレンス"),
          el(
            "button",
            {
              className: "icon-btn",
              type: "button",
              ariaLabel: "閉じる",
              onClick: () => this.close(),
            },
            "✖",
          ),
        ),
      );

      const mainTabs = el("div", { className: "sheet-categories" });
      for (const tab of MAIN_TABS) {
        mainTabs.appendChild(
          el(
            "button",
            {
              className: `cat-tab${this.activeMainTab === tab.id ? " is-active" : ""}`,
              type: "button",
              onClick: () => {
                this.activeMainTab = tab.id;
                render();
              },
            },
            tab.label,
          ),
        );
      }
      card.appendChild(mainTabs);

      if (this.activeMainTab === "guide") {
        card.appendChild(this.buildGuideBody(onSelectSample));
      } else if (this.activeMainTab === "commands") {
        card.appendChild(this.buildCommandsBody(allSpecs, render));
      } else {
        card.appendChild(this.buildSpecsBody());
      }

      this.modalRootEl.onclick = (ev) => {
        if (ev.target === this.modalRootEl) this.close();
      };
      this.modalRootEl.appendChild(card);
    };

    render();
  }

  private hl(text: string): HTMLElement {
    return el("span", { className: "help-hl" }, text);
  }

  private hlPlay(text: string): HTMLElement {
    return el("span", { className: "help-hl-play" }, text);
  }

  private hlWarn(text: string): HTMLElement {
    return el("span", { className: "help-hl-warn" }, text);
  }

  private hlMono(text: string): HTMLElement {
    return el("span", { className: "help-hl-mono" }, text);
  }

  private kbd(text: string): HTMLElement {
    return el("span", { className: "help-kbd" }, text);
  }

  private helpCard(...children: DomChild[]): HTMLElement {
    return el(
      "div",
      { className: "help-card" },
      el("div", undefined, ...children),
    );
  }

  private buildGuideBody(
    onSelectSample?: (sample: SampleProjectDef) => void,
  ): HTMLElement {
    const body = el("div", { className: "help-body" });

    // サイト概要ヒーロー
    body.appendChild(
      el(
        "div",
        { className: "help-hero" },
        el("div", { className: "help-hero-title" }, "マス目スタジオとは"),
        el(
          "div",
          { className: "help-hero-desc" },
          "スマホで手軽にゲーム製作ができる、レトロ風ミニゲームの開発環境です。",
          el("br"),
          this.hl("16×16のマス目"),
          "で区切られた画面を、用意されたコマンドでコーディングし、その場で実行、URLひとつで共有できます。",
        ),
      ),
    );

    // サンプルプロジェクト（あとで差し替え前提）
    const sampleSec = el("div", { className: "help-section" });
    sampleSec.appendChild(
      el(
        "div",
        { className: "help-section-title" },
        "サンプルプロジェクトを試す",
      ),
    );
    const sampleList = el("div", { className: "help-sample-list" });
    for (const sample of SAMPLE_PROJECTS) {
      sampleList.appendChild(
        el(
          "a",
          {
            className: "help-sample-link",
            onClick: (ev) => {
              ev.preventDefault();
              if (onSelectSample) {
                this.close();
                onSelectSample(sample);
              }
            },
          },
          el(
            "div",
            undefined,
            el("div", { className: "help-sample-title" }, sample.title),
            el("div", { className: "help-sample-desc" }, sample.description),
          ),
          el("span", { className: "help-sample-arrow" }, "開く →"),
        ),
      );
    }
    sampleSec.appendChild(sampleList);
    body.appendChild(sampleSec);

    // 基本の流れ
    const stepSec = el("div", { className: "help-section" });
    stepSec.appendChild(
      el("div", { className: "help-section-title" }, "基本の流れ"),
    );
    stepSec.append(
      el(
        "div",
        { className: "help-card" },
        el("span", { className: "help-step-num" }, "1"),
        el(
          "div",
          undefined,
          this.hl("イベントを配置："),
          "右下の ",
          this.hl("＋"),
          " から「開始」「画面更新」「タップ」「ゲームパッド」などの",
          this.hl("イベントコマンド"),
          "を配置します。",
        ),
      ),
      el(
        "div",
        { className: "help-card" },
        el("span", { className: "help-step-num" }, "2"),
        el(
          "div",
          undefined,
          this.hl("コマンドを配置："),
          "イベントの ",
          this.hl("▶"),
          " を展開し、",
          this.hl("↳＋ 子に追加"),
          " から描画・演算・制御などの各種コマンドを配置します。",
        ),
      ),
      el(
        "div",
        { className: "help-card" },
        el("span", { className: "help-step-num" }, "3"),
        el(
          "div",
          undefined,
          this.hl("実行："),
          "画面下の ",
          this.hlPlay("▶ プレイ"),
          " で即座にプレイできます。",
          this.hlWarn("問題"),
          " タブに未設定の引数や構文エラーが出た場合は、タップして該当コマンドへジャンプできます。",
        ),
      ),
    );
    body.appendChild(stepSec);

    // 編集・保存・共有のヒント
    const tipsSec = el("div", { className: "help-section" });
    tipsSec.appendChild(
      el(
        "div",
        { className: "help-section-title" },
        "編集・保存・共有のヒント",
      ),
    );
    tipsSec.append(
      this.helpCard(
        this.hl("変数："),
        this.hl("変数"),
        " タブからグローバル変数の追加や初期値の設定ができます。",
      ),
      this.helpCard(
        this.hl("定義（サブルーチン）："),
        this.hl("定義"),
        " コマンドで処理をサブルーチン化でき、作成した処理は ",
        this.hl("オリジナルコマンド"),
        " として配置できます。他のコマンドとは異なり、操作バーの ",
        this.hl("⚙️ 設定"),
        " から引数・ローカル変数・戻り値を設定します。",
      ),
      this.helpCard(
        this.hl("行操作："),
        "コマンド行や変数行をタップすると操作バーが開きます。",
        this.hl("↓＋ 次に追加"),
        " で同じ階層へ追加、",
        this.hl("↳＋ 子に追加"),
        " でそのコマンドの中へ追加でき、",
        this.hl("▲ / ▼"),
        " で並び替え、",
        this.hl("✖ 削除"),
        " で削除できます。",
      ),
      this.helpCard(
        this.hl("表示の省略："),
        "メニューの「引数名を省略」「操作ボタン名を省略」をONにすると、狭い画面でもコード全体が見渡しやすくなります。",
      ),
      this.helpCard(
        this.hl("コピー："),
        "ヘッダーの ",
        this.hl("❐ コピー"),
        " から、同一階層内の複数コマンドをまとめて複製・ペーストできます。",
      ),
      this.helpCard(
        this.hl("保存："),
        "保存方法は2種類あります。編集内容はURLへ自動同期されるためブラウザの ",
        this.hl("お気に入り登録"),
        " でそのまま保存できるほか、メニューの ",
        this.hl("保存（project.json）"),
        " からファイル保存もできます（URL同期の上限は ",
        this.hlMono("3,000 B"),
        "）。",
      ),
      this.helpCard(
        this.hl("共有："),
        this.hl("🔗 共有"),
        " からURLをコピーして共有できます（",
        this.hlMono("3,000 B"),
        " を超える場合は ",
        this.hl("保存（project.json）"),
        " で書き出したファイルを共有してください）。",
      ),
    );
    body.appendChild(tipsSec);

    const linkSec = el("div", { className: "help-section" });
    linkSec.appendChild(
      el("div", { className: "help-section-title" }, "関連リンク"),
    );
    const githubLink = el(
      "a",
      { className: "help-sample-link" },
      el(
        "div",
        undefined,
        el("div", { className: "help-sample-title" }, "GitHub リポジトリ"),
        el(
          "div",
          { className: "help-sample-desc" },
          "https://github.com/DismayChildFIsh/masume-studio",
        ),
      ),
      el("span", { className: "help-sample-arrow" }, "開く →"),
    );
    githubLink.href = "https://github.com/DismayChildFIsh/masume-studio";
    githubLink.target = "_blank";
    githubLink.rel = "noopener noreferrer";
    linkSec.appendChild(githubLink);
    body.appendChild(linkSec);

    return body;
  }

  private buildCommandsBody(
    allSpecs: readonly CommandSpec[],
    rerender: () => void,
  ): HTMLElement {
    const wrap = el("div", { className: "help-body" });

    const catTabs = el("div", { className: "sheet-categories" });
    for (const cat of CATEGORY_ORDER) {
      catTabs.appendChild(
        el(
          "button",
          {
            className: `cat-tab${this.activeCategory === cat.id ? " is-active" : ""}`,
            type: "button",
            onClick: () => {
              this.activeCategory = cat.id;
              rerender();
            },
          },
          cat.label,
        ),
      );
    }
    wrap.appendChild(catTabs);

    const list = el("div", { className: "cmd-list" });
    const specs = allSpecs.filter((s) => s.category === this.activeCategory);
    for (const spec of specs) {
      const paramNames =
        spec.params.length > 0
          ? `引数: ${spec.params.map((p) => p.name).join(" / ")}`
          : "引数: なし";

      list.appendChild(
        el(
          "div",
          { className: "cmd-node-wrap" },
          el(
            "div",
            { className: "cmd-row" },
            el("span", { className: "cmd-title" }, spec.name),
            el(
              "span",
              { className: "help-hl" },
              `[${PLACEMENT_LABELS[spec.placement]}]`,
            ),
            el("div", { className: "cmd-pick-desc" }, spec.description),
            el("div", { className: "arg-label" }, paramNames),
          ),
        ),
      );
    }
    wrap.appendChild(list);

    return wrap;
  }

  private buildSpecsBody(): HTMLElement {
    const body = el("div", { className: "help-body" });

    const boardSec = el("div", { className: "help-section" });
    boardSec.appendChild(
      el(
        "div",
        { className: "help-section-title" },
        "画面と座標系（16×16マス）",
      ),
    );
    boardSec.append(
      this.helpCard(
        "左上を ",
        this.hlMono("(0, 0)"),
        "、右下を ",
        this.hlMono("(15, 15)"),
        " とする ",
        this.hl("16×16マス"),
        " です（各マス 8×8 ドット、黒背景・白描画）。",
      ),
      this.helpCard(
        "同一座標への描画は後から実行されたものが前面に",
        this.hl("重ね描き"),
        "され、回転・反転・拡縮は",
        this.hl("マスの中心基準"),
        "で適用されます。",
      ),
      this.helpCard(
        this.hlWarn("0〜15の範囲外や整数以外"),
        "の座標も内部では計算・保持されますが、画面上には描画されません。",
      ),
    );
    body.appendChild(boardSec);

    const keySec = el("div", { className: "help-section" });
    keySec.appendChild(
      el(
        "div",
        { className: "help-section-title" },
        "PCキーボード操作（プレイ画面）",
      ),
    );
    keySec.append(
      this.helpCard(
        this.hl("十字キー："),
        this.kbd("↑"),
        this.kbd("↓"),
        this.kbd("←"),
        this.kbd("→"),
        " または ",
        this.kbd("W"),
        this.kbd("A"),
        this.kbd("S"),
        this.kbd("D"),
      ),
      this.helpCard(
        this.hlPlay("Aボタン："),
        this.kbd("J"),
        this.kbd("Z"),
        "　／　",
        this.hlWarn("Bボタン："),
        this.kbd("K"),
        this.kbd("X"),
      ),
    );
    body.appendChild(keySec);

    const limitSec = el("div", { className: "help-section" });
    limitSec.appendChild(
      el("div", { className: "help-section-title" }, "実行サイクルと制限"),
    );
    limitSec.append(
      this.helpCard(
        this.hl("画面更新"),
        "イベントは ",
        this.hlMono("30 FPS"),
        "（約1/30秒ごと）で発火します。処理に時間がかかり前回の画面更新がまだ実行中の場合は、実行中の処理は止めずに、新しく発火するはずだったフレームがスキップされます。",
      ),
      this.helpCard(
        "無限ループ防止のため、1イベントあたり最大 ",
        this.hlMono("20,000 ステップ"),
        "・サブルーチン呼び出しネスト ",
        this.hlMono("64 段階"),
        " で停止します。",
      ),
      this.helpCard(
        "URL共有のデータ上限は ",
        this.hlMono("3,000 B"),
        " です（超過時は ",
        this.hl("保存（project.json）"),
        " をご利用ください）。",
      ),
    );
    body.appendChild(limitSec);

    return body;
  }

  /**
   * 汎用メッセージダイアログを表示します。
   */
  openMessage(title: string, message: string): void {
    clearElement(this.modalRootEl);
    this.modalRootEl.hidden = false;

    const card = el(
      "div",
      { className: "modal-card" },
      el("div", { className: "sheet-header" }, el("span", undefined, title)),
      el("p", undefined, message),
      el(
        "button",
        {
          className: "footer-btn-primary",
          type: "button",
          onClick: () => this.close(),
        },
        "閉じる",
      ),
    );

    this.modalRootEl.onclick = (ev) => {
      if (ev.target === this.modalRootEl) this.close();
    };
    this.modalRootEl.appendChild(card);
  }

  /**
   * 新規作成時などの確認ダイアログを表示します。
   */
  openConfirm(title: string, message: string, onConfirm: () => void): void {
    clearElement(this.modalRootEl);
    this.modalRootEl.hidden = false;

    const card = el(
      "div",
      { className: "modal-card" },
      el("div", { className: "sheet-header" }, el("span", undefined, title)),
      el("p", undefined, message),
      el(
        "div",
        { className: "header-group" },
        el(
          "button",
          {
            className: "footer-btn-secondary",
            type: "button",
            onClick: () => this.close(),
          },
          "キャンセル",
        ),
        el(
          "button",
          {
            className: "footer-btn-primary",
            type: "button",
            onClick: () => {
              this.close();
              onConfirm();
            },
          },
          "実行する",
        ),
      ),
    );

    this.modalRootEl.onclick = (ev) => {
      if (ev.target === this.modalRootEl) this.close();
    };
    this.modalRootEl.appendChild(card);
  }

  /**
   * 実行時エラー発生時のダイアログを表示し、「該当コマンドを編集」で直接ジャンプできます。
   */
  openRuntimeError(
    error: RunnerErrorInfo,
    onJumpToEdit: (nodeId: string) => void,
  ): void {
    clearElement(this.modalRootEl);
    this.modalRootEl.hidden = false;

    const card = el(
      "div",
      { className: "modal-card" },
      el(
        "div",
        { className: "sheet-header" },
        el("span", undefined, "実行エラーで停止しました"),
      ),
      el("p", undefined, error.message),
      el(
        "div",
        { className: "header-group" },
        el(
          "button",
          {
            className: "footer-btn-secondary",
            type: "button",
            onClick: () => this.close(),
          },
          "閉じる",
        ),
        el(
          "button",
          {
            className: "footer-btn-primary",
            type: "button",
            onClick: () => {
              this.close();
              onJumpToEdit(error.nodeId);
            },
          },
          "該当コマンドを編集",
        ),
      ),
    );

    this.modalRootEl.onclick = (ev) => {
      if (ev.target === this.modalRootEl) this.close();
    };
    this.modalRootEl.appendChild(card);
  }
}
