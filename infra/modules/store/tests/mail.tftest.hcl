# Runs without an AWS account: terraform -chdir=infra/modules/store test
mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::copies" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:123456789012:primrow-store" }
  }
  mock_resource "aws_sesv2_email_identity" {
    defaults = {
      arn                     = "arn:aws:ses:eu-west-2:123456789012:identity/mail.example.com"
      region                  = "eu-west-2"
      dkim_signing_attributes = { tokens = ["one", "two", "three"] }
    }
  }
  mock_resource "aws_iam_access_key" {
    defaults = { id = "AKIAEXAMPLE", ses_smtp_password_v4 = "a+b/c=" }
  }
  mock_data "aws_route53_zone" {
    defaults = { zone_id = "Z1" }
  }
}

variables {
  name        = "primrow-store"
  commit      = "3aeffec000000000000000000000000000000001"
  domain      = "search.example.com"
  dns_zone    = "example.com"
  alert_email = "owner@example.com"
}

run "without_a_mail_domain" {
  assert {
    condition = (
      length(aws_sesv2_email_identity.mail) + length(aws_iam_user.mail) + length(aws_route53_record.mail) + length(aws_route53_record.dmarc) == 0 &&
      output.mail_records == {} && output.smtp_url == ""
    )
    error_message = "A server without emails must not get a mail service, a key or DNS records."
  }
}

run "with_a_mail_domain" {
  variables {
    mail_domain = "mail.example.com"
  }

  assert {
    condition = output.mail_records == {
      "one._domainkey.mail.example.com CNAME"   = "one.dkim.amazonses.com"
      "two._domainkey.mail.example.com CNAME"   = "two.dkim.amazonses.com"
      "three._domainkey.mail.example.com CNAME" = "three.dkim.amazonses.com"
      "bounces.mail.example.com MX"             = "10 feedback-smtp.eu-west-2.amazonses.com"
      "bounces.mail.example.com TXT"            = "v=spf1 include:amazonses.com ~all"
      "_dmarc.mail.example.com TXT"             = "v=DMARC1; p=quarantine;"
    }
    error_message = "Without these records, the emails go to the spam folder, and a different person can use the name of the domain."
  }

  assert {
    condition = {
      for record in concat(aws_route53_record.mail, aws_route53_record.dmarc) : "${record.name} ${record.type}" => one(record.records) if record.zone_id == "Z1"
    } == output.mail_records
    error_message = "Terraform must write the same records that the owner sees."
  }

  assert {
    condition = (
      aws_sesv2_email_identity_mail_from_attributes.mail[0].mail_from_domain == "bounces.mail.example.com" &&
      aws_sesv2_email_identity_mail_from_attributes.mail[0].email_identity == "mail.example.com"
    )
    error_message = "The record for SPF must be of the name that sends the emails."
  }

  assert {
    condition = jsondecode(aws_iam_user_policy.mail[0].policy).Statement == [
      { Effect = "Allow", Action = "ses:SendRawEmail", Resource = "arn:aws:ses:eu-west-2:123456789012:identity/mail.example.com" },
    ]
    error_message = "A person who takes the server can send emails from this domain, and nothing else."
  }

  assert {
    # The password can have "/", "+" and "=".
    condition     = output.smtp_url == "smtps://AKIAEXAMPLE:a%2Bb%2Fc%3D@email-smtp.eu-west-2.amazonaws.com:465"
    error_message = "The server needs an address with encryption, and with a password that a URL can have."
  }

  assert {
    condition     = !strcontains(aws_lightsail_instance.server.user_data, "AKIAEXAMPLE:a%2B")
    error_message = "The start script of the server must not have the password, because the owner writes it into the settings later."
  }
}

run "with_a_domain_at_a_different_company" {
  variables {
    mail_domain = "example.org"
    dns_zone    = ""
  }

  assert {
    condition     = length(aws_route53_record.mail) + length(aws_route53_record.dmarc) == 0 && length(output.mail_records) == 6
    error_message = "The owner makes the records by hand from the output."
  }
}

run "refuses_a_mail_domain_outside_the_zone" {
  command = plan
  variables {
    mail_domain = "example.org"
  }
  expect_failures = [var.mail_domain]
}

run "refuses_an_address_as_the_mail_domain" {
  command = plan
  variables {
    mail_domain = "primrow@example.com"
  }
  expect_failures = [var.mail_domain]
}
