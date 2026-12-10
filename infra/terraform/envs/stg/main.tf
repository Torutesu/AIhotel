# stg 環境（#130）。いまは土台だけ: ECR と、GitHub Actions 用の OIDC ロール（#134）。
# VPC・RDS など（#135）と ECS・ALB・CloudFront など（#136）は、ここに足していく。
#
# 注意: アカウント 255378883650 は組織 o-irmro37kcl（管理アカウント 846080725349）のメンバー。
# stg に使うか prod に使うかは #134 で確定させる。変えるときは account_id と、このディレクトリの名前を合わせて直す。

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {}
}

provider "aws" {
  region              = var.region
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      Project     = "hotel-revenue"
      Environment = "stg"
      ManagedBy   = "terraform"
    }
  }
}

module "ecr" {
  source = "../../modules/ecr"

  repositories = ["hotel-revenue-backend", "hotel-revenue-frontend"]
}

module "github_oidc" {
  source = "../../modules/github-oidc"

  repository          = var.github_repository
  role_name           = "github-actions-deploy-stg"
  ecr_repository_arns = values(module.ecr.repository_arns)
}
