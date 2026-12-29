resource "aws_sns_topic" "alerts" {
  region = local.alerts_region
  name   = var.name
}

# AWS sends an email with a link, and the owner must open it before the first alert.
resource "aws_sns_topic_subscription" "alerts" {
  region    = local.alerts_region
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

resource "aws_route53_health_check" "server" {
  fqdn              = var.domain
  type              = "HTTPS"
  port              = 443
  resource_path     = "/readyz"
  request_interval  = 30
  failure_threshold = 3
  tags              = { Name = var.name }
}

resource "aws_cloudwatch_metric_alarm" "ready" {
  region              = local.alerts_region
  alarm_name          = "${var.name}-does-not-answer"
  alarm_description   = "Primrow does not answer. Themes show the products of Shopify now. Read infra/store/README.md."
  namespace           = "AWS/Route53"
  metric_name         = "HealthCheckStatus"
  dimensions          = { HealthCheckId = aws_route53_health_check.server.id }
  statistic           = "Minimum"
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  period              = 60
  # An update stops the search for a shorter time.
  evaluation_periods = 5
  treat_missing_data = "breaching"
  alarm_actions      = [aws_sns_topic.alerts.arn]
  ok_actions         = [aws_sns_topic.alerts.arn]
}

# scripts/server.sh sends this number after each copy, one time each night. So no number means no copy.
resource "aws_cloudwatch_metric_alarm" "copy" {
  region              = local.alerts_region
  alarm_name          = "${var.name}-has-no-new-copy"
  alarm_description   = "The last copy of the database is older than one day, or less than 20% of the disk is free. Read infra/store/README.md."
  comparison_operator = "LessThanThreshold"
  threshold           = 20
  evaluation_periods  = 26
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]

  metric_query {
    id = "sent"
    metric {
      namespace   = "Primrow"
      metric_name = "DiskFree"
      dimensions  = { Server = var.domain }
      period      = 3600
      stat        = "Minimum"
    }
  }
  # When an hour has no number, AWS looks for an older one, and the email then comes too late.
  metric_query {
    id          = "free"
    expression  = "FILL(sent, 0)"
    label       = "Free disk in the hour of a copy"
    return_data = true
  }
}

# scripts/server.sh sends this number after each check of the stores, every 5 minutes. The server itself
# sends the emails about a store, so a check that stopped must have its own alert. One check can be absent, for example during an update.
resource "aws_cloudwatch_metric_alarm" "stores" {
  region              = local.alerts_region
  alarm_name          = "${var.name}-does-not-check-stores"
  alarm_description   = "In the last 15 minutes, 2 of 3 checks of the stores did not operate or could not send their email, so a problem of a store can be unknown. Read infra/store/README.md."
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]

  metric_query {
    id = "sent"
    metric {
      namespace   = "Primrow"
      metric_name = "StoresChecked"
      dimensions  = { Server = var.domain }
      period      = 300
      stat        = "Maximum"
    }
  }
  # As for the copies, AWS otherwise looks for an older number.
  metric_query {
    id          = "checks"
    expression  = "FILL(sent, 0)"
    label       = "Checks of the stores"
    return_data = true
  }
}

resource "aws_budgets_budget" "account" {
  name         = "${var.name}-account"
  budget_type  = "COST"
  time_unit    = "MONTHLY"
  limit_amount = var.alert_dollars
  limit_unit   = "USD"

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
