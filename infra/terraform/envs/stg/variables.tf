variable "region" {
  description = "リージョン。東京だけを使う（#130）"
  type        = string
  default     = "ap-northeast-1"
}

variable "account_id" {
  description = "この環境を置く AWS アカウントの ID（取り違えの防止）"
  type        = string
}

variable "github_repository" {
  description = "デプロイを許す GitHub のリポジトリ（owner/name。表記どおり）"
  type        = string
  default     = "Torutesu/AIhotel"
}
