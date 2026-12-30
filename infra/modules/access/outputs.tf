output "roles" {
  description = "The variable AWS_ROLE of each GitHub environment."
  value       = { for part, environment in local.environments : environment => aws_iam_role.github[part].arn }
}
