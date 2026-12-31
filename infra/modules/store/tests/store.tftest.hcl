# Runs without an AWS account: terraform -chdir=infra/modules/store test
mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::copies" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:eu-west-2:123456789012:primrow-store" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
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
      "${port.protocol} ${port.from_port}-${port.to_port}" => setunion(coalesce(port.cidrs, []), coalesce(port.cidr_list_aliases, []))
      }) == jsonencode({
      "tcp 22-22"   = ["lightsail-connect"]
      "tcp 80-80"   = ["0.0.0.0/0"]
      "tcp 443-443" = ["0.0.0.0/0"]
    })
    error_message = "The internet can reach only the ports 80 and 443. The database and the search engine have no password."
  }

  assert {
    condition     = aws_lightsail_instance.server.tags == tomap({ server = var.name })
    error_message = "GitHub can change a server with the tag of the demo. This tag keeps it away from the store."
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
        "RELEASES_URL=https://ssm.eu-west-2.amazonaws.com/\n",
        "RELEASES_NAME=primrow-store\n",
      ] : strcontains(aws_lightsail_instance.server.user_data, text)
    ])
    error_message = "The first start needs the version, the domain and the place of the copies, and makes a copy each night."
  }

  assert {
    # The owner can start Primrow again by hand, but does not know the other lines.
    condition     = can(regex("(?s)0 3 \\* \\* \\* root /opt/primrow/scripts/server.sh copy .*/etc/cron.d/primrow.*infra/store/start.sh", aws_lightsail_instance.server.user_data))
    error_message = "A server whose first start stops must also make a copy each night."
  }

  assert {
    condition     = can(regex("(?s)[*]/5 \\* \\* \\* \\* root /opt/primrow/scripts/server.sh watch .*>>/etc/cron.d/primrow.*infra/store/start.sh", aws_lightsail_instance.server.user_data))
    error_message = "The server must examine the stores every 5 minutes, and must keep the line of the copies."
  }

  assert {
    condition     = can(regex("(?s)\n?echo '[*] \\* \\* \\* \\* root /opt/primrow/scripts/server.sh answers .*>>/etc/cron.d/primrow.*infra/store/start.sh", aws_lightsail_instance.server.user_data))
    error_message = "The server must ask its own address each minute, also when its first start stops."
  }

  assert {
    condition     = can(regex("(?s)\n?echo '[*] \\* \\* \\* \\* root /opt/primrow/scripts/server.sh release .*>>/etc/cron.d/primrow.*infra/store/start.sh", aws_lightsail_instance.server.user_data))
    error_message = "The server must ask for an approved version each minute, also when its first start stops."
  }

  assert {
    condition     = can(regex("(?s)\n?echo '[*] \\* \\* \\* \\* root /opt/primrow/scripts/server.sh app .*>>/etc/cron.d/primrow.*infra/store/start.sh", aws_lightsail_instance.server.user_data))
    error_message = "The server must look for the app of a merchant each minute."
  }

  assert {
    condition = (
      strcontains(aws_lightsail_instance.server.user_data, "COPIES_URL=https://s3.${aws_s3_bucket.copies.region}.amazonaws.com/${aws_s3_bucket.copies.bucket}/\n") &&
      strcontains(aws_lightsail_instance.server.user_data, "METRICS_URL=https://monitoring.eu-west-2.amazonaws.com/\n") &&
      strcontains(aws_lightsail_instance.server.user_data, "ALERTS_URL=https://sns.eu-west-2.amazonaws.com/\n") &&
      strcontains(aws_lightsail_instance.server.user_data, "ALERTS_TOPIC=${aws_sns_topic.alerts.arn}\n")
    )
    error_message = "Each region of AWS has its own addresses."
  }

  assert {
    condition     = can(regex("(?s)set \\+x\n.*COPIES_KEY=", aws_lightsail_instance.server.user_data))
    error_message = "The log of the installation must not show the key of the copies."
  }

  assert {
    condition     = output.dns_record == { "search.example.com" = aws_lightsail_static_ip.server.ip_address }
    error_message = "The owner needs the DNS record."
  }

  assert {
    condition     = output.dns_zone == var.dns_zone
    error_message = "infra/store/make.sh compares the zone, so that a second start does not remove the records."
  }
}

run "copies" {
  assert {
    condition = jsondecode(aws_iam_user_policy.server.policy).Statement == [
      { Effect = "Allow", Action = "s3:PutObject", Resource = "arn:aws:s3:::copies/*" },
      { Effect = "Allow", Action = "cloudwatch:PutMetricData", Resource = "*", Condition = { StringEquals = { "cloudwatch:namespace" = "Primrow" } } },
      { Effect = "Allow", Action = "sns:Publish", Resource = "arn:aws:sns:eu-west-2:123456789012:primrow-store" },
      { Effect = "Allow", Action = "ssm:GetParameter", Resource = aws_ssm_parameter.release["request"].arn },
      { Effect = "Allow", Action = "ssm:PutParameter", Resource = aws_ssm_parameter.release["result"].arn },
      { Effect = "Allow", Action = ["ssm:GetParametersByPath", "ssm:DeleteParameter"], Resource = ["arn:aws:ssm:eu-west-2:123456789012:parameter/primrow-store/app", "arn:aws:ssm:eu-west-2:123456789012:parameter/primrow-store/app/*"] },
    ]
    error_message = "A person who takes the server can add copies, send you emails and tell a false result of a release, but cannot read or delete a copy."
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
    error_message = "A copy has data about people, so it must not stay for more time than we tell: 30 days in the list, and 30 days as an old version."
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

run "releases" {
  assert {
    condition     = { for key, part in aws_ssm_parameter.release : key => part.name } == { request = "/primrow-store/request", result = "/primrow-store/result" }
    error_message = "infra/store/release.sh, scripts/server.sh and infra/access use these names."
  }
}

run "alerts" {
  assert {
    condition = alltrue([
      for alarm in [aws_cloudwatch_metric_alarm.ready, aws_cloudwatch_metric_alarm.copy, aws_cloudwatch_metric_alarm.stores] :
      alarm.treat_missing_data == "breaching" && alarm.alarm_actions == toset([aws_sns_topic.alerts.arn])
    ])
    error_message = "A server that is silent is a problem."
  }

  assert {
    condition = alltrue([
      for part in [
        aws_sns_topic.alerts, aws_sns_topic_subscription.alerts,
        aws_cloudwatch_metric_alarm.ready, aws_cloudwatch_metric_alarm.copy, aws_cloudwatch_metric_alarm.stores,
      ] : part.region == "eu-west-2"
    ])
    error_message = "An AWS organization can forbid all other regions. Each part must give the region itself, because the provider keeps an old one."
  }

  assert {
    condition     = aws_sns_topic_subscription.alerts.endpoint == "owner@example.com" && aws_sns_topic_subscription.alerts.protocol == "email"
    error_message = "The owner gets the alerts."
  }

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.ready.comparison_operator == "LessThanThreshold" &&
      aws_cloudwatch_metric_alarm.ready.threshold == 1 &&
      aws_cloudwatch_metric_alarm.ready.datapoints_to_alarm == null &&
      { for query in aws_cloudwatch_metric_alarm.ready.metric_query : query.id => query.expression if query.return_data == true } == { answers = "FILL(sent, 0)" } &&
      # The same names as in scripts/server.sh.
      [
        for query in aws_cloudwatch_metric_alarm.ready.metric_query : join(" ", [
          one(query.metric).namespace, one(query.metric).metric_name, one(query.metric).dimensions["Server"],
          one(query.metric).stat, one(query.metric).period * aws_cloudwatch_metric_alarm.ready.evaluation_periods,
        ]) if query.id == "sent"
      ] == ["Primrow Answers search.example.com Maximum 300"]
    )
    error_message = "The owner gets an email when Primrow does not answer for 5 minutes."
  }

  assert {
    # A copy each night, and two hours for the copy itself.
    condition = (
      aws_cloudwatch_metric_alarm.copy.evaluation_periods == 26 &&
      aws_cloudwatch_metric_alarm.copy.comparison_operator == "LessThanThreshold" &&
      aws_cloudwatch_metric_alarm.copy.threshold == 20 &&
      { for query in aws_cloudwatch_metric_alarm.copy.metric_query : query.id => query.expression if query.return_data == true } == { free = "FILL(sent, 0)" }
    )
    error_message = "One night without a copy must send an alert. An hour without a number counts as 0, because AWS skips it otherwise."
  }

  assert {
    # The same names as in scripts/server.sh.
    condition = [
      for query in aws_cloudwatch_metric_alarm.copy.metric_query : join(" ", [
        one(query.metric).namespace, one(query.metric).metric_name, one(query.metric).dimensions["Server"],
        one(query.metric).stat, one(query.metric).period,
      ]) if query.id == "sent"
    ] == ["Primrow DiskFree search.example.com Minimum 3600"]
    error_message = "The alarm must read the number of this server."
  }

  assert {
    condition = alltrue([
      for alarm in [aws_cloudwatch_metric_alarm.ready, aws_cloudwatch_metric_alarm.copy, aws_cloudwatch_metric_alarm.stores] : alarm.ok_actions == toset([aws_sns_topic.alerts.arn])
    ])
    error_message = "The owner must also know when the problem ends."
  }

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.stores.comparison_operator == "LessThanThreshold" &&
      aws_cloudwatch_metric_alarm.stores.threshold == 1 &&
      aws_cloudwatch_metric_alarm.stores.datapoints_to_alarm == 2 &&
      { for query in aws_cloudwatch_metric_alarm.stores.metric_query : query.id => query.expression if query.return_data == true } == { checks = "FILL(sent, 0)" } &&
      # The same names as in scripts/server.sh.
      [
        for query in aws_cloudwatch_metric_alarm.stores.metric_query : join(" ", [
          one(query.metric).namespace, one(query.metric).metric_name, one(query.metric).dimensions["Server"],
          one(query.metric).stat, one(query.metric).period * aws_cloudwatch_metric_alarm.stores.evaluation_periods,
        ]) if query.id == "sent"
      ] == ["Primrow StoresChecked search.example.com Maximum 900"]
    )
    error_message = "The owner gets an email when 2 of 3 checks of the stores are missing."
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
