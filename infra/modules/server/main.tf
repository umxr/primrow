# One Lightsail server that runs all containers. It has only invented data, so a release replaces it.

locals {
  names = toset([var.domain, "api.${var.domain}", "demo.${var.domain}", "www.${var.domain}"])
}

resource "aws_lightsail_instance" "server" {
  # All Lightsail resources of a region share one set of names, and the address has `var.name`.
  name              = "${var.name}-server"
  availability_zone = var.zone
  blueprint_id      = "ubuntu_24_04"
  bundle_id         = var.size
  # Docker hides the address of an IPv6 client. All visitors would then share one limit.
  ip_address_type = "ipv4"
  # The access of GitHub to this server looks at this tag. See infra/modules/access.
  tags = { server = var.name }
  user_data = templatefile("${path.module}/start.sh.tftpl", {
    commit = var.commit
    start  = "PRIMROW_DOMAIN=${var.domain} ./infra/demo/start.sh"
  })
}

resource "aws_lightsail_static_ip" "server" {
  name = var.name
}

# A new server has the name of the old one. Without `replace_triggered_by`, Terraform thus keeps these
# two, but AWS removed them together with the old server.
resource "aws_lightsail_static_ip_attachment" "server" {
  static_ip_name = aws_lightsail_static_ip.server.name
  instance_name  = aws_lightsail_instance.server.name
  lifecycle {
    replace_triggered_by = [aws_lightsail_instance.server]
  }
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

  lifecycle {
    replace_triggered_by = [aws_lightsail_instance.server]
  }
}

data "aws_route53_zone" "server" {
  count        = var.dns_zone == "" ? 0 : 1
  name         = var.dns_zone
  private_zone = false
}

resource "aws_route53_record" "server" {
  for_each = var.dns_zone == "" ? toset([]) : local.names
  zone_id  = data.aws_route53_zone.server[0].zone_id
  name     = each.key
  type     = "A"
  ttl      = 300
  records  = [aws_lightsail_static_ip.server.ip_address]
}

# The price of the server is fixed. Only traffic above the included 3 TB can make it higher.
resource "aws_budgets_budget" "server" {
  count        = var.alert_email == "" ? 0 : 1
  name         = var.name
  budget_type  = "COST"
  time_unit    = "MONTHLY"
  limit_amount = var.alert_dollars
  limit_unit   = "USD"

  cost_filter {
    name   = "Service"
    values = ["Amazon Lightsail"]
  }

  # AWS needs some weeks of data before it makes a forecast.
  dynamic "notification" {
    for_each = ["ACTUAL", "FORECASTED"]
    content {
      comparison_operator        = "GREATER_THAN"
      notification_type          = notification.value
      threshold                  = 100
      threshold_type             = "PERCENTAGE"
      subscriber_email_addresses = [var.alert_email]
    }
  }
}
