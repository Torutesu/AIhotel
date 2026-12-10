# GitHub Actions が長期のアクセスキー無しで AWS を使うための OIDC プロバイダとロール（#134）。
#
# 引き受けられるのは、指定したリポジトリの指定した ref（既定は main ブランチと v* タグ）で動くワークフローだけ。
# 今の権限は ECR への push だけ。ECS の更新や migrate のタスク起動は #137 で足す。

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

variable "repository" {
  description = "GitHub のリポジトリ（owner/name）。大文字・小文字も GitHub の表記どおりに書く（sub クレームの比較は大文字・小文字を区別する）"
  type        = string
}

variable "allowed_refs" {
  description = "ロールを引き受けてよい ref（sub クレームの ref: 以降。ワイルドカード可）"
  type        = list(string)
  default     = ["refs/heads/main", "refs/tags/v*"]
}

variable "role_name" {
  description = "デプロイ用ロールの名前"
  type        = string
}

variable "ecr_repository_arns" {
  description = "push してよい ECR リポジトリの ARN"
  type        = list(string)
}

variable "create_provider" {
  description = "OIDC プロバイダを作るか。アカウントに1つしか作れないので、別のルートで作ってあれば false にする"
  type        = bool
  default     = true
}

locals {
  issuer_host = "token.actions.githubusercontent.com"
}

resource "aws_iam_openid_connect_provider" "github" {
  count = var.create_provider ? 1 : 0

  url            = "https://${local.issuer_host}"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_caller_identity" "current" {}

locals {
  provider_arn = var.create_provider ? aws_iam_openid_connect_provider.github[0].arn : "arn:aws:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/${local.issuer_host}"
}

data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.issuer_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "${local.issuer_host}:sub"
      values   = [for ref in var.allowed_refs : "repo:${var.repository}:ref:${ref}"]
    }
  }
}

resource "aws_iam_role" "deploy" {
  name                 = var.role_name
  description          = "Deploy role for GitHub Actions (${var.repository}) - #134" # IAM の説明文は ASCII だけ
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "ecr_push" {
  statement {
    sid       = "EcrLogin"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid = "EcrPush"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeImages",
      "ecr:GetDownloadUrlForLayer",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ]
    resources = var.ecr_repository_arns
  }
}

resource "aws_iam_role_policy" "ecr_push" {
  name   = "ecr-push"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.ecr_push.json
}

output "role_arn" {
  description = "GitHub Actions の aws-actions/configure-aws-credentials の role-to-assume に書く"
  value       = aws_iam_role.deploy.arn
}
