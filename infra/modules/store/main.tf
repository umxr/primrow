# One Lightsail server for real stores. Its database has data that cannot come back, so no release
# replaces it, and each night a copy goes to S3.

resource "aws_lightsail_instance" "server" {
  # All Lightsail resources of a region share one set of names, and the address has `var.name`.
  name              = "${var.name}-server"
  availability_zone = var.zone
  blueprint_id      = "ubuntu_24_04"
  bundle_id         = var.size
  # Docker hides the address of an IPv6 client. All shoppers would then share one limit.
  ip_address_type = "ipv4"
  # Not the tag of the demo, so that GitHub cannot change this server. See infra/modules/access.
  tags = { server = var.name }
  user_data = templatefile("${path.module}/../server/start.sh.tftpl", {
    commit = var.commit
    start = templatefile("${path.module}/start.sh.tftpl", {
      domain        = var.domain
      copies_url    = "https://s3.${aws_s3_bucket.copies.region}.amazonaws.com/${aws_s3_bucket.copies.bucket}/"
      copies_key    = "${aws_iam_access_key.server.id}:${aws_iam_access_key.server.secret}"
      metrics_url   = "https://monitoring.${data.aws_region.server.region}.amazonaws.com/"
      alerts_url    = "https://sns.${data.aws_region.server.region}.amazonaws.com/"
      alerts_topic  = aws_sns_topic.alerts.arn
      releases_url  = "https://ssm.${data.aws_region.server.region}.amazonaws.com/"
      releases_name = var.name
    })
  })

  lifecycle {
    # Each change of these makes a new server without the data.
    ignore_changes  = [user_data, blueprint_id, availability_zone]
    prevent_destroy = true
  }
}

resource "aws_lightsail_static_ip" "server" {
  name = var.name
}

resource "aws_lightsail_static_ip_attachment" "server" {
  static_ip_name = aws_lightsail_static_ip.server.name
  instance_name  = aws_lightsail_instance.server.name
}

resource "aws_lightsail_instance_public_ports" "server" {
  instance_name = aws_lightsail_instance.server.name

  dynamic "port_info" {
    for_each = [80, 443]
    content {
      protocol  = "tcp"
      from_port = port_info.value
      to_port   = port_info.value
      cidrs     = ["0.0.0.0/0"]
    }
  }

  # Only the terminal in the Lightsail console. No person needs a key.
  port_info {
    protocol          = "tcp"
    from_port         = 22
    to_port           = 22
    cidr_list_aliases = ["lightsail-connect"]
  }
}

data "aws_route53_zone" "server" {
  count        = var.dns_zone == "" ? 0 : 1
  name         = var.dns_zone
  private_zone = false
}

resource "aws_route53_record" "server" {
  count   = var.dns_zone == "" ? 0 : 1
  zone_id = data.aws_route53_zone.server[0].zone_id
  name    = var.domain
  type    = "A"
  ttl     = 300
  records = [aws_lightsail_static_ip.server.ip_address]
}
