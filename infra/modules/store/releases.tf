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
