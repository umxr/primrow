# The emails with the link to sign in outside of the Shopify admin. Without `mail_domain`, none of this
# exists, and people can use Primrow only in the Shopify admin.

locals {
  mail_count = var.mail_domain == "" ? 0 : 1
  # Amazon SES needs a name for the emails that come back, and nothing else can use this name.
  bounces = "bounces.${var.mail_domain}"
  # A list and not a map, because Terraform must know the number of the records before AWS makes the keys.
  mail_records = var.mail_domain == "" ? [] : concat(
    [
      for at in range(3) : {
        name  = "${aws_sesv2_email_identity.mail[0].dkim_signing_attributes[0].tokens[at]}._domainkey.${var.mail_domain}"
        type  = "CNAME"
        value = "${aws_sesv2_email_identity.mail[0].dkim_signing_attributes[0].tokens[at]}.${var.dkim_zone}"
      }
    ],
    [
      { name = local.bounces, type = "MX", value = "10 feedback-smtp.${aws_sesv2_email_identity.mail[0].region}.amazonses.com" },
      { name = local.bounces, type = "TXT", value = "v=spf1 include:amazonses.com ~all" },
    ],
  )
  # An email with a link to sign in is a good target for a false sender, so it goes to the spam folder.
  dmarc = { name = "_dmarc.${var.mail_domain}", type = "TXT", value = "v=DMARC1; p=quarantine;" }
}

resource "aws_sesv2_email_identity" "mail" {
  count          = local.mail_count
  email_identity = var.mail_domain
  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

resource "aws_sesv2_email_identity_mail_from_attributes" "mail" {
  count            = local.mail_count
  email_identity   = aws_sesv2_email_identity.mail[0].email_identity
  mail_from_domain = local.bounces
}

resource "aws_route53_record" "mail" {
  count   = var.dns_zone == "" ? 0 : length(local.mail_records)
  zone_id = data.aws_route53_zone.server[0].zone_id
  name    = local.mail_records[count.index].name
  type    = local.mail_records[count.index].type
  ttl     = 300
  records = [local.mail_records[count.index].value]
}

resource "aws_route53_record" "dmarc" {
  count   = var.dns_zone == "" ? 0 : local.mail_count
  zone_id = data.aws_route53_zone.server[0].zone_id
  name    = local.dmarc.name
  type    = local.dmarc.type
  ttl     = 300
  records = [local.dmarc.value]
  lifecycle {
    # The owner can write a stronger rule, or an address for reports.
    ignore_changes = [records, ttl]
  }
}

# Not the user of the copies, so that the owner can change one key without the other.
resource "aws_iam_user" "mail" {
  count = local.mail_count
  name  = "${var.name}-mail"
}

resource "aws_iam_user_policy" "mail" {
  count = local.mail_count
  name  = "send-emails"
  user  = aws_iam_user.mail[0].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "ses:SendRawEmail", Resource = aws_sesv2_email_identity.mail[0].arn },
    ]
  })
}

resource "aws_iam_access_key" "mail" {
  count = local.mail_count
  user  = aws_iam_user.mail[0].name
}
