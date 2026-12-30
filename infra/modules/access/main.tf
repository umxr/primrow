# Lets GitHub Actions release without a permanent AWS key. A person applies this, and not GitHub. The two
# servers are in the same account, so each permission names the server that it is for.

data "aws_caller_identity" "account" {}
data "aws_region" "server" {}

locals {
  servers = "arn:aws:lightsail:${data.aws_region.server.region}:${data.aws_caller_identity.account.account_id}:Instance/*"
  state   = "arn:aws:s3:::${var.state_bucket}/${var.state_key}"
  # infra/modules/store/releases.tf makes them.
  parameters = "arn:aws:ssm:${data.aws_region.server.region}:${data.aws_caller_identity.account.account_id}:parameter/${var.store}"
  issuer     = "token.actions.githubusercontent.com"
  # The environments `demo` and `store` wait for the approval of the owner.
  environments = { plan = "demo-plan", deploy = "demo", store = "store" }
  # A new name makes a new role, and GitHub then has the old one.
  names = { plan = "${var.name}-github-plan", deploy = "${var.name}-github-deploy", store = "${var.store}-github" }
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.issuer}"
  client_id_list = ["sts.amazonaws.com"]
}

resource "aws_iam_role" "github" {
  for_each = local.environments
  name     = local.names[each.key]
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = { StringEquals = {
        "${local.issuer}:aud" = "sts.amazonaws.com"
        "${local.issuer}:sub" = "${var.subject}:environment:${each.value}"
      } }
    }]
  })
}

# What Terraform reads to make a plan. AWS cannot limit these Lightsail actions to one server.
resource "aws_iam_role_policy" "read" {
  for_each = { for part in ["plan", "deploy"] : part => aws_iam_role.github[part] }
  name     = "read"
  role     = each.value.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "lightsail:GetInstance",
          "lightsail:GetInstancePortStates",
          "lightsail:GetOperation",
          "lightsail:GetStaticIp",
          "route53:GetHostedZone",
          "route53:ListHostedZones",
          "route53:ListHostedZonesByName",
          "route53:ListResourceRecordSets",
          "route53:ListTagsForResource",
          "budgets:ListTagsForResource",
          "budgets:ViewBudget",
        ]
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = local.state
      },
      {
        Effect    = "Allow"
        Action    = ["s3:ListBucket"]
        Resource  = "arn:aws:s3:::${var.state_bucket}"
        Condition = { StringLike = { "s3:prefix" = "${var.state_key}*" } }
      },
    ]
  })
}

# A release replaces the server, and connects its address and its ports again. It changes nothing else.
resource "aws_iam_role_policy" "write" {
  name = "write"
  role = aws_iam_role.github["deploy"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Action    = "lightsail:CreateInstances"
        Resource  = "*"
        Condition = { StringEquals = { "aws:RequestTag/server" = var.name } }
      },
      {
        # A new server has no tag. The store server has its own, so this role cannot change it.
        Effect   = "Allow"
        Action   = "lightsail:TagResource"
        Resource = local.servers
        Condition = {
          StringEquals         = { "aws:RequestTag/server" = var.name }
          StringEqualsIfExists = { "aws:ResourceTag/server" = var.name }
        }
      },
      {
        Effect = "Allow"
        Action = [
          "lightsail:AttachStaticIp",
          "lightsail:CloseInstancePublicPorts",
          "lightsail:DeleteInstance",
          "lightsail:PutInstancePublicPorts",
        ]
        Resource  = local.servers
        Condition = { StringEquals = { "aws:ResourceTag/server" = var.name } }
      },
      {
        Effect   = "Allow"
        Action   = ["lightsail:AttachStaticIp", "lightsail:DetachStaticIp"]
        Resource = var.address_arn
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = [local.state]
      },
      {
        # The lock, so that two releases do not run at the same time.
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = ["${local.state}.tflock"]
      },
    ]
  })
}

# The store server gets each new version itself. GitHub only tells it which one, and reads the result.
resource "aws_iam_role_policy" "store" {
  name = "release"
  role = aws_iam_role.github["store"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "ssm:PutParameter", Resource = "${local.parameters}/request" },
      { Effect = "Allow", Action = "ssm:GetParameter", Resource = "${local.parameters}/result" },
    ]
  })
}
