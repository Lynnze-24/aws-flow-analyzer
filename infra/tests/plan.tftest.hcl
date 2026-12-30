# Runs the whole configuration against pretend AWS providers: no account, no cost.
#   terraform test

mock_provider "aws" {
  # the pretend values stand in for what AWS would answer
  override_during = plan

  mock_data "aws_caller_identity" {
    defaults = { account_id = "111122223333" }
  }
  mock_data "aws_cloudfront_cache_policy" {
    defaults = { id = "11111111-2222-3333-4444-555555555555" }
  }
  mock_data "aws_cloudfront_origin_request_policy" {
    defaults = { id = "11111111-2222-3333-4444-555555555555" }
  }
  mock_data "aws_cloudfront_response_headers_policy" {
    defaults = { id = "11111111-2222-3333-4444-555555555555" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111122223333:role/mock" }
  }
  mock_resource "aws_lambda_function" {
    defaults = {
      arn        = "arn:aws:lambda:ap-southeast-1:111122223333:function:mock"
      invoke_arn = "arn:aws:apigateway:ap-southeast-1:lambda:path/2015-03-31/functions/mock/invocations"
    }
  }
  mock_resource "aws_lambda_alias" {
    defaults = {
      arn        = "arn:aws:lambda:ap-southeast-1:111122223333:function:mock:live"
      invoke_arn = "arn:aws:apigateway:ap-southeast-1:lambda:path/2015-03-31/functions/mock:live/invocations"
    }
  }
  mock_resource "aws_dynamodb_table" {
    defaults = { arn = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/mock" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = {
      arn                         = "arn:aws:s3:::mock"
      bucket_regional_domain_name = "mock.s3.ap-southeast-1.amazonaws.com"
    }
  }
  mock_resource "aws_sqs_queue" {
    defaults = {
      arn = "arn:aws:sqs:ap-southeast-1:111122223333:mock"
      url = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/mock"
    }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:ap-southeast-1:111122223333:mock" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:ap-southeast-1:111122223333:log-group:mock" }
  }
  mock_resource "aws_cognito_user_pool" {
    defaults = {
      id  = "ap-southeast-1_mock"
      arn = "arn:aws:cognito-idp:ap-southeast-1:111122223333:userpool/ap-southeast-1_mock"
    }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = {
      execution_arn = "arn:aws:execute-api:ap-southeast-1:111122223333:mock"
      api_endpoint  = "https://mock.execute-api.ap-southeast-1.amazonaws.com"
    }
  }
  mock_resource "aws_cloudfront_function" {
    defaults = { arn = "arn:aws:cloudfront::111122223333:function/mock" }
  }
}

mock_provider "aws" {
  alias           = "global"
  override_during = plan

  mock_resource "aws_cloudfront_distribution" {
    defaults = {
      id          = "MOCK"
      arn         = "arn:aws:cloudfront::111122223333:distribution/MOCK"
      domain_name = "mock.cloudfront.net"
    }
  }
  mock_resource "aws_acm_certificate" {
    defaults = { arn = "arn:aws:acm:us-east-1:111122223333:certificate/11111111-2222-3333-4444-555555555555" }
  }
  mock_resource "aws_acm_certificate_validation" {
    defaults = { certificate_arn = "arn:aws:acm:us-east-1:111122223333:certificate/11111111-2222-3333-4444-555555555555" }
  }
  mock_resource "aws_wafv2_web_acl" {
    defaults = { arn = "arn:aws:wafv2:us-east-1:111122223333:global/webacl/mock/11111111-2222-3333-4444-555555555555" }
  }
}

mock_provider "random" {
  override_during = plan
  mock_resource "random_password" {
    defaults = { result = "a-secret-between-cloudfront-and-the-api" }
  }
}

variables {
  account_id   = "111122223333"
  notify_email = "someone@example.com"
}

run "the_website_and_the_api" {
  command = plan

  # sign-ins and private charts must never be kept by CloudFront, and pushes from GitHub must arrive unchanged
  assert {
    condition = alltrue([
      for b in aws_cloudfront_distribution.this.ordered_cache_behavior :
      b.target_origin_id == "api" && b.cache_policy_id == data.aws_cloudfront_cache_policy.managed["api"].id && contains(b.allowed_methods, "POST")
    ]) && toset(aws_cloudfront_distribution.this.ordered_cache_behavior[*].path_pattern) == toset(["/api/*", "/auth/*", "/webhooks/*"])
    error_message = "The API must be behind the website's address, without a cache."
  }

  assert {
    condition = anytrue([
      for o in aws_cloudfront_distribution.this.origin : o.origin_id == "api" && anytrue([for h in o.custom_header : h.name == "x-origin-key" && h.value == aws_lambda_function.api.environment[0].variables.ORIGIN_KEY])
    ])
    error_message = "CloudFront and the API must share the key that keeps everyone else out."
  }

  # buckets are closed to the public, and only this website's CloudFront reads the site
  assert {
    condition = alltrue([
      for b in [aws_s3_bucket_public_access_block.site, aws_s3_bucket_public_access_block.charts] :
      b.block_public_acls && b.block_public_policy && b.ignore_public_acls && b.restrict_public_buckets
    ]) && jsondecode(aws_s3_bucket_policy.site.policy).Statement[0].Condition.StringEquals["aws:SourceArn"] == aws_cloudfront_distribution.this.arn
    error_message = "A bucket is open."
  }

  # everyone goes through the alias, or CodeDeploy would have nothing to move
  assert {
    condition     = aws_apigatewayv2_integration.api.integration_uri == aws_lambda_alias.api.invoke_arn && aws_lambda_permission.api.qualifier == "live"
    error_message = "The website must call the version that is live."
  }

  assert {
    condition     = one(aws_codedeploy_deployment_group.api.auto_rollback_configuration).enabled && length(one(aws_codedeploy_deployment_group.api.alarm_configuration).alarms) == 1
    error_message = "A version that crashes must be taken back."
  }

  # a message may come back only after the function has certainly ended
  assert {
    condition     = aws_sqs_queue.pushes.visibility_timeout_seconds > aws_lambda_function.draw.timeout && one(aws_lambda_event_source_mapping.pushes.scaling_config).maximum_concurrency == 2
    error_message = "A push could be drawn twice, or take the assistant's share of the functions."
  }

  # no function may touch every resource, and the one that reads other people's code can't reach the accounts
  assert {
    condition = alltrue(flatten([
      for p in concat(values(aws_iam_role_policy.logs), values(aws_iam_role_policy.data), [aws_iam_role_policy.people, aws_iam_role_policy.queue, aws_iam_role_policy.stop, aws_iam_role_policy.scheduler]) :
      [for s in jsondecode(p.policy).Statement : !contains(flatten([s.Resource]), "*")]
    ])) && !strcontains(aws_iam_role_policy.data["draw"].policy, "cognito")
    error_message = "A function's permissions are too wide."
  }
}

run "the_safety_stop" {
  command = plan

  # everything off at the first cent on the card
  assert {
    condition = (
      aws_budgets_budget.stop["card"].cost_types[0].include_credit &&
      one(aws_budgets_budget.stop["card"].notification).threshold == 0.01 &&
      one(aws_budgets_budget.stop["card"].notification).threshold_type == "ABSOLUTE_VALUE"
    )
    error_message = "The safety stop must count what reaches the card, and stop at the first cent."
  }

  # and after 15 dollars of its own use, whoever pays
  assert {
    condition = (
      !aws_budgets_budget.stop["share"].cost_types[0].include_credit &&
      one(aws_budgets_budget.stop["share"].notification).threshold == 15 &&
      one(aws_budgets_budget.stop["share"].cost_filter).values == tolist(["user:project$aws-flow-analyzer"]) &&
      aws_scheduler_schedule.credits_end.schedule_expression == "at(2027-12-20T00:00:00)"
    )
    error_message = "The safety stop must act on this app's own share, and before the credits end."
  }

  assert {
    condition = (
      alltrue([for b in aws_budgets_budget.stop : length(one(b.notification).subscriber_sns_topic_arns) == 1]) &&
      aws_lambda_function.stop.environment[0].variables.FUNCTIONS == "aws-flow-analyzer-api,aws-flow-analyzer-draw"
    )
    error_message = "Every budget must reach the stop, and the stop must switch off both functions."
  }
}

run "on_the_free_plan" {
  command = plan
  assert {
    condition     = length(aws_pricingplanmanager_subscription.free) == 1 && aws_cloudfront_distribution.this.web_acl_id == aws_wafv2_web_acl.site[0].arn && aws_lambda_function.stop.environment[0].variables.DISTRIBUTION == ""
    error_message = "The Free plan needs the firewall, and leaves nothing to stop."
  }
}

run "paid_by_use" {
  command = plan
  variables {
    free_plan = false
  }
  assert {
    condition     = length(aws_wafv2_web_acl.site) == 0 && aws_cloudfront_distribution.this.web_acl_id == null && aws_lambda_function.stop.environment[0].variables.DISTRIBUTION == "MOCK"
    error_message = "Without the plan there must be no firewall to pay for, and the stop must close the website."
  }
}
