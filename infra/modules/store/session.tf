# The role of the server in AWS Systems Manager. With it, the owner opens a terminal from their own computer,
# and port 22 stays closed. A person registers the server by hand, because Terraform would keep the
# activation code in its state, and that code lets a different computer register.

data "aws_caller_identity" "session" {}

resource "aws_iam_role" "session" {
  name = "${var.name}-session"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ssm.amazonaws.com" }
      # All AWS accounts share this service. Without the limits, it could use the role for a different account.
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.session.account_id }
        ArnEquals    = { "aws:SourceArn" = "arn:aws:ssm:${data.aws_region.server.region}:${data.aws_caller_identity.session.account_id}:*" }
      }
    }]
  })
}

# Not the policy AmazonSSMManagedInstanceCore of AWS, because it can also read all parameters of the account.
resource "aws_iam_role_policy" "session" {
  name = "open-terminal"
  role = aws_iam_role.session.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "ssm:UpdateInstanceInformation",
        "ssmmessages:CreateControlChannel",
        "ssmmessages:CreateDataChannel",
        "ssmmessages:OpenControlChannel",
        "ssmmessages:OpenDataChannel",
      ]
      # The server gets its ID only when a person registers it, so this policy cannot name it.
      Resource = "*"
    }]
  })
}
