variable "name" {
  description = "The name of the demo in AWS. Its server has the tag `server` with this name."
  type        = string
}

variable "store" {
  description = "The name of the store server in AWS, as in infra/store/terragrunt.hcl."
  type        = string
}

variable "subject" {
  description = "How GitHub names the repository in its tokens: repo:owner@id/repository@id. `gh api repos/<owner>/<repository>/actions/oidc/customization/sub` shows it."
  type        = string
  validation {
    condition     = can(regex("^repo:[^*?:]+$", var.subject))
    error_message = "Give one repository without a pattern. A pattern lets other repositories in."
  }
}

variable "address_arn" {
  description = "The ARN of the fixed address of the demo. Terraform cannot give it a tag."
  type        = string
  validation {
    condition     = can(regex("^arn:aws:lightsail:[a-z0-9-]+:[0-9]{12}:StaticIp/[0-9a-f-]+$", var.address_arn))
    error_message = "Give the full ARN of one address."
  }
}

variable "state_bucket" {
  description = "The bucket with the Terraform state."
  type        = string
}

variable "state_key" {
  description = "The state of the demo in this bucket."
  type        = string
}
