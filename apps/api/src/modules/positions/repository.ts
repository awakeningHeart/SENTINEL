// Lecture de l'historique des positions (TASKS.md 3.2 à 3.4).
//
// Tout est en SQL brut : `geom` est une colonne PostGIS que Prisma ne sait pas
// lire, et la simplification comme le calcul de distance sont des fonctions
// PostGIS. Les recoder en JavaScript coûterait le transfert de tous les points
// pour rendre un nombre, et une distance euclidienne au lieu d'une distance
// géodésique.
//
// Quatre lectures, une par usage :
//
//   - `count` : combien de points dans la fenêtre. Décide de la simplification
//     et remplit `totalCount` ;
//   - `page` : pagination par curseur, points exacts ;
//   - `simplified` : trace réduite par Douglas-Peucker, pour l'affichage ;
//   - `stream` : parcours complet par tranches, pour l'export.
//
// Toutes portent sur **un** véhicule, dont la visibilité a déjà été vérifiée par
// l'appelant (`assertVehicleVisible`). La table `positions` ne porte pas de
// colonne d'unité : filtrer par portée ici imposerait une jointure sur
// `vehicles` à chaque tranche d'export, alors que la question — « ce véhicule
// m'est-il visible ? » — se tranche une fois, avant la première requête.

import { Prisma, getDb } from '@sentinel/db';

/** Une ligne de position, colonnes déjà nommées comme la réponse. */
export type PositionRow = {
  deviceTime: Date;
  serverTime: Date;
  lat: number;
  lon: number;
  speedKmh: number | null;
  headingDeg: number | null;
  hdop: number | null;
  batteryPct: number | null;
  ignition: boolean | null;
  seq: number | null;
};

/**
 * Une ligne accompagnée de son terminal émetteur.
 *
 * `deviceId` fait partie de la clé de tri et donc du curseur, mais pas de la
 * réponse : le client dessine une trace de véhicule, l'identité du terminal qui
 * l'a émise ne le concerne pas et changerait au fil des affectations.
 */
export type KeyedPositionRow = PositionRow & { deviceId: string };

/** Sélection commune : un véhicule, une fenêtre fermée aux deux bornes. */
export type Window = {
  vehicleId: string;
  from: Date;
  to: Date;
};

/**
 * Curseur de pagination, décodé.
 *
 * `deviceTime` seul ne suffit pas : un véhicule change de terminal au fil des
 * affectations, et deux terminaux peuvent avoir émis à la même microseconde. La
 * clé de tri est donc le couple, et le curseur le porte en entier.
 */
export type PositionCursor = {
  deviceTime: Date;
  deviceId: string;
};

export type PositionsPageResult = {
  rows: PositionRow[];
  /** Curseur de la ligne suivante, ou `null` s'il n'y a plus rien à lire. */
  next: PositionCursor | null;
};

/** Une tranche d'arrêt, telle que la détecte le SQL de `stats`. */
export type StopRow = {
  from: Date;
  to: Date;
  lat: number;
  lon: number;
};

export type StatsRow = {
  pointCount: number;
  firstAt: Date | null;
  lastAt: Date | null;
  distanceM: number;
  avgSpeedKmh: number | null;
  maxSpeedKmh: number | null;
};

export type PositionsRepository = {
  count(window: Window): Promise<number>;
  page(window: Window, limit: number, cursor: PositionCursor | null): Promise<PositionsPageResult>;
  simplified(window: Window, toleranceDeg: number): Promise<PositionRow[]>;
  stats(window: Window): Promise<StatsRow>;
  stops(window: Window, maxSpeedKmh: number, minDurationMs: number): Promise<StopRow[]>;
  /** Parcours complet, par tranches, sans jamais tout charger en mémoire. */
  stream(window: Window, chunkSize: number): AsyncIterable<PositionRow>;
};

/**
 * Colonnes d'une position, avec l'extraction des coordonnées.
 *
 * Nommées une fois : quatre requêtes les rendent, et une liste recopiée
 * finirait par diverger — un `hdop` oublié dans l'export et présent dans la
 * liste, sans que rien ne le signale.
 */
const POSITION_COLUMNS = Prisma.sql`
  p.device_time            AS "deviceTime",
  p.server_time            AS "serverTime",
  ST_Y(p.geom::geometry)   AS "lat",
  ST_X(p.geom::geometry)   AS "lon",
  p.speed_kmh              AS "speedKmh",
  p.heading_deg            AS "headingDeg",
  p.hdop                   AS "hdop",
  p.battery_pct            AS "batteryPct",
  p.ignition               AS "ignition",
  p.seq                    AS "seq"`;

/**
 * Fenêtre en clause `WHERE`.
 *
 * `device_time` et non `server_time` : c'est l'horodatage qui fait foi
 *, et c'est aussi la clé de partitionnement — filtrer dessus
 * laisse PostgreSQL écarter les partitions hors fenêtre sans les ouvrir.
 */
function windowClause(window: Window): Prisma.Sql {
  // Casts explicites sur chaque paramètre : Prisma les transmet sans type, et
  // PostgreSQL refuse la comparaison plutôt que de la deviner
  // (« operator does not exist: uuid = text »).
  return Prisma.sql`
    p.vehicle_id = ${window.vehicleId}::uuid
    AND p.device_time >= ${window.from}::timestamptz
    AND p.device_time <= ${window.to}::timestamptz`;
}

export function createPositionsRepository(): PositionsRepository {
  const db = getDb();

  async function fetchPage(
    window: Window,
    limit: number,
    cursor: PositionCursor | null,
  ): Promise<KeyedPositionRow[]> {
    // Le curseur est une comparaison lexicographique sur le couple de tri, pas
    // un `OFFSET` : la trace continue de se remplir pendant la lecture (trames
    // différées), et un décalage sauterait des points à chaque page.
    const after =
      cursor === null
        ? Prisma.empty
        : Prisma.sql`AND (p.device_time, p.device_id) > (${cursor.deviceTime}::timestamptz, ${cursor.deviceId}::uuid)`;

    return db.$queryRaw<KeyedPositionRow[]>`
      SELECT ${POSITION_COLUMNS}, p.device_id AS "deviceId"
      FROM positions p
      WHERE ${windowClause(window)}
      ${after}
      ORDER BY p.device_time ASC, p.device_id ASC
      LIMIT ${limit}`;
  }

  return {
    async count(window: Window): Promise<number> {
      const rows = await db.$queryRaw<{ count: bigint }[]>`
        SELECT count(*) AS count FROM positions p WHERE ${windowClause(window)}`;

      // `count(*)` sort en `bigint` : sans conversion, la valeur remonterait en
      // `BigInt`, que `JSON.stringify` refuse de sérialiser.
      return Number(rows[0]?.count ?? 0n);
    },

    async page(
      window: Window,
      limit: number,
      cursor: PositionCursor | null,
    ): Promise<PositionsPageResult> {
      // Une ligne de plus que demandé : sa seule présence dit qu'il reste une
      // page. Un `count(*)` séparé répondrait à la même question en balayant la
      // fenêtre entière une seconde fois.
      const rows = await fetchPage(window, limit + 1, cursor);
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const last = page.at(-1);

      return {
        // `deviceId` sert le curseur, pas la réponse : il désigne le terminal,
        // que le client n'a pas à connaître pour dessiner une trace.
        rows: page.map(({ deviceId: _deviceId, ...row }) => row),
        next: hasMore && last ? { deviceTime: last.deviceTime, deviceId: last.deviceId } : null,
      };
    },

    /**
     * Trace réduite par Douglas-Peucker, points d'origine conservés.
     *
     * Le détour par une ligne à ordonnée M mérite son explication. La
     * simplification travaille sur une ligne, et rend une ligne : appliquée à
     * `ST_MakeLine`, elle rendrait des coordonnées **sans** horodatage, ni
     * vitesse, ni batterie — inutilisable pour un rejeu, qui a besoin de savoir
     * quand le véhicule était où.
     *
     * On construit donc la ligne avec l'instant de chaque point en ordonnée M
     * (`ST_MakePointM`). La simplification conserve les sommets retenus tels
     * quels, M compris : `ST_M` rend l'horodatage exact du point d'origine, sur
     * lequel on rejoint la table pour retrouver toutes ses colonnes.
     *
     * **`ST_Simplify` et non `ST_SimplifyPreserveTopology`**, contrairement à ce
     * qu'annonce ARCHITECTURE.md §7. Deux raisons, dans cet ordre : la seconde
     * passe par GEOS, qui travaille en deux dimensions et **jette l'ordonnée M** —
     * la reconstruction ci-dessus ne retrouverait alors aucun point, et la trace
     * reviendrait vide. Et la préservation de topologie n'a rien à préserver sur
     * une trace : elle sert à empêcher qu'un polygone ne se replie sur lui-même.
     * `ST_Simplify` est Douglas-Peucker, c'est-à-dire exactement l'algorithme que
     * nomme PRD.md §2 F3.
     *
     * La jointure arrondit les deux côtés à la milliseconde. Les positions
     * viennent toutes de l'ingestion, qui écrit un `Date` JavaScript — donc au
     * plus la milliseconde ; et le passage par un flottant double précision ne
     * garantit rien au-delà. Comparer les instants au brut ferait perdre des
     * points sans motif visible.
     */
    async simplified(window: Window, toleranceDeg: number): Promise<PositionRow[]> {
      return db.$queryRaw<PositionRow[]>`
        WITH points AS (
          SELECT
            p.device_time,
            p.geom::geometry AS geom
          FROM positions p
          WHERE ${windowClause(window)}
        ),
        trace AS (
          SELECT ST_Simplify(
            ST_MakeLine(
              ST_MakePointM(
                ST_X(points.geom),
                ST_Y(points.geom),
                extract(epoch FROM points.device_time)
              ) ORDER BY points.device_time
            ),
            ${toleranceDeg}
          ) AS line
          FROM points
        ),
        kept AS (
          SELECT round(ST_M((ST_DumpPoints(trace.line)).geom)::numeric, 3) AS epoch
          FROM trace
        )
        SELECT ${POSITION_COLUMNS}
        FROM positions p
        JOIN kept ON kept.epoch = round(extract(epoch FROM p.device_time)::numeric, 3)
        WHERE ${windowClause(window)}
        ORDER BY p.device_time ASC, p.device_id ASC`;
    },

    /**
     * Distance, vitesses et bornes de la fenêtre, en une requête.
     *
     * `ST_Length` sur la trajectoire reconstituée par `ST_MakeLine`, comme
     * l'impose TASKS.md 3.3. Le cast final en `geography` est ce qui rend des
     * mètres géodésiques : sans lui, `ST_Length` rendrait une longueur en degrés,
     * un nombre sans signification physique qui varie avec la latitude.
     *
     * Une ligne d'un seul point n'est pas une ligne : `ST_MakeLine` rend alors un
     * `POINT`, dont la longueur vaut zéro — ce qui est la bonne réponse.
     */
    async stats(window: Window): Promise<StatsRow> {
      const rows = await db.$queryRaw<
        {
          pointCount: bigint;
          firstAt: Date | null;
          lastAt: Date | null;
          distanceM: number | null;
          avgSpeedKmh: number | null;
          maxSpeedKmh: number | null;
        }[]
      >`
        WITH points AS (
          SELECT p.device_time, p.speed_kmh, p.geom::geometry AS geom
          FROM positions p
          WHERE ${windowClause(window)}
        )
        SELECT
          count(*)                                AS "pointCount",
          min(points.device_time)                 AS "firstAt",
          max(points.device_time)                 AS "lastAt",
          COALESCE(
            ST_Length(
              ST_MakeLine(points.geom ORDER BY points.device_time)::geography
            ),
            0
          )                                       AS "distanceM",
          avg(points.speed_kmh)                   AS "avgSpeedKmh",
          max(points.speed_kmh)                   AS "maxSpeedKmh"
        FROM points`;

      const row = rows[0];

      return {
        pointCount: Number(row?.pointCount ?? 0n),
        firstAt: row?.firstAt ?? null,
        lastAt: row?.lastAt ?? null,
        distanceM: row?.distanceM ?? 0,
        avgSpeedKmh: row?.avgSpeedKmh ?? null,
        maxSpeedKmh: row?.maxSpeedKmh ?? null,
      };
    },

    /**
     * Arrêts : suites de points sous le seuil de vitesse, tenant assez
     * longtemps (PRD.md §2 F3 — plus de 10 min sous 3 km/h).
     *
     * Détectés en SQL par la méthode dite des « îlots » : un compteur cumulé des
     * changements d'état (à l'arrêt / en mouvement) donne un identifiant de
     * tranche, sur lequel on regroupe. Le faire en JavaScript exigerait de
     * rapatrier tous les points de la fenêtre — jusqu'à des centaines de
     * milliers sur trente jours — pour n'en rendre que quelques lignes.
     *
     * La borne de fin d'un arrêt est le **dernier point immobile**, pas le
     * premier point en mouvement : l'instant où le véhicule repart n'est pas
     * connu, il se situe entre les deux. Prendre le point suivant allongerait
     * chaque arrêt de l'intervalle d'émission, jusqu'à une minute.
     *
     * Une vitesse absente (`speed_kmh IS NULL`) ne compte pas comme un arrêt :
     * un terminal qui ne rapporte pas sa vitesse n'est pas un véhicule immobile.
     */
    async stops(window: Window, maxSpeedKmh: number, minDurationMs: number): Promise<StopRow[]> {
      const minDurationSeconds = minDurationMs / 1_000;

      return db.$queryRaw<StopRow[]>`
        WITH points AS (
          SELECT
            p.device_time,
            p.geom::geometry AS geom,
            (p.speed_kmh IS NOT NULL AND p.speed_kmh < ${maxSpeedKmh}) AS stopped
          FROM positions p
          WHERE ${windowClause(window)}
          ORDER BY p.device_time
        ),
        flagged AS (
          SELECT
            points.*,
            points.stopped IS DISTINCT FROM lag(points.stopped) OVER (ORDER BY points.device_time)
              AS changed
          FROM points
        ),
        marked AS (
          SELECT
            flagged.*,
            -- Incrémenté à chaque changement d'état : constant sur une tranche
            -- homogène, donc utilisable comme identifiant de groupe.
            count(*) FILTER (WHERE flagged.changed) OVER (ORDER BY flagged.device_time) AS island
          FROM flagged
        )
        SELECT
          min(marked.device_time)                                   AS "from",
          max(marked.device_time)                                   AS "to",
          ST_Y((array_agg(marked.geom ORDER BY marked.device_time))[1]) AS "lat",
          ST_X((array_agg(marked.geom ORDER BY marked.device_time))[1]) AS "lon"
        FROM marked
        WHERE marked.stopped
        GROUP BY marked.island
        HAVING extract(epoch FROM max(marked.device_time) - min(marked.device_time)) >= ${minDurationSeconds}
        ORDER BY min(marked.device_time)`;
    },

    /**
     * Parcours par tranches, pour l'export en flux (TASKS.md 3.4).
     *
     * Un générateur asynchrone plutôt qu'un `findMany` : trente jours de trace
     * font quelques centaines de milliers de lignes, et les charger avant
     * d'écrire le premier octet ferait tenir tout l'export en mémoire — ce que
     * la tâche interdit explicitement. Chaque tranche réutilise le curseur de
     * pagination, donc le même index.
     */
    async *stream(window: Window, chunkSize: number): AsyncIterable<PositionRow> {
      let cursor: PositionCursor | null = null;

      for (;;) {
        const rows = await fetchPage(window, chunkSize, cursor);
        if (rows.length === 0) return;

        for (const { deviceId: _deviceId, ...row } of rows) yield row;

        const last = rows.at(-1);
        if (last === undefined || rows.length < chunkSize) return;

        cursor = { deviceTime: last.deviceTime, deviceId: last.deviceId };
      }
    },
  };
}
