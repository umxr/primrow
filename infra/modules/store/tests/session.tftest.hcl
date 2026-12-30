# Runs without an AWS account: terraform -chdir=infra/modules/store test
mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::copies" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:eu-west-2:123456789012:primrow-store" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
}

variables {
  name        = "primrow-store"
  commit      = "3aeffec000000000000000000000000000000001"
  domain      = "search.example.com"
  alert_email = "owner@example.com"
}

run "session" {
  assert {
    condition = jsondecode(aws_iam_role.session.assume_role_policy).Statement == [
      {
        Effect    = "Allow"
        Action    = "sts:AssumeRole"
        Principal = { Service = "ssm.amazonaws.com" }
        Condition = {
          StringEquals = { "aws:SourceAccount" = "123456789012" }
          ArnEquals    = { "aws:SourceArn" = "arn:aws:ssm:eu-west-2:123456789012:*" }
        }
      },
    ]
    error_message = "Only Systems Manager of this account and region can use the role. Without these limits, a different account can use it through Systems Manager."
  }

  assert {
    condition = sort(flatten([
      for part in jsondecode(aws_iam_role_policy.session.policy).Statement : part.Action if part.Effect == "Allow"
      ])) == tolist([
      "ssm:UpdateInstanceInformation",
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel",
    ])
    error_message = "A person who takes the server gets this role. With more actions, that person can read secrets or open other servers. With fewer, the owner cannot open a terminal."
  }

  assert {
    condition     = [for part in jsondecode(aws_iam_role_policy.session.policy).Statement : part.Resource] == ["*"]
    error_message = "The server gets its ID only after AWS has this role. With a different value, the server cannot connect."
  }

  assert {
    condition     = aws_iam_role.session.name == "primrow-store-session"
    error_message = "infra/store/README.md gives this name to the command that makes the activation."
  }

  assert {
    condition     = aws_iam_role_policy.session.role == aws_iam_role.session.id
    error_message = "The server uses this role, so without its permissions the owner cannot open a terminal."
  }
}
