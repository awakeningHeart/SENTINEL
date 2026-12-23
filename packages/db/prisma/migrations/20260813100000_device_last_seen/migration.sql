-- Fraîcheur des terminaux, tenue à jour à l'ingestion (TASKS.md 3.8).
--
-- `devices.last_seen_at` et `devices.battery_pct` sont décrits par le schéma
-- comme un « état dénormalisé, mis à jour à l'ingestion » — mais rien ne les
-- écrivait. Le tableau de bord santé de PRD.md §2 F7 les lit pour distinguer les
-- terminaux actifs des silencieux : sans cette mise à jour, il annonce zéro
-- terminal actif en permanence, y compris pendant que la flotte émet. Un
-- indicateur constamment faux est pire qu'un indicateur absent — il se lit sans
-- qu'on le remarque.
--
-- **Un trigger, et non le service d'ingestion.** SECURITY.md §2 n'accorde au
-- rôle dédié à `ingest` que `SELECT` sur `devices` : il ne peut pas écrire cette
-- colonne, et lui en donner le droit ouvrirait à la surface la plus exposée du
-- système une écriture sur la table des terminaux. La fonction est donc
-- `SECURITY DEFINER`, comme celle qui résout le véhicule.
--
-- Même garde que pour le cache de flotte : une trame arrivée en retard ne fait
-- pas reculer la fraîcheur. Sans elle, le scénario `rafale-differee`
-- ferait passer un terminal bien vivant pour silencieux pendant
-- le temps de son rattrapage.
--
-- `last_seen_at` suit `server_time` et non `device_time` : ce qui est mesuré,
-- c'est la dernière fois que le système a **eu des nouvelles** du terminal. Un
-- terminal dont l'horloge retarde d'une heure n'est pas un terminal silencieux.

CREATE OR REPLACE FUNCTION "public"."positions_touch_device"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    UPDATE "public"."devices"
    SET "last_seen_at" = NEW."server_time",
        -- La batterie n'est reprise que si la trame en porte une : une trame
        -- sans mesure ne doit pas effacer la dernière connue.
        "battery_pct" = COALESCE(NEW."battery_pct", "battery_pct")
    WHERE "id" = NEW."device_id"
      AND ("last_seen_at" IS NULL OR "last_seen_at" < NEW."server_time");

    RETURN NULL;
END;
$$;

-- Posé sur la table parente : PostgreSQL le propage aux partitions, y compris
-- celles créées plus tard.
CREATE TRIGGER "positions_touch_device"
AFTER INSERT ON "public"."positions"
FOR EACH ROW
EXECUTE FUNCTION "public"."positions_touch_device"();
