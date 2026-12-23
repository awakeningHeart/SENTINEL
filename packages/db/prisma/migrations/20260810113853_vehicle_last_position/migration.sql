-- Dernière position connue par véhicule, et le trigger qui la tient à jour.
--
-- La table est décrite par `schema.prisma` ; le trigger est écrit ici, Prisma ne
-- sachant pas les représenter. Il les ignore aussi : un trigger n'est pas une
-- dérive de schéma à ses yeux, il ne cherchera pas à le supprimer.

-- CreateTable
CREATE TABLE "vehicle_last_position" (
    "vehicle_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "device_time" TIMESTAMPTZ(6) NOT NULL,
    "server_time" TIMESTAMPTZ(6) NOT NULL,
    "geom" geography(Point, 4326) NOT NULL,
    "speed_kmh" REAL,
    "heading_deg" SMALLINT,
    "battery_pct" SMALLINT,
    "ignition" BOOLEAN,

    CONSTRAINT "vehicle_last_position_pkey" PRIMARY KEY ("vehicle_id")
);

-- CreateIndex
CREATE INDEX "vehicle_last_position_geom_idx" ON "vehicle_last_position" USING GIST ("geom");

-- AddForeignKey
ALTER TABLE "vehicle_last_position" ADD CONSTRAINT "vehicle_last_position_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Reporte une position fraîchement insérée dans le cache de flotte.
--
-- Deux règles portent toute la logique :
--
--   1. une trame sans véhicule affecté ne met rien à jour — elle reste une
--      donnée valide dans `positions`, mais le cache est indexé par véhicule ;
--   2. `WHERE EXCLUDED.device_time > vlp.device_time` : une trame arrivée en
--      retard ne remplace jamais une position plus récente. C'est la garde qui
-- rend le scénario `rafale-differee` inoffensif — sans elle,
--      trente minutes de points remontés d'un coup feraient reculer le véhicule
--      sur la carte des opérateurs.
--
-- `device_time` arbitre, jamais `server_time` : l'heure du terminal fait foi
--.
CREATE OR REPLACE FUNCTION "public"."positions_refresh_last_position"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."vehicle_id" IS NULL THEN
        RETURN NULL;
    END IF;

    INSERT INTO "public"."vehicle_last_position" AS vlp (
        "vehicle_id", "device_id", "device_time", "server_time", "geom",
        "speed_kmh", "heading_deg", "battery_pct", "ignition"
    )
    VALUES (
        NEW."vehicle_id", NEW."device_id", NEW."device_time", NEW."server_time", NEW."geom",
        NEW."speed_kmh", NEW."heading_deg", NEW."battery_pct", NEW."ignition"
    )
    ON CONFLICT ("vehicle_id") DO UPDATE SET
        "device_id"   = EXCLUDED."device_id",
        "device_time" = EXCLUDED."device_time",
        "server_time" = EXCLUDED."server_time",
        "geom"        = EXCLUDED."geom",
        "speed_kmh"   = EXCLUDED."speed_kmh",
        "heading_deg" = EXCLUDED."heading_deg",
        "battery_pct" = EXCLUDED."battery_pct",
        "ignition"    = EXCLUDED."ignition"
    WHERE EXCLUDED."device_time" > vlp."device_time";

    RETURN NULL;
END;
$$;

-- Posé sur la table parente : PostgreSQL le propage à toutes les partitions,
-- y compris celles créées plus tard.
--
-- Déclenché par ligne et non par instruction : les triggers à table de
-- transition ne sont pas admis sur une table partitionnée, et un lot différé
-- n'excède de toute façon pas quelques dizaines de points.
--
-- `AFTER INSERT` uniquement : une trame déjà connue est écartée par
-- `ON CONFLICT DO NOTHING` sur la clé primaire, aucune ligne n'est insérée,
-- le trigger ne se déclenche pas et le cache reste intact.
CREATE TRIGGER "positions_refresh_last_position"
AFTER INSERT ON "public"."positions"
FOR EACH ROW
EXECUTE FUNCTION "public"."positions_refresh_last_position"();
