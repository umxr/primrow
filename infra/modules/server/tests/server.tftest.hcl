# Runs without an AWS account: terraform -chdir=infra/modules/server test
mock_provider "aws" {}

variables {
  name   = "primrow-demo"
  commit = "3aeffec000000000000000000000000000000001"
  domain = "example.com"
}

run "release" {
  assert {
    condition = jsonencode({
      for port in aws_lightsail_instance_public_ports.server.port_info :
      "${port.protocol} ${port.from_port}-${port.to_port}" => coalesce(port.cidrs, [])
      }) == jsonencode({
      "tcp 22-22"   = []
      "tcp 80-80"   = ["0.0.0.0/0"]
      "tcp 443-443" = ["0.0.0.0/0"]
    })
    error_message = "The internet can reach only the ports 80 and 443. The database and the search engine have no password."
  }

  assert {
    condition = one([
      for port in aws_lightsail_instance_public_ports.server.port_info : port.cidr_list_aliases if port.from_port == 22
    ]) == toset(["lightsail-connect"])
    error_message = "Only the terminal in the AWS console can use SSH."
  }

  assert {
    condition     = aws_lightsail_instance.server.ip_address_type == "ipv4"
    error_message = "Docker hides the address of an IPv6 client, and all visitors then share one limit."
  }

  assert {
    condition     = aws_lightsail_instance.server.tags == tomap({ server = var.name })
    error_message = "The access of GitHub to the demo looks at this tag. See infra/modules/access/main.tf."
  }

  assert {
    condition     = aws_lightsail_instance.server.name != aws_lightsail_static_ip.server.name
    error_message = "Lightsail refuses a server with the name of the address, because all its resources share one set of names."
  }

  assert {
    condition     = strcontains(aws_lightsail_instance.server.user_data, "git checkout --quiet --detach ${var.commit}")
    error_message = "The server runs exactly the commit of the release, and not the newest code."
  }

  assert {
    condition     = strcontains(aws_lightsail_instance.server.user_data, "PRIMROW_DOMAIN=example.com ")
    error_message = "The server must know its domain."
  }

  assert {
    condition     = length(regexall("(?m)^ *apt-get ", aws_lightsail_instance.server.user_data)) == 0
    error_message = "Ubuntu can use apt at the same time. A plain apt-get then stops the installation, so use `retry`."
  }

  assert {
    condition     = length(aws_budgets_budget.server) == 0 && length(aws_route53_record.server) == 0
    error_message = "Without an email address and a zone, there is no alert and no record."
  }

  assert {
    condition     = output.dns_records == { for name in ["example.com", "api.example.com", "demo.example.com", "www.example.com"] : name => aws_lightsail_static_ip.server.ip_address }
    error_message = "The owner needs all DNS records."
  }
}

# The new server has the name of the old one, so nothing else tells Terraform to connect it.
run "next_release" {
  variables {
    commit      = "3aeffec000000000000000000000000000000002"
    alert_email = "owner@example.com"
  }

  assert {
    condition     = aws_lightsail_static_ip_attachment.server.id != run.release.attachment_id
    error_message = "A new server without the fixed address is not reachable."
  }

  assert {
    condition     = aws_lightsail_instance_public_ports.server.id != run.release.firewall_id
    error_message = "A new server without its firewall has the default ports of AWS: 22 for all, and no 443."
  }

  assert {
    condition     = output.dns_records == run.release.dns_records
    error_message = "The address stays, so that the owner does not change the DNS records."
  }

  assert {
    condition     = toset([for email in one(aws_budgets_budget.server).notification : email.notification_type]) == toset(["ACTUAL", "FORECASTED"])
    error_message = "AWS has no forecast in the first weeks, so the owner also needs the email about the true cost."
  }
}

run "dns_in_route_53" {
  variables {
    dns_zone = "example.com"
  }

  assert {
    condition = {
      for name, record in aws_route53_record.server : name => [record.type, one(record.records)]
      } == {
      for name in ["example.com", "api.example.com", "demo.example.com", "www.example.com"] : name => ["A", aws_lightsail_static_ip.server.ip_address]
    }
    error_message = "All names must go to the server, so that the owner does not make them by hand."
  }

  assert {
    condition     = data.aws_route53_zone.server[0].name == "example.com" && !data.aws_route53_zone.server[0].private_zone
    error_message = "The records must be in the public zone of the domain."
  }
}

run "refuses_a_zone_of_a_different_domain" {
  command = plan
  variables {
    dns_zone = "ample.com"
  }
  expect_failures = [var.dns_zone]
}

run "refuses_a_branch" {
  command = plan
  variables {
    commit = "main"
  }
  expect_failures = [var.commit]
}

run "refuses_a_command_in_the_domain" {
  command = plan
  variables {
    domain = "example.com; reboot"
  }
  expect_failures = [var.domain]
}
