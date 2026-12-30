# The pipeline: a push to main on GitHub starts CodeBuild, which tests, builds and deploys (see ../buildspec.yml).
# It is a separate setup, applied by hand, so the pipeline can't change its own permissions.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }
}

provider "aws" {
  region              = var.region
  profile             = var.aws_profile
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = { project = local.name }
  }
}

variable "account_id" {
  description = "The 12-digit ID of the AWS account. Terraform refuses to touch any other account."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "The account ID is 12 digits, without dashes."
  }
}

variable "notify_email" {
  description = "Where spending alerts go. The pipeline hands it to ../infra."
  type        = string
}

variable "aws_profile" {
  description = "Name of the AWS sign-in on this computer."
  type        = string
  default     = "aung-assistant"
}

variable "admin_role" {
  description = "The role of the administrator who applies this by hand. From: aws iam get-role --role-name NAME --query Role.Arn"
  type        = string
  validation {
    condition     = can(regex("^arn:aws:iam::[0-9]{12}:role/[^*?]+$", var.admin_role))
    error_message = "This is the ARN of one role, without wildcards."
  }
}

variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "github_repository" {
  description = "owner/name. It has to be public, because CodeBuild downloads it without signing in."
  type        = string
  default     = "Lynnze-24/aws-flow-analyzer"
}

variable "github_subject" {
  description = "How GitHub names the repository when it signs in to AWS. The numbers stay the same for good, so nobody can take over by reusing the name. From: gh api repos/OWNER/NAME/actions/oidc/customization/sub --jq .sub_claim_prefix"
  type        = string
  validation {
    condition     = can(regex("^repo:[^*?/@]+@[0-9]+/[^*?/@]+@[0-9]+$", var.github_subject))
    error_message = "This looks like repo:OWNER@123/NAME@456, without wildcards."
  }
}

locals {
  name = "aws-flow-analyzer"
  # What ../infra creates. The names are written out, because this setup comes first.
  regional = "${var.region}:${var.account_id}"
  function = "arn:aws:lambda:${local.regional}:function:${local.name}"
  role     = "arn:aws:iam::${var.account_id}:role/${local.name}"
  suffix   = substr(sha256("${local.name}${var.account_id}"), 0, 8)
  site     = "arn:aws:s3:::${local.name}-site-${local.suffix}"
  charts   = "arn:aws:s3:::${local.name}-charts-${local.suffix}"
}

# ---- Terraform's list of what ../infra created. Older copies are kept for 90 days.

resource "aws_s3_bucket" "state" {
  # bucket names are shared by all AWS customers, so this one gets a short suffix
  bucket = "${local.name}-state-${local.suffix}"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "state" {
  bucket = aws_s3_bucket_versioning.state.id
  rule {
    id     = "old-copies"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 90
    }
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# ---- Settings that don't belong in a public repository.

resource "aws_ssm_parameter" "setting" {
  for_each = {
    account-id   = var.account_id
    notify-email = var.notify_email
  }
  name  = "/flow-analyzer/${each.key}" # AWS keeps names that start with "aws" for itself
  type  = "String"
  value = each.value
}

# ---- GitHub signs in for one run at a time. There is no AWS key to store or leak.

# It is there once for the whole account; the assistant's pipeline created it.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

resource "aws_iam_role" "github" {
  name = "${local.name}-github"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = data.aws_iam_openid_connect_provider.github.arn }
      # only main: a pull request or a copy of the repository can't sign in
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = "${var.github_subject}:ref:refs/heads/main"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "github" {
  name = "start-a-build"
  role = aws_iam_role.github.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["codebuild:StartBuild", "codebuild:BatchGetBuilds"]
      Resource = aws_codebuild_project.this.arn
    }]
  })
}

# ---- CodeBuild

resource "aws_cloudwatch_log_group" "build" {
  name              = "/aws/codebuild/${local.name}"
  retention_in_days = 14
}

resource "aws_codebuild_project" "this" {
  name          = local.name
  description   = "Tests, builds and deploys the website and its API after a push to main"
  service_role  = aws_iam_role.build.arn
  build_timeout = 30

  source {
    type      = "GITHUB"
    location  = "https://github.com/${var.github_repository}.git"
    buildspec = "buildspec.yml"
  }

  artifacts {
    type = "NO_ARTIFACTS"
  }

  # the smallest machine: its first 100 minutes a month are free
  environment {
    type         = "ARM_CONTAINER"
    compute_type = "BUILD_GENERAL1_SMALL"
    image        = "aws/codebuild/amazonlinux-aarch64-standard:4.0"
    environment_variable {
      name  = "STATE_BUCKET"
      value = aws_s3_bucket.state.id
    }
  }

  logs_config {
    cloudwatch_logs {
      group_name = aws_cloudwatch_log_group.build.name
    }
  }

  depends_on = [aws_iam_role_policy.build]
}

resource "aws_iam_role" "build" {
  name = "${local.name}-build"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "codebuild.amazonaws.com" }
      Condition = { StringEquals = { "aws:SourceAccount" = var.account_id } }
    }]
  })
}

# Terraform reads everything it manages before each deploy, so the role may look at all of it, except the charts and the
# table, which hold what people keep here. It may change only what scripts/check-plan.mjs lets through: no permissions,
# no budgets, no data, no accounts, and not the safety stop.
resource "aws_iam_role_policy" "build" {
  for_each = {
    read = [
      {
        Action   = ["lambda:Get*", "lambda:List*"]
        Resource = ["${local.function}-*", "arn:aws:lambda:${local.regional}:event-source-mapping:*"]
      },
      {
        Action   = ["iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies"]
        Resource = ["${local.role}-*"]
      },
      {
        Action   = ["dynamodb:DescribeTable", "dynamodb:DescribeContinuousBackups", "dynamodb:DescribeTimeToLive", "dynamodb:ListTagsOfResource"]
        Resource = ["arn:aws:dynamodb:${local.regional}:table/${local.name}"]
      },
      {
        # the settings of the buckets, not what is in them
        Action = [
          "s3:ListBucket", "s3:GetBucket*", "s3:GetAccelerateConfiguration", "s3:GetEncryptionConfiguration", "s3:GetLifecycleConfiguration",
          "s3:GetReplicationConfiguration", "s3:ListTagsForResource",
        ]
        Resource = [local.site, local.charts]
      },
      {
        Action   = ["cognito-idp:DescribeUserPool", "cognito-idp:DescribeUserPoolClient", "cognito-idp:GetUserPoolMfaConfig", "cognito-idp:ListTagsForResource"]
        Resource = ["arn:aws:cognito-idp:${local.regional}:userpool/*"]
      },
      {
        Action   = ["sqs:GetQueueAttributes", "sqs:GetQueueUrl", "sqs:ListQueueTags"]
        Resource = ["arn:aws:sqs:${local.regional}:${local.name}-*"]
      },
      {
        Action   = ["sns:GetTopicAttributes", "sns:GetSubscriptionAttributes", "sns:ListSubscriptionsByTopic", "sns:ListTagsForResource"]
        Resource = ["arn:aws:sns:${local.regional}:${local.name}-*"]
      },
      {
        Action   = ["budgets:ViewBudget", "budgets:ListTagsForResource"]
        Resource = ["arn:aws:budgets::${var.account_id}:budget/${local.name}-*"]
      },
      {
        Action   = ["scheduler:GetSchedule", "scheduler:ListTagsForResource"]
        Resource = ["arn:aws:scheduler:${local.regional}:schedule/default/${local.name}-*"]
      },
      {
        Action   = ["logs:DescribeLogGroups", "logs:ListTagsForResource"]
        Resource = ["arn:aws:logs:${local.regional}:log-group:*"]
      },
      {
        Action   = ["cloudwatch:DescribeAlarms", "cloudwatch:ListTagsForResource"]
        Resource = ["arn:aws:cloudwatch:${local.regional}:alarm:*"]
      },
      {
        # the certificate and the firewall of CloudFront are in this region
        Action   = ["acm:DescribeCertificate", "acm:GetCertificate", "acm:ListTagsForCertificate", "wafv2:GetWebACL", "wafv2:ListTagsForResource"]
        Resource = ["arn:aws:acm:us-east-1:${var.account_id}:certificate/*", "arn:aws:wafv2:us-east-1:${var.account_id}:global/webacl/${local.name}/*"]
      },
      {
        # most of these can't be limited to one item
        Action   = ["cloudfront:Get*", "cloudfront:List*", "cloudfront:DescribeFunction", "pricingplanmanager:Get*", "pricingplanmanager:List*"]
        Resource = ["*"]
      },
    ]

    deploy = [
      {
        Action   = ["lambda:UpdateFunctionCode", "lambda:UpdateFunctionConfiguration", "lambda:PublishVersion"]
        Resource = ["${local.function}-api", "${local.function}-draw"]
      },
      {
        Action    = ["iam:PassRole"]
        Resource  = ["${local.role}-api", "${local.role}-draw"]
        Condition = { StringEquals = { "iam:PassedToService" = ["lambda.amazonaws.com"] } }
      },
      {
        Action   = ["codedeploy:Get*", "codedeploy:ListTagsForResource", "codedeploy:CreateDeployment", "codedeploy:RegisterApplicationRevision"]
        Resource = ["arn:aws:codedeploy:${local.regional}:*:${local.name}", "arn:aws:codedeploy:${local.regional}:*:${local.name}/*", "arn:aws:codedeploy:${local.regional}:deploymentconfig:*"]
      },
      {
        Action   = ["apigateway:GET", "apigateway:PATCH"]
        Resource = ["arn:aws:apigateway:${var.region}::/apis/*"]
      },
      {
        Action   = ["apigateway:POST", "apigateway:DELETE"]
        Resource = ["arn:aws:apigateway:${var.region}::/apis/*/routes", "arn:aws:apigateway:${var.region}::/apis/*/routes/*"]
      },
      {
        # the website, and the chart on its front page
        Action   = ["s3:PutObject"]
        Resource = ["${local.site}/*"]
      },
      {
        Action   = ["lambda:InvokeFunction"]
        Resource = ["${local.function}-draw"]
      },
    ]

    build = [
      {
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.build.arn}:*"]
      },
      {
        Action   = ["ssm:GetParameters"]
        Resource = [for setting in aws_ssm_parameter.setting : setting.arn]
      },
      {
        Action   = ["s3:ListBucket"]
        Resource = [aws_s3_bucket.state.arn]
      },
      {
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = ["${aws_s3_bucket.state.arn}/infra/*"]
      },
      {
        # frees the lock that keeps two deploys apart; the list itself can't be deleted
        Action   = ["s3:DeleteObject"]
        Resource = ["${aws_s3_bucket.state.arn}/infra/*.tflock"]
      },
    ]
  }

  name = each.key
  role = aws_iam_role.build.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [for s in each.value : merge({ Effect = "Allow" }, s)]
  })
}

# ---- For applying ../infra by hand. AWS gives no certificate to someone who signed in with `aws login`, because that
# sign-in can't pass on the use of the encryption key. This role can. Only the administrator can take it, not the pipeline.

resource "aws_iam_role" "website" {
  name = "${local.name}-website"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { AWS = var.admin_role }
    }]
  })
}

resource "aws_iam_role_policy" "website" {
  name = "certificate-and-cloudfront"
  role = aws_iam_role.website.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["acm:*", "cloudfront:*", "wafv2:*", "pricingplanmanager:*"]
        Resource = "*"
      },
      {
        # the key only through these two services, never directly
        Effect    = "Allow"
        Action    = ["kms:CreateGrant", "kms:DescribeKey", "kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*"]
        Resource  = "*"
        Condition = { StringEquals = { "kms:ViaService" = ["acm.us-east-1.amazonaws.com", "cloudfront.amazonaws.com"] } }
      },
    ]
  })
}

output "website_role" {
  description = "Put this into ../infra/terraform.tfvars as website_role."
  value       = aws_iam_role.website.arn
}

output "state_bucket" {
  description = "Where ../infra keeps Terraform's list: terraform init -backend-config=bucket=..."
  value       = aws_s3_bucket.state.id
}

output "github_role" {
  description = "Save this in GitHub as the secret AWS_ROLE."
  value       = aws_iam_role.github.arn
}
