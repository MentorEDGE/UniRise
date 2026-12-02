# Amazon Inspector (2026-12-02, paid: about $0.09 per image scanned plus $0.01 per re-scan; a few dollars a month at
# dev's size). Scans the API's container images for known vulnerabilities (CVEs) in the operating system and Java
# libraries, when pushed and again whenever a new CVE is published. Findings are in the Inspector console; critical
# ones are emailed.
#
# Images only (no EC2, Lambda or code scanning), and only the UniRise repository: the scanning rule below names
# unirise-backend, so MentorEDGE's repositories in this account stay unscanned, as they were before (2026-12-02).
# The registry setting is created first so that Inspector starts with this rule in place.

resource "aws_ecr_registry_scanning_configuration" "main" {
  scan_type = "ENHANCED"
  rule {
    scan_frequency = "CONTINUOUS_SCAN"
    repository_filter {
      filter      = aws_ecr_repository.backend.name
      filter_type = "WILDCARD"
    }
  }
}

resource "aws_inspector2_enabler" "main" {
  account_ids    = [local.account_id]
  resource_types = ["ECR"]
  depends_on     = [aws_ecr_registry_scanning_configuration.main]
}

# Critical vulnerabilities in a UniRise image are emailed through the alerts topic (alerts.tf).
resource "aws_cloudwatch_event_rule" "inspector_critical" {
  count       = var.alert_email != "" ? 1 : 0
  name        = "${local.name}-inspector-critical"
  description = "UniRise dev: Inspector found a critical vulnerability in a UniRise container image."
  event_pattern = jsonencode({
    source      = ["aws.inspector2"]
    detail-type = ["Inspector2 Finding"]
    detail      = { severity = ["CRITICAL"], status = ["ACTIVE"] }
  })
}

resource "aws_cloudwatch_event_target" "inspector_critical" {
  count     = var.alert_email != "" ? 1 : 0
  rule      = aws_cloudwatch_event_rule.inspector_critical[0].name
  target_id = "email-the-team"
  arn       = aws_sns_topic.alerts[0].arn
  input_transformer {
    input_paths    = { title = "$.detail.title", repo = "$.detail.resources[0].details.awsEcrContainerImage.repositoryName", tags = "$.detail.resources[0].details.awsEcrContainerImage.imageTags", fix = "$.detail.remediation.recommendation.text" }
    input_template = "\"AWS Inspector: critical vulnerability in the UniRise image (<repo>, tags <tags>): <title>. Fix: <fix>. Details in the Inspector console → Findings.\""
  }
}
