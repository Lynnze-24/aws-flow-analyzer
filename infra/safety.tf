# The safety stop keeps the card at zero. It switches the app off, with an email, when
#   - the app has used its share of the credits,
#   - a charge would reach the card that the credits don't cover, or
#   - the credits are about to expire.
# AWS updates these sums only every 8 to 12 hours, so the limits in api/src/limits.ts are what keeps a single day small.

locals {
  budgets = {
    # the full price of everything this app used, which is what the credits pay. It needs the tag `project` to be a cost
    # allocation tag, switched on once in the billing settings of the management account.
    share = { limit = var.budget.total_usd, unit = "CUSTOM", credits = false, tag = ["user:project$aws-flow-analyzer"] }
    # what is left to pay for the whole account, after credits
    card = { limit = var.budget.card_usd, unit = "MONTHLY", credits = true, tag = [] }
  }
}

resource "aws_budgets_budget" "stop" {
  for_each          = local.budgets
  name              = "${local.name}-${each.key}"
  budget_type       = "COST"
  limit_amount      = tostring(max(1, each.value.limit))
  limit_unit        = "USD"
  time_unit         = each.value.unit
  time_period_start = each.value.unit == "CUSTOM" ? "${var.budget.from}_00:00" : null
  time_period_end   = each.value.unit == "CUSTOM" ? "${var.budget.until}_00:00" : null

  cost_types {
    include_credit = each.value.credits
    include_refund = each.value.credits
  }

  dynamic "cost_filter" {
    for_each = each.value.tag
    content {
      name   = "TagKeyValue"
      values = [cost_filter.value]
    }
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = each.value.limit
    threshold_type             = "ABSOLUTE_VALUE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.notify_email]
    subscriber_sns_topic_arns  = [aws_sns_topic.stop.arn]
  }

  # AWS tests the topic when the budget is created
  depends_on = [aws_sns_topic_policy.stop, aws_sns_topic_subscription.stop]
}

resource "aws_sns_topic" "stop" {
  name = "${local.name}-stop"
}

resource "aws_sns_topic_policy" "stop" {
  arn = aws_sns_topic.stop.arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sns:Publish"
      Principal = { Service = "budgets.amazonaws.com" }
      Resource  = aws_sns_topic.stop.arn
      Condition = {
        StringEquals = { "aws:SourceAccount" = local.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:budgets::${local.account_id}:*" }
      }
    }]
  })
}

resource "aws_sns_topic_subscription" "stop" {
  topic_arn  = aws_sns_topic.stop.arn
  protocol   = "lambda"
  endpoint   = aws_lambda_function.stop.arn
  depends_on = [aws_lambda_permission.stop]
}

resource "aws_lambda_permission" "stop" {
  statement_id  = "budget-topic"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.stop.function_name
  principal     = "sns.amazonaws.com"
  source_arn    = aws_sns_topic.stop.arn
}

resource "aws_iam_role_policy" "stop" {
  name = "switch-off"
  role = aws_iam_role.function["stop"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "lambda:PutFunctionConcurrency"
        Resource = [aws_lambda_function.api.arn, aws_lambda_function.draw.arn]
      },
      {
        Effect   = "Allow"
        Action   = ["cloudfront:GetDistributionConfig", "cloudfront:UpdateDistribution"]
        Resource = aws_cloudfront_distribution.this.arn
      },
    ]
  })
}

resource "aws_lambda_function" "stop" {
  function_name    = "${local.name}-stop"
  role             = aws_iam_role.function["stop"].arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.function["stop"].output_path
  source_code_hash = data.archive_file.function["stop"].output_base64sha256
  memory_size      = 256
  timeout          = 60

  environment {
    variables = {
      FUNCTIONS = join(",", [aws_lambda_function.api.function_name, aws_lambda_function.draw.function_name])
      # on the Free plan the website itself costs nothing, so it can stay
      DISTRIBUTION = var.free_plan ? "" : aws_cloudfront_distribution.this.id
    }
  }

  depends_on = [aws_iam_role_policy.logs]
}

resource "aws_scheduler_schedule" "credits_end" {
  name                = "${local.name}-credits-end"
  schedule_expression = "at(${var.budget.stop_at})"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.stop.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ reason = "credits-end" })
  }

  depends_on = [aws_iam_role_policy.scheduler]
}

resource "aws_iam_role" "scheduler" {
  name = "${local.name}-scheduler"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "scheduler.amazonaws.com" }
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  name = "run-the-stop"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "lambda:InvokeFunction"
      Resource = aws_lambda_function.stop.arn
    }]
  })
}
