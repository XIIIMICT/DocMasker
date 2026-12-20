\set ON_ERROR_STOP on

-- Run as the bootstrap administrator against the dedicated DocMasker database.
-- The two LOGIN roles are provisioned separately so this file handles no passwords.
SELECT current_database() = :'app_database' AS selected_database \gset
\if :selected_database
\else
DO $$ BEGIN RAISE EXCEPTION 'Expected the dedicated DocMasker database'; END $$;
\endif

BEGIN;
DO $$
BEGIN
    IF (
        SELECT count(*)
        FROM pg_roles
        WHERE rolname IN ('docmasker_runtime', 'docmasker_migrator')
          AND rolcanlogin
          AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = pg_roles.oid)
    ) <> 2 THEN
        RAISE EXCEPTION 'Expected two unprivileged DocMasker login roles without role memberships';
    END IF;
    IF EXISTS (
        SELECT FROM pg_shdepend
        WHERE refclassid = 'pg_authid'::regclass
          AND refobjid = 'docmasker_runtime'::regrole
          AND deptype = 'o'
    ) THEN
        RAISE EXCEPTION 'The DocMasker runtime role must not own objects';
    END IF;
END $$;

REVOKE ALL ON DATABASE :"app_database" FROM PUBLIC, docmasker_runtime;
GRANT CONNECT ON DATABASE :"app_database" TO docmasker_runtime, docmasker_migrator;
REVOKE ALL ON SCHEMA public FROM PUBLIC, docmasker_runtime;
GRANT USAGE ON SCHEMA public TO docmasker_runtime;
GRANT USAGE, CREATE ON SCHEMA public TO docmasker_migrator;
ALTER ROLE docmasker_runtime IN DATABASE :"app_database" SET search_path TO pg_catalog, public;
ALTER ROLE docmasker_migrator IN DATABASE :"app_database" SET search_path TO public;

-- Transfer known objects on an existing database. On a fresh database Alembic
-- creates them as docmasker_migrator. Do not transfer unrelated objects.
ALTER TABLE IF EXISTS public.alembic_version OWNER TO docmasker_migrator;
ALTER TABLE IF EXISTS public.auth_accounts OWNER TO docmasker_migrator;
ALTER TABLE IF EXISTS public.auth_sessions OWNER TO docmasker_migrator;
ALTER TABLE IF EXISTS public.jobs OWNER TO docmasker_migrator;
ALTER TABLE IF EXISTS public.processing_reservations OWNER TO docmasker_migrator;
ALTER TABLE IF EXISTS public.office_batches OWNER TO docmasker_migrator;
ALTER TABLE IF EXISTS public.office_reviews OWNER TO docmasker_migrator;
COMMIT;
