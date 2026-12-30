# Three functions: api answers the website and GitHub, draw makes the charts, stop is the emergency stop (safety.tf).

locals {
  functions = toset(["api", "draw", "stop"])

  # The GitHub App and the Google client, put there by `npm run setup`; see the README. Not under the name of the
  # project, because AWS keeps parameter names that start with "aws" for itself.
  secrets = { for s in ["github", "google"] : s => "/flow-analyzer/${s}" }

  common_env = {
    SITE             = "https://${var.domain}"
    SHOWCASE         = var.showcase_repository
    TABLE            = aws_dynamodb_table.store.name
    BUCKET           = aws_s3_bucket.charts.id
    QUEUE            = aws_sqs_queue.pushes.url
    USER_POOL        = aws_cognito_user_pool.people.id
    USER_POOL_CLIENT = aws_cognito_user_pool_client.api.id
    GITHUB_PARAMETER = local.secrets.github
    GOOGLE_PARAMETER = local.secrets.google
  }
}

data "archive_file" "function" {
  for_each         = local.functions
  type             = "zip"
  source_dir       = "${path.module}/../dist/${each.key}"
  output_path      = "${path.module}/.build/${each.key}.zip"
  output_file_mode = "0644"
}

resource "aws_cloudwatch_log_group" "function" {
  for_each          = local.functions
  name              = "/aws/lambda/${local.name}-${each.key}"
  retention_in_days = 14
}

resource "aws_iam_role" "function" {
  for_each = local.functions
  name     = "${local.name}-${each.key}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy" "logs" {
  for_each = local.functions
  name     = "logs"
  role     = aws_iam_role.function[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource = "${aws_cloudwatch_log_group.function[each.key].arn}:*"
    }]
  })
}

# api and draw work with the same data
resource "aws_iam_role_policy" "data" {
  for_each = toset(["api", "draw"])
  name     = "data"
  role     = aws_iam_role.function[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query"]
        Resource = aws_dynamodb_table.store.arn
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.charts.arn}/charts/*"
      },
      {
        # without it, a chart that is gone looks like one that is forbidden
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.charts.arn
      },
      {
        Effect   = "Allow"
        Action   = "ssm:GetParameters"
        Resource = [for name in values(local.secrets) : "arn:aws:ssm:${var.region}:${local.account_id}:parameter${name}"]
      },
      {
        Effect   = "Allow"
        Action   = "sqs:SendMessage"
        Resource = aws_sqs_queue.pushes.arn
      },
    ]
  })
}

resource "aws_iam_role_policy" "people" {
  name = "people"
  role = aws_iam_role.function["api"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["cognito-idp:AdminInitiateAuth", "cognito-idp:AdminDeleteUser"]
      Resource = aws_cognito_user_pool.people.arn
    }]
  })
}

resource "aws_iam_role_policy" "queue" {
  name = "queue"
  role = aws_iam_role.function["draw"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
      Resource = aws_sqs_queue.pushes.arn
    }]
  })
}

resource "aws_lambda_function" "api" {
  function_name    = "${local.name}-api"
  publish          = true # every change becomes a numbered version, see deploy.tf
  role             = aws_iam_role.function["api"].arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.function["api"].output_path
  source_code_hash = data.archive_file.function["api"].output_base64sha256
  memory_size      = 512
  timeout          = 28 # API Gateway waits 30 seconds at most

  environment {
    variables = merge(local.common_env, { ORIGIN_KEY = random_password.origin_key.result })
  }

  depends_on = [aws_iam_role_policy.logs, aws_iam_role_policy.data, aws_iam_role_policy.people]
}

# Pushes wait here, so that many at once are drawn one after another.
resource "aws_sqs_queue" "pushes" {
  name                       = "${local.name}-pushes"
  visibility_timeout_seconds = 180
  message_retention_seconds  = 3600 # the website calls a chart failed after an hour
  sqs_managed_sse_enabled    = true
}

resource "aws_lambda_function" "draw" {
  function_name    = "${local.name}-draw"
  role             = aws_iam_role.function["draw"].arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.function["draw"].output_path
  source_code_hash = data.archive_file.function["draw"].output_base64sha256
  memory_size      = 1024
  timeout          = 120

  environment {
    variables = merge(local.common_env, { TRIES = "3" })
  }

  depends_on = [aws_iam_role_policy.logs, aws_iam_role_policy.data, aws_iam_role_policy.queue]
}

resource "aws_lambda_event_source_mapping" "pushes" {
  event_source_arn = aws_sqs_queue.pushes.arn
  function_name    = aws_lambda_function.draw.arn
  batch_size       = 1
  # the account runs few functions at once, and the assistant needs its share
  scaling_config {
    maximum_concurrency = 2
  }
}
