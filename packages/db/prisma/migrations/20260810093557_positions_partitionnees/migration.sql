-- Table `positions` : le cœur volumineux du système.
--
-- Écrite à la main, et pas générée : Prisma ne sait ni partitionner une table,
-- ni typer une colonne PostGIS (ARCHITECTURE.md §3 et §7).
--
-- Le partage des rôles est le suivant :
--   - la table parente est déclarée dans `schema.prisma` (modèle `Position`),
--     pour rester sous le contrôle des migrations. Sans cette déclaration,
--     Prisma la verrait comme une dérive et la migration suivante émettrait un
--     `DROP TABLE positions` ;
--   - les partitions mensuelles vivent dans le schéma `partitions`, hors de la
--     vue de Prisma, qui ne sait pas les représenter et les supprimerait.

CREATE SCHEMA IF NOT EXISTS "partitions";

COMMENT ON SCHEMA "partitions" IS
  'Partitions mensuelles et outillage associé. Volontairement hors du schéma public : Prisma ne sait pas décrire ces objets et les supprimerait.';

-- CreateTable
CREATE TABLE "positions" (
    -- Curseur de lecture stable. La clé primaire reste
    -- `(device_id, device_time)` : la clé de partitionnement doit figurer dans
    -- toute contrainte unique d'une table partitionnée.
    "id" BIGSERIAL,

    "device_id" UUID NOT NULL,
    -- Nul tant qu'aucun véhicule n'est affecté au terminal : une position sans
    -- affectation reste une donnée valide, qu'on ne perd pas.
    "vehicle_id" UUID,

 -- Horodatage double. `device_time` fait foi et sert de
    -- clé de partitionnement ; `server_time` mesure le retard de la liaison.
    "device_time" TIMESTAMPTZ(6) NOT NULL,
    "server_time" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    "geom" geography(Point, 4326) NOT NULL,

    "speed_kmh" REAL,
    "heading_deg" SMALLINT,
    "hdop" REAL,
    "battery_pct" SMALLINT,
    "ignition" BOOLEAN,
    "seq" INTEGER,

 -- Idempotence de l'ingestion : une trame rejouée entre en
    -- conflit sur cette clé, `ON CONFLICT DO NOTHING` l'ignore sans bruit.
    CONSTRAINT "positions_pkey" PRIMARY KEY ("device_id", "device_time"),

    -- Dernier rempart, volontairement plus large que la validation Zod de
    -- l'ingestion (PRD.md §2 F1) : ces bornes n'existent que pour qu'une
    -- écriture en SQL brut ne puisse pas introduire une valeur absurde.
    CONSTRAINT "positions_speed_kmh_check" CHECK ("speed_kmh" IS NULL OR ("speed_kmh" >= 0 AND "speed_kmh" <= 400)),
    CONSTRAINT "positions_heading_deg_check" CHECK ("heading_deg" IS NULL OR ("heading_deg" >= 0 AND "heading_deg" <= 359)),
    CONSTRAINT "positions_hdop_check" CHECK ("hdop" IS NULL OR "hdop" >= 0),
    CONSTRAINT "positions_battery_pct_check" CHECK ("battery_pct" IS NULL OR ("battery_pct" >= 0 AND "battery_pct" <= 100))
) PARTITION BY RANGE ("device_time");

-- Aucune clé étrangère vers `devices` ni `vehicles` : la vérification se ferait
-- à chaque trame, sur le chemin d'écriture le plus chaud du système, alors que
-- l'ingestion a déjà authentifié le terminal (ARCHITECTURE.md §2).

-- CreateIndex
-- Requêtes spatiales : `ST_DWithin`, franchissement de zone, emprise de carte.
CREATE INDEX "positions_geom_idx" ON "positions" USING GIST ("geom");

-- CreateIndex
-- Trace d'un véhicule sur une fenêtre : lecture décroissante, la plus fréquente.
CREATE INDEX "positions_vehicle_id_device_time_idx" ON "positions" ("vehicle_id", "device_time" DESC);

-- Crée la partition mensuelle contenant `p_when` si elle n'existe pas, et
-- renvoie son nom. Idempotente et sûre en concurrence : deux appels simultanés
-- pour le même mois n'en créent qu'une.
--
-- Aucune partition par défaut, à dessein : elle absorberait silencieusement les
-- trames aberrantes, puis empêcherait la création de la partition du mois
-- correspondant. Une trame qui ne trouve pas sa partition doit échouer bruyamment
-- et partir en `dead_letter` (PRD.md §2 F1).
CREATE OR REPLACE FUNCTION "partitions"."ensure_positions_month"(p_when TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
    -- Bornes calculées en UTC explicite : le résultat ne doit pas dépendre du
    -- fuseau de la session qui appelle la fonction.
    v_start TIMESTAMPTZ := date_trunc('month', p_when AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    v_end   TIMESTAMPTZ := (date_trunc('month', p_when AT TIME ZONE 'UTC') + INTERVAL '1 month') AT TIME ZONE 'UTC';
    v_name  TEXT := 'positions_' || to_char(p_when AT TIME ZONE 'UTC', 'YYYY_MM');
BEGIN
    IF to_regclass('"partitions".' || quote_ident(v_name)) IS NOT NULL THEN
        RETURN v_name;
    END IF;

    EXECUTE format(
        'CREATE TABLE "partitions".%I PARTITION OF "public"."positions" FOR VALUES FROM (%L) TO (%L)',
        v_name, v_start, v_end
    );

    RETURN v_name;
EXCEPTION
    -- Course entre deux appels concurrents : la partition existe, c'est le
    -- résultat attendu.
    WHEN duplicate_table THEN
        RETURN v_name;
END;
$$;

-- Fenêtre de partitions ouverte au déploiement.
--
-- Trois mois en arrière parce que l'ingestion accepte des trames vieilles de
-- 48 h et que le scénario `rafale-differee` en produit ; six mois en avant pour
-- qu'un démonstrateur laissé tourner ne s'arrête pas faute de partition. Le
-- balayage périodique de la phase 5 prendra ensuite le relais.
DO $$
DECLARE
    v_month INTEGER;
BEGIN
    FOR v_month IN -3..6 LOOP
        PERFORM "partitions"."ensure_positions_month"(now() + make_interval(months => v_month));
    END LOOP;
END;
$$;
