variable "account_id" {
  description = "The 12-digit ID of the AWS account. Terraform refuses to touch any other account."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "The account ID is 12 digits, without dashes."
  }
}

variable "aws_profile" {
  description = "Name of the AWS sign-in on this computer. Empty in the pipeline, which has its own role."
  type        = string
  default     = "aung-assistant"
}

variable "website_role" {
  description = "The role from ../pipeline for the certificate and CloudFront, when applying by hand. Empty in the pipeline."
  type        = string
  default     = ""
}

variable "region" {
  description = "Singapore, next to the assistant."
  type        = string
  default     = "ap-southeast-1"
}

variable "domain" {
  description = "The address of the website."
  type        = string
  default     = "flow.astrids.dev"
}

variable "notify_email" {
  description = "Where spending alerts go."
  type        = string
}

variable "showcase_repository" {
  description = "The public repository whose chart is on the front page."
  type        = string
  default     = "Lynnze-24/aung-assistant"
}

variable "free_plan" {
  description = "Puts CloudFront on its Free plan, which has no charge for traffic however much there is. AWS doesn't accept every account; without it, CloudFront is paid by use, after 1 TB and 10 million requests a month that are free."
  type        = bool
  default     = true
}

variable "budget" {
  description = "The app is switched off when its own use, before credits, passes total_usd, when more than card_usd would reach the card, or at stop_at (UTC), before the credits end."
  type = object({
    from      = optional(string, "2026-12-01")
    until     = optional(string, "2027-12-25")
    stop_at   = optional(string, "2027-12-20T00:00:00")
    total_usd = optional(number, 15)
    card_usd  = optional(number, 0.01)
  })
  default = {}
}
