# AWS WAF on the UniRise API's load balancer only (2026-12-02, paid: about $10 a month plus $0.60 per million requests).
# It sits in front of the API and blocks, before they reach it: addresses AWS knows to be malicious, common attacks
# (SQL injection, cross-site scripting, path tricks, requests for the server's cloud credentials, known exploit inputs)
# and floods from one address. MentorEDGE's load balancer is not touched.
#
# Counted only (logged in the WAF console, not blocked):
# - bodies over 8 KB: the Office's settings, faculty sync from HR systems and PDF reports send larger JSON;
# - SQL injection and cross-site scripting patterns in the BODY: entries are research text, and papers about web
#   security have titles such as "Preventing <script> injection…" or "A survey of SQL injection: ' OR '1'='1'…",
#   which these rules blocked on 2026-12-02. The API itself is safe from both (parameterised queries; the site escapes
#   all text and has a strict content security policy). The same checks on the URL, query, headers and cookies block.
# The API has its own per-account limits as well (RateLimitFilter).

locals {
  waf_managed_rules = [
    { name = "AWSManagedRulesAmazonIpReputationList", priority = 1, count_only = [] },
    { name = "AWSManagedRulesCommonRuleSet", priority = 2, count_only = ["SizeRestrictions_BODY", "CrossSiteScripting_BODY"] },
    { name = "AWSManagedRulesKnownBadInputsRuleSet", priority = 3, count_only = [] },
    { name = "AWSManagedRulesSQLiRuleSet", priority = 4, count_only = ["SQLi_BODY", "SQLiExtendedPatterns_BODY"] },
  ]
}

resource "aws_wafv2_web_acl" "api" {
  name        = "${local.name}-api"
  description = "UniRise dev API: AWS managed protections and a per-address flood limit."
  scope       = "REGIONAL"

  default_action {
    allow {}
  }

  # A whole college may share one internet address, so the limit is generous: 3,000 requests in 5 minutes.
  rule {
    name     = "flood-limit-per-address"
    priority = 0
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit                 = 3000
        evaluation_window_sec = 300
        aggregate_key_type    = "IP"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.name}-api-flood"
      sampled_requests_enabled   = true
    }
  }

  dynamic "rule" {
    for_each = local.waf_managed_rules
    content {
      name     = rule.value.name
      priority = rule.value.priority
      override_action {
        none {}
      }
      statement {
        managed_rule_group_statement {
          vendor_name = "AWS"
          name        = rule.value.name
          dynamic "rule_action_override" {
            for_each = rule.value.count_only
            content {
              name = rule_action_override.value
              action_to_use {
                count {}
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${local.name}-api-${rule.value.name}"
        sampled_requests_enabled   = true
      }
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${local.name}-api"
    sampled_requests_enabled   = true
  }
}

resource "aws_wafv2_web_acl_association" "api" {
  resource_arn = aws_lb.api.arn
  web_acl_arn  = aws_wafv2_web_acl.api.arn
}
