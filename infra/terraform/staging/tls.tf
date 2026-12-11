variable "hostname" { default = "staging.revenewstream.com" }
resource "aws_acm_certificate" "regional" {
  domain_name               = var.hostname
  subject_alternative_names = ["origin.${var.hostname}"]
  validation_method         = "DNS"
  lifecycle { create_before_destroy = true }
}
resource "aws_acm_certificate" "edge" {
  provider                  = aws.edge
  domain_name               = var.hostname
  subject_alternative_names = ["origin.${var.hostname}"]
  validation_method         = "DNS"
  lifecycle { create_before_destroy = true }
}
output "dns_validation" {
  value = { for d in aws_acm_certificate.regional.domain_validation_options : d.domain_name => { name = d.resource_record_name, type = d.resource_record_type, value = d.resource_record_value } }
}
