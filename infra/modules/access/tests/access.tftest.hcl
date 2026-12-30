# Runs without an AWS account: terraform -chdir=infra/modules/access test
mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
  mock_resource "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
  }
}

variables {
  name         = "primrow-demo"
  store        = "primrow-store"
  state_bucket = "primrow-terraform-123456789012"
  state_key    = "demo/terraform.tfstate"
  address_arn  = "arn:aws:lightsail:eu-west-2:123456789012:StaticIp/11111111-2222-3333-4444-555555555555"
  subject      = "repo:umxr@20203468/primrow@1508574473"
}

run "sign_in" {
  assert {
    condition = {
      for part, role in aws_iam_role.github : part => jsondecode(role.assume_role_policy).Statement[0].Condition
      } == {
      plan = { StringEquals = {
        "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
        "token.actions.githubusercontent.com:sub" = "repo:umxr@20203468/primrow@1508574473:environment:demo-plan"
      } }
      deploy = { StringEquals = {
        "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
        "token.actions.githubusercontent.com:sub" = "repo:umxr@20203468/primrow@1508574473:environment:demo"
      } }
      store = { StringEquals = {
        "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
        "token.actions.githubusercontent.com:sub" = "repo:umxr@20203468/primrow@1508574473:environment:store"
      } }
    }
    error_message = "Only the three GitHub environments of this repository can sign in, each with its own role. A pattern such as * lets other workflows in."
  }
}

run "plan_only_reads" {
  assert {
    condition = alltrue([
      for action in flatten([for part in jsondecode(aws_iam_role_policy.read["plan"].policy).Statement : part.Action]) :
      can(regex(":(Get|List|View)[A-Za-z]*$", action))
    ])
    error_message = "The job that makes the plan runs before the approval, so it must not change something."
  }

  assert {
    condition     = !strcontains(aws_iam_role_policy.read["plan"].policy, "GetInstanceAccessDetails")
    error_message = "This action only reads, but it gives the SSH access to each server."
  }

  assert {
    condition = alltrue(flatten([
      for role in aws_iam_role_policy.read : [
        for part in jsondecode(role.policy).Statement :
        part.Resource == "arn:aws:s3:::primrow-terraform-123456789012/demo/terraform.tfstate" if contains(part.Action, "s3:GetObject")
      ]
    ]))
    error_message = "The bucket also has the state of the store and of this access."
  }

  assert {
    condition     = keys(aws_iam_role_policy.read) == ["deploy", "plan"] && aws_iam_role_policy.write.role == aws_iam_role.github["deploy"].id
    error_message = "Only the role after the approval can write."
  }
}

run "deploy_can_complete_a_release" {
  assert {
    # An action that needs two resources is here two times.
    condition = sort(flatten([
      for part in jsondecode(aws_iam_role_policy.write.policy).Statement : part.Action
      ])) == tolist([
      "lightsail:AttachStaticIp",
      "lightsail:AttachStaticIp",
      "lightsail:CloseInstancePublicPorts",
      "lightsail:CreateInstances",
      "lightsail:DeleteInstance",
      "lightsail:DetachStaticIp",
      "lightsail:PutInstancePublicPorts",
      "lightsail:TagResource",
      "s3:DeleteObject",
      "s3:GetObject",
      "s3:PutObject",
      "s3:PutObject",
    ])
    error_message = "Without one of these actions, a release stops after the old server is gone."
  }
}

run "deploy_changes_only_the_demo" {
  # The store server is in the same account and region.
  assert {
    condition = alltrue([
      for part in jsondecode(aws_iam_role_policy.write.policy).Statement :
      try(part.Condition.StringEquals["aws:ResourceTag/server"], "") == "primrow-demo" ||
      try(part.Condition.StringEquals["aws:RequestTag/server"], "") == "primrow-demo" ||
      part.Resource == var.address_arn ||
      try(alltrue([for resource in part.Resource : startswith(resource, "arn:aws:s3:::primrow-terraform-123456789012/demo/terraform.tfstate")]), false)
    ])
    error_message = "Each permission must name the demo: its tag, its address, or its state."
  }

  assert {
    condition = one([
      for part in jsondecode(aws_iam_role_policy.write.policy).Statement :
      part.Condition.StringEqualsIfExists["aws:ResourceTag/server"] if part.Action == "lightsail:TagResource"
    ]) == "primrow-demo"
    error_message = "Without this limit, the role gives the store server the tag of the demo, and can then delete it."
  }

  assert {
    condition = !anytrue([
      for action in flatten([for part in jsondecode(aws_iam_role_policy.write.policy).Statement : part.Action]) :
      strcontains(action, "*") || startswith(action, "iam:") || startswith(action, "route53:") || startswith(action, "budgets:")
    ])
    error_message = "A release changes no access, no DNS record and no alert. A person does that."
  }
}

run "store_only_gets_a_request" {
  assert {
    condition = jsondecode(aws_iam_role_policy.store.policy).Statement == [
      { Effect = "Allow", Action = "ssm:PutParameter", Resource = "arn:aws:ssm:eu-west-2:123456789012:parameter/primrow-store/request" },
      { Effect = "Allow", Action = "ssm:GetParameter", Resource = "arn:aws:ssm:eu-west-2:123456789012:parameter/primrow-store/result" },
    ] && aws_iam_role_policy.store.role == aws_iam_role.github["store"].id
    error_message = "GitHub must not change the server of real stores. It can only ask for a version."
  }

  assert {
    # A new name makes a new role, and the environments on GitHub have the ARN of the old one.
    condition = { for part, role in aws_iam_role.github : part => role.name } == {
      plan   = "primrow-demo-github-plan"
      deploy = "primrow-demo-github-deploy"
      store  = "primrow-store-github"
    }
    error_message = "The roles of the demo keep their names."
  }
}
