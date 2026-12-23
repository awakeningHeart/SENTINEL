-- `server_time` dans la charge utile de `position_new` (TASKS.md 4.3).
--
-- La charge d'origine (migration `20260811100435_position_notify`) portait le
-- seul `device_time`. Elle suffisait à déplacer un marqueur, pas à dire depuis
-- quand on le sait : les deux horodatages sont imposés ensemble, et
-- c'est leur écart qui distingue un véhicule immobile depuis trente minutes
-- d'un lot différé arrivé à l'instant (scénario `rafale-differee`).
--
-- Sans ce champ, le client temps réel n'a qu'un substitut : l'instant
-- d'émission du lot, qui vaut `server_time` à la période de regroupement près
-- (500 ms). Le substitut serait presque juste — assez pour qu'une erreur
-- passe inaperçue, jamais assez pour qu'on puisse s'y fier. Et il obligerait
-- `position:update` et `sync:response`, qui portent le même type de charge, à
-- le calculer différemment.
--
-- Le trigger n'est pas recréé : seule la fonction change, et `CREATE OR
-- REPLACE` la remplace sous le trigger existant. La charge reste très en deçà
-- des 8 000 octets de `pg_notify` — un horodatage de plus, vingt-quatre octets.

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

    PERFORM pg_notify(
        'position_new',
        jsonb_build_object(
            'vehicleId', NEW."vehicle_id",
            -- Horodatages formatés en UTC explicite plutôt que laissés au
            -- rendu par défaut, qui suivrait le fuseau de la session ayant
 -- écrit la ligne.
            'deviceTime', to_char(NEW."device_time" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'serverTime', to_char(NEW."server_time" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'lat', ST_Y(NEW."geom"::geometry),
            'lon', ST_X(NEW."geom"::geometry),
            'speedKmh', NEW."speed_kmh",
            'headingDeg', NEW."heading_deg"
        )::text
    );

    RETURN NULL;
END;
$$;
