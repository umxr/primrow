variable "name" {
  description = "The name of the address and the alert in AWS. The server gets the same name with -server."
  type        = string
}

variable "commit" {
  description = "The full ID of the commit that the server runs. It must be on GitHub. A new commit makes a new server."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.commit))
    error_message = "Give the 40 characters of a commit, and not a branch. A branch changes, and then nobody knows what runs."
  }
}

variable "domain" {
  description = "The domain, such as example.com. Primrow gets api.example.com. The names demo and www go to the domain."
  type        = string
  validation {
    # The start script writes it into a command.
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.domain))
    error_message = "Give a domain in small letters, such as example.com."
  }
}

variable "dns_zone" {
  description = "The Route 53 zone that gets the DNS records, such as example.com. Empty: the owner makes the records from the output dns_records."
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
  description = "The Lightsail bundle. small_3_0 has 2 GB of memory for 12 dollars each month, medium_3_0 has 4 GB for 24 dollars."
  type        = string
  default     = "small_3_0"
}

variable "alert_email" {
  description = "Gets an email when Lightsail costs more than alert_dollars in a month. Empty: no alert."
  type        = string
  default     = ""
}

variable "alert_dollars" {
  type    = number
  default = 20
}
