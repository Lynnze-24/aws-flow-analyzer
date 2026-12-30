# The website: files in S3 and the API, both behind one CloudFront address.
#
# Everything here also works on CloudFront's Free plan: at most five paths, and only policies that AWS offers ready-made.

resource "aws_s3_bucket" "site" {
  bucket = "${local.name}-site-${local.suffix}"
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket                  = aws_s3_bucket.site.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "s3:GetObject"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Resource  = "${aws_s3_bucket.site.arn}/*"
      Condition = { StringEquals = { "aws:SourceArn" = aws_cloudfront_distribution.this.arn } }
    }]
  })
}

resource "aws_acm_certificate" "site" {
  provider          = aws.global
  domain_name       = var.domain
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

# Waits until the record from the output `certificate_record` is in the DNS of the domain, which is not in AWS.
resource "aws_acm_certificate_validation" "site" {
  provider        = aws.global
  certificate_arn = aws_acm_certificate.site.arn
}

resource "aws_cloudfront_origin_access_control" "site" {
  name                              = "${local.name}-site"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Pages like /projects are all the same file.
resource "aws_cloudfront_function" "pages" {
  name    = "${local.name}-pages"
  runtime = "cloudfront-js-2.0"
  code    = <<-EOT
    function handler(event) {
      var request = event.request;
      if (!/\.[a-z0-9]+$/i.test(request.uri)) request.uri = '/index.html';
      return request;
    }
  EOT
}

# Tells the API who is asking. A value that the visitor sends is overwritten.
resource "aws_cloudfront_function" "visitor" {
  name    = "${local.name}-visitor"
  runtime = "cloudfront-js-2.0"
  code    = <<-EOT
    function handler(event) {
      event.request.headers['x-viewer-ip'] = { value: event.viewer.ip };
      return event.request;
    }
  EOT
}

# Only CloudFront knows this, so nobody can go around it to the API.
resource "random_password" "origin_key" {
  length  = 40
  special = false
}

data "aws_cloudfront_cache_policy" "managed" {
  for_each = { files = "Managed-CachingOptimized", api = "Managed-CachingDisabled" }
  name     = each.value
}

data "aws_cloudfront_origin_request_policy" "api" {
  name = "Managed-AllViewerExceptHostHeader"
}

data "aws_cloudfront_response_headers_policy" "security" {
  name = "Managed-SecurityHeadersPolicy"
}

resource "aws_cloudfront_distribution" "this" {
  provider            = aws.global
  comment             = local.name
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  aliases             = [var.domain]
  default_root_object = "index.html"
  web_acl_id          = var.free_plan ? aws_wafv2_web_acl.site[0].arn : null

  origin {
    origin_id                = "site"
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  origin {
    origin_id   = "api"
    domain_name = trimprefix(aws_apigatewayv2_api.this.api_endpoint, "https://")
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
    custom_header {
      name  = "x-origin-key"
      value = random_password.origin_key.result
    }
  }

  default_cache_behavior {
    target_origin_id           = "site"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.managed["files"].id
    response_headers_policy_id = data.aws_cloudfront_response_headers_policy.security.id
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.pages.arn
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = ["/api/*", "/auth/*", "/webhooks/*"]
    content {
      path_pattern               = ordered_cache_behavior.value
      target_origin_id           = "api"
      viewer_protocol_policy     = "https-only"
      allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = data.aws_cloudfront_cache_policy.managed["api"].id
      origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.api.id
      response_headers_policy_id = data.aws_cloudfront_response_headers_policy.security.id
      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.visitor.arn
      }
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.site.certificate_arn
    minimum_protocol_version = "TLSv1.2_2021"
    ssl_support_method       = "sni-only"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
}

# ---- The Free plan. It needs a firewall, and pays for it.

resource "aws_wafv2_web_acl" "site" {
  count    = var.free_plan ? 1 : 0
  provider = aws.global
  name     = local.name
  scope    = "CLOUDFRONT"

  default_action {
    allow {}
  }

  rule {
    name     = "too-many-requests"
    priority = 1
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit              = 2000 # in five minutes, from one address
        aggregate_key_type = "IP"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = false
      metric_name                = "too-many-requests"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = false
    metric_name                = local.name
    sampled_requests_enabled   = true
  }
}

# Not with the role from ../pipeline: AWS looks at the past traffic first, which that role may not read.
resource "aws_pricingplanmanager_subscription" "free" {
  count         = var.free_plan ? 1 : 0
  plan_family   = "CloudFront"
  plan_tier     = "FREE"
  resource_arns = [aws_cloudfront_distribution.this.arn, aws_wafv2_web_acl.site[0].arn]
}

output "certificate_record" {
  description = "Add this to the DNS of the domain, once, before the rest can be created."
  value       = [for r in aws_acm_certificate.site.domain_validation_options : "${r.resource_record_name} ${r.resource_record_type} ${r.resource_record_value}"]
}

output "site_record" {
  description = "Where the domain points to."
  value       = "${var.domain} CNAME ${aws_cloudfront_distribution.this.domain_name}"
}

output "site_bucket" {
  description = "Where the website goes, see ../buildspec.yml."
  value       = aws_s3_bucket.site.id
}
