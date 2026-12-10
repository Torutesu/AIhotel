# コンテナイメージのリポジトリ（#134）。
# タグは上書きできない（IMMUTABLE）。リリースは v1.2.3 と sha-xxxxxxx のように一度きりのタグで push する（#137）。

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

variable "repositories" {
  description = "作るリポジトリ名"
  type        = set(string)
}

variable "keep_images" {
  description = "タグ付きのイメージを新しい順に何個残すか（ロールバック先を残す）"
  type        = number
  default     = 30
}

variable "untagged_expire_days" {
  description = "タグの無いイメージ（ビルドの途中の層など）を消すまでの日数"
  type        = number
  default     = 7
}

resource "aws_ecr_repository" "this" {
  for_each = var.repositories

  name                 = each.value
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "KMS"
  }
}

resource "aws_ecr_lifecycle_policy" "this" {
  for_each = aws_ecr_repository.this

  repository = each.value.name
  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "タグの無いイメージを ${var.untagged_expire_days} 日で消す"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = var.untagged_expire_days
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "新しい ${var.keep_images} 個より古いイメージを消す"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = var.keep_images
        }
        action = { type = "expire" }
      },
    ]
  })
}

output "repository_arns" {
  description = "リポジトリ名 → ARN"
  value       = { for k, r in aws_ecr_repository.this : k => r.arn }
}

output "repository_urls" {
  description = "リポジトリ名 → push 先の URL"
  value       = { for k, r in aws_ecr_repository.this : k => r.repository_url }
}
