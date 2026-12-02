# Amazon Macie (2026-12-02, paid: about $1–3 a month at dev's size). Finds personal and sensitive data in the UniRise
# buckets (for example Aadhaar or PAN numbers, bank details, passwords or keys in uploaded files and exports) and checks
# the buckets themselves (public access, encryption, sharing). Findings are in the Macie console and Security Hub.
#
# Scans only the UniRise uploads and exports buckets, once a week; each run looks at files added or changed since the
# last one. Macie's bucket checks cover the account's buckets, all of which are UniRise's (2026-12-02).

resource "aws_macie2_account" "main" {
  status                       = "ENABLED"
  finding_publishing_frequency = "SIX_HOURS"
}

resource "aws_macie2_classification_job" "weekly" {
  name                = "${local.name}-weekly-sensitive-data"
  description         = "UniRise dev: weekly scan of uploaded files and exports for personal and sensitive data."
  job_type            = "SCHEDULED"
  initial_run         = true
  sampling_percentage = 100
  schedule_frequency {
    weekly_schedule = "MONDAY"
  }
  s3_job_definition {
    bucket_definitions {
      account_id = local.account_id
      buckets    = [aws_s3_bucket.b["uploads"].id, aws_s3_bucket.b["exports"].id]
    }
  }
  depends_on = [aws_macie2_account.main]
}
