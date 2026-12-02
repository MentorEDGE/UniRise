# AWS Backup (2026-12-02, paid: about $1–2 a month at dev's size). A second, independent line of backups next to
# RDS's own 7-day automatic backups and the nightly per-institution dumps (backups.tf): a daily snapshot of the UniRise
# database and of the uploads bucket, kept 35 days, plus a monthly one kept a year, in a vault of their own that
# deleting the database does not touch. Only these two resources, named explicitly: nothing of MentorEDGE.
# A failed or expired backup job is emailed.

resource "aws_backup_vault" "main" {
  name = local.name
}

resource "aws_iam_role" "aws_backup" {
  name = "${local.name}-aws-backup"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "backup.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "aws_backup" {
  for_each = toset([
    "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup",
    "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores",
    "arn:aws:iam::aws:policy/AWSBackupServiceRolePolicyForS3Backup",
    "arn:aws:iam::aws:policy/AWSBackupServiceRolePolicyForS3Restore",
  ])
  role       = aws_iam_role.aws_backup.name
  policy_arn = each.value
}

resource "aws_backup_plan" "main" {
  name = local.name

  # Daily at 02:00 IST (20:30 UTC), an hour before the nightly dumps.
  rule {
    rule_name         = "daily-35-days"
    target_vault_name = aws_backup_vault.main.name
    schedule          = "cron(30 20 * * ? *)"
    start_window      = 60
    completion_window = 240
    lifecycle {
      delete_after = 35
    }
  }

  # First of the month, kept a year.
  rule {
    rule_name         = "monthly-1-year"
    target_vault_name = aws_backup_vault.main.name
    schedule          = "cron(30 21 1 * ? *)"
    start_window      = 60
    completion_window = 240
    lifecycle {
      delete_after = 365
    }
  }
}

resource "aws_backup_selection" "main" {
  name         = "${local.name}-db-and-uploads"
  plan_id      = aws_backup_plan.main.id
  iam_role_arn = aws_iam_role.aws_backup.arn
  resources    = [aws_db_instance.main.arn, aws_s3_bucket.b["uploads"].arn]
  depends_on   = [aws_iam_role_policy_attachment.aws_backup]
}

resource "aws_cloudwatch_event_rule" "aws_backup_failed" {
  count       = var.alert_email != "" ? 1 : 0
  name        = "${local.name}-aws-backup-failed"
  description = "UniRise dev: an AWS Backup job for the database or uploads failed."
  event_pattern = jsonencode({
    source      = ["aws.backup"]
    detail-type = ["Backup Job State Change"]
    detail      = { state = ["FAILED", "ABORTED", "EXPIRED"], backupVaultName = [aws_backup_vault.main.name] }
  })
}

resource "aws_cloudwatch_event_target" "aws_backup_failed" {
  count     = var.alert_email != "" ? 1 : 0
  rule      = aws_cloudwatch_event_rule.aws_backup_failed[0].name
  target_id = "email-the-team"
  arn       = aws_sns_topic.alerts[0].arn
  input_transformer {
    input_paths    = { state = "$.detail.state", resource = "$.detail.resourceArn", reason = "$.detail.statusMessage" }
    input_template = "\"UniRise dev: an AWS Backup job ended <state> for <resource>. Reason: <reason>. See AWS Backup → Jobs in the console.\""
  }
}
