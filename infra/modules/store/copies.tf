# The copies of the database. The server can only add them, so a person who takes the server cannot
# delete them.

resource "aws_s3_bucket" "copies" {
  # AWS adds some characters, because all buckets of the world share one set of names.
  bucket_prefix = "${var.name}-copies-"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "copies" {
  bucket                  = aws_s3_bucket.copies.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# A file with the name of an old copy does not replace it.
resource "aws_s3_bucket_versioning" "copies" {
  bucket = aws_s3_bucket.copies.id
  versioning_configuration {
    status = "Enabled"
  }
}

# AWS hides a copy after 30 days, and deletes it 30 days later. In that time, a person can bring back a
# copy that a different file replaced.
resource "aws_s3_bucket_lifecycle_configuration" "copies" {
  bucket = aws_s3_bucket_versioning.copies.bucket
  rule {
    id     = "delete-old-copies"
    status = "Enabled"
    filter {}
    expiration {
      days = 30
    }
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

# Lightsail cannot give a role with limits to a server, so the server gets a key that can do only these things.
resource "aws_iam_user" "server" {
  name = "${var.name}-server"
}

resource "aws_iam_user_policy" "server" {
  name = "add-copies"
  user = aws_iam_user.server.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "s3:PutObject", Resource = "${aws_s3_bucket.copies.arn}/*" },
      { Effect = "Allow", Action = "cloudwatch:PutMetricData", Resource = "*", Condition = { StringEquals = { "cloudwatch:namespace" = "Primrow" } } },
      # An alarm cannot tell which store has a problem, so the server writes this email itself.
      { Effect = "Allow", Action = "sns:Publish", Resource = aws_sns_topic.alerts.arn },
      { Effect = "Allow", Action = "ssm:GetParameter", Resource = aws_ssm_parameter.release["request"].arn },
      { Effect = "Allow", Action = "ssm:PutParameter", Resource = aws_ssm_parameter.release["result"].arn },
      # The app of a merchant. Terraform does not make these parameters, because its state would keep the secret.
      { Effect = "Allow", Action = ["ssm:GetParametersByPath", "ssm:DeleteParameter"], Resource = local.app_messages },
    ]
  })
}

resource "aws_iam_access_key" "server" {
  user = aws_iam_user.server.name
}
