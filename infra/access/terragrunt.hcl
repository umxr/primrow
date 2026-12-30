# Lets GitHub Actions release the demo and the store server. A person applies this one time. See infra/README.md.
include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

terraform {
  source = "../modules//access"
}

locals {
  demo = "primrow-demo"
}

inputs = {
  name         = local.demo
  store        = "primrow-store"
  subject      = get_env("PRIMROW_GITHUB_SUBJECT")
  state_bucket = include.root.remote_state.config.bucket
  state_key    = "demo/terraform.tfstate"
  address_arn = run_cmd("--terragrunt-quiet", "aws", "lightsail", "get-static-ip", "--region", include.root.locals.region,
  "--static-ip-name", local.demo, "--query", "staticIp.arn", "--output", "text")
}
