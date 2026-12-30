import type { SourceFile } from '../../../engine/src/index.ts';

/** What the editor starts with. */
export const EXAMPLE: SourceFile[] = [
  {
    path: 'main.tf',
    text: `# Orders come in over an API, wait in a queue, and a function saves them.
# Change anything: the chart follows.

resource "aws_apigatewayv2_api" "shop" {
  name          = "shop"
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "orders" {
  api_id           = aws_apigatewayv2_api.shop.id
  integration_type = "AWS_PROXY"
  integration_uri  = aws_lambda_function.take_order.invoke_arn
}

resource "aws_lambda_function" "take_order" {
  function_name = "take-order"
  role          = aws_iam_role.take_order.arn
}

resource "aws_sqs_queue" "orders" {
  name = "orders"
}

resource "aws_lambda_function" "save_order" {
  function_name = "save-order"
  role          = aws_iam_role.save_order.arn
}

resource "aws_lambda_event_source_mapping" "orders" {
  event_source_arn = aws_sqs_queue.orders.arn
  function_name    = aws_lambda_function.save_order.arn
}

resource "aws_dynamodb_table" "orders" {
  name     = "orders"
  hash_key = "id"
}
`,
  },
  {
    path: 'permissions.tf',
    text: `resource "aws_iam_role" "take_order" {
  name               = "take-order"
  assume_role_policy = data.aws_iam_policy_document.lambda.json
}

resource "aws_iam_role_policy" "take_order" {
  role = aws_iam_role.take_order.id
  policy = jsonencode({
    Statement = [{
      Effect   = "Allow"
      Action   = "sqs:SendMessage"
      Resource = aws_sqs_queue.orders.arn
    }]
  })
}

resource "aws_iam_role" "save_order" {
  name               = "save-order"
  assume_role_policy = data.aws_iam_policy_document.lambda.json
}

resource "aws_iam_role_policy" "save_order" {
  role = aws_iam_role.save_order.id
  policy = jsonencode({
    Statement = [{
      Effect   = "Allow"
      Action   = "dynamodb:PutItem"
      Resource = aws_dynamodb_table.orders.arn
    }]
  })
}

data "aws_iam_policy_document" "lambda" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}
`,
  },
];
