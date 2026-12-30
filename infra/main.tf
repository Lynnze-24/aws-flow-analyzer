terraform {
  required_version = ">= 1.11"

  # the bucket comes from ../pipeline; its name is given to `terraform init`, see the README
  backend "s3" {
    key          = "infra/terraform.tfstate"
    use_lockfile = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }
}

# allowed_account_ids stops a deploy into any other account this computer can sign in to.
provider "aws" {
  region              = var.region
  profile             = var.aws_profile == "" ? null : var.aws_profile
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = { project = local.name }
  }
}

# CloudFront takes its certificate and its firewall from this region only.
provider "aws" {
  alias               = "global"
  region              = "us-east-1"
  profile             = var.aws_profile == "" ? null : var.aws_profile
  allowed_account_ids = [var.account_id]
  dynamic "assume_role" {
    for_each = var.website_role == "" ? [] : [var.website_role]
    content {
      role_arn = assume_role.value
    }
  }
  default_tags {
    tags = { project = local.name }
  }
}

data "aws_caller_identity" "me" {}

locals {
  name       = "aws-flow-analyzer"
  account_id = data.aws_caller_identity.me.account_id
  # bucket names are shared by all AWS customers, so these get a short suffix
  suffix = substr(sha256("${local.name}${local.account_id}"), 0, 8)
}

# Accounts, sessions, projects, the list of charts, and counters. Old sessions and counters delete themselves.
resource "aws_dynamodb_table" "store" {
  name                        = local.name
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "pk"
  range_key                   = "sk"
  deletion_protection_enabled = true

  attribute {
    name = "pk"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }

  lifecycle {
    prevent_destroy = true
  }
}

# The charts, each with the Terraform code it was drawn from.
resource "aws_s3_bucket" "charts" {
  bucket = "${local.name}-charts-${local.suffix}"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "charts" {
  bucket                  = aws_s3_bucket.charts.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
