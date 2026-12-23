-- Publication d'un événement à chaque position réellement écrite
-- (ARCHITECTURE.md §2, étape 5).
--
-- Posé en trigger, comme le cache de dernière position, et pour les mêmes
-- raisons :
--
--   - « après insertion effective » est précisément ce que garantit un
--     `AFTER INSERT`. Une trame rejouée est écartée par `ON CONFLICT DO
--     NOTHING`, aucune ligne n'est insérée, aucun événement n'est publié. Un
--     doublon ne fait pas bouger un marqueur sur la carte des opérateurs ;
--   - l'invariant vaut pour tout chemin d'écriture, pas seulement pour le
--     service d'ingestion.
--
-- Le découplage par `pg_notify` est ce qui évite tout appel HTTP entre
-- `ingest` et `api` : la base reste la source de vérité unique, et
-- l'ingestion n'a pas à savoir qui écoute — ni même si quelqu'un écoute.
--
-- PostgreSQL retient les notifications jusqu'au `COMMIT` : rien n'est publié
-- pour une transaction qui échouerait ensuite, et un consommateur ne peut pas
-- lire une position avant qu'elle ne soit visible.

CREATE OR REPLACE FUNCTION "public"."positions_notify_new"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    -- Une position sans véhicule affecté reste une donnée valide, mais elle
    -- n'a personne à qui être annoncée : la carte comme le moteur d'alertes
    -- raisonnent par véhicule.
    IF NEW."vehicle_id" IS NULL THEN
        RETURN NULL;
    END IF;

    -- Charge utile calquée sur l'événement `position:update` d'ARCHITECTURE.md
    -- §4 : de quoi déplacer un marqueur, rien de plus. Le reste de la fiche
    -- véhicule se lit dans `vehicle_last_position`.
    --
    -- Sa taille est bornée par construction — sept champs de longueur fixe,
    -- environ 200 octets — là où `pg_notify` plafonne à 8 000.
    PERFORM pg_notify(
        'position_new',
        jsonb_build_object(
            'vehicleId', NEW."vehicle_id",
            -- Horodatage formaté en UTC explicite plutôt que laissé au rendu
            -- par défaut, qui suivrait le fuseau de la session ayant écrit la
 -- ligne.
            'deviceTime', to_char(NEW."device_time" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'lat', ST_Y(NEW."geom"::geometry),
            'lon', ST_X(NEW."geom"::geometry),
            'speedKmh', NEW."speed_kmh",
            'headingDeg', NEW."heading_deg"
        )::text
    );

    RETURN NULL;
END;
$$;

-- Nommé pour passer avant `positions_refresh_last_position` — PostgreSQL
-- déclenche les triggers dans l'ordre alphabétique. Sans conséquence ici, les
-- notifications n'étant délivrées qu'au `COMMIT`, donc après les deux.
CREATE TRIGGER "positions_notify_new"
AFTER INSERT ON "public"."positions"
FOR EACH ROW
EXECUTE FUNCTION "public"."positions_notify_new"();
