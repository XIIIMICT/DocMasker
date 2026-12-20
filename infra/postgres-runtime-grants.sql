\set ON_ERROR_STOP on

-- Reapply after Alembic, while connected as docmasker_migrator. An unexpected
-- new table or sequence receives no runtime privileges until explicitly reviewed.
SELECT current_database() = :'app_database'
       AND current_user = 'docmasker_migrator' AS selected_database_and_role \gset
\if :selected_database_and_role
\else
DO $$ BEGIN RAISE EXCEPTION 'Expected the DocMasker database and migration role'; END $$;
\endif

BEGIN;
REVOKE ALL ON TABLE public.alembic_version, public.auth_accounts, public.auth_sessions,
    public.jobs, public.processing_reservations, public.office_batches, public.office_reviews FROM PUBLIC, docmasker_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE public.auth_accounts, public.office_batches,
    public.office_reviews TO docmasker_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.auth_sessions, public.jobs TO docmasker_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE public.processing_reservations TO docmasker_runtime;
COMMIT;
