<p align="center">
  <img src="frontend/public/forme-logo.png" alt="forme" width="112" height="112">
</p>

<h1 align="center">forme</h1>

<p align="center"><strong>決めたことを覚え、やり残した仕事を追いかける、オープンソースの個人向け AI エージェント。</strong></p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <strong>日本語</strong> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="#ワークベンチを試す">ワークベンチを試す</a> ·
  <a href="#cli-を使う">CLI を使う</a> ·
  <a href="docs/README.md">ドキュメント</a> ·
  <a href="LICENSE">MIT ライセンス</a>
</p>

**forme** では、同じ目標に関わるプロジェクト、会話、決定事項を一つのワークスペースにまとめられます。毎週の作業を Bot に任せ、届いたレポートを確認し、次回のために何を記憶に残すかを自分で決められます。

Rust ランタイム、CLI、Web ワークベンチはソースから実行できます。[各 OS 向けのインストーラー](docs/acceptance/installed-product-implementation-progress.md)は検証中です。

## ワークベンチを試す

Git と npm 付きの Node.js 22.12 以降を用意してください。プレビューは簡体字中国語の画面で、API キーは不要です。モデルの応答とツールの実行はシミュレーションです。サンプルデータはメモリ上にのみ保存され、サーバーを再起動すると初期状態に戻ります。

```sh
git clone https://github.com/MarshuPan/forme-agent.git
cd forme-agent
npm --prefix frontend ci
npm --prefix frontend run build
node frontend/prototypes/goal-workbench/preview-server.mjs
```

[127.0.0.1:4210](http://127.0.0.1:4210/) またはターミナルに表示された URL を開きます。ポートが使用中の場合は、起動前に環境変数 `FORME_PREVIEW_PORT` を `0` に設定すると空きポートが選ばれます。

週刊コラムの企画会議を例に、レポートの一部を記憶の候補にしてみましょう。

1. **自媒体工作室**（編集部）→ **选题编辑**（企画担当）→ **活动**（活動履歴）を開きます。
2. **示例 · 本周选题的依据是否充分？** を展開します。企画 3 件のうち、1 件はまだ一次情報を確認できていません。**摘录为候选**（候補として抜粋）→ **提交候选**（候補を提出）を選びます。
3. **资料与记忆** → **记忆候选** で抜粋と出典を確認できます。抜粋は審査待ちの候補として残ります。

![編集部のワークスペース。3 つの Bot、2 つのプロジェクト、右側にメインのチャットが並ぶ](frontend/prototypes/goal-workbench/goal-1440-workspace.png)

## forme でできること

- **[プロジェクトと Bot](docs/acceptance/goal-workspaces.md) を管理する。** Bot ごとに役割、成果物、ツールの使用上限を設定できます。Bot に直接依頼することも、プロジェクト内で会話を始めることもできます。
- **進捗を定期的に確認する。** 単発または複数回のレビューを予約し、各回のレポートを読んだり、残りの予定を取り消したりできます。プロジェクトの処理順には優先度、期限、空き枠が反映されます。
- **[文書とスキャン画像](docs/acceptance/conversation-flow.md) を読む。** ブラウザーで PDF、DOCX、XLSX からテキストを抽出できます。画像やスキャンした PDF には、英語と簡体字中国語に対応したローカル OCR を使えます。抜粋だけを共有する場合は、送信前に原本を添付から外してください。
- **実行中でも指示を変える。** ツールの出力を見ながら、指示を追加したり、次のメッセージを予約したり、処理を停止したりできます。操作の結果が不明な場合、forme は重複実行を防ぐため確認が取れるまで待ちます。
- **記憶を見直す。** 記憶の候補の根拠を確認し、誤りを却下したり、採用済みの記憶を取り消したりできます。好みを学習しても権限は増えません。

**どんなときに通知が届きますか？** 約束の期日が来たとき、ワークスペースに変化があったとき、チェックが失敗したときに、forme は[次の行動を提案](docs/architecture/02-proactive-cognitive-kernel.md)できます。提案や承認待ちの操作は受信トレイにまとまります。

ワークベンチ、CLI、スケジューラーは同じ [Rust ランタイム](docs/architecture/09-v1-core-brain-runtime-closure-architecture.md) を使い、一人の所有者のイベント履歴を共有します。各 Bot が使える記憶は、割り当てられた範囲に限られます。承認は個別の計画に対して行い、実行直前に権限を再確認します。

## CLI を使う

ご自身のモデルに接続するには、Windows x64 に Python 3 ランチャー（`py`）、rustup、MinGW-w64 をインストールしてパスを通し、新しくクローンしたリポジトリのルートで PowerShell 7.1 以降を開きます。Chat Completions 互換サービスのベース URL は末尾の `/chat/completions` を除いて入力します。会話はサービス提供者に送信され、料金が発生する場合があります。

```powershell
py -3 tools/build_resources.py check
cargo build --locked -p forme-cli --bin forme-cli

$env:FORME_OWNER_ID = 'demo-owner'
$env:FORME_MODEL_BASE_URL = Read-Host 'API のベース URL（必要に応じて /v1 を含める）'
$env:FORME_MODEL_NAME = Read-Host 'モデル ID'
$env:FORME_MODEL_API_KEY = Read-Host 'API key' -MaskInput
try {
    .\target\debug\forme-cli.exe --embedded --session weekly 'インタビュー記事の公開前に確認することを 3 つ挙げてください。'
    .\target\debug\forme-cli.exe --embedded --session weekly 'その 3 つのうち、どれを最初に確認すべきですか？理由も教えてください。'
} finally {
    Remove-Item Env:FORME_MODEL_API_KEY
}
```

2 回の呼び出しは同じセッションを使います。組み込みモードでは、既定で `.forme/` に履歴が保存されます。このディレクトリは非公開にし、常駐サービスとは別のデータベースを使ってください。ツールの利用、複数モデルの設定、バックアップは[モデルとデータの管理ガイド](docs/runbooks/v1-core-brain-data-and-evidence.md)を参照してください。

## ドキュメントと開発への参加

[プロジェクトのドキュメント](docs/README.md)は主に簡体字中国語で書かれています。まず[アーキテクチャ仕様](docs/architecture/canonical-contract.md)と[品質ガイド](docs/engineering/code-quality.md)をお読みください。プルリクエストを作成する際は[リポジトリのルール](AGENTS.md)に従ってください。

[MIT ライセンス](LICENSE) · [サードパーティーに関する表記](NOTICE)
