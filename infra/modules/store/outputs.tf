output "dns_record" {
  description = "Make this A record. Do not put a proxy or a CDN in front of it."
  value       = { (var.domain) = aws_lightsail_static_ip.server.ip_address }
}

output "copies" {
  description = "The bucket with the copies of the database."
  value       = aws_s3_bucket.copies.bucket
}

output "alerts_topic" {
  description = "The place that the server sends its news about the stores to."
  value       = aws_sns_topic.alerts.arn
}
