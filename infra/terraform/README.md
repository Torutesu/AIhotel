# infra/terraform — AWS の構成（#130）

本番は AWS の東京リージョン（`ap-northeast-1`）だけを使う。全体の構成案と進め方は #130、この段の作業は #134。

## 置き場所

| ディレクトリ | 中身 | state の置き場（key） |
|---|---|---|
| `bootstrap/` | state を置く S3 バケット（アカウントごとに1つ） | `bootstrap/terraform.tfstate` |
| `envs/stg/` | stg 環境。今は ECR と GitHub Actions の OIDC ロールだけ（#134）。VPC・RDS（#135）、ECS・ALB・CloudFront（#136）をここに足す | `envs/stg/terraform.tfstate` |
| `modules/` | 環境をまたいで使う部品（`ecr`・`github-oidc`） | — |
| `accounts/<アカウントID>.s3.tfbackend` | そのアカウントの state バケットの設定 | — |

- state は S3 に置く。バージョニング・KMS 暗号化・パブリックアクセスの遮断・HTTPS 以外の拒否を設定してある。ロックは S3 のロックファイル（`use_lockfile`。DynamoDB は使わない）
- どのルートも `allowed_account_ids` を設定してある。別のアカウントの認証情報で plan・apply すると、AWS に触る前に止まる
- 変更は PR でレビューしてから apply する。CI（`.github/workflows/ci.yml` の `terraform`）は `fmt -check`・`validate`・tflint だけを走らせ、AWS には接続しない

## アカウント

| アカウント | 役割 | 状態 |
|---|---|---|
| 846080725349 | AWS Organizations（`o-irmro37kcl`）の管理アカウント | このディレクトリではまだ扱っていない。Organizations・IAM Identity Center・組織の CloudTrail・GuardDuty は、ここから設定する（#134） |
| 255378883650 | 組織のメンバー。**stg**（2026-12-10 決定） | state バケット・ECR・OIDC ロール・月 $150 の予算の通知を作成済み（2026-12-10） |

prod とログ保管のアカウントはまだ無い（#134 の決めること 1）。

## 使い方

Terraform 1.10 以上が要る（S3 のロックファイルのため。CI は 1.17.3）。認証情報はそのアカウントのものを環境変数（`AWS_ACCESS_KEY_ID` など）か `AWS_PROFILE` で渡す。

```bash
cd infra/terraform/envs/stg
terraform init -backend-config=../../accounts/255378883650.s3.tfbackend -backend-config="key=envs/stg/terraform.tfstate"
terraform plan
terraform apply
```

`bootstrap/` は `-var-file=255378883650.tfvars` を付け、key を `bootstrap/terraform.tfstate` にする。

## 初めてのアカウントで土台を作る

state を置くバケットがまだ無いので、`bootstrap/` だけは最初にローカルの state で作ってから、バケットに移す。

1. `accounts/<アカウントID>.s3.tfbackend` と `bootstrap/<アカウントID>.tfvars` を、既存のものをまねて作る
2. `cp bootstrap/backend_override.tf.example bootstrap/backend_override.tf`（git には入らない）
3. `cd bootstrap && terraform init && terraform apply -var-file=<アカウントID>.tfvars`
4. `rm backend_override.tf`
5. `terraform init -migrate-state -backend-config=../accounts/<アカウントID>.s3.tfbackend -backend-config="key=bootstrap/terraform.tfstate"`
6. ローカルに残った `terraform.tfstate*` を消す（中身はバケットに移っている）

## GitHub Actions から使う

`envs/stg` の出力 `github_actions_role_arn` を、`aws-actions/configure-aws-credentials` の `role-to-assume` に書く。ワークフローには `permissions: id-token: write` が要る。

- 引き受けられるのは `Torutesu/AIhotel` の `main` ブランチと `v*` タグで動くワークフローだけ（`modules/github-oidc` の `allowed_refs`）
- 権限は、`hotel-revenue-backend`・`hotel-revenue-frontend` への push だけ。ECS の更新と `migrate` の起動は #137 で足す

## ECR

- タグは上書きできない（IMMUTABLE）。同じタグを2回 push すると失敗するので、リリースは `v1.2.3` や `sha-xxxxxxx` のように一度きりのタグで push する。`1.2` のような動くタグは使わない（#137）
- push 時に脆弱性スキャンが走る（基本スキャン）
- タグの無いイメージは7日で消え、イメージは新しい30個まで残す
