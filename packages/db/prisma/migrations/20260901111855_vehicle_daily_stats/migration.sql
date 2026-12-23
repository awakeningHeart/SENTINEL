-- Agrégat quotidien par véhicule (TASKS.md 8.4, ARCHITECTURE.md §7).
--
-- Table ordinaire, générée par Prisma comme `schema.prisma` le décrit — à la
-- différence de `positions`, elle ne porte ni colonne PostGIS ni
-- partitionnement, rien qui échappe à ce que le client généré sait modéliser.

-- CreateTable
CREATE TABLE "vehicle_daily_stats" (
    "vehicle_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "distance_m" DOUBLE PRECISION NOT NULL,
    "moving_duration_s" INTEGER NOT NULL,
    "avg_speed_kmh" DOUBLE PRECISION,
    "max_speed_kmh" DOUBLE PRECISION,
    "point_count" INTEGER NOT NULL,
    "computed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicle_daily_stats_pkey" PRIMARY KEY ("vehicle_id","date")
);

-- AddForeignKey
ALTER TABLE "vehicle_daily_stats" ADD CONSTRAINT "vehicle_daily_stats_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
