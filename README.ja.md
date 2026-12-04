# Cloud Login (Herdr mod)

[English](README.md) | 日本語

![Cloud Login: gcloud / AWS SSO のログイン状態を Herdr のフッターに表示](docs/images/hero.png)

gcloud と AWS CLI（SSO）のログイン状態を [Herdr](https://herdr.dev) のフッターに常に表示する Mod です。
エージェントに「ログインしてください」と言われる前に、切れていることに気付けるようにします。

**macOS 専用です。** `/bin/zsh`、`/usr/bin/sqlite3`、BSD 版の `stat`、Homebrew のよくあるインストール先を前提にしています。

```
⌘⇧P  commands        ☁ ●   aws ●
```

サービスはアイコン、ログイン状態はアイコン右のドットの色で表します（色の付け方は設定で「はっきりした色」か「テーマに従う」を選べます）。

- 緑: ログイン中
- 黄: セッションがまもなく（推定で 30 分以内に）切れる
- 赤: 切れている → 要ログイン
- 灰: 確認できなかった（ネットワーク、SSO プロファイルが無いなど。理由はポップアップに表示）
- 灰 + 点滅: 確認中 / ログイン待ち

GCP は Herdr 同梱の `icons/gcloud.svg`、AWS は Mod 内の `aws.svg`（単色、テーマの文字色で表示）を使います。

**アイコンにマウスを乗せると** `AWS: logined（until: 17:42）` のような一行を表示します。`until` は推定のセッション期限で、まだ分からないうちは `learning…` です（`expired` / `unknown` / `checking…` / `not installed`）。

**アイコンをクリックすると詳細ポップアップ**がフッターの上に開きます。

- 状態、アカウント / プロジェクト（GCP）、プロファイル / SSO セッション / アカウント / ロール / ユーザー（AWS）
- トークン期限: アクセストークンの期限です（gcloud は `~/.config/gcloud/access_tokens.db`、AWS は `~/.aws/sso/cache`）。どちらも 1 時間ほどで切れて自動で更新されます。ログイン（セッション）そのものの期限は組織側の設定で決まるので、手元からは分かりません。
- ログイン時刻とセッション期限（推定）
- 失敗時はエラーの内容
- `再確認` と `再ログイン`（切れているときは `ログイン`）ボタン、左下に `ターミナルで実行`、右上に設定（歯車）

<img src="docs/images/popup.png" width="338" alt="AWS の詳細ポップアップ。まもなくセッションが切れる状態で、プロファイル・アカウント・ロール・ユーザー・ログイン時刻・期限を表示">

## ログイン

`再ログイン` / `ログイン`（と通知のクリック）は、ログインコマンドを**ターミナルを開かずにバックグラウンドで**実行します。CLI がブラウザを開くので、そこで認証するだけです。

- 認証を待つあいだ、ドットとポップアップの状態表示が点滅します（`ブラウザで認証してください…`）。もう一度押しても 2 重には動きません。
- 終わると通知（成功 / 失敗）が出て、すぐに状態を確認し直します。
- 失敗したとき（ブラウザが開けない、入力が必要など。入力は受け付けないのですぐ失敗します）は、通知をクリックするとターミナルで実行し直します。ポップアップの `ターミナルで実行` でも同じです。
- 待ち時間は最大 5 分で、途中で止める手段はありません。その間にほかの方法（ターミナルなど）でログインした場合は、確認でログインが分かった時点で待ちを終えます。

| 表示 | 確認コマンド | クリックで実行 |
|---|---|---|
| GCP | `gcloud auth print-access-token` | `gcloud auth login` |
| AWS | `aws sts get-caller-identity --profile <SSO プロファイル>` | `aws sso login --profile <SSO プロファイル>`（トークンは SSO セッション単位で保存されるので、同じセッションの全プロファイルに効きます） |

- 5 分ごとに確認します（ウィンドウ非表示中は止まります）。ログインを始めてから 5 分間は 10 秒ごとに確認します。
- ログイン中から切れた状態に変わったら、通知（toast）を出します。通知をクリックするとログインします。
- コマンドパレット: `Cloud Login: gcloud` / `Cloud Login: AWS SSO` / `Cloud Login: Check now` / `Cloud Login: Settings`
- CLI には、設定画面で入れた環境変数だけを渡します（下の「設定」）。`.zshrc` は自動では読みません。

## セッション期限の学習

自動更新が次も成功するか（セッションがいつ終わるか）は、どちらの CLI も手元に保存していません（組織の管理者の設定で決まります）。そこで Mod が学習します。

- **ログイン時刻:** gcloud は `~/.config/gcloud/legacy_credentials/<account>/adc.json` の更新時刻（`gcloud auth login` でだけ書かれます）。AWS は、切れた状態からログイン中に戻ったときや、古いトークンがまだ 15 分以上残っているのに新しいトークンに変わったとき（＝ログインし直したとき）のトークンの発行時刻です。
- **セッション時間:** トークンが発行できた時刻は「その時点でセッションが生きていた」証拠（下限）、初めて切れているのを見つけた時刻は「その時点で終わっていた」証拠（上限）になります。この 2 つの間で最小のちょうど○時間を推定値にします。下限と上限はセッションをまたいで蓄積し、矛盾したら（ポリシー変更など）新しい証拠を優先します。
- **一度切れるまでは「学習中」**で、その次のログインから期限が出ます。期限の 30 分前にドットが黄色になり、通知を 1 回出します（クリックで再ログイン）。
- 学習した値は Herdr の `localStorage`（`cloud-login.learn.v1.<id>`）に保存され、再起動しても残ります。

## 導入

```sh
mkdir -p ~/.config/herdr-app/mods/cloud-login
cp mods/cloud-login/{main.js,model.js,mod.json,aws.svg,gear.svg,config.example.json,jsconfig.json} ~/.config/herdr-app/mods/cloud-login/
herdr-app check ~/.config/herdr-app/mods/cloud-login
```

> シンボリックリンクではなくコピーしてください（Herdr のホットリロードが効かなくなります）。

使っているレイアウトのフッターに `cloud-login` ブロックを置きます。たとえばフッターが 1 つのブロックなら、row にして横に並べます（幅 80px ほどで GCP と AWS が収まります）。

```json
{
  "id": "footer", "type": "row", "resizable": false, "size": { "px": 28 },
  "children": [
    { "id": "status", "type": "block", "content": "<それまでのフッターの content>" },
    { "id": "cloud-login", "type": "block", "content": { "mod": "cloud-login" }, "size": { "px": 80 } }
  ]
}
```

初めて使うときは、設定画面（下記）で CLI に渡す環境変数を確認してください。プロキシの証明書などが必要な環境では、設定するまでドットが灰色（確認できない）のままです。

## 設定

ポップアップ右上の歯車か、コマンドパレットの `Cloud Login: Settings` で設定画面を開きます。

設定は「共通」「GCP」「AWS」の3つに分かれています。

<img src="docs/images/settings.png" width="499" alt="共通・GCP・AWS に分かれた設定画面">

- **共通:** 確認間隔（最小 30 秒、既定 300 秒）、ドットの色（「はっきりした色」＝既定、または「テーマに従う」。画面にサンプルが出ます）、両方の CLI に渡す環境変数（社内プロキシの証明書 `SSL_CERT_FILE`、`REQUESTS_CA_BUNDLE` など）
- **GCP:** フッターに表示するか、`gcloud` の場所、gcloud だけに渡す環境変数（`CLOUDSDK_PYTHON` など）
- **AWS:** フッターに表示するか、プロファイル（空欄なら `~/.aws/config`、`AWS_CONFIG_FILE` があればそのファイルで最初に見つかった SSO プロファイル）、`aws` の場所、aws だけに渡す環境変数（`AWS_CA_BUNDLE`、`AWS_REGION` など）

環境変数は 1 行に `名前=値`。同じ名前があれば、各サービスの欄が共通より優先されます。ここに書いた `CLOUDSDK_CONFIG` と `AWS_CONFIG_FILE` は、Mod が CLI のファイルを読む場所にも使います。CLI の場所は空欄なら PATH とよくあるインストール先から探します。

「シェルから取り込む」を押すと、`zsh -lic` で一度だけ `.zshrc` を読み、証明書・設定ファイル・Python・リージョン・プロキシの決まった変数と、`gcloud` / `aws` の場所を入力欄に入れます。`AWS_*` は AWS、`CLOUDSDK_*` は GCP、それ以外は共通に入ります。「保存」を押すまでは使われません。

### 環境変数の扱い

Herdr の `exec` は環境変数を受け取れないので、値は `/usr/bin/env 名前=値 … aws …` のようにコマンドの引数で渡します。引数は同じ PC の他のプロセスから（`ps` などで）見えるため、次のものは保存できません（手で `config.json` に書いても無視します）。

- 秘密の値に見える名前（`TOKEN`、`SECRET`、`PASSWORD`、`PASS`、`PWD`、`API_KEY`、`ACCESS_KEY`、`CREDENTIAL` などを含むもの）
- パスワード入りの値（`http://user:pass@proxy:8080`、`user:pass@proxy:8080` など）

設定は `~/.config/herdr-app/mods/cloud-login/config.json` に保存されます（例は `config.example.json`）。

## セキュリティ

- アクセストークンは保存・表示・送信しません。SSO キャッシュは期限を読むためだけに開きます。通信するのは `gcloud` / `aws` コマンドだけです。
- CLI に渡す環境変数はコマンドの引数で渡るため、同じ PC の他のプロセスから見えます（上の「環境変数の扱い」）。秘密の値に見える名前と、パスワード入りの値（`http://` の有無を問わず `user:pass@proxy:8080` の形）は保存できません。
- ポップアップと通知には、アカウント（メールアドレス）・AWS アカウント ID・ロール名・エラーの最後の数行が出ます。画面共有のときは注意してください。
- Herdr の共有領域（ディスクに保存され、ほかの Mod からも読めます）には、状態（ログイン中かどうか、期限）だけを `cloud-login.status` に置きます。誰がログインしているか（ARN・アカウント・プロジェクト・プロファイル）とエラーの文面は、メモリにだけ置きます。なお Herdr の Mod は信頼されたコードとして動くので、ほかの Mod も `~/.aws` や `~/.config/gcloud` を自分で読めます。
- 「シェルから取り込む」は押したときに一度だけ `zsh -lic` を実行します（`.zshrc` が実行されます）。

## 開発

```sh
npm test   # Node 22+
```

`model.js` は Herdr に依存しない純粋なロジックで、`tests/` でテストしています。`main.js` は表示と実行を担当します。

`main` への変更はプルリクエスト経由です。CI（`npm test`）の通過が必要で、マージは PR タイトルをコミットメッセージにしたスカッシュマージです。PR タイトルは [Conventional Commits](https://www.conventionalcommits.org/) 形式（`feat: …`、`fix: …`、`docs: …`）で書いてください。[release-please](https://github.com/googleapis/release-please) がそれを元にバージョンを上げて `CHANGELOG.md` を更新するリリース PR を作り、その PR をマージするとタグとリリースが作られます。

## ライセンス

[MIT](LICENSE)
