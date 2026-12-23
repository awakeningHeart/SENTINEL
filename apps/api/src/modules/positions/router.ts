// Historique : `GET /positions`, `/positions/stats`, `/positions/export`
// (TASKS.md 3.2 à 3.4, PRD.md §2 F3).
//
// Les trois routes partagent la même entrée en matière, et dans cet ordre :
//
//   1. permission catégorielle (`read history`, ou `export history`) ;
//   2. visibilité du véhicule désigné (`assertVehicleVisible`) — c'est ici que
//      s'arrête la tentative d'accès par identifiant deviné ;
//   3. résolution de la fenêtre temporelle avec l'horloge du serveur.
//
// Les trois sont journalisées. SECURITY.md §6 range `VIEW_HISTORY` et
// `EXPORT_HISTORY` parmi les événements minimaux : consulter la trace d'un
// véhicule est un acte qui doit laisser une trace. La conséquence est assumée —
// l'affichage de la trace de la dernière heure sur la carte journalise, lui
// aussi — parce que l'alternative serait un seuil arbitraire au-dessous duquel
// une consultation ne compterait pas.

import type {
  PositionPoint,
  PositionsPage,
  PositionsQuery,
  PositionsStats,
  PositionsStatsQuery,
  PositionsExportQuery,
  Stop,
} from '@sentinel/shared';
import {
  POSITIONS_SIMPLIFY_THRESHOLD,
  POSITIONS_SIMPLIFY_TOLERANCE_DEG,
  STOP_MAX_SPEED_KMH,
  STOP_MIN_DURATION_MS,
  positionsExportQuerySchema,
  positionsQuerySchema,
  positionsStatsQuerySchema,
  resolveWindow,
} from '@sentinel/shared';
import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';

import { handle } from '../../http/errors';
import { ClientGone, writeChunk } from '../../http/stream';
import { parseQuery } from '../../http/validate';
import { logger } from '../../logger';
import { sessionOf } from '../../middleware/authenticate';
import { createAudited } from '../../middleware/audit';
import { requirePermission } from '../../middleware/require-permission';
import type { AuditWriter } from '../audit/writer';
import { callerIp } from '../audit/writer';
import { assertVehicleVisible } from '../fleet/guard';
import type { FleetRepository } from '../fleet/repository';
import { decodeCursor, encodeCursor } from './cursor';
import { EXPORT_CONTENT_TYPES, exportFilename, serializerFor } from './export';
import type { PositionRow, PositionsRepository, StopRow, Window } from './repository';

/**
 * Taille d'une tranche de lecture pour l'export.
 *
 * Assez grande pour que le nombre d'allers-retours reste négligeable devant le
 * temps d'écriture, assez petite pour que la mémoire occupée soit bornée quelle
 * que soit la fenêtre demandée.
 */
const EXPORT_CHUNK_SIZE = 2_000;

function toPoint(row: PositionRow): PositionPoint {
  return {
    deviceTime: row.deviceTime.toISOString(),
    serverTime: row.serverTime.toISOString(),
    lat: row.lat,
    lon: row.lon,
    speedKmh: row.speedKmh,
    headingDeg: row.headingDeg,
    hdop: row.hdop,
    batteryPct: row.batteryPct,
    ignition: row.ignition,
    seq: row.seq,
  };
}

function toStop(row: StopRow): Stop {
  return {
    from: row.from.toISOString(),
    to: row.to.toISOString(),
    durationMs: row.to.getTime() - row.from.getTime(),
    lat: row.lat,
    lon: row.lon,
  };
}

/** Valeur de `metadata` commune aux traces d'audit de ce module. */
function historyMetadata(req: Request): { vehicleId: string | null; from: string; to: string } {
  const window = req.historyWindow;

  return {
    // Ni coordonnée ni indicatif : la trace dit quelle ressource et quelle
    // période, jamais ce que la ressource contenait.
    vehicleId: window?.vehicleId ?? null,
    from: window?.from.toISOString() ?? '',
    to: window?.to.toISOString() ?? '',
  };
}

export function createPositionsRouter(deps: {
  authenticate: () => RequestHandler;
  repository: PositionsRepository;
  fleet: FleetRepository;
  audit: AuditWriter;
  now?: () => Date;
}): Router {
  const router = Router();
  const audited = createAudited(deps.audit);
  const now = deps.now ?? ((): Date => new Date());

  /**
   * Contrôles communs aux trois routes.
   *
   * La fenêtre résolue est posée sur la requête : l'extracteur d'audit tourne
   * après la réponse, quand la requête est tout ce qui reste, et il doit
   * consigner la période **effectivement** interrogée — pas celle que l'appelant
   * avait écrite, qui peut être vide de bout en bout.
   */
  async function prepare(
    req: Request,
    query: { vehicleId: string; from?: string | undefined; to?: string | undefined },
  ): Promise<{ window: Window; callSign: string }> {
    const scope = await sessionOf(req).scope();
    const vehicle = await assertVehicleVisible(deps.fleet, scope, query.vehicleId);
    const { from, to } = resolveWindow(query, now());

    const window: Window = { vehicleId: vehicle.id, from, to };
    req.historyWindow = window;

    return { window, callSign: vehicle.callSign };
  }

  /**
   * `GET /positions` — trace d'un véhicule sur une fenêtre.
   *
   * Deux régimes, et le paramètre `simplify` choisit lequel :
   *
   *   - **exact** (défaut) : points bruts, paginés par curseur. C'est ce que le
   *     rejeu consomme, page après page ;
   *   - **simplifié** : la fenêtre entière en une réponse, réduite par
   *     Douglas-Peucker au-delà de 5 000 points (PRD.md §2 F3). Il n'y a pas de
   *     curseur : une trace simplifiée coupée en pages n'aurait aucun sens,
   *     puisque la simplification porte sur la trajectoire entière.
   *
   * Sous le seuil, une demande de simplification rend les points exacts et
   * `simplified: false`. Le client sait alors ce qu'il regarde.
   */
  router.get(
    '/',
    deps.authenticate(),
    requirePermission('read', 'history'),
    audited('VIEW_HISTORY', (req) => ({
      targetType: 'vehicle',
      targetId: req.historyWindow?.vehicleId ?? null,
      metadata: {
        ...historyMetadata(req),
        mode: req.historySimplified === true ? 'simplifie' : 'exact',
      },
    })),
    handle(async (req, res) => {
      const query: PositionsQuery = parseQuery(positionsQuerySchema, req.query);
      const { window } = await prepare(req, query);

      const totalCount = await deps.repository.count(window);

      if (query.simplify && totalCount > POSITIONS_SIMPLIFY_THRESHOLD) {
        const rows = await deps.repository.simplified(window, POSITIONS_SIMPLIFY_TOLERANCE_DEG);
        req.historySimplified = true;

        const body: PositionsPage = {
          vehicleId: window.vehicleId,
          from: window.from.toISOString(),
          to: window.to.toISOString(),
          points: rows.map(toPoint),
          totalCount,
          simplified: true,
          nextCursor: null,
        };

        res.json(body);
        return;
      }

      const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
      const page = await deps.repository.page(window, query.limit, cursor);

      const body: PositionsPage = {
        vehicleId: window.vehicleId,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        points: page.rows.map(toPoint),
        totalCount,
        simplified: false,
        nextCursor: page.next === null ? null : encodeCursor(page.next),
      };

      res.json(body);
    }),
  );

  /**
   * `GET /positions/stats` — distance, vitesses, arrêts (TASKS.md 3.3).
   *
   * Deux requêtes plutôt qu'une : les agrégats simples et la détection d'arrêts
   * n'ont pas la même forme — la seconde regroupe par tranche homogène — et les
   * fondre en une seule donnerait un SQL que personne ne relirait.
   */
  router.get(
    '/stats',
    deps.authenticate(),
    requirePermission('read', 'history'),
    audited('VIEW_HISTORY', (req) => ({
      targetType: 'vehicle',
      targetId: req.historyWindow?.vehicleId ?? null,
      metadata: { ...historyMetadata(req), mode: 'statistiques' },
    })),
    handle(async (req, res) => {
      const query: PositionsStatsQuery = parseQuery(positionsStatsQuerySchema, req.query);
      const { window } = await prepare(req, query);

      const [aggregates, stopRows] = await Promise.all([
        deps.repository.stats(window),
        deps.repository.stops(window, STOP_MAX_SPEED_KMH, STOP_MIN_DURATION_MS),
      ]);

      const stops = stopRows.map(toStop);
      const stoppedMs = stops.reduce((total, stop) => total + stop.durationMs, 0);

      // Durée couverte par les données, pas la fenêtre demandée : une fenêtre de
      // 24 h contenant deux heures de trace ne place pas le véhicule à l'arrêt
      // les vingt-deux autres — on ne sait simplement rien de cette période.
      const coveredMs =
        aggregates.firstAt === null || aggregates.lastAt === null
          ? 0
          : aggregates.lastAt.getTime() - aggregates.firstAt.getTime();

      const body: PositionsStats = {
        vehicleId: window.vehicleId,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        pointCount: aggregates.pointCount,
        firstAt: aggregates.firstAt?.toISOString() ?? null,
        lastAt: aggregates.lastAt?.toISOString() ?? null,
        distanceM: aggregates.distanceM,
        avgSpeedKmh: aggregates.avgSpeedKmh,
        maxSpeedKmh: aggregates.maxSpeedKmh,
        stoppedMs,
        movingMs: Math.max(0, coveredMs - stoppedMs),
        stops,
      };

      res.json(body);
    }),
  );

  /**
   * `GET /positions/export` — GeoJSON, CSV ou KML, en flux (TASKS.md 3.4).
   *
   * L'écriture commence avant que la base ait fini de rendre ses lignes : les
   * en-têtes partent, puis chaque tranche est sérialisée et poussée vers le
   * client. Conséquence à connaître : une fois les en-têtes envoyés, on ne peut
   * plus répondre en erreur. Une panne en cours de flux se solde donc par une
   * connexion coupée — un fichier tronqué, que le format trahit (JSON non fermé,
   * `</kml>` absent) — et par une trace dans les journaux du serveur.
   *
   * **La trace d'audit est écrite ici, pas par le middleware `audited`.** Celui-ci
   * s'accroche à `finish`, que Node n'émet pas quand le client se déconnecte en
   * cours de route : un export abandonné à mi-parcours ne laisserait alors aucune
   * trace, alors que ses premières lignes sont bel et bien sorties du système.
   * SECURITY.md §5 est catégorique — « un export est une extraction de données
   * sensibles, il doit laisser une trace » —, donc l'écriture est explicite et
   * couvre les deux issues, avec le nombre de lignes réellement transmises.
   */
  router.get(
    '/export',
    deps.authenticate(),
    requirePermission('export', 'history'),
    handle(async (req, res) => {
      const query: PositionsExportQuery = parseQuery(positionsExportQuerySchema, req.query);
      const { window, callSign } = await prepare(req, query);

      const context = {
        callSign,
        vehicleId: window.vehicleId,
        from: window.from,
        to: window.to,
      };

      res.setHeader('Content-Type', EXPORT_CONTENT_TYPES[query.format]);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${exportFilename(context, query.format)}"`,
      );
      // Un export est une extraction datée : la remettre en cache reviendrait à
      // servir une trace périmée au téléchargement suivant.
      res.setHeader('Cache-Control', 'no-store');

      await streamExport(req, res, window, context, query.format);
    }),
  );

  /**
   * Pousse l'export vers le client, tranche par tranche.
   *
   * Le compteur est tenu ici, autour du flux de lignes, plutôt que dans les
   * sérialiseurs : les trois formats le partagent, et un compteur par
   * sérialiseur finirait par en avoir deux versions.
   */
  async function streamExport(
    req: Request,
    res: Response,
    window: Window,
    context: { callSign: string; vehicleId: string; from: Date; to: Date },
    format: PositionsExportQuery['format'],
  ): Promise<void> {
    let rows = 0;

    async function* counted(): AsyncIterable<PositionPoint> {
      for await (const row of deps.repository.stream(window, EXPORT_CHUNK_SIZE)) {
        rows += 1;
        yield toPoint(row);
      }
    }

    /** Écrit la trace, quelle que soit l'issue. Ne peut pas faire échouer l'export. */
    const trace = async (outcome: 'complet' | 'interrompu'): Promise<void> => {
      await deps.audit({
        action: 'EXPORT_HISTORY',
        actorId: req.session?.user.id ?? null,
        ip: callerIp(req),
        targetType: 'vehicle',
        targetId: window.vehicleId,
        metadata: { ...historyMetadata(req), format, rows, outcome },
      });
    };

    try {
      for await (const chunk of serializerFor(format)(counted(), context)) {
        await writeChunk(res, chunk);
      }

      res.end();
      await trace('complet');
    } catch (error) {
      await trace('interrompu');

      if (error instanceof ClientGone) {
        // Abandon du client, pas panne du serveur : un opérateur qui ferme son
        // onglet produit exactement cela.
        logger.warn({ rows, format }, 'export interrompu par le client');
        return;
      }

      // Les en-têtes sont partis : le gestionnaire d'erreurs ne peut plus rien
      // formuler. On coupe, ce qui laisse un fichier incomplet — détectable — et
      // on journalise le motif réel côté serveur.
      logger.error(
        { rows, format, errorType: error instanceof Error ? error.name : 'erreur inconnue' },
        'export interrompu',
      );
      res.destroy();
    }
  }

  return router;
}
