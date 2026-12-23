-- CreateEnum
CREATE TYPE "role" AS ENUM ('ADMIN', 'COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL');

-- CreateEnum
CREATE TYPE "vehicle_type" AS ENUM ('LEGER', 'CAMION', 'CITERNE', 'AMBULANCE', 'PC_MOBILE', 'AUTRE');

-- CreateEnum
CREATE TYPE "geofence_kind" AS ENUM ('AUTORISEE', 'INTERDITE', 'SURVEILLANCE', 'POINT_DE_CONTROLE');

-- CreateEnum
CREATE TYPE "alert_type" AS ENUM ('IMMOBILISATION', 'SORTIE_DE_ZONE', 'ENTREE_ZONE_INTERDITE', 'PERTE_COMM', 'BATTERIE_FAIBLE', 'EXCES_VITESSE', 'DEVIATION_ITINERAIRE');

-- CreateEnum
CREATE TYPE "severity" AS ENUM ('BASSE', 'NORMALE', 'HAUTE', 'URGENTE');

-- CreateEnum
CREATE TYPE "alert_status" AS ENUM ('ACTIVE', 'ACQUITTEE', 'RESOLUE');

-- CreateEnum
CREATE TYPE "message_code" AS ENUM ('RENFORT', 'MISSION_RECUE', 'OBSERVATION', 'CARBURANT', 'PANNE', 'MEDICAL', 'RAS', 'LIBRE');

-- CreateEnum
CREATE TYPE "direction" AS ENUM ('VEHICULE_VERS_PC', 'PC_VERS_VEHICULE');

-- CreateEnum
CREATE TYPE "message_status" AS ENUM ('ENVOYE', 'RECU', 'LU', 'TRAITE');

-- CreateEnum
CREATE TYPE "annotation_kind" AS ENUM ('MARKER', 'LINE', 'AREA');

-- CreateTable
CREATE TABLE "units" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "role" "role" NOT NULL,
    "unit_id" UUID NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicles" (
    "id" UUID NOT NULL,
    "call_sign" TEXT NOT NULL,
    "type" "vehicle_type" NOT NULL,
    "unit_id" UUID NOT NULL,
    "max_speed_kmh" INTEGER NOT NULL DEFAULT 90,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "serial" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "model" TEXT,
    "is_revoked" BOOLEAN NOT NULL DEFAULT false,
    "last_seen_at" TIMESTAMPTZ(6),
    "battery_pct" SMALLINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_assignments" (
    "id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),

    CONSTRAINT "device_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "geofences" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "geofence_kind" NOT NULL,
    "unit_id" UUID,
    "geom" geography(Polygon, 4326) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "geofences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_rules" (
    "id" UUID NOT NULL,
    "type" "alert_type" NOT NULL,
    "scope_unit_id" UUID,
    "scope_vehicle_id" UUID,
    "params" JSONB NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "alert_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alerts" (
    "id" UUID NOT NULL,
    "type" "alert_type" NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "severity" "severity" NOT NULL,
    "status" "alert_status" NOT NULL DEFAULT 'ACTIVE',
    "triggered_at" TIMESTAMPTZ(6) NOT NULL,
    "context" JSONB NOT NULL,
    "ack_by" UUID,
    "ack_at" TIMESTAMPTZ(6),
    "resolved_at" TIMESTAMPTZ(6),
    "resolution" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "code" "message_code" NOT NULL,
    "body" VARCHAR(200),
    "direction" "direction" NOT NULL,
    "vehicle_id" UUID,
    "sender_user_id" UUID,
    "target_unit_id" UUID,
    "device_time" TIMESTAMPTZ(6) NOT NULL,
    "server_time" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "geom" geography(Point, 4326),
    "status" "message_status" NOT NULL DEFAULT 'ENVOYE',
    "read_at" TIMESTAMPTZ(6),
    "handled_at" TIMESTAMPTZ(6),

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "annotations" (
    "id" UUID NOT NULL,
    "kind" "annotation_kind" NOT NULL,
    "label" TEXT NOT NULL,
    "geom" geography(Geometry, 4326) NOT NULL,
    "unit_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "annotations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "target_type" TEXT,
    "target_id" TEXT,
    "metadata" JSONB,
    "ip" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dead_letter" (
    "id" BIGSERIAL NOT NULL,
    "raw_payload" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "device_key_prefix" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dead_letter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "units_code_key" ON "units"("code");

-- CreateIndex
CREATE INDEX "units_parent_id_idx" ON "units"("parent_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE INDEX "users_unit_id_idx" ON "users"("unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_call_sign_key" ON "vehicles"("call_sign");

-- CreateIndex
CREATE INDEX "vehicles_unit_id_idx" ON "vehicles"("unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "devices_serial_key" ON "devices"("serial");

-- CreateIndex
CREATE UNIQUE INDEX "devices_key_prefix_key" ON "devices"("key_prefix");

-- CreateIndex
CREATE INDEX "device_assignments_device_id_started_at_idx" ON "device_assignments"("device_id", "started_at");

-- CreateIndex
CREATE INDEX "device_assignments_vehicle_id_started_at_idx" ON "device_assignments"("vehicle_id", "started_at");

-- CreateIndex
CREATE INDEX "geofences_unit_id_is_active_idx" ON "geofences"("unit_id", "is_active");

-- CreateIndex
CREATE INDEX "geofences_geom_idx" ON "geofences" USING GIST ("geom");

-- CreateIndex
CREATE INDEX "alert_rules_type_is_enabled_idx" ON "alert_rules"("type", "is_enabled");

-- CreateIndex
CREATE INDEX "alerts_status_triggered_at_idx" ON "alerts"("status", "triggered_at");

-- CreateIndex
CREATE INDEX "alerts_vehicle_id_type_status_idx" ON "alerts"("vehicle_id", "type", "status");

-- CreateIndex
CREATE INDEX "messages_vehicle_id_device_time_idx" ON "messages"("vehicle_id", "device_time");

-- CreateIndex
CREATE INDEX "messages_status_device_time_idx" ON "messages"("status", "device_time");

-- CreateIndex
CREATE INDEX "annotations_unit_id_expires_at_idx" ON "annotations"("unit_id", "expires_at");

-- CreateIndex
CREATE INDEX "annotations_geom_idx" ON "annotations" USING GIST ("geom");

-- CreateIndex
CREATE INDEX "audit_log_created_at_idx" ON "audit_log"("created_at");

-- CreateIndex
CREATE INDEX "audit_log_actor_id_created_at_idx" ON "audit_log"("actor_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_log_action_created_at_idx" ON "audit_log"("action", "created_at");

-- CreateIndex
CREATE INDEX "dead_letter_created_at_idx" ON "dead_letter"("created_at");

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_assignments" ADD CONSTRAINT "device_assignments_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_assignments" ADD CONSTRAINT "device_assignments_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "geofences" ADD CONSTRAINT "geofences_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "geofences" ADD CONSTRAINT "geofences_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_scope_unit_id_fkey" FOREIGN KEY ("scope_unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_scope_vehicle_id_fkey" FOREIGN KEY ("scope_vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_ack_by_fkey" FOREIGN KEY ("ack_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_user_id_fkey" FOREIGN KEY ("sender_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_target_unit_id_fkey" FOREIGN KEY ("target_unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annotations" ADD CONSTRAINT "annotations_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annotations" ADD CONSTRAINT "annotations_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

