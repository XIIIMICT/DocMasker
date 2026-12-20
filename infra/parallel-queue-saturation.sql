-- Aggregate predicate for the 6 GiB, two-slot candidate.
SELECT EXISTS (SELECT FROM jobs WHERE status = 'queued'
               AND created_at < CURRENT_TIMESTAMP - INTERVAL '1 minute')
       AND (SELECT count(*) >= 2 FROM processing_reservations)
       AS parallel_queue_saturation_alert;
