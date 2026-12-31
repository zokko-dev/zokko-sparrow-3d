# Zokko Sparrow 3D

ブラウザで動く、実寸のスズメ（_Passer montanus_）。羽を 1 枚ずつ、すべてコードから組み立てている。跳ね、ついばみ、羽づくろいをし、水を浴び、枝へ飛ぶ。形と絵のファイルは無く、ページを開いたときにその場で作る。

**すぐに遊べる: [zokko-dev.github.io/zokko-sparrow-3d](https://zokko-dev.github.io/zokko-sparrow-3d/?lang=ja)**（約 0.2 MB）

チップで応援: [ko-fi.com/zokko](https://ko-fi.com/zokko) ・ [English](README.md)

![枝に止まるスズメ](docs/images/hero.jpg)

|                                                    |                                                    |
| -------------------------------------------------- | -------------------------------------------------- |
| ![翼と尾を開いた姿を上から](docs/images/wings.jpg) | ![粒をついばむ](docs/images/peck.jpg)              |
| ![顔の近接](docs/images/face.jpg)                  | ![枝の上で羽を膨らませる](docs/images/fluffed.jpg) |

![ひと跳びの 6 コマ。着地し、指先で蹴り、足を引き寄せ、前へ出す](docs/images/hop.jpg)

![沈み込み、飛び立ち、打ち上げで翼を畳み、減速して枝に着く](docs/images/flight.jpg)

## 特徴

- 塗った表面ではなく、羽。標準の品質で体羽が約 4,700 枚。風切羽・雨覆・肩羽・尾羽には 1 枚ずつ骨があり、翼は鳥と同じように羽を重ねながら畳む。
- 時間の合った跳躍。宙では重心が重力どおりに動く。地面では、着地の沈み込みがそのまま次の蹴り出しになり、着いた足は滑らない。W を押し続けると、三回ほど跳ねては止まって周りを見て、また進む。
- 蹴り出しから着地までの飛行。脚で飛び立ち、波状に飛び、傾いて曲がり、減速して枝を指ごとにつかむ。
- 動作は 48 種類。見回しから水浴びまで。放っておくと、次に何をするかを自分で決める。
- 中身を見る。完成した姿、骨格、筋肉、羽の配置を、いつでも切り替えられる。
- 羽衣は 6 種類。巣立ち直後の幼鳥、摩耗した羽、濡れた姿など。体格・淡さ・摩耗は別々に決められる。
- 群れにも使える軽さ。品質は 4 段で、距離に応じて切り替わる。形と絵は個体の間で共有する。

![同じ姿勢の骨格、筋肉、羽の配置、完成した姿](docs/images/layers.jpg)

## ブラウザで動かす

WebGL 2 が使えるブラウザで [zokko-dev.github.io/zokko-sparrow-3d](https://zokko-dev.github.io/zokko-sparrow-3d/?lang=ja) を開く。「冒頭の一連を再生」を押すと、粒を見つけて食べ、物音に驚いて枝へ飛ぶまでを見られる。

自分の環境で動かすには、Node.js 22.12 以降が必要。

```sh
git clone https://github.com/zokko-dev/zokko-sparrow-3d.git
cd zokko-sparrow-3d
npm install
npm run dev        # http://localhost:5231/
```

| キー                  |                                                  |
| --------------------- | ------------------------------------------------ |
| W A S D               | 跳ねる。押し続けると進み続ける。空中では進路     |
| Shift / Ctrl または N | 止まらずに急ぐ / 短く慎重に。空中では加速 / 下降 |
| Space                 | 短押しで一跳び、長押しで離陸                     |
| E                     | クリックした所か、近くの足場へ飛び移る           |
| F / Q                 | ついばむ（長押しで採餌） / 鳴く                  |
| G / R / T / B         | 羽づくろい / 伸び / 身震い / 水浴び・砂浴び      |
| X / C / Z             | 警戒（長押しで警戒声） / 膨らむ / 眠る           |
| V、ドラッグ、ホイール | カメラ                                           |
| H                     | 画面の部品を隠す                                 |

スマートフォンでは、左下のパッドで動かす。軽く倒すと慎重に跳ね、縁の外まで倒すと急ぐ。右下の丸いボタンで、跳ぶ（長押しで飛ぶ）、ついばむ、羽づくろい、水浴び、鳴く。粒や枝、地面に触れて選び、「ついばむ」か「飛び移る」を押す。なぞると向きが変わり、つまむと大きさが変わる。

画面は英語と日本語。ブラウザの設定に合わせ、画面の下の欄か、`?lang=en`・`?lang=ja` で選べる。ほかに、`?auto` で自律行動、`?quality=ultra`（`high`、`medium`、`low`）で品質、`?seed=5` で乱数の種、`?clean` で画面の部品を隠して始まる。

## 自分のシーンで使う

`src/sparrow` を、three.js r188 を使う TypeScript のプロジェクトに写す。ビューワー、キーボード、カメラには依存しない。

```ts
import { Vector3 } from 'three'
import { Sparrow } from './sparrow/index.ts'

const sparrow = new Sparrow({ world, quality: 'high', seed: 1, autonomous: true })
sparrow.prepare(renderer) // 羽の絵を GPU で描く。最初の描画の前に一度だけ
scene.add(sparrow.object)

// 毎フレーム。単位は秒
sparrow.update(deltaTime)

sparrow.move(new Vector3(0, 0, 1), 0.8) // 向きと速さ (m/s)。長さ 0 の向きで止まる
sparrow.peck(seed)
sparrow.flyTo(perch)
sparrow.setFluff(0.8)
sparrow.play('PreenWing')
sparrow.on((e) => e.type === 'chirp' && playSound())
```

- 1 単位が 1 m。前が +Z、上が +Y、鳥の左が +X。
- `world` で、地面の高さ・枝・餌・水場・障害物を伝える（[`SparrowWorld.ts`](src/sparrow/SparrowWorld.ts)）。省くと平らな地面になる。
- `move` は速さで動き方が変わる。0.22 m/s 未満は一跳びごとに止まり、0.9 m/s 未満は数回ずつ続けて跳ね、それ以上は止まらない（地上では 1.1 m/s まで）。
- 群れでは、`sparrow.setScreenHeight(画素)` で細かさを選び、画面の外では `sparrow.visible = false` にする。

## ダウンロード

ほかのソフトで使うためのファイルは [Releases](https://github.com/zokko-dev/zokko-sparrow-3d/releases) にある。どれにも、体、310 本の骨、絵、49 の動き（48 の動作すべてと、羽ばたき一周期）が入っている。

| ファイル                 | 中身                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `sparrow-3d-blender.zip` | Blender 5.3 のファイル。材質と、すべての動き（アクション）付き                                            |
| `sparrow-3d-fbx.zip`     | FBX。三段階の細かさのメッシュ、動き 49 本、テクスチャ                                                     |
| `sparrow-3d-unreal.zip`  | Unreal Engine 5.9 のプロジェクト。見本のマップ付き。自分のプロジェクトでは `Content/Sparrow` を写して使う |
| `sparrow.glb`            | 全部入りの一ファイル。Three.js、Godot、Unity など、glTF を読めるソフト向け                                |

小さいファイルや、別の羽衣で欲しいときは、パネルの「品質と音」にある「GLB を書き出す」を押す。こちらは約 13 MB で、動きは 7 つ（待機、見回し、跳躍、ついばみ、羽づくろい、枝への飛び移り、羽ばたき一周期）。

羽の膨らみ、濡れ、羽を透ける光、地面に合わせた足指、視線、自律行動はコードの側にあり、これらのファイルには入らない。

## 作り

| 場所           | 内容                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------- |
| `src/sparrow/` | スズメ本体。入口は `Sparrow.ts`                                                               |
| `src/viewer/`  | ビューワー。舞台、カメラ、操作、パネル、鳴き声                                                |
| `tests/`       | 寸法、骨の長さ、跳躍、飛行、採餌、全動作、再現性の検査                                        |
| `tools/`       | ブラウザでの検査、フレーム時間、コマ撮り、Releases に置くファイルの作成。Google Chrome が必要 |

動きは 1/120 秒の固定の刻みで計算し、表示のときに補間する。画面の更新の速さには左右されず、同じ種からは同じ行動になる。

```sh
npm test                  # ブラウザは不要
npm run dev               # 下の三つは、これを動かしたまま使う
npm run test:browser      # 入力、一時停止、品質の切り替え、後始末
node tools/bench.mjs      # 品質ごとのフレーム時間
tools/release.sh          # Releases に置くファイル。Blender、Unreal Engine、uv も必要
```

### 根拠

- 寸法は、自然翼長 68 mm、跗蹠 18 mm、翼開長 221 mm、全長 149 mm、体重 24 g。
- 風切羽と尾羽の長さは、日本で採られた標本（[Featherbase](https://www.featherbase.info/) #5211）に合わせた。
- 形と模様は、Wikimedia Commons の写真を目で見て確かめた。写真は含まない。
- スズメの跳ねる頻度の測定値は見つからず、カササギの値を体の大きさで縮めた。いちばん速いときで毎秒約 6 回。
- 資料に無い骨の長さ、羽ばたきの振幅、頭を動かす速さは、見積もりで決めた。

## 分かっている制約

- 確かめたのは Apple M5 Pro の Chrome だけ。2880×1800 で、どの品質も 60 fps だった。Safari、Firefox、Windows は未確認で、指での操作もスマートフォンを模した画面でしか試していないので、報告を歓迎する。
- 実際のスズメの映像と並べた比較はしていない。
- 鳴き声は 2 種類。短い声は 1 つの音を毎回少し変えて鳴らし、警戒声はその場で合成した簡単なもの。
- 飛んでいる間、翼が物をすり抜けることがある。障害物を避けるのは、飛び立つ前に進路を決めるときだけ。
- 首をいっぱいに伸ばすと、首の羽もわずかに伸びる。
- 筋肉の表示は模式図。赤みは動きの制御値から作ったもので、測った力ではない。

## ライセンス

コードも、そこから作られるものも [MIT](LICENSE)。商用を含めて、自分のゲームや動画に自由に使える。

短い鳴き声（`src/viewer/chirp.mp3`）は Stable Audio 3 で作った。Stability AI の[ライセンス](https://stability.ai/community-license-agreement)により、ほかの基盤モデルを作ったり改良したりするためには使えない。

コードの多くは Claude と一緒に書いた。ストアなどで AI の利用を申告するときは「AI を補助に使った素材」として扱ってほしい。[three.js](https://threejs.org/)（MIT）を使っている。
