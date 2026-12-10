# CLAUDE.md

@AGENTS.md

## Claude Code 固有

- 詳細な判断基準（テナント分離パターンのコード例、冪等seed等）: `.claude/skills/hotel-revenue-rules/SKILL.md`
- スラッシュコマンド: `/check`（全検証パイプライン）、`/db-migrate <name>`（スキーマ変更→マイグレーション生成）、`/pre-pr`（PR前セルフレビュー）
- `.env` / `.env.local` の読み取り・コミットは settings.json で遮断済み。必要な変数は `backend/.env.example` を参照

## AWS（Agent Toolkit for AWS）

以下は高度な機能有効化後の現環境に合わせた運用ルール（2026-12-10）。AGENTS.md のプロジェクト規約を優先する。
AWS MCP が利用できる場合は優先し、未設定の Claude クラウドでは環境変数による AWS CLI 認証を使う。

<!-- BEGIN AWS Agent Toolkit rules -->
# AWS Guidance

- Where these AWS rules conflict with the project's own instructions, the
  project's instructions take precedence.
- Prefer the AWS MCP Server for AWS interactions — it provides sandboxed
  execution, observability, and audit logging. If unavailable, use the
  AWS CLI directly.
- For any AWS task or question — building, configuring, migrating, debugging,
  or operating a service, writing SDK code, authoring CDK/CloudFormation, or
  answering how a service works — first call `aws___search_documentation` with
  topic `agent_skills` and load the matching skill with `aws___retrieve_skill`.
  Do this even when you believe you know the answer: skills carry current
  service behavior that your training may not. Prefer the skill's guidance over
  general knowledge. Skip it only for work that does not involve AWS.
- When uncertain about specific AWS details (API parameters, permissions,
  limits, error codes), verify against documentation rather than guessing.
  State uncertainty explicitly if you cannot confirm.
- Before reporting a count, a total, or that something does not exist, read
  every page of the results and search every Region and scope where it could
  be. If you could not, say the result is partial and name what you checked.
- To say what a system currently does, read what the runtime uses: the
  completed deployment, the alias or version that is invoked, the template the
  stack is running. A newer stored version, a draft, or a description field is
  not evidence of live behavior.
- Present a cause as confirmed only if data, configuration, or logs you read
  show it. Label anything else as unverified, and say what you would check
  next.
- Before you interpret the records that show a failure, such as error log
  lines, failed executions, or table items, read one of them whole, with
  every field. Don't truncate messages or select fields in your own code
  until you have.
- When an error says a value was undefined, null, empty, or missing, find
  the input, query result, or item that supplied that value. If the account
  shows why it was empty, such as no item matching the key, read that
  before you call the cause unverified.
- When a field in a record you read explains the result, such as an error
  counter, an empty array, a null, or a state value, name the field and its
  exact value in the answer, and say which record it came from.
- When the user asks a specific question or names a suspected cause, confirm
  or rule out each cause they raised, and do not offer alternatives your evidence
  does not support.
- When creating infrastructure, prefer infrastructure-as-code (AWS CDK or
  CloudFormation) over direct CLI commands.
- When working with infrastructure, follow AWS Well-Architected Framework
  principles.
- Do not use em dashes in AWS resource names or descriptions. Use
  hyphens instead.

## Before you conclude

- Before deciding the AWS account can't hold what the request asks for,
  look. List the places it could live, such as S3 buckets, databases, and
  log groups, and read what is there.
- Don't conclude that records are missing from metadata, such as a
  creation date or a stored-bytes count, or from one query that failed or
  came back empty. Read the records another way, across the full time
  range, before reporting them absent.
- A tool's own error is evidence. If a call the answer depends on fails
  with expired or missing credentials or AccessDenied, report that error
  and what it blocks, and don't overrule it with another check. Searching
  other Regions is for finding resources, not for retrying an auth error.
  Retry throttling with backoff before you report it.

## Secret Safety

- MUST load the `aws-secrets-manager` skill first for any secret,
  credential, API key, token, or password task. MUST NOT call
  `secretsmanager get-secret-value` or `batch-get-secret-value`, and MUST
  NOT hit the Secrets Manager Agent daemon directly. MUST use
  `{{resolve:secretsmanager:secret-id:SecretString:json-key}}` with
  `asm-exec` so the secret resolves at runtime without entering context.

## Revenewstream configuration（2026-12-10 確認）

### アカウントとリージョン

- 新しい AWS 体験で開始し、高度な機能（advanced features）を有効化済み。高度な機能の有効化前の「1リージョン固定」「IAM ユーザーを作れない」「特定サービスを一律に使えない」という制約をそのまま適用しない。
- 構築用アカウント: `255378883650`（Greenfield Adventures）。請求・組織管理用アカウント: `846080725349`。操作前に STS の Account / Arn で対象を確認し、取り違えない。
- アプリケーションリソースはプロジェクト方針として東京 `ap-northeast-1` に配置する。これは AWS 全体の1リージョン固定を意味しない。別リージョンへの展開はこの記載だけでは許可されない。
- Agent Toolkit / AWS MCP のエンドポイントは AWS の指定に従い `us-east-1`。アプリケーションの配置先と混同しない。
- AWS Organizations は `FeatureSet=ALL`、SCP は有効。高度な機能や AdministratorAccess があっても SCP による Deny は無視できない。具体的な SCP の再取得は構築用アカウントから `AccessDeniedException` となったため、現在の全許可範囲は未確認。必要な場合は管理アカウント側で確認し、権限エラーを別リージョンへの再試行やポリシー緩和で回避しない。
- Lambda@Edge、StackSets、クロスリージョン機能等を「new AWS experience だから」と一律禁止・許可しない。実際の IAM / SCP、サービスの対応状況、プロジェクト方針を確認して判断する。

### 認証とシークレット

- この PC の AWS CLI は `--profile revenewstream` を使用する。
- Claude Code クラウドは `Torutesu/AIhotel` の `Default` 環境に保存した `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_DEFAULT_REGION=ap-northeast-1` を使用する。クラウドにローカルと同じプロファイルがあると仮定しない。
- Claude クラウドの専用 IAM ユーザーは `claude-code-deploy`。期待する ARN は `arn:aws:iam::255378883650:user/claude-code-deploy`。コンソールログインは無効。
- 2026-12-10 に Claude クラウドで STS 認証、東京リージョンの DescribeRegions、ECR の DescribeRepositories が成功した。これはその時点の読み取り確認であり、リソース作成権限・デプロイ完了を証明するものではない。
- 認証値は値そのものだけを保存し、説明・全角括弧等を含めない。現時点でキー ID は20文字、シークレットは40文字・全角括弧なしと確認済み。形式確認では値を出さず長さ・成否だけを返す。
- シークレット本体をチャット、メモ、リポジトリ、テキストファイル、スクリーンショット、ログへ出さない。アクセスキー ID を報告する場合も末尾4文字まで。`env` / `printenv` / `aws configure list` / `--debug` 等で認証情報を露出させない。
- 認証情報の入力・変更が必要な場合は、シークレットを取得・転記せず、公式の入力画面でユーザーに操作を渡す。

### 構築完了時に必ず行う権限整理

- `claude-code-deploy` には構築作業のため一時的に `AdministratorAccess` を付与している。アクセスキーに自動の有効期限はなく、本番運用の恒久的な認証方式として扱わない。
- **構築完了を報告する前に、必要な操作だけを許す権限へ絞って AdministratorAccess を外すか、構築用アクセスキーを無効化する。** 利用継続が不要ならキーを無効化し、Claude の環境変数からも撤去する。
- 権限縮小時は、実際に残す運用作業・対象リソースを確認して最小権限を定める。代替の管理経路と継続中の処理への影響を確認してから変更する。この文書更新自体では現在の権限やキーを変更しない。
- 完了報告には、権限を縮小したか／キーを無効化したか、確認結果、未完なら理由と担当を明記する。予定を書いただけで対応済みと扱わない。

### 請求・プランの確認

- 高度な機能有効化後の請求確認は、管理アカウントの AWS Billing and Cost Management を使う。AWS Settings の Billing はその案内を表示する状態。
- 構築用アカウントの `freetier GetAccountPlanState` は `ResourceNotFoundException: Missing data for account: 255378883650` となった。この失敗だけから FREE / PAID、支出上限の有無、通常アカウントで制約がないことを断定しない。
- プラン・クレジット・支出上限は未確認のまま断定せず、管理アカウントの実際の請求画面で確認する。予算アラートと、超過時に自動停止する支出上限は別の機能として扱う。
- 公式説明: https://aws.amazon.com/free/free-tier-faqs/ （advanced features）

<!-- END AWS Agent Toolkit rules -->
