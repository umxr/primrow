output "dns_record" {
  description = "Make this A record. Do not put a proxy or a CDN in front of it."
  value       = { (var.domain) = aws_lightsail_static_ip.server.ip_address }
}

output "dns_zone" {
  description = "The Route 53 zone that has the DNS records. infra/store/make.sh compares it, because a different one removes them."
  value       = var.dns_zone
}

output "copies" {
  description = "The bucket with the copies of the database."
  value       = aws_s3_bucket.copies.bucket
}

output "alerts_topic" {
  description = "The place that the server sends its news about the stores to."
  value       = aws_sns_topic.alerts.arn
}

output "mail_records" {
  description = "The DNS records of the emails. Terraform makes them when dns_zone has a value."
  value       = { for record in concat(local.mail_records, var.mail_domain == "" ? [] : [local.dmarc]) : "${record.name} ${record.type}" => record.value }
}

output "smtp_url" {
  description = "Write this into SMTP_URL in /opt/primrow/.env on the server. It has a password."
  sensitive   = true
  value = var.mail_domain == "" ? "" : join("", [
    "smtps://${aws_iam_access_key.mail[0].id}:${urlencode(aws_iam_access_key.mail[0].ses_smtp_password_v4)}",
    "@email-smtp.${aws_sesv2_email_identity.mail[0].region}.amazonaws.com:465",
  ])
}
