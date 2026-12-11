terraform {
  required_version = ">= 1.14, < 2.0"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.0" }
    random = { source = "hashicorp/random", version = "~> 3.7" }
  }
  backend "s3" {
    bucket       = "hotel-revenue-tfstate-255378883650"
    key          = "application/stg/terraform.tfstate"
    region       = "ap-northeast-1"
    profile      = "revenewstream"
    encrypt      = true
    use_lockfile = true
  }
}
provider "aws" {
  region              = "ap-northeast-1"
  profile             = "revenewstream"
  allowed_account_ids = ["255378883650"]
  default_tags { tags = { Project = "revest", Environment = "stg", ManagedBy = "terraform" } }
}
provider "aws" {
  alias               = "edge"
  region              = "us-east-1"
  profile             = "revenewstream"
  allowed_account_ids = ["255378883650"]
}
