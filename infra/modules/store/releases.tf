# GitHub Actions writes the version that the owner approved into `request`. The server reads it each minute
# with scripts/server.sh, and writes `result`. So GitHub needs no access to the server.
resource "aws_ssm_parameter" "release" {
  for_each = toset(["request", "result"])
  # infra/access and infra/store/release.sh have the same names.
  name  = "/${var.name}/${each.key}"
  type  = "String"
  value = "none"
  lifecycle {
    ignore_changes = [value]
  }
}

# infra/store/add-app.sh writes the Shopify app of a merchant below this path, and scripts/server.sh takes and
# deletes it. AWS compares the right to read with the path, and the right to delete with the full name.
locals {
  app_path     = "arn:aws:ssm:${data.aws_region.server.region}:${data.aws_caller_identity.session.account_id}:parameter/${var.name}/app"
  app_messages = [local.app_path, "${local.app_path}/*"]
}
