# GuardDuty threat detection (2026-12-02, paid: about $5–15 a month at dev's size). It reads the account's CloudTrail
# management events, VPC flow logs and DNS logs, plus S3 data events and RDS sign-ins, and reports threats such as
# stolen keys being used, crypto-mining, calls from known bad addresses, or many failed database logins.
#
# It is account-wide: AWS cannot limit it to UniRise, so it also watches MentorEDGE's resources in this account. It only
# reads and reports and changes nothing (agreed by the user 2026-12-02). For that reason the ECS runtime agent stays
# off: with it, GuardDuty would add its own container to every ECS task in the account, MentorEDGE's included.
#
# Malware scanning of uploaded files (malware.tf) is a separate GuardDuty plan and keeps working as before.

resource "aws_guardduty_detector" "main" {
  enable                       = true
  finding_publishing_frequency = "FIFTEEN_MINUTES"
}

locals {
  # On: what UniRise uses. Off: what this account does not use (EKS, EC2 disks, Lambda) or what would change other
  # people's tasks (runtime agent).
  guardduty_features = {
    S3_DATA_EVENTS         = "ENABLED"
    RDS_LOGIN_EVENTS       = "ENABLED"
    EKS_AUDIT_LOGS         = "DISABLED"
    EBS_MALWARE_PROTECTION = "DISABLED"
    LAMBDA_NETWORK_LOGS    = "DISABLED"
    RUNTIME_MONITORING     = "DISABLED"
  }
}

resource "aws_guardduty_detector_feature" "main" {
  for_each    = local.guardduty_features
  detector_id = aws_guardduty_detector.main.id
  name        = each.key
  status      = each.value
}

# High and critical findings (severity 7 and above) are emailed through the alerts topic (alerts.tf). The rest are in
# the GuardDuty console.
resource "aws_cloudwatch_event_rule" "guardduty_high" {
  count       = var.alert_email != "" ? 1 : 0
  name        = "${local.name}-guardduty-high"
  description = "UniRise dev: GuardDuty found a high or critical threat in the AWS account."
  event_pattern = jsonencode({
    source      = ["aws.guardduty"]
    detail-type = ["GuardDuty Finding"]
    detail      = { severity = [{ numeric = [">=", 7] }] }
  })
}

resource "aws_cloudwatch_event_target" "guardduty_high" {
  count     = var.alert_email != "" ? 1 : 0
  rule      = aws_cloudwatch_event_rule.guardduty_high[0].name
  target_id = "email-the-team"
  arn       = aws_sns_topic.alerts[0].arn
  input_transformer {
    input_paths    = { type = "$.detail.type", severity = "$.detail.severity", title = "$.detail.title", resource = "$.detail.resource.resourceType", region = "$.region" }
    input_template = "\"AWS GuardDuty (UniRise AWS account): <title>. Type <type>, severity <severity>, resource <resource>, region <region>. Open GuardDuty → Findings in the AWS console for details.\""
  }
}
