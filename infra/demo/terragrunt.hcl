include "root" {
  path = find_in_parent_folders("root.hcl")
}

terraform {
  source = "../modules//server"
}

inputs = {
  name = "primrow-demo"
  # The commit of this clone. It must be on GitHub, because the server gets it from there.
  commit      = run_cmd("--terragrunt-quiet", "git", "rev-parse", "HEAD")
  domain      = get_env("PRIMROW_DEMO_DOMAIN")
  dns_zone    = get_env("PRIMROW_DNS_ZONE", "")
  alert_email = get_env("PRIMROW_ALERT_EMAIL", "")
}
