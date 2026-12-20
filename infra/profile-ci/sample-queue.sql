-- Sample only private stand queue counts, oldest wait and coarse service class.
-- Terminate this named database observer when the client workload is complete.
SET application_name = 'dm_load_queue_observer';
\pset format unaligned
\pset tuples_only on
SELECT extract(epoch FROM statement_timestamp())::bigint AS epoch_s,
       processing_lane, kind,
       count(*) FILTER (WHERE status = 'queued') AS queued,
       count(*) FILTER (WHERE status IN ('running', 'cancelling')) AS active,
       coalesce(round(max(extract(epoch FROM now() - created_at))
           FILTER (WHERE status = 'queued'), 1), 0) AS oldest_wait_seconds
FROM jobs
WHERE status IN ('queued', 'running', 'cancelling')
GROUP BY processing_lane, kind
ORDER BY processing_lane, kind;
\watch 1
