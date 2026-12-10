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

variable "monthly_budget_usd" {
  description = "月の予算（USD）。超えそう・超えたらメールで通知する"
  type        = string
  default     = "150"
}

variable "budget_notification_emails" {
  description = "予算の通知先"
  type        = list(string)
}
