# Terragrunt settings for all servers. See infra/README.md.
locals {
  region  = "eu-west-2"
  account = get_env("PRIMROW_AWS_ACCOUNT")
  # The wrong AWS profile stops here, before a command changes the account of another project. The
  # provider cannot do this alone, because `terragrunt backend bootstrap` does not use it.
  right_account = run_cmd("--terragrunt-quiet", "sh", "-c",
    "[ \"$1\" = \"$2\" ] || { echo \"The AWS profile has the account $1, and PRIMROW_AWS_ACCOUNT is $2\" >&2; exit 1; }",
  "sh", get_aws_account_id(), local.account)
}

remote_state {
  backend = "s3"
  generate = {
    path      = "backend.tf"
    if_exists = "overwrite_terragrunt"
  }
  config = {
    bucket       = "primrow-terraform-${local.account}"
    key          = "${path_relative_to_include()}/terraform.tfstate"
    region       = local.region
    encrypt      = true
    use_lockfile = true
  }
}

generate "provider" {
  path      = "provider.tf"
  if_exists = "overwrite_terragrunt"
  contents  = <<-HCL
    provider "aws" {
      region              = "${local.region}"
      allowed_account_ids = ["${local.account}"]
      default_tags {
        tags = { project = "primrow" }
      }
    }
  HCL
}
