-- Messages émis par un terminal (TASKS.md 3.6, `POST /ingest/messages`).
--
-- La table `messages` n'avait pas de colonne de terminal : un message venait
-- forcément du poste de commandement, et son véhicule était désigné par
-- l'appelant. Le sens véhicule → PC (PRD.md §2 F4) ne peut pas fonctionner
-- ainsi. Un terminal ne connaît que sa clé ; il ne sait pas quel véhicule il
-- équipe, et SECURITY.md §2 lui refuse explicitement la lecture de
-- `device_assignments`.
--
-- Même solution que pour les positions (`positions_resolve_vehicle`), et pour
-- les mêmes deux raisons : le service le plus exposé du système n'obtient ni le
-- droit de lire les affectations, ni celui de désigner un véhicule.
--
-- `device_id` reste **nullable** : un message PC → véhicule ne provient d'aucun
-- terminal, et c'est alors l'expéditeur humain (`sender_user_id`) qui l'a
-- désigné.

ALTER TABLE "public"."messages" ADD COLUMN "device_id" UUID;

-- Idempotence de la messagerie, pendant de celle de l'ingestion des positions
--. Un terminal qui vide sa file locale après une coupure
-- rejoue les messages dont il n'a pas reçu l'accusé ; sans cette contrainte, le
-- poste verrait la même demande de renfort trois fois.
--
-- Les valeurs nulles sont distinctes pour un index unique PostgreSQL : les
-- messages du poste de commandement, tous sans terminal, ne sont pas contraints.
CREATE UNIQUE INDEX "messages_device_id_device_time_key"
  ON "public"."messages"("device_id", "device_time");

-- Index de lecture du fil d'une unité (`GET /messages`), pendant de
-- `messages_vehicle_id_device_time_idx` pour les diffusions.
CREATE INDEX "messages_target_unit_id_device_time_idx"
  ON "public"."messages"("target_unit_id", "device_time");

CREATE OR REPLACE FUNCTION "public"."messages_resolve_vehicle"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    -- Rien à dériver pour un message du poste de commandement : il n'a pas de
    -- terminal, et son véhicule cible a été validé par l'API, qui a le droit de
    -- lire la flotte. Écraser `vehicle_id` ici effacerait le destinataire.
    IF NEW."device_id" IS NULL THEN
        RETURN NEW;
    END IF;

    -- Affectation en vigueur à l'heure du message, et non l'affectation
    -- courante : un message accumulé hors ligne appartient au véhicule qui
    -- portait le terminal au moment où l'équipage l'a envoyé.
    SELECT a."vehicle_id"
    INTO NEW."vehicle_id"
    FROM "public"."device_assignments" AS a
    WHERE a."device_id" = NEW."device_id"
      AND a."started_at" <= NEW."device_time"
      AND (a."ended_at" IS NULL OR a."ended_at" > NEW."device_time")
    ORDER BY a."started_at" DESC
    LIMIT 1;

    -- Aucune affectation à cette date : le message est écrit sans véhicule. Il
    -- reste consultable — un message n'est jamais perdu — mais n'apparaît dans
    -- aucun fil de véhicule tant que l'affectation n'a pas été corrigée.
    RETURN NEW;
END;
$$;

CREATE TRIGGER "messages_resolve_vehicle"
BEFORE INSERT ON "public"."messages"
FOR EACH ROW
EXECUTE FUNCTION "public"."messages_resolve_vehicle"();
