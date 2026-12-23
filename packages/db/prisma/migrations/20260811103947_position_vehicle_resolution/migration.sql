-- Rattachement d'une position à son véhicule, décidé en base.
--
-- Le service d'ingestion renseignait jusqu'ici `positions.vehicle_id` après
-- avoir lu `device_assignments`. Deux raisons de le lui retirer :
--
--   1. SECURITY.md §2 n'accorde au rôle dédié à `ingest` que `INSERT` sur
--      `positions`, `messages`, `dead_letter` et `SELECT` sur `devices`. Lire
--      les affectations sortait de cette liste, et la liste vaut mieux que
--      l'exception : `ingest` est la surface la plus exposée du système.
--   2. `vehicle_id` cessait d'être une donnée dérivée pour devenir une donnée
--      *déclarée* par ce même service. Un service compromis pouvait attribuer
--      ses positions à n'importe quel véhicule.
--
-- La fonction est `SECURITY DEFINER` : elle s'exécute avec les droits de son
-- propriétaire, si bien que l'appelant consulte les affectations sans jamais
-- obtenir le droit de les lire. Elle ne peut pas être détournée — PostgreSQL
-- refuse l'appel direct d'une fonction `trigger` — et son `search_path` est
-- figé, sans quoi un appelant pourrait lui substituer ses propres tables.
--
-- `BEFORE INSERT` : la valeur doit être posée avant l'écriture de la ligne,
-- donc avant l'aiguillage vers la partition et avant les triggers `AFTER` qui
-- lisent `NEW.vehicle_id` (cache de flotte et publication `position_new`).

CREATE OR REPLACE FUNCTION "public"."positions_resolve_vehicle"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    -- Toujours dérivé, jamais repris de la ligne présentée : c'est ce qui
    -- retire au service d'ingestion la faculté de désigner un véhicule.
    -- Une correction d'historique passe par un `UPDATE`, que ce trigger
    -- n'intercepte pas.
    --
    -- L'affectation retenue est celle qui couvrait `device_time`, et non
    -- l'affectation courante : une trame remontée avec 48 h de retard
    -- appartient au véhicule qui portait le terminal à ce moment-là. Sans
 -- cette datation, le scénario `rafale-differee` réattribuerait
    -- après coup une demi-heure de trajet au mauvais véhicule.
    SELECT a."vehicle_id"
    INTO NEW."vehicle_id"
    FROM "public"."device_assignments" AS a
    WHERE a."device_id" = NEW."device_id"
      AND a."started_at" <= NEW."device_time"
      AND (a."ended_at" IS NULL OR a."ended_at" > NEW."device_time")
    -- Une seule affectation est attendue sur un instant donné ; en cas de
    -- chevauchement, la plus récemment ouverte prime.
    ORDER BY a."started_at" DESC
    LIMIT 1;

    -- Aucune affectation à cette date : `vehicle_id` reste nul. La position
    -- est écrite quand même — c'est une donnée valide, simplement non
    -- rattachée (tâche 1.3).
    RETURN NEW;
END;
$$;

CREATE TRIGGER "positions_resolve_vehicle"
BEFORE INSERT ON "public"."positions"
FOR EACH ROW
EXECUTE FUNCTION "public"."positions_resolve_vehicle"();
