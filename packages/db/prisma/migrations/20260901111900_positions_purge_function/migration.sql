-- Purge de rétention pour `positions` (TASKS.md 8.4, SECURITY.md §5 :
-- « positions purgées après 180 jours »).
--
-- Vit dans le schéma `partitions`, aux côtés de `ensure_positions_month` — le
-- même hors-de-la-vue de Prisma, pour la même raison (voir la migration
-- `positions_partitionnees`).
--
-- Deux mécanismes, pas un DELETE unique :
--
--   1. Une partition **entièrement** antérieure au seuil est réclamée d'un
--      coup par `DROP TABLE` : l'espace est rendu immédiatement, sans laisser
--      de pages mortes qu'un DELETE ligne à ligne imposerait de faire passer
--      par VACUUM. Sur des millions de lignes, la différence n'est pas
--      cosmétique.
--   2. La partition qui **chevauche** le seuil (le mois où tombe la coupure)
--      ne peut pas être déposée entière : elle contient encore des lignes à
--      garder. Un DELETE ordinaire la vide de ses lignes trop anciennes ; le
--      *pruning* de PostgreSQL borne cette opération à cette seule partition,
--      grâce à la clause `WHERE device_time < p_cutoff` sur la colonne de
--      partitionnement.
--
-- Le mois d'une partition se lit dans son **nom** plutôt que dans sa borne
-- (`pg_get_expr(relpartbound, oid)`) : le nom est imposé par
-- `ensure_positions_month` (`positions_AAAA_MM`), quand la borne est un texte
-- à reconstruire pour en extraire une date — plus de surface pour se tromper
-- sans rien gagner, puisque cette fonction ne connaît que ses propres
-- partitions.
CREATE OR REPLACE FUNCTION "partitions"."purge_positions_before"(p_cutoff TIMESTAMPTZ)
RETURNS TABLE(dropped_partitions INTEGER, deleted_rows BIGINT)
LANGUAGE plpgsql
AS $$
DECLARE
    v_dropped   INTEGER := 0;
    v_deleted   BIGINT;
    v_name      TEXT;
    v_year      INTEGER;
    v_month     INTEGER;
    v_month_end TIMESTAMPTZ;
BEGIN
    FOR v_name IN
        SELECT child.relname
        FROM pg_inherits
        JOIN pg_class parent ON pg_inherits.inhparent = parent.oid
        JOIN pg_namespace parent_ns ON parent.relnamespace = parent_ns.oid
        JOIN pg_class child ON pg_inherits.inhrelid = child.oid
        JOIN pg_namespace child_ns ON child.relnamespace = child_ns.oid
        WHERE parent_ns.nspname = 'public' AND parent.relname = 'positions'
          AND child_ns.nspname = 'partitions'
        ORDER BY child.relname
    LOOP
        -- 'positions_' fait 10 caractères ; AAAA en 11-14, '_' en 15, MM en 16-17.
        v_year := substring(v_name FROM 11 FOR 4)::INTEGER;
        v_month := substring(v_name FROM 16 FOR 2)::INTEGER;
        v_month_end := make_timestamptz(v_year, v_month, 1, 0, 0, 0, 'UTC') + INTERVAL '1 month';

        IF v_month_end <= p_cutoff THEN
            EXECUTE format('DROP TABLE "partitions".%I', v_name);
            v_dropped := v_dropped + 1;
        END IF;
    END LOOP;

    DELETE FROM "public"."positions" WHERE device_time < p_cutoff;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;

    RETURN QUERY SELECT v_dropped, v_deleted;
END;
$$;
