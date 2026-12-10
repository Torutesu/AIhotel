output "ecr_repository_urls" {
  description = "イメージの push 先"
  value       = module.ecr.repository_urls
}

output "github_actions_role_arn" {
  description = "GitHub Actions で引き受けるロール"
  value       = module.github_oidc.role_arn
}
