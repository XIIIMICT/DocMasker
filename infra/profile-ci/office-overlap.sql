-- Synthetic stand only. Export times and kinds, without job or session identifiers.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
WITH selected AS (
    SELECT id, kind, started_at, finished_at
    FROM jobs
    WHERE created_at BETWEEN to_timestamp(:'start_ms'::numeric / 1000)
                         AND to_timestamp(:'end_ms'::numeric / 1000)
      AND status = 'succeeded' AND processing_lane = 'enhanced'
      AND processing_policy->>'profile' = 'enhanced'
      AND kind IN ('office_review','office_confirm')
)
SELECT a.kind, extract(epoch FROM a.started_at) AS first_start,
       extract(epoch FROM a.finished_at) AS first_finish,
       b.kind, extract(epoch FROM b.started_at) AS second_start,
       extract(epoch FROM b.finished_at) AS second_finish,
       extract(epoch FROM least(a.finished_at,b.finished_at) - greatest(a.started_at,b.started_at)) AS overlap_seconds
FROM selected a JOIN selected b ON (a.started_at,a.id) < (b.started_at,b.id)
WHERE greatest(a.started_at,b.started_at) < least(a.finished_at,b.finished_at)
ORDER BY a.started_at,b.started_at;
COMMIT;
