-- Invoke with psql -v start_ms=... -v end_ms=... against the synthetic DB.
-- Export only aggregated completed job timings from one load generator window.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
WITH completed AS (
    SELECT j.processing_lane AS lane,
           CASE WHEN j.kind IN ('office_review', 'office_confirm') THEN coalesce(r.kind, 'unknown_office')
                WHEN j.kind = 'office_batch' THEN 'zip'
                WHEN j.kind LIKE '%pdf%' THEN 'pdf'
                ELSE j.kind END AS format_group,
           j.kind, j.started_at - j.created_at AS queue_delay,
           j.finished_at - j.started_at AS execution,
           j.finished_at - j.created_at AS total
    FROM jobs j
    LEFT JOIN LATERAL (
        SELECT kind FROM office_reviews
        WHERE (j.kind = 'office_review' AND review_job_id = j.id)
           OR (j.kind = 'office_confirm' AND confirm_job_id = j.id)
        LIMIT 1
    ) r ON true
    WHERE j.created_at BETWEEN to_timestamp(:'start_ms'::numeric/1000)
                           AND to_timestamp(:'end_ms'::numeric/1000)
      AND j.status = 'succeeded'
)
SELECT lane, format_group, kind, count(*) completed,
       percentile_cont(ARRAY[0.5,0.95]) WITHIN GROUP (ORDER BY extract(epoch FROM queue_delay)) AS queue_seconds,
       percentile_cont(ARRAY[0.5,0.95]) WITHIN GROUP (ORDER BY extract(epoch FROM execution)) AS execution_seconds,
       percentile_cont(ARRAY[0.5,0.95]) WITHIN GROUP (ORDER BY extract(epoch FROM total)) AS total_seconds
FROM completed GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
COMMIT;
