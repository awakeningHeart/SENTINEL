-- Journal d'audit inaltérable (SECURITY.md §6, TASKS.md 2.6).
--
-- « Append-only : aucune route UPDATE ni DELETE, révocation du droit au niveau
-- SQL. » Le dire dans une revue de code ne suffit pas : la garantie doit tenir
-- même si un contrôleur écrit demain un `db.auditLog.deleteMany()`, même en
-- SQL brut, même depuis `psql`.
--
-- Deux verrous, et il faut les deux :
--
--   1. La révocation des droits. PostgreSQL autorise un propriétaire à se
--      retirer ses propres privilèges ordinaires — c'est exactement l'usage
--      décrit par sa documentation pour rendre une table non modifiable, y
--      compris par lui. Elle est prononcée pour le propriétaire courant et
--      pour `PUBLIC`.
--
--   2. Un trigger qui lève une exception. La révocation seule serait fragile :
--      le propriétaire peut se re-accorder le droit d'une commande, et un rôle
--      superutilisateur ignore les privilèges de toute façon. Le trigger, lui,
--      s'applique à tout le monde.
--
-- Ni l'un ni l'autre n'arrête un attaquant qui obtient `superuser` sur la base
-- — il peut supprimer le trigger. Ce n'est pas l'objectif : l'objectif est
-- qu'aucune modification **accidentelle ou applicative** ne soit possible, et
-- qu'une altération délibérée exige un accès dont la trace est ailleurs.
--
-- `TRUNCATE` est visé au même titre : c'est la façon la plus rapide d'effacer
-- un journal sans écrire une seule ligne de `DELETE`.

CREATE OR REPLACE FUNCTION "public"."audit_log_append_only"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'audit_log est append-only : % refusé (SECURITY.md §6)', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- `FOR EACH STATEMENT` : la commande est refusée d'un bloc, sans que la base
-- ait à parcourir les lignes visées. Un `DELETE FROM audit_log` sans clause
-- échoue immédiatement, quelle que soit la taille de la table.
CREATE TRIGGER "audit_log_no_update"
BEFORE UPDATE ON "public"."audit_log"
FOR EACH STATEMENT
EXECUTE FUNCTION "public"."audit_log_append_only"();

CREATE TRIGGER "audit_log_no_delete"
BEFORE DELETE ON "public"."audit_log"
FOR EACH STATEMENT
EXECUTE FUNCTION "public"."audit_log_append_only"();

CREATE TRIGGER "audit_log_no_truncate"
BEFORE TRUNCATE ON "public"."audit_log"
FOR EACH STATEMENT
EXECUTE FUNCTION "public"."audit_log_append_only"();

-- Le propriétaire est résolu à l'exécution : il dépend du rôle qui a créé la
-- base, et n'est donc pas connu à l'écriture de cette migration.
DO $$
DECLARE
    owner_role text;
BEGIN
    SELECT tableowner INTO owner_role
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'audit_log';

    IF owner_role IS NOT NULL THEN
        EXECUTE format(
            'REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_log FROM %I',
            owner_role
        );
    END IF;
END;
$$;

REVOKE UPDATE, DELETE, TRUNCATE ON "public"."audit_log" FROM PUBLIC;
