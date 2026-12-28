# Runs without an AWS account: terraform -chdir=infra/modules/store test
mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::copies" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:123456789012:primrow-store" }
  }
}

variables {
  name        = "primrow-store"
  commit      = "3aeffec000000000000000000000000000000001"
  domain      = "search.example.com"
  alert_email = "owner@example.com"
}

run "first_start" {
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
    condition     = aws_lightsail_instance.server.ip_address_type == "ipv4"
    error_message = "Docker hides the address of an IPv6 client, and all visitors then share one limit."
  }

  assert {
    condition = alltrue([
      for text in [
        "git checkout --quiet --detach ${var.commit}",
        "PRIMROW_DOMAIN=search.example.com",
        "COPIES_KEY=${aws_iam_access_key.server.id}:${aws_iam_access_key.server.secret}",
        "infra/store/start.sh",
        "scripts/server.sh copy",
      ] : strcontains(aws_lightsail_instance.server.user_data, text)
    ])
    error_message = "The first start needs the version, the domain and the place of the copies, and makes a copy each night."
  }

  assert {
    condition     = can(regex("(?s)set \\+x\n.*COPIES_KEY=", aws_lightsail_instance.server.user_data))
    error_message = "The log of the installation must not show the key of the copies."
  }

  assert {
    condition     = output.dns_record == { "search.example.com" = aws_lightsail_static_ip.server.ip_address }
    error_message = "The owner needs the DNS record."
  }
}

run "copies" {
  assert {
    condition = jsondecode(aws_iam_user_policy.server.policy).Statement == [
      { Effect = "Allow", Action = "s3:PutObject", Resource = "arn:aws:s3:::copies/*" },
      { Effect = "Allow", Action = "cloudwatch:PutMetricData", Resource = "*", Condition = { StringEquals = { "cloudwatch:namespace" = "Primrow" } } },
    ]
    error_message = "A person who takes the server can add copies, but cannot read or delete them."
  }

  assert {
    condition     = aws_s3_bucket_versioning.copies.versioning_configuration[0].status == "Enabled"
    error_message = "Without versions, the server can write an empty file over an old copy."
  }

  assert {
    condition = (
      one(aws_s3_bucket_lifecycle_configuration.copies.rule).status == "Enabled" &&
      one(one(aws_s3_bucket_lifecycle_configuration.copies.rule).expiration).days == 30 &&
      one(one(aws_s3_bucket_lifecycle_configuration.copies.rule).noncurrent_version_expiration).noncurrent_days == 30
    )
    error_message = "A copy has data about people, so it must not stay for more time than we tell."
  }

  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.copies.block_public_acls,
      aws_s3_bucket_public_access_block.copies.block_public_policy,
      aws_s3_bucket_public_access_block.copies.ignore_public_acls,
      aws_s3_bucket_public_access_block.copies.restrict_public_buckets,
    ])
    error_message = "No person outside the account can read a copy."
  }
}

run "alerts" {
  assert {
    condition = (
      aws_route53_health_check.server.fqdn == "search.example.com" &&
      aws_route53_health_check.server.resource_path == "/readyz" &&
      aws_route53_health_check.server.type == "HTTPS"
    )
    error_message = "The check must use the same address as the shoppers."
  }

  assert {
    condition = alltrue([
      for alarm in [aws_cloudwatch_metric_alarm.ready, aws_cloudwatch_metric_alarm.copy] :
      alarm.treat_missing_data == "breaching" && alarm.alarm_actions == toset([aws_sns_topic.alerts.arn]) && alarm.region == "us-east-1"
    ])
    error_message = "A server that is silent is a problem, and the numbers of Route 53 are only in us-east-1."
  }

  assert {
    condition     = aws_sns_topic_subscription.alerts.endpoint == "owner@example.com" && aws_sns_topic_subscription.alerts.protocol == "email"
    error_message = "The owner gets the alerts."
  }

  assert {
    # A copy each night, and two hours for the copy itself.
    condition     = aws_cloudwatch_metric_alarm.copy.period * aws_cloudwatch_metric_alarm.copy.evaluation_periods == 26 * 3600
    error_message = "One night without a copy must send an alert."
  }

  assert {
    condition     = toset([for email in aws_budgets_budget.account.notification : email.notification_type]) == toset(["ACTUAL", "FORECASTED"])
    error_message = "AWS has no forecast in the first weeks, so the owner also needs the email about the true cost."
  }
}

run "next_version" {
  variables {
    commit = "3aeffec000000000000000000000000000000002"
  }

  assert {
    # AWS makes a new server when its start script changes.
    condition     = strcontains(aws_lightsail_instance.server.user_data, "3aeffec000000000000000000000000000000001")
    error_message = "A new version must not replace the server, because its data cannot come back."
  }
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

run "refuses_a_server_without_alerts" {
  command = plan
  variables {
    alert_email = ""
  }
  expect_failures = [var.alert_email]
}
