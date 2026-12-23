import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ALERT_STATUSES,
  ALERT_TYPES,
  GEOFENCE_KINDS,
  MESSAGE_CODES,
  MESSAGE_DIRECTIONS,
  MESSAGE_STATUSES,
  ROLES,
  SEVERITIES,
  VEHICLE_TYPES,
} from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import type {
  AlertType,
  GeofenceKind,
  MessageCode,
  Role,
  Severity,
  VehicleType,
} from '../src/index';

const prismaDir = join(import.meta.dirname, '..', 'prisma');
const schema = readFileSync(join(prismaDir, 'schema.prisma'), 'utf8');

const migrations = readdirSync(join(prismaDir, 'migrations'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => readFileSync(join(prismaDir, 'migrations', entry.name, 'migration.sql'), 'utf8'))
  .join('\n');

/** Corps d'un bloc `model X { ... }` ou `enum X { ... }`. */
function block(kind: 'model' | 'enum', name: string): string {
  const match = new RegExp(`^${kind} ${name} \\{$([\\s\\S]*?)^\\}$`, 'm').exec(schema);
  if (!match?.[1]) throw new Error(`${kind} ${name} introuvable dans le schéma`);
  return match[1];
}

/** Lignes de déclaration de champ, commentaires et attributs de bloc écartés. */
function fields(model: string): string[] {
  return block('model', model)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//') && !line.startsWith('@@'));
}

/** Valeurs d'un `enum`, dans l'ordre de déclaration. */
function values(name: string): string[] {
  return block('enum', name)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[A-Z][A-Z_]*$/.test(line));
}

const models = [...schema.matchAll(/^model (\w+) \{$/gm)].map((match) => match[1] as string);

const triggers = migrations.match(/CREATE TRIGGER[\s\S]*?;/g) ?? [];

/** Corps d'une fonction PL/pgSQL déclarée par une migration. */
function functionBody(name: string): string {
  const declaration = migrations.indexOf(`FUNCTION "public"."${name}"()`);
  if (declaration === -1) throw new Error(`fonction ${name} introuvable dans les migrations`);

  // Le corps est délimité par `$$` … `$$;`, la forme employée par toutes nos
  // migrations.
  const open = migrations.indexOf('$$', declaration);
  const close = migrations.indexOf('$$;', open + 2);
  if (open === -1 || close === -1) throw new Error(`corps de ${name} illisible`);

  return migrations.slice(open + 2, close);
}

/**
 * Garde-fous sur la configuration de la source de données.
 *
 * L'image Docker `postgis/postgis` fournit déjà l'extension : sans ces
 * vérifications, une régression du schéma passerait totalement inaperçue en
 * local et n'exploserait qu'au déploiement sur une base vierge.
 */
describe('source de données', () => {
  it('déclare PostGIS comme extension de la source de données', () => {
    expect(schema).toMatch(/extensions\s*=\s*\[[^\]]*postgis/);
  });

  it("active l'aperçu postgresqlExtensions, sans lequel la déclaration est ignorée", () => {
    expect(schema).toMatch(/previewFeatures\s*=\s*\[[^\]]*"postgresqlExtensions"/);
  });

  it("ne code jamais l'URL de connexion en dur", () => {
    expect(schema).toMatch(/url\s*=\s*env\("DATABASE_URL"\)/);
    expect(schema).not.toMatch(/url\s*=\s*"postgres/);
  });

  it('embarque une migration qui crée PostGIS sur une base vierge', () => {
    expect(migrations).toMatch(/CREATE EXTENSION IF NOT EXISTS "postgis"/i);
  });
});

describe('conventions du schéma', () => {
  it('nomme toutes les tables en snake_case (le SQL brut les désigne ainsi)', () => {
    for (const model of models) {
      expect(block('model', model), model).toMatch(/@@map\("[a-z][a-z_]*"\)/);
    }
  });

  /**
   * Tout en UTC, `timestamptz`. Prisma retomberait sinon sur
   * `timestamp(3)`, sans fuseau — une heure locale stockée pour une heure UTC
   * ne se voit qu'au moment où l'on rejoue un historique décalé.
   */
  it('date toutes les colonnes temporelles en timestamptz, sauf les jours calendaires', () => {
    const temporal = models.flatMap((model) =>
      fields(model)
        .filter((line) => /\sDateTime\??\s/.test(line))
        .map((line) => `${model}: ${line}`),
    );

    expect(temporal.length).toBeGreaterThan(0);
    for (const line of temporal) {
      // `@db.Date` est l'exception assumée : la règle vise les *instants*
      // (« une heure locale stockée pour une heure UTC ne se voit qu'au
      // rejeu »), et une colonne `DATE` n'a justement pas d'heure — elle
      // désigne un jour calendaire (`VehicleDailyStat.date`), pas un point
      // dans le temps. Lui imposer `timestamptz` réintroduirait l'ambiguïté
      // que la règle existe pour écarter : minuit UTC d'un jour n'est pas
      // toujours le même jour local.
      expect(line).toMatch(/@db\.Timestamptz\(6\)|@db\.Date\b/);
    }
  });

  /**
   * Les tables créées en SQL brut (`positions`) portent des colonnes `uuid` :
   * une clé étrangère en `text` imposerait une conversion à chaque jointure et
   * rendrait tout index inopérant.
   */
  it('type les identifiants et clés étrangères en uuid', () => {
    // `targetId` du journal d'audit désigne n'importe quelle ressource, y
    // compris une clé `bigint` : il reste volontairement libre.
    const freeForm = new Set(['targetId']);

    const identifiers = models.flatMap((model) =>
      fields(model)
        .filter((line) => /^(id|\w+Id)\s+String\??\s/.test(line))
        .filter((line) => !freeForm.has(line.split(/\s+/)[0] as string))
        .map((line) => `${model}: ${line}`),
    );

    for (const line of identifiers) {
      expect(line).toContain('@db.Uuid');
    }
  });
});

describe('colonnes géographiques', () => {
  it.each([
    ['Geofence', 'geography(Polygon, 4326)'],
    ['Annotation', 'geography(Geometry, 4326)'],
    ['Message', 'geography(Point, 4326)'],
    ['Position', 'geography(Point, 4326)'],
    ['VehicleLastPosition', 'geography(Point, 4326)'],
  ])('déclare %s.geom en %s', (model, type) => {
    expect(block('model', model)).toContain(`geom Unsupported("${type}")`);
  });

  /** Sans index GiST, `ST_DWithin` dégénère en balayage complet de la table. */
  it.each(['Geofence', 'Annotation'])('indexe %s.geom en GiST', (model) => {
    expect(block('model', model)).toMatch(/@@index\(\[geom\], type: Gist\)/);
  });

  it('crée bien les colonnes et les index GiST par migration', () => {
    expect(migrations).toMatch(/"geom" geography\(Polygon, 4326\) NOT NULL/);
    expect(migrations).toMatch(/CREATE INDEX "geofences_geom_idx" ON "geofences" USING GIST/);
    expect(migrations).toMatch(/CREATE INDEX "annotations_geom_idx" ON "annotations" USING GIST/);
  });
});

describe('table des positions', () => {
  const position = block('model', 'Position');

  /**
   * ARCHITECTURE.md §3 et §7 : `positions` est partitionnée par mois. Prisma
   * ne sait pas l'écrire, d'où le SQL brut ; mais il doit la connaître, sans
   * quoi il la traite comme une dérive et la migration suivante émet un
   * `DROP TABLE`.
   */
  it('est créée en SQL brut, partitionnée par mois sur deviceTime', () => {
    expect(migrations).toMatch(/CREATE TABLE "positions" \(/);
    expect(migrations).toMatch(/\) PARTITION BY RANGE \("device_time"\);/);
    expect(models).toContain('Position');
  });

  /**
   * Les partitions mensuelles sont hors du schéma `public` : Prisma ne sait pas
   * les représenter et les supprimerait à la migration suivante.
   */
  it('range ses partitions dans un schéma hors de la vue de Prisma', () => {
    expect(migrations).toMatch(/CREATE SCHEMA IF NOT EXISTS "partitions"/);
    expect(migrations).toMatch(/CREATE TABLE "partitions"\.%I PARTITION OF "public"\."positions"/);
  });

  /**
   * Une partition par défaut absorberait les trames aberrantes en silence, puis
   * interdirait la création de la partition du mois correspondant. Mieux vaut
   * un échec bruyant, que l'ingestion range en `dead_letter` (PRD.md §2 F1).
   */
  it('ne prévoit aucune partition par défaut', () => {
    expect(migrations).not.toMatch(/PARTITION OF[^;]*DEFAULT/);
  });

  /** Une trame répétée ne crée pas de doublon. */
  it("porte la contrainte unique qui rend l'ingestion idempotente", () => {
    expect(position).toMatch(/@@id\(\[deviceId, deviceTime\]\)/);
    expect(migrations).toMatch(/PRIMARY KEY \("device_id", "device_time"\)/);
  });

  it('indexe la géométrie en GiST et les traces par véhicule en décroissant', () => {
    expect(migrations).toMatch(
      /CREATE INDEX "positions_geom_idx" ON "positions" USING GIST \("geom"\)/,
    );
    expect(migrations).toMatch(
      /CREATE INDEX "positions_vehicle_id_device_time_idx" ON "positions" \("vehicle_id", "device_time" DESC\)/,
    );
  });

  /**
   * Une clé étrangère vérifierait chaque trame sur le chemin d'écriture le plus
   * chaud du système, alors que l'ingestion a déjà authentifié le terminal.
   */
  it("n'attache aucune clé étrangère au chemin d'écriture", () => {
    expect(position).not.toContain('@relation');
  });

  /** Dernier rempart contre une écriture en SQL brut manifestement fausse. */
  it('borne en base les valeurs invraisemblables', () => {
    for (const column of ['speed_kmh', 'heading_deg', 'hdop', 'battery_pct']) {
      expect(migrations, column).toContain(`CONSTRAINT "positions_${column}_check"`);
    }
  });
});

describe('cache de la dernière position', () => {
  const cache = block('model', 'VehicleLastPosition');

  /** ARCHITECTURE.md §7 : le snapshot de flotte lit 200 lignes, pas des millions. */
  it("ne garde qu'une ligne par véhicule", () => {
    expect(cache).toMatch(/vehicleId\s+String\s+@id/);
    expect(migrations).toMatch(
      /CONSTRAINT "vehicle_last_position_pkey" PRIMARY KEY \("vehicle_id"\)/,
    );
  });

  /** Table dérivée : retirer un véhicule emporte son cache, sans rien bloquer. */
  it('disparaît avec le véhicule', () => {
    expect(migrations).toMatch(
      /ALTER TABLE "vehicle_last_position" ADD CONSTRAINT "vehicle_last_position_vehicle_id_fkey"[^;]*ON DELETE CASCADE/,
    );
  });

  /**
   * Le trigger porte l'invariant quel que soit le chemin d'écriture — ingestion,
   * seed, simulateur, correction en SQL brut.
   */
  it('est tenu à jour par un trigger posé sur la table parente', () => {
    expect(migrations).toMatch(
      /CREATE TRIGGER "positions_refresh_last_position"\s*\nAFTER INSERT ON "public"\."positions"\s*\nFOR EACH ROW/,
    );
  });

  /**
   * La garde du scénario `rafale-differee` : sans elle, trente
   * minutes de points remontés d'un coup feraient reculer le véhicule sur la
   * carte des opérateurs.
   */
  it("refuse qu'une trame en retard remplace une position plus récente", () => {
    expect(migrations).toMatch(/WHERE EXCLUDED\."device_time" > vlp\."device_time"/);
  });

  /** Une trame sans affectation reste valide dans `positions`, mais n'a pas sa place ici. */
  it('ignore les trames sans véhicule affecté', () => {
    expect(migrations).toMatch(/IF NEW\."vehicle_id" IS NULL THEN\s*\n\s*RETURN NULL;/);
  });

  /**
   * `AFTER INSERT` seulement : une trame déjà connue est écartée par
   * `ON CONFLICT DO NOTHING`, aucune ligne n'est insérée, le trigger ne se
   * déclenche pas. Un trigger de mise à jour rouvrirait cette porte.
   */
  it("ne réagit qu'aux insertions effectives", () => {
    const afterTriggers = triggers.filter((trigger) => trigger.includes('AFTER'));

    expect(afterTriggers.length).toBeGreaterThan(0);
    for (const trigger of afterTriggers) {
      expect(trigger).toContain('AFTER INSERT');
      expect(trigger).not.toMatch(/AFTER (UPDATE|DELETE)/);
    }
  });
});

/**
 * SECURITY.md §2 n'accorde au rôle dédié à `ingest` que `INSERT` sur
 * `positions`, `messages`, `dead_letter` et `SELECT` sur `devices`. Le
 * rattachement d'une position à son véhicule est donc décidé en base : le
 * service le plus exposé du système ne lit pas les affectations, et ne peut
 * pas davantage désigner un véhicule de son propre chef.
 */
describe('rattachement au véhicule', () => {
  const body = functionBody('positions_resolve_vehicle');

  it('est posé avant écriture, pour que les triggers AFTER le voient', () => {
    const resolve = triggers.filter((trigger) => trigger.includes('positions_resolve_vehicle'));

    expect(resolve).toHaveLength(1);
    expect(resolve[0]).toContain('BEFORE INSERT ON "public"."positions"');
    expect(resolve[0]).toContain('FOR EACH ROW');
  });

  /** Sans quoi l'appelant garderait le droit de lire les affectations. */
  it("s'exécute avec les droits de son propriétaire, sur un search_path figé", () => {
    expect(migrations).toMatch(
      /FUNCTION "public"\."positions_resolve_vehicle"\(\)[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path =/,
    );
  });

  /**
   * L'affectation retenue est celle qui couvrait `device_time`, pas
   * l'affectation courante : une trame remontée avec 48 h de retard appartient
   * au véhicule qui portait le terminal à ce moment-là. Sans cette datation, le
   * scénario `rafale-differee` réattribuerait le trajet au mauvais véhicule.
   */
  it("retient l'affectation en vigueur à l'heure de la trame", () => {
    expect(body).toMatch(/a\."started_at" <= NEW\."device_time"/);
    expect(body).toMatch(/a\."ended_at" IS NULL OR a\."ended_at" > NEW\."device_time"/);
  });

  /** Toujours dérivé : une valeur présentée à l'insertion est écrasée. */
  it('écrase la valeur présentée au lieu de la compléter', () => {
    expect(body).toMatch(/INTO NEW\."vehicle_id"/);
    expect(body).not.toMatch(/IF NEW\."vehicle_id" IS NULL/);
  });

  /** Une position non rattachée reste une donnée valide (tâche 1.3). */
  it('écrit la position même sans affectation à cette date', () => {
    expect(body).toMatch(/RETURN NEW;/);
  });
});

/**
 * ARCHITECTURE.md §2, étape 5. Le découplage par `pg_notify` est ce qui évite
 * tout appel HTTP entre `ingest` et `api` : la base reste la source de vérité
 * unique, et l'ingestion n'a pas à savoir qui écoute.
 */
describe('publication des positions', () => {
  it('publie sur le canal que le temps réel écoute', () => {
    expect(migrations).toMatch(/pg_notify\(\s*'position_new'/);
  });

  /**
   * `AFTER INSERT` : une trame rejouée n'insère rien, donc ne publie rien. Un
   * doublon ne doit pas faire bouger un marqueur sur la carte des opérateurs.
   */
  it('ne publie que sur une insertion effective', () => {
    const notify = triggers.filter((trigger) => trigger.includes('positions_notify_new'));

    expect(notify).toHaveLength(1);
    expect(notify[0]).toContain('AFTER INSERT ON "public"."positions"');
    expect(notify[0]).toContain('FOR EACH ROW');
  });

  /** Charge utile de l'événement `position:update` (ARCHITECTURE.md §4). */
  it("porte de quoi déplacer un marqueur, et rien d'autre", () => {
    const body = functionBody('positions_notify_new');

    for (const field of ['vehicleId', 'deviceTime', 'lat', 'lon', 'speedKmh', 'headingDeg']) {
      expect(body, field).toContain(`'${field}'`);
    }
  });

  /** Le rendu par défaut suivrait sinon le fuseau de la session. */
  it("formate l'horodatage en UTC explicite", () => {
    expect(functionBody('positions_notify_new')).toMatch(
      /to_char\(NEW\."device_time" AT TIME ZONE 'UTC'/,
    );
  });

  /** La carte comme le moteur d'alertes raisonnent par véhicule. */
  it('ne publie rien pour une trame sans véhicule affecté', () => {
    expect(functionBody('positions_notify_new')).toMatch(
      /IF NEW\."vehicle_id" IS NULL THEN\s+RETURN NULL;/,
    );
  });
});

/**
 * Fraîcheur des terminaux (TASKS.md 3.8, PRD.md §2 F7).
 *
 * L'indicateur « terminaux actifs / silencieux » du tableau de bord santé repose
 * entièrement sur ce trigger. Les trois propriétés vérifiées ici sont celles
 * dont l'absence donnerait un indicateur faux **sans rien casser** — le pire cas
 * pour un tableau de bord, puisqu'il continue de s'afficher.
 */
describe('fraîcheur des terminaux', () => {
  const body = functionBody('positions_touch_device');

  /**
   * SECURITY.md §2 n'accorde à `ingest` que `SELECT` sur `devices`. Sans
   * `SECURITY DEFINER`, la mise à jour échouerait — ou il faudrait donner à la
   * surface la plus exposée du système un droit d'écriture sur la table des
   * terminaux.
   */
  it("s'exécute avec les droits de son propriétaire", () => {
    expect(migrations).toMatch(
      /FUNCTION "public"\."positions_touch_device"\(\)\s+RETURNS TRIGGER\s+LANGUAGE plpgsql\s+SECURITY DEFINER/,
    );
  });

  /** Le scénario `rafale-differee` ne doit pas faire passer un terminal pour muet. */
  it('ne fait jamais reculer la fraîcheur', () => {
    expect(body).toMatch(/"last_seen_at" IS NULL OR "last_seen_at" < NEW\."server_time"/);
  });

  /**
   * `server_time` et non `device_time` : ce qui est mesuré, c'est la dernière
   * fois que le système a eu des nouvelles du terminal. Une horloge qui retarde
   * ne rend pas un terminal silencieux.
   */
  it('suit l’heure de réception, pas celle du terminal', () => {
    expect(body).toMatch(/"last_seen_at" = NEW\."server_time"/);
    expect(body).not.toMatch(/"last_seen_at" = NEW\."device_time"/);
  });

  /** Une trame sans mesure n'efface pas la dernière batterie connue. */
  it('conserve la batterie quand la trame n’en porte pas', () => {
    expect(body).toMatch(/COALESCE\(NEW\."battery_pct", "battery_pct"\)/);
  });
});

describe('énumérations', () => {
  it('couvre les cinq rôles du PRD §1', () => {
    expect(values('Role')).toEqual(['ADMIN', 'COMMANDANT', 'OPERATEUR', 'ANALYSTE', 'TERMINAL']);
  });

  it('couvre les huit codes de message du PRD §2 F4', () => {
    expect(values('MessageCode')).toEqual([
      'RENFORT',
      'MISSION_RECUE',
      'OBSERVATION',
      'CARBURANT',
      'PANNE',
      'MEDICAL',
      'RAS',
      'LIBRE',
    ]);
  });

  it("couvre les sept règles d'alerte du PRD §2 F5", () => {
    expect(values('AlertType')).toEqual([
      'IMMOBILISATION',
      'SORTIE_DE_ZONE',
      'ENTREE_ZONE_INTERDITE',
      'PERTE_COMM',
      'BATTERIE_FAIBLE',
      'EXCES_VITESSE',
      'DEVIATION_ITINERAIRE',
    ]);
  });

  it("couvre le cycle de vie d'une alerte et celui d'un message", () => {
    expect(values('AlertStatus')).toEqual(['ACTIVE', 'ACQUITTEE', 'RESOLUE']);
    expect(values('MessageStatus')).toEqual(['ENVOYE', 'RECU', 'LU', 'TRAITE']);
  });
});

/**
 * `@sentinel/shared` déclare sa propre liste de rôles : il est la source de
 * vérité partagée et ne peut pas dépendre du paquet qui dépend de lui. Deux
 * listes, donc, et un risque de dérive — une ligne ajoutée ici et pas là
 * produirait une matrice de permissions muette sur un rôle réel, c'est-à-dire
 * un rôle sans aucune restriction exprimée.
 *
 * Ce test est la couture entre les deux.
 */
describe('cohérence des rôles avec @sentinel/shared', () => {
  it('déclare exactement les mêmes rôles des deux côtés', () => {
    expect([...values('Role')].sort()).toEqual([...ROLES].sort());
  });

  it('les fait coïncider aussi au niveau des types', () => {
    // Deux affectations croisées : chacune échoue à la compilation si l'une
    // des listes déborde l'autre, dans un sens ou dans l'autre.
    const fromPrisma: (typeof ROLES)[number] = 'OPERATEUR' satisfies Role;
    const fromShared: Role = 'OPERATEUR' satisfies (typeof ROLES)[number];

    expect(fromPrisma).toBe(fromShared);
  });

  /**
   * Même couture pour les types de véhicule, redéclarés dans
   * `@sentinel/shared/fleet` (phase 3) : l'instantané de flotte les renvoie, et
   * l'interface les affiche. Une valeur ajoutée d'un seul côté produirait un
   * type de véhicule que le serveur renvoie et que le client ne sait pas
   * nommer.
   */
  it('déclare exactement les mêmes types de véhicule des deux côtés', () => {
    expect([...values('VehicleType')].sort()).toEqual([...VEHICLE_TYPES].sort());

    const fromPrisma: (typeof VEHICLE_TYPES)[number] = 'AMBULANCE' satisfies VehicleType;
    const fromShared: VehicleType = 'AMBULANCE' satisfies (typeof VEHICLE_TYPES)[number];

    expect(fromPrisma).toBe(fromShared);
  });

  /** Idem pour les types de zone, redéclarés par `@sentinel/shared/geofences`. */
  it('déclare exactement les mêmes types de zone des deux côtés', () => {
    expect([...values('GeofenceKind')].sort()).toEqual([...GEOFENCE_KINDS].sort());

    const fromPrisma: (typeof GEOFENCE_KINDS)[number] = 'INTERDITE' satisfies GeofenceKind;
    const fromShared: GeofenceKind = 'INTERDITE' satisfies (typeof GEOFENCE_KINDS)[number];

    expect(fromPrisma).toBe(fromShared);
  });

  /**
   * Les six énumérations restantes, redéclarées par la phase 3 dans
   * `@sentinel/shared` — messagerie, alertes, échelle d'urgence.
   *
   * Vérifiées ensemble : ce sont toutes des listes recopiées de part et d'autre
   * de la frontière, et chacune produirait le même genre de panne discrète — une
   * valeur que le serveur renvoie et que le client ne sait pas nommer, ou pire,
   * une valeur que le client envoie et que la base refuse à l'écriture.
   */
  it('déclare exactement les mêmes énumérations de messagerie et d’alerte', () => {
    expect([...values('MessageCode')].sort()).toEqual([...MESSAGE_CODES].sort());
    expect([...values('MessageStatus')].sort()).toEqual([...MESSAGE_STATUSES].sort());
    expect([...values('Direction')].sort()).toEqual([...MESSAGE_DIRECTIONS].sort());
    expect([...values('AlertType')].sort()).toEqual([...ALERT_TYPES].sort());
    expect([...values('AlertStatus')].sort()).toEqual([...ALERT_STATUSES].sort());
    expect([...values('Severity')].sort()).toEqual([...SEVERITIES].sort());
  });

  it('les fait coïncider au niveau des types, des deux côtés', () => {
    const codeFromPrisma: (typeof MESSAGE_CODES)[number] = 'RENFORT' satisfies MessageCode;
    const codeFromShared: MessageCode = 'RENFORT' satisfies (typeof MESSAGE_CODES)[number];
    const typeFromPrisma: (typeof ALERT_TYPES)[number] = 'PERTE_COMM' satisfies AlertType;
    const typeFromShared: AlertType = 'PERTE_COMM' satisfies (typeof ALERT_TYPES)[number];
    const severityFromPrisma: (typeof SEVERITIES)[number] = 'URGENTE' satisfies Severity;
    const severityFromShared: Severity = 'URGENTE' satisfies (typeof SEVERITIES)[number];

    expect(codeFromPrisma).toBe(codeFromShared);
    expect(typeFromPrisma).toBe(typeFromShared);
    expect(severityFromPrisma).toBe(severityFromShared);
  });
});

describe('contraintes de sécurité', () => {
  /**
   * SECURITY.md §6 : le journal doit survivre à la disparition d'un compte.
   * Une clé étrangère donnerait à la table des utilisateurs un droit de veto
   * sur une trace d'audit — supprimer l'auteur effacerait la preuve.
   */
  it("n'attache le journal d'audit à aucune clé étrangère", () => {
    expect(block('model', 'AuditLog')).not.toContain('@relation');
  });

  /** SECURITY.md §2 : le jeton complet n'existe qu'en clair à la création. */
  it('ne stocke des terminaux que le hash et le préfixe de la clé', () => {
    const device = block('model', 'Device');
    expect(device).toMatch(/keyHash\s+String/);
    expect(device).toMatch(/keyPrefix\s+String\s+@unique/);
    expect(device).not.toMatch(/\bkey\s+String/);
  });

  /** PRD.md §2 F1 : une trame rejetée n'est jamais silencieusement perdue. */
  it('conserve les trames rejetées sans recopier la clé du terminal', () => {
    const deadLetter = block('model', 'DeadLetter');
    expect(deadLetter).toMatch(/rawPayload\s+Json/);
    expect(deadLetter).toMatch(/reason\s+String/);
    expect(deadLetter).toMatch(/deviceKeyPrefix\s+String\?/);
  });

  /**
   * SECURITY.md §6 : « révocation du droit au niveau SQL ». La promesse
   * d'append-only ne peut pas reposer sur la discipline des contrôleurs — un
   * `deleteMany` écrit dans six mois ne doit pas passer.
   */
  it("interdit en base toute modification du journal d'audit", () => {
    for (const operation of ['UPDATE', 'DELETE', 'TRUNCATE']) {
      expect(triggers.join('\n')).toMatch(
        new RegExp(`BEFORE ${operation} ON "public"\\."audit_log"`),
      );
    }

    expect(functionBody('audit_log_append_only')).toMatch(/RAISE EXCEPTION/);
    expect(migrations).toMatch(/REVOKE UPDATE, DELETE, TRUNCATE ON .*audit_log.* FROM PUBLIC/);
  });

  /**
   * SECURITY.md §1 : le jeton de rafraîchissement est un JWT signé. Le stocker
   * en base n'apporterait rien — la signature suffit à prouver la possession —
   * et créerait un secret réutilisable de plus à protéger.
   */
  it('ne stocke des jetons de rafraîchissement que leur état', () => {
    const token = block('model', 'RefreshToken');

    expect(token).toMatch(/familyId\s+String/);
    expect(token).toMatch(/usedAt\s+DateTime\?/);
    expect(token).toMatch(/revokedAt\s+DateTime\?/);
    expect(token).not.toMatch(/token(Hash)?\s+String/);
  });

  /** SECURITY.md §1 : 5 échecs → 15 min, déverrouillable par un administrateur. */
  it("porte l'état de verrouillage sur le compte", () => {
    const user = block('model', 'User');

    expect(user).toMatch(/failedLoginCount\s+Int\s+@default\(0\)/);
    expect(user).toMatch(/lockedUntil\s+DateTime\?/);
  });
});
