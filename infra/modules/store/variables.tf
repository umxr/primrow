variable "name" {
  description = "The name of the address, the copies and the alerts in AWS. The server gets the same name with -server."
  type        = string
}

variable "commit" {
  description = "The full ID of the commit for the first start. It must be on GitHub. Later, scripts/server.sh gets new versions."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.commit))
    error_message = "Give the 40 characters of a commit, and not a branch. A branch changes, and then nobody knows what runs."
  }
}

variable "domain" {
  description = "The address of Primrow, such as search.example.com."
  type        = string
  validation {
    # The start script writes it into a command.
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.domain))
    error_message = "Give a domain in small letters, such as search.example.com."
  }
}

variable "dns_zone" {
  description = "The Route 53 zone that gets the DNS record, such as example.com. Empty: the owner makes the record from the output dns_record."
  type        = string
  default     = ""
  validation {
    condition     = var.dns_zone == "" || var.domain == var.dns_zone || endswith(var.domain, ".${var.dns_zone}")
    error_message = "The domain must be in this zone."
  }
}

variable "zone" {
  description = "The availability zone. The provider must use its region."
  type        = string
  default     = "eu-west-2a"
}

variable "size" {
  description = "The Lightsail bundle. medium_3_0 has 4 GB of memory for 24 dollars each month, large_3_0 has 8 GB for 44 dollars."
  type        = string
  default     = "medium_3_0"
}

variable "alert_email" {
  description = "Gets an email when Primrow does not answer, when a store has a problem, when a night has no copy, when the disk is almost full, and when the account costs too much."
  type        = string
  validation {
    condition     = can(regex("^[^@ ]+@[^@ ]+$", var.alert_email))
    error_message = "Give an email address. A server with the data of merchants needs a person who gets the alerts."
  }
}

variable "alert_dollars" {
  description = "The monthly cost of the full AWS account that sends an email."
  type        = number
  default     = 50
}

variable "mail_domain" {
  description = "Amazon SES sends the emails with the link to sign in from this domain, such as mail.example.com. Empty: Primrow sends no emails."
  type        = string
  default     = ""
  validation {
    condition     = var.mail_domain == "" || can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.mail_domain))
    error_message = "Give a domain in small letters, such as example.com, and not an email address."
  }
  validation {
    condition     = var.mail_domain == "" || var.dns_zone == "" || var.mail_domain == var.dns_zone || endswith(var.mail_domain, ".${var.dns_zone}")
    error_message = "The mail domain must be in the DNS zone."
  }
}

variable "dkim_zone" {
  description = "The zone of Amazon SES with the keys of the emails. AWS can give a different one to a domain. The guide tells how to compare it."
  type        = string
  default     = "dkim.amazonses.com"
}
