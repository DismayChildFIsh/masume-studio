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
    id: "sample-ball",
    title: "サンプル1：ボールを落とさないゲーム",
    description:
      "左右キーとA/Bボタンでバーを動かして、ボールを受け止めるゲーム",
    hash: "#v2.hVbtbhNHFL0zs3vvznrjLC5BDorCFkVCVX_Bf0q_aKHtA7Rvw64DBDvUtIqTBlLCRwRWEUlEQDQkwMNMxg6_eIXqzqyNS4IiWau7Z-983HPO3LEaC9HkGyaflaRNPut-c6G2Lx_1FrftrT9EqG17y8cSk_2rHZOv772-2X-9jrX-i_l3-e-meGKKR6axZYq3QWKKbdNYMI1d07hxHGv99hu70rWtjslbJl_u32pgzRTP3Pd7_RfF3qtr73dXUfOwYssUD04k_VuN4RpwouZf3115tn9_3u8DQu3BXmezWoUJEPLUGCYCEjv3d29ltRwaTk2SiEHKcynGMoM0IyChQUkXgZYqOFYnkAScQXBKYyLOpVhBpURlahKjGBDiMFWoqkG9Ahc4qNT5qaIwVVUPX-KgUueng-se_oqDSp2fKjoNCF9DmmGIIW9hahLDWCGqb-EnOA3jKYbymwgpzZCQygyKA0zEeIokOU3qJBAXIpRSJ2IQhBwoqRMYBFL8HAg4PyZKtfqPd2yrI0D7oNfZVDDRW9w0-ZLJZ0cVhRnW_UZrCJj8ickLU7Q83_3OP7b9EmbYEUdmRWlGAgMNBE4IJcWMj6SqihkuOSCRZiRVogUGU5Mk40CKixGxQIqEFswCqRJVH0rqtdv9hR0QQL_aV4973WUIxlMCDJj3CoGaZol5cZUOIR5e-ubO897ipoAJfi3W2LqN66bRMMWGKbYVYEkHln5LeitX7NrjEqVfEjaNIPlDQiBIlT4TrgJAyYpF6GsFUgNclTjzwj4k-WPKjrwYEZzXYsJe7Zr8ERPIu_rT1yicKb_jlDFR6y1uvt-9XRbhv3-iCD0sYtqlz9u7Rf_Oc5M_2fu3afJ5U7Tsnbu9ziZ8Vh6we0W_2P6tpNMP2rDtLXuzaeeuOYlnTdEyeev97irUyz00_zJFc__tgsmXyuU-4mqgDw1mPn5wr1-ehWqakSZg35fsMk2SNB9SdoM6qQWxGyAOlBTOIIoNMp5SgPweKtSStHcYhcp9AC8ROs5RC2c4UlUthpmS3UZEGvxHIl4pzShSUzxgapKiWBGrR5ETO-C24Cea1oLo-zoBEUWsUHkEFnZso71_v9tfe6WgdrDkQ4gBctWBFOzYMRqUC8ojZ0aQwCHpCIIOyUaQyCHHRpDYIbURJHHINCO8eVM8NY2HvMlGbufW7PrtT9krOOKMeP907cYb-3bF5MumaP2v0YRHnSEWIODGwN0DgxgoYKklqssHD5ZPlr7VjCbLy3CJzxhXN7DsyDZte9G-WRKHCSQ_KuhQ2wqIe3M7pmjaK2tnA2dYKO8XoRItnY2Ev3NmIhIfDOJn3e8-teu35Sc4HlIM4os630-jE3jWj5qg1MZNUCknGB9etbZ5r7--BALG7Y1nJn9o8tW918umaIJKM9SoB3clah2o4wN7uttFj8zjfS4pUyelmpZjmZqWqBVyUxv9O2CKB85bSzLNEBF9f0eMQ9cyUbFMn4_2uMH90vWFDPQ6vFz5sScPAOpMnQQzeaZOkgmZcUfoPw",
    project: {} as Project,
  },
  {
    id: "sample-15pazzle",
    title: "サンプル2：15パズル",
    description:
      "盤面をタップしたり十字キーでパネルを動かし、アルファベットを順番通りに並べるゲーム。",
    hash: "#v2.tZfNc1RFEMCnp-dNv_fydvexAm5ga32HLSt486wRAoQvUSgUK1uWNz148eyR3UVdSDAIhBQEQSTyUUjAClTCZ67-H7NvNzn5L1gz83YzJIs3q1IvPb_u-Uj3dPcE3_K2qOZ11Xj6vqovTKTP7nTuXpEuq_WYVPWHqn6aU6Dqp81Py8P28lmuv5PCw3TptvQwnV70vW2qsaSat1SzqZozqnk_nbvemXn0N8jAKF6o5iJFqrGiGvOq2VLN-15xw4z28gPuRao5q5p_qsZ8e_mB8GT3SaP97Ecpi907z9PJGdW4rxq3VXNRNVsy6j6ZWqv_3LnSWLt8Ue7csNy6aWNF7kzPnEvnrm8w6Vx-mp7_5V3ZnZtf-_V3IXJsOwN4J4c-A-_b777-5nuomSEw2bn8U_pgtocnRJwQEAs4-kaCgBHvScjfS2SRGHEC9IBlB-3eudCZeRRJtoeVh2UQMpmDfAlDrIC37-j42ImMhpoKrMDQ8ZOfHUrGkmMnkr2ZbgiPsDiRsYz1NuVhGYdC-lCIZSCjzCYK40QWZCFgPs-XkGMZos_HjifHxz4dP5ocO5EvYYQVEHp1URpiJ3E7VqxQwkoY668d7sCKX9JfvCYsKRtSxgo-hnyJcxCfHPtiXOtq6PNcgjGXefQ1GMHtvBgTk_lcghUuC-gDwKHYZz7wIOJw0JceDyLUguBBJLRAPIg8LUgeRAz6LtnLeBCBOx7NQcFeWtW40Jme7l56jgzTU_OMslvNKLvKjBXLw8RChhz00T4gIJ4RYciHDpGGjDrEN-Qjh4SG7HZIZMgeh-QNGXNIbMhehxQN2eeQrYbsd8h2Q8YdUjLkgEN2GHLQIWVDDjmkYshhhySGHNFkqKS_KIyDQQ7BWKzBaAAFmx59J7-WILh6c8oA7KUIgwkGtZ46bc3KkYTApINOGk4i4CiNxAMmWZwQmkSSRsKASdhtDkM4moNtWYjrC53rv3WXrtoz8M0x5nZj9rZZmgWA3Cxo8lH_mV_pFXv7WvTlZmSs_JL-4jWRHQkc8zfo3HmrPFvTnRfGzmbupL7C_PGbd3oMowFE5pqvmELawl6iQ5WZzB_S9QYlSj6ag122VKbTD1ebL22JU40L6fTl9NXsSHv5bHt5Ml26nU4v7mKSbWsvn1X1--6Uf17c0HhyEE6Xbg_E04sDMHXvPeteeTnRE2ri_9wuLOhawwsxgfly80XJPxacBHnlYfJCxsGYoR2hBGOvhyJT8t7IKlFiNSHWv4_F9NS8ducPf6jGVGduRdVbnFH68NXqXzcnekINWbB26tRafaV76e5mPzChz4QkRhLisqgbiWkYgpBs6wBiOpQ73XCp-l13V9OTdHADVjJeXXYdouqT2lUl49iBGrPiYI32-iDNNnf__4jzZn8A6zXw-qyq37Dr6Yh5EvcJYbwrCLVbJJH-5VNgi5QUUB4mCJnkOq0CIp09ZmpWxqSnLbhrwTZYSLAxtRY-yU1rkLZA18Jdw9MK2B_rY1V98nRGpgtTndb5tDWfLlwdXBM5izoPbq3euZVVxtcfEaY2DnhG4Pozot-Q7NlQYvawQLItP1dl2R1ihMYJQABV3Rsr7kvKDVzn4rn2y2v96wOvh7UfnX7vjXA8IgbUDwPEiczLvD7gAduFdWFqquasjTFnYZ9MOHKNWNwf2LI-sYnUWNi996ynXZdrLMpupHlY9k7f7zpR1rh0TTy8VScs1xlrLwZqn2Q-1OJIQr4sZnpfJ36VrZcJHjISUN5JGHLy9HWQus6TV4iJZAa8AAgNEHZh8vQUHnIS1oIHQMJYkAUiAOIGyHcCkjAeEYE-lgwFbvJqdd0x9UnVOGO7sO11_Xr-RldzFrRfzqzenOrOLRgxbc125xayJjkU65Kme6TILhvozk8sRA7VGAFtsN0RCwWWXOX6MGvhiLIY6y5mmhxkY068qim3N-W1Bzjjg-pCP7a8YnMT5ZYSAXL0y8Nyi1sSPEhYxrweE-tM9hits_49lpCw8YgASDfRLQS6utsKZr1sXcxY5jQ-MMc3_mugs5r3Xzzc7qXdqB8l1l3_Ag",
    project: {} as Project,
  },
  {
    id: "sample-save-sheep",
    title: "サンプル2：羊を守れ",
    description:
      "牧羊犬となり車から羊を守るゲーム。十字キーで移動、Aで吠える。",
    hash: "#v2.nRZdbxxX9dx77pyzM571Xm8dZzZe7C2yFEXCEtlnGwOl0JaPIBDq7jt9QCIKDwj10btpiNkQbNTYEWlLUhQ5oXKdJWkIzSbu3-B9NPvx1L-Azr0zq03KA-Jl7vmee74vLhsz6h21rDva1oSj3lG29-e0c11TdXh8Le32hv2bo8f_HP6lOzl4n6rZ3p20s5NzPI09rVUAbQrT7udp91Ha_ZuJvejopDfc73-T4tHjP046f_KapjIe9CZXro-eH08O3p_cuvGuofFABBcpSbsP08vP0st30u4nDthLLz_78tntgNLOg7Tzng4we3KoDGa7j7SzlH3-KPvo6mT7dvb0cMNURr2j2au_u8TZk8PRSa8FBdSGpdhD3mVh7D4qRBzkRBxUiJjxQPhytGFJ_ivOXr7h7vgHqEINlFotY4Kg2qBaQLlmyTYYGEPAUtPSKwxNS0sMCwkr1Bg3LVVZOayK9aalU6xWQzS4kLDWqOvLrCPQqmJZ07w_KvVlNkJsWlpkd5xmrcNYq3qNMArcqSKNJWUbpEiFCoWPL_IRVwo-OL4p-Lq-TBABrqiKJUCrctx6fF7kBJ93uN4CHcbBS8p6Krs8Iyu2arO2VrZgM1TVUe8o7Rz7mI3vf5od33pBT3yfvZOPBWmq6DAG9W3YLCvydQgKjEthcZ-4vkw6AqqIswGBOFuACnXFEpEYM7h4ISFFGkly5qN2IWEgjSanwFcoCk1O0VOZKQWV-o672vCDz4YHfVAQXrz0y9HjveFfP4S4XqM4AipHgUXCeZPMwZYAc4l8kQKL8578hgBziXwdecmTvyXAXCJfpK-DbVBIodyxXiMTaeelISN-uFh4ChIKxd02DA0e6XqNJWHaNsiSzcVthBhLXCzGU9l_mxnZiKJQ4WK9RpHUVMVShPq78BN4Db4nXvPFS797ZzzoQUkaQrWBJtu3084-xJPth2m3k3avffnsNtBk_0na2Vc8POhLlxVAW8UeyLWCdcuGktWQTXBWApxw6WzCimru1HSGpdlQLsrSOBiBFopil7hziUiyqtdYemNFXGDiEKjUgKblQHqTiVXTMrP-kWXgvFgZfMcAK6kXpAXboAVaCAE38KuqFUsJBxVLNaaKpTPMm2UVjge98f1PR8-PgSGaIlszscmeHkLVk4f_2kk7X2S7_eF-H-Lhh9tZfzeXcNjdezkWFbmhyKVGabUGPlL1GpvI0JxagzeMclNGYyiJD1yWRZXIhoDRQsLIAdMPE1asGTdDRcPd3dGNARG8Ca8nBNIZ34eisqT83qaA6AeSadkfXhwLd_LxByiS5EMpo4zmVVhE1lVk5LA8QN4ITK340gC9LnNPUq9NnnrMU-_snxYTuaFQlX7xprcTCI-1LjfQaCqhmU8w1ir4-WsXfva68Nq4JMwVTYylzbKyo78_lQE06LWy3YPs5CZoYE9rQfDrS5d-s6UgGu4M0m4v2757HiuWFZVXpKKAyjK0QeOKUPVGmRJQ5le_feeiWx7Kdw5r7ZVehbUSy-yLsyv3ZVG6K-u3EqrSK7T4VkKnaIlOu-gWXFTcmly5nu3cVNzOgdhHOsdeCBkyrJYZX86JdI9hYD6bcMDKncSa2YWLDQf1GlORKsNBUb1fPM96d_ClggVsSrnLXqtJA9AZ1i6UJ73xxx-NPulkVw9He78_r8HvUL9CQdWXGaIAY_Xjb0jevNfoj4LmIoDTQLxssxnM2lSR7PA8DgIXEapM97gnmOnIKQ8P-jNKOVroVT06q4r_h8q6zAe9WuYA3WZq5ftpNh0ha47PJhwxunOODcf1GoeRYjButoRutkRNyyWea0C9xlGkWP1X5poklFlKujJ9iWU7d7PjW6Ah9K8fmSyhf-UIaNYtA1XXpThP2QaVGELfpqV8usdU3iy7yI7uDbJr--dxtqpCT5xc3QWQGaNZhZr9YyDAefXTDQbWeZo1xgIuFlSf6CrWBTz9wl-aDJw9OBn_4-P2zD_-52RDueWn5-jBe9kHD3P07r0c1SoaHvQLQ5XhQX9WWW-EjKr-Nde47B8WLcrzJasl5FCCdMZBMkDPJcLh8Jy0WIn0mmXNxn__Aw",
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
        " タブからプロジェクト変数の追加や初期値の設定ができ、",
        this.hl("列挙型の定義"),
        "・",
        this.hl("構造体の定義"),
        "も管理できます。",
      ),
      this.helpCard(
        this.hl("構造体："),
        this.hl("構造体の定義"),
        " で複数のメンバ（数値・配列・入れ子の構造体・列挙型）をひとまとめにした型を作れます。プロジェクト変数では1階層目の数値メンバごとに初期値を設定でき、コマンドでは二段階ピッカーでメンバを選択します。",
      ),
      this.helpCard(
        this.hl("列挙型："),
        this.hl("列挙型の定義"),
        " で名前付きの数値定数（メンバ）を定義できます。変数・構造体メンバ・配列要素・定義の引数／戻り値に利用でき、コマンドでは代入（",
        this.hlMono("="),
        "）と等価比較（",
        this.hlMono("=="),
        " / ",
        this.hlMono("!="),
        "）のみ許可されます。",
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

    const dataSec = el("div", { className: "help-section" });
    dataSec.appendChild(
      el(
        "div",
        { className: "help-section-title" },
        "データ構造（変数・構造体・列挙型）",
      ),
    );
    dataSec.append(
      this.helpCard(
        this.hl("変数の型："),
        "数値（スカラー）・1次元配列・2次元配列・",
        this.hl("構造体"),
        "・",
        this.hl("列挙型"),
        "を扱えます。配列の要素にも構造体や列挙型を指定できます。",
      ),
      this.helpCard(
        this.hl("構造体："),
        "複数のメンバをひとまとめに定義でき、入れ子や1階層目の数値メンバごとの初期値設定に対応しています。",
      ),
      this.helpCard(
        this.hl("列挙型："),
        "名前付きの数値定数を定義できます（値の重複可）。型チェックにより、コマンドでは代入（",
        this.hlMono("="),
        "）と等価比較（",
        this.hlMono("=="),
        " / ",
        this.hlMono("!="),
        "）のみ許可され、四則演算や大小比較はできません。",
      ),
    );
    body.appendChild(dataSec);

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
