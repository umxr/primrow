include "root" {
  path = find_in_parent_folders("root.hcl")
}

terraform {
  source = "../modules//store"
}

inputs = {
  name = "primrow-store"
  # Only for the first start. scripts/server.sh on the server gets each later version.
  commit      = run_cmd("--terragrunt-quiet", "git", "rev-parse", "HEAD")
  domain      = get_env("PRIMROW_STORE_DOMAIN")
  # No default, because an empty value removes the DNS record, and the search then stops for all shoppers.
  dns_zone    = get_env("PRIMROW_DNS_ZONE")
  alert_email = get_env("PRIMROW_ALERT_EMAIL")
  # No default here too, because an empty value removes the mail service, and nobody can then sign in by email.
  mail_domain = get_env("PRIMROW_MAIL_DOMAIN")
}
