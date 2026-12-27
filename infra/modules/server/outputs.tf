output "dns_records" {
  description = "Make one A record for each name. Do not put a proxy or a CDN in front of them."
  value = {
    for name in [var.domain, "search.${var.domain}"] : name => aws_lightsail_static_ip.server.ip_address
  }
}

output "attachment_id" {
  value = aws_lightsail_static_ip_attachment.server.id
}

output "firewall_id" {
  value = aws_lightsail_instance_public_ports.server.id
}
