# Terragrunt settings for all servers. See infra/README.md.
locals {
  region  = "eu-west-2"
  account = get_env("PRIMROW_AWS_ACCOUNT")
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

# The wrong AWS profile stops here, before it changes the account of another project.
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
