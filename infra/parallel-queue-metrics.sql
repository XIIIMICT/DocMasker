-- One sample with the existing restricted runtime role.
-- Use an external sampler for a time series, including during a DB outage.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '3s';

WITH recent AS (
    SELECT j.id, j.processing_lane AS lane, j.kind, j.status,
           j.created_at, j.started_at, j.finished_at,
           CASE WHEN j.processing_policy->>'profile' IN ('basic','strict','enhanced')
                THEN j.processing_policy->>'profile' ELSE 'legacy' END AS profile
    FROM jobs j
    WHERE j.status IN ('queued','running','cancelling')
       OR j.finished_at >= CURRENT_TIMESTAMP - INTERVAL '5 minutes'
), classified AS (
    SELECT j.*,
        CASE
            WHEN j.kind IN ('office_review','office_confirm') THEN coalesce(review.kind,'office_unknown')
            WHEN j.kind = 'office_batch' THEN 'zip'
            WHEN j.kind = 'restore_original' THEN 'portable'
            WHEN j.kind IN ('review_pdf','review_pdf_docx','apply_pdf','restore_pdf') THEN 'pdf'
            WHEN j.kind IN ('mask_text','unmask_text') THEN 'txt'
            WHEN j.kind = 'review_xlsx' THEN 'xlsx'
            WHEN j.kind IN ('review_docx','apply_review','mask_file','unmask_file') THEN 'docx'
            ELSE 'other'
        END AS format_group
    FROM recent j
    LEFT JOIN LATERAL (
        SELECT kind FROM office_reviews r
        WHERE (j.kind = 'office_review' AND r.review_job_id = j.id)
           OR (j.kind = 'office_confirm' AND r.confirm_job_id = j.id)
        LIMIT 1
    ) review ON true
)
SELECT lane, profile, format_group,
    count(*) FILTER (WHERE status = 'queued') AS queued,
    count(*) FILTER (WHERE status IN ('running','cancelling')) AS in_flight,
    count(*) FILTER (WHERE status = 'succeeded') / 5.0 AS succeeded_operations_per_min,
    count(*) FILTER (WHERE status = 'succeeded' AND kind IN ('office_confirm','apply_pdf')) / 5.0
        AS completed_document_exports_per_min,
    percentile_cont(ARRAY[0.5,0.95]) WITHIN GROUP (ORDER BY extract(epoch FROM started_at-created_at))
        FILTER (WHERE status = 'succeeded') AS submit_to_last_start_seconds,
    percentile_cont(ARRAY[0.5,0.95]) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at-started_at))
        FILTER (WHERE status = 'succeeded') AS last_execution_seconds,
    percentile_cont(ARRAY[0.5,0.95]) WITHIN GROUP (ORDER BY extract(epoch FROM finished_at-created_at))
        FILTER (WHERE status = 'succeeded') AS total_seconds,
    max(extract(epoch FROM CURRENT_TIMESTAMP-created_at))
        FILTER (WHERE status = 'queued') AS oldest_queued_seconds
FROM classified GROUP BY lane, profile, format_group ORDER BY lane, profile, format_group;
-- Reservations include synchronous callers and may include quarantined slots.
-- Sample process activity separately for actual native utilization.
SELECT lane, profile, family, format_group, count(*) AS reserved,
       sum(cpu_millis) AS reserved_millicores, sum(memory_mb) AS reserved_mib
FROM processing_reservations
GROUP BY lane, profile, family, format_group ORDER BY lane, profile, family, format_group;

\ir parallel-queue-saturation.sql
COMMIT;
