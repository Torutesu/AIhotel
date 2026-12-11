# The regional certificate belongs to CloudFormation stack revest-stg-certificate.
# Never request a second copy from the interactive Terraform session.
data "aws_acm_certificate" "regional" {
  domain   = "staging.revenewstream.com"
  statuses = ["ISSUED"]
  types    = ["AMAZON_ISSUED"]
  tags     = { Environment = "stg" }
}

output "regional_certificate_arn" {
  value = data.aws_acm_certificate.regional.arn
}
