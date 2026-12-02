# CloudTrail (2026-12-02, paid only for storage: the first copy of management events is free, and dev's logs are
# a few MB a month). A permanent record of who did what in the AWS account: every console sign-in and every change
# (who, when, from which address), in all regions, kept a year in the private audit-log bucket (securityhub.tf).
# Log file validation lets anyone prove later that a log was not altered. Account-wide, so it also records MentorEDGE
# activity in this account; it only records (agreed by the user 2026-12-02). GuardDuty reads the same events anyway.

locals {
  trail_name = "${local.name}-account-activity"
  trail_arn  = "arn:aws:cloudtrail:${var.region}:${local.account_id}:trail/${local.trail_name}"
}

resource "aws_cloudtrail" "main" {
  name                          = local.trail_name
  s3_bucket_name                = aws_s3_bucket.audit.id
  s3_key_prefix                 = "cloudtrail"
  is_multi_region_trail         = true
  include_global_service_events = true
  enable_log_file_validation    = true
  depends_on                    = [aws_s3_bucket_policy.audit]
}
