# ARCHITECTURE.md — SENTINEL

## 1. Vue d'ensemble

```
 Terminaux véhicules
   (GPS + modem)
         │  trames (HTTP/JSON en dev, binaire en prod)
         ▼
 ┌───────────────────┐
 │  apps/ingest      │  service isolé, port 4001
 │  - adapters/      │  validation, idempotence, dead-letter
 └─────────┬─────────┘
           │ INSERT + NOTIFY / pg-boss
           ▼
 ┌───────────────────────────────────┐
 │  PostgreSQL 16 + PostGIS          │
 │  positions (partitionnée par mois)│
 └─────────┬─────────────────────────┘
           │
 ┌─────────▼─────────┐        ┌──────────────────┐
 │  apps/api         │◄──────►│ pg-boss workers  │
 │  REST + Socket.IO │        │ alertes, purge,  │
 │  port 4000        │        │ agrégats         │
 └─────────┬─────────┘        └──────────────────┘
           │ REST + WebSocket
           ▼
 ┌───────────────────┐        ┌──────────────────┐
 │  apps/web         │◄──────►│ tileserver (8080)│
 │  Next.js 15 :3000 │        │ MBTiles locales  │
 └───────────────────┘        └──────────────────┘
```

**Pourquoi `ingest` est un service séparé :** il est exposé à des équipements de
terrain, donc à la surface d'attaque la plus large. Il n'a qu'un droit d'écriture
limité en base, aucune connaissance des comptes utilisateurs, et peut être redémarré,
saturé ou compromis sans emporter la console de commandement.

---

## 2. Flux d'une position

1. Terminal → `POST /ingest/positions` avec en-tête `X-Device-Key`.
2. Vérification de la clé (hash argon2id en base, cache mémoire 60 s).
3. Validation Zod + règles de plausibilité.
4. `INSERT ... ON CONFLICT (device_id, device_time) DO NOTHING`.
5. Si insertion effective : publication `pg_notify('position_new', payload)`.
6. `apps/api` écoute le canal, diffuse sur la room Socket.IO `unit:<id>`.
7. En parallèle, un job `evaluate-rules` est mis en file pour ce véhicule.

Le découplage par `pg_notify` évite tout appel HTTP entre `ingest` et `api` et
garantit que la base reste la source de vérité unique.

---

## 3. Modèle de données (Prisma — à adapter, PostGIS en SQL brut)

```prisma
model Unit {
  id        String   @id @default(uuid())
  name      String
  code      String   @unique
  parentId  String?
  parent    Unit?    @relation("UnitTree", fields: [parentId], references: [id])
  children  Unit[]   @relation("UnitTree")
  users     User[]
  vehicles  Vehicle[]
  createdAt DateTime @default(now())
}

model User {
  id           String   @id @default(uuid())
  username     String   @unique
  passwordHash String
  fullName     String
  role         Role
  unitId       String
  unit         Unit     @relation(fields: [unitId], references: [id])
  isActive     Boolean  @default(true)
  lastLoginAt  DateTime?
  createdAt    DateTime @default(now())
}

enum Role { ADMIN COMMANDANT OPERATEUR ANALYSTE }

model Vehicle {
  id          String   @id @default(uuid())
  callSign    String   @unique          // indicatif
  type        VehicleType
  unitId      String
  unit        Unit     @relation(fields: [unitId], references: [id])
  maxSpeedKmh Int      @default(90)
  isActive    Boolean  @default(true)
  assignments DeviceAssignment[]
}

enum VehicleType { LEGER CAMION CITERNE AMBULANCE PC_MOBILE AUTRE }

model Device {
  id            String   @id @default(uuid())
  serial        String   @unique
  keyHash       String                    // argon2id du token de terminal
  keyPrefix     String                    // 8 car. pour identification en clair
  model         String?
  isRevoked     Boolean  @default(false)
  lastSeenAt    DateTime?
  batteryPct    Int?
  assignments   DeviceAssignment[]
}

model DeviceAssignment {          // historique véhicule <-> terminal
  id        String   @id @default(uuid())
  deviceId  String
  vehicleId String
  startedAt DateTime @default(now())
  endedAt   DateTime?
  device    Device   @relation(fields: [deviceId], references: [id])
  vehicle   Vehicle  @relation(fields: [vehicleId], references: [id])
  @@index([deviceId, startedAt])
}

// Table volumineuse : créée et partitionnée en SQL brut, pas par Prisma.
// positions (
//   id bigserial,
//   device_id uuid not null,
//   vehicle_id uuid,
//   device_time timestamptz not null,
//   server_time timestamptz not null default now(),
//   geom geography(Point,4326) not null,
//   speed_kmh real, heading_deg smallint, hdop real,
//   battery_pct smallint, ignition boolean, seq integer,
//   PRIMARY KEY (device_id, device_time)
// ) PARTITION BY RANGE (device_time);
// CREATE INDEX ON positions USING GIST (geom);
// CREATE INDEX ON positions (vehicle_id, device_time DESC);

model Geofence {
  id        String   @id @default(uuid())
  name      String
  kind      GeofenceKind
  unitId    String?
  // geom geography(Polygon,4326) — colonne ajoutée par migration SQL
  isActive  Boolean  @default(true)
  createdBy String
  createdAt DateTime @default(now())
}

enum GeofenceKind { AUTORISEE INTERDITE SURVEILLANCE POINT_DE_CONTROLE }

model AlertRule {
  id         String   @id @default(uuid())
  type       AlertType
  scopeUnit  String?
  scopeVehicle String?
  params     Json                  // { minutes: 30, thresholdPct: 20, ... }
  isEnabled  Boolean  @default(true)
}

enum AlertType {
  IMMOBILISATION SORTIE_DE_ZONE ENTREE_ZONE_INTERDITE
  PERTE_COMM BATTERIE_FAIBLE EXCES_VITESSE DEVIATION_ITINERAIRE
}

model Alert {
  id           String   @id @default(uuid())
  type         AlertType
  vehicleId    String
  severity     Severity
  status       AlertStatus @default(ACTIVE)
  triggeredAt  DateTime
  context      Json                 // position, zone concernée, valeur mesurée
  ackBy        String?
  ackAt        DateTime?
  resolvedAt   DateTime?
  resolution   String?
  @@index([status, triggeredAt])
}

enum Severity { BASSE NORMALE HAUTE URGENTE }
enum AlertStatus { ACTIVE ACQUITTEE RESOLUE }

model Message {
  id          String   @id @default(uuid())
  code        MessageCode
  body        String?              // requis seulement si code = LIBRE
  direction   Direction
  vehicleId   String?
  senderUserId String?
  targetUnitId String?
  deviceTime  DateTime
  serverTime  DateTime @default(now())
  // geom geography(Point,4326) — position à l'envoi
  status      MessageStatus @default(ENVOYE)
  readAt      DateTime?
  handledAt   DateTime?
  @@index([vehicleId, deviceTime])
}

enum MessageCode { RENFORT MISSION_RECUE OBSERVATION CARBURANT PANNE MEDICAL RAS LIBRE }
enum Direction { VEHICULE_VERS_PC PC_VERS_VEHICULE }
enum MessageStatus { ENVOYE RECU LU TRAITE }

model Annotation {
  id        String   @id @default(uuid())
  kind      String   // MARKER | LINE | AREA
  label     String
  // geom geography(Geometry,4326)
  unitId    String
  authorId  String
  expiresAt DateTime?
  createdAt DateTime @default(now())
}

model AuditLog {
  id         BigInt   @id @default(autoincrement())
  actorId    String?
  action     String   // LOGIN, LOGIN_FAILED, EXPORT_HISTORY, GEOFENCE_UPDATE, ...
  targetType String?
  targetId   String?
  metadata   Json?
  ip         String?
  createdAt  DateTime @default(now())
  @@index([createdAt])
}

model DeadLetter {
  id         BigInt   @id @default(autoincrement())
  rawPayload Json
  reason     String
  deviceKeyPrefix String?
  createdAt  DateTime @default(now())
}
```

---

## 4. API REST (extrait — détail complet dans `API.md` à générer)

```
POST   /auth/login                  { username, password } -> { access, refresh }
POST   /auth/refresh
POST   /auth/logout

GET    /vehicles                    ?unitId&status&q
GET    /vehicles/:id
GET    /vehicles/:id/last-position
GET    /fleet/snapshot              -> dernière position de toute la flotte visible

GET    /positions                   ?vehicleId&from&to&simplify=true
GET    /positions/export            ?format=geojson|csv|kml
GET    /positions/stats             ?vehicleId&from&to

GET    /messages                    ?vehicleId&status&from&to
POST   /messages                    (PC -> véhicule)
PATCH  /messages/:id/status

GET    /geofences
POST   /geofences                   { name, kind, geojson }
PATCH  /geofences/:id
DELETE /geofences/:id

GET    /alerts                      ?status&severity
POST   /alerts/:id/ack
POST   /alerts/:id/resolve
GET    /alert-rules  POST /alert-rules  PATCH /alert-rules/:id

GET    /admin/users  POST  PATCH  DELETE
GET    /admin/devices  POST /admin/devices/:id/rotate-key  POST /:id/revoke
GET    /admin/audit                 ?actorId&action&from&to
GET    /admin/health

# service ingest (port 4001)
POST   /ingest/positions            X-Device-Key ; objet ou tableau
POST   /ingest/messages             X-Device-Key
```

### Événements Socket.IO

Rooms : `unit:<unitId>`, `vehicle:<vehicleId>`, `global`.

| Événement | Sens | Charge |
|---|---|---|
| `position:update` | S→C | `{ vehicleId, lat, lon, speed, heading, deviceTime }` |
| `vehicle:status` | S→C | `{ vehicleId, status }` |
| `message:new` | S→C | message complet |
| `message:status` | S→C | `{ id, status, at }` |
| `alert:new` | S→C | alerte complète |
| `alert:update` | S→C | `{ id, status, ackBy }` |
| `annotation:*` | S↔C | annotation |
| `presence:update` | S→C | `[{ userId, unitId }]` |
| `sync:request` | C→S | `{ since }` → renvoie les événements manqués |

**Précisions apportées en phase 4.** Le contrat effectif est
`packages/shared/src/realtime.ts` ; il s'écarte du tableau ci-dessus sur quatre
points, et chaque écart vient d'une contrainte énoncée ailleurs dans ce document
ou dans le PRD :

- `position:update` porte **un lot** `{ at, positions[] }`, une entrée par
  véhicule au plus. §7 impose d'agréger sur 500 ms ; un événement par trame
  l'aurait contredit. Un marqueur n'occupant qu'un endroit, seule la position la
  plus récente d'un véhicule survit dans un lot — la trace complète se lit par
  `GET /positions`.
- `presence:update` porte `{ at, operators[] }`, et **chaque poste reçoit une
  liste filtrée par sa portée** : la présence est une donnée d'unité, soumise au
  cloisonnement comme le reste (SECURITY.md §3).
- `sync:response` porte un statut `ok | too-old | invalid`, et rend l'**état
  courant** des véhicules ayant émis depuis la borne — non la suite des trames
  manquées, qui ferait sauter les marqueurs pour les laisser au même endroit.
- `vehicle:status`, `message:*` et `annotation:*` ne sont pas encore émis : la
  phase 7 les produira.

**Ajouté en phase 5.** `alert:new` et `alert:update` sont émis, avec deux écarts
au tableau ci-dessus :

- `alert:new` porte `{ at, alert }` où `alert` est **l'alerte complète**, dans la
  forme exacte que rend `GET /alerts`. Le bandeau de PRD.md §2 F5 doit pouvoir
  s'écrire sans un second appel : une console qui répondrait à chaque alerte par
  une requête REST arriverait en retard précisément quand il ne faut pas. Aucun
  regroupement, contrairement aux positions — une alerte est rare et
  signifiante, la retarder d'un demi-battement n'économiserait rien et
  décalerait le son.
- `alert:update` porte `{ at, id, vehicleId, status, ackById, ackAt, resolvedAt,
  resolution }` là où le tableau annonce `{ id, status, ackBy }`. `resolution`
  est indispensable : sans elle, une alerte close disparaîtrait de la liste sans
  dire par quoi elle a été réglée, alors que le commentaire est obligatoire à la
  clôture. `vehicleId` évite au client un index secondaire.

Une alerte relève de l'unité de son véhicule : elle part vers `global` et
`unit:<id>`, comme une position. Les deux producteurs — le moteur de règles et
le routeur REST, qui diffuse acquittements et clôtures — passent par le même
publieur (`realtime/alert-publisher.ts`) et ne nomment jamais une room
eux-mêmes. C'est ce qui étend aux alertes le cloisonnement de la tâche 2.7.

Rooms : un client de portée totale (`ADMIN`) entre dans `global` et dans aucune
room d'unité — les énumérer au handshake le rendrait aveugle aux unités créées
ensuite. Une donnée d'unité est donc émise vers `global` **et** `unit:<id>`.
`vehicle:<id>` n'est utilisée par personne à ce stade.

L'abonnement est prononcé au handshake à partir du jeton ; aucun événement client
ne permet de rejoindre une room. La connexion est coupée à l'expiration du jeton
d'accès : sans cela, une autorisation de quinze minutes deviendrait perpétuelle.

---

## 5. Moteur de règles

`packages/shared/src/rules/` — chaque règle expose :

```ts
type Rule<P> = {
  type: AlertType;
  severity: Severity;
  trigger: 'position' | 'tick';
  // évaluation à la réception d'une trame : une fenêtre des dernières positions
  onPosition?(ctx: RuleContext, track: VehicleTrack, params: P): AlertDecision | null;
  // évaluation périodique (règles par absence)
  onTick?(ctx: RuleContext, vehicle: VehicleState, params: P): AlertDecision | null;
};
```

Contraintes :
- Fonctions **pures et testables** : entrée = état + positions, sortie = décision.
  Aucun accès direct à la base dans la règle ; le contexte fournit les données.
- Chaque règle a son fichier de tests avec au minimum : cas nominal, cas limite,
  cas de bruit GPS, cas de trame en retard.
- `SORTIE_DE_ZONE` : marge d'hystérésis de 200 m et **deux positions
  consécutives** hors zone avant déclenchement.

**Précisions apportées en phase 5.**

- `onPosition` reçoit une **fenêtre** (`VehicleTrack.recent`, la plus récente en
  tête) et non une position isolée. La confirmation sur deux points l'exige, et
  un compteur tenu en mémoire ne survivrait ni à un redémarrage, ni à une trame
  en retard.
- La situation vis-à-vis des zones arrive dans la fenêtre sous forme d'une
  **distance signée** à la frontière : positive à l'intérieur, négative à
  l'extérieur. Une seule grandeur porte alors l'hystérésis dans les deux sens,
  et la combinaison absurde « dedans, à 300 m dehors » est impossible à
  exprimer. Elle est calculée par `ST_Intersects` + `ST_Distance` sur
  `ST_Boundary`, et non par `ST_DWithin` : il fallait la distance elle-même, pas
  un booléen.
- Les règles ne connaissent pas les alertes ouvertes. Elles répondent à « la
  condition est-elle remplie maintenant ? », jamais à « faut-il prévenir ? » —
  l'anti-rebond est tenu par le moteur et par la base (`INSERT ... WHERE NOT
  EXISTS`).
- Le **registre** (`rules/registry.ts`) relie chaque règle au schéma Zod de ses
  paramètres, seul endroit où le `jsonb` d'`alert_rules` redevient une forme
  connue. Des paramètres illisibles font retomber sur les valeurs par défaut
  plutôt que d'éteindre la règle : une surveillance qui se tait sans le dire est
  plus dangereuse qu'un seuil approximatif.
- `DEVIATION_ITINERAIRE` n'a pas de règle — aucun itinéraire assigné n'existe
  dans le modèle de données. L'exclusion est portée par le type `RuleAlertType`.

L'exécution vit dans `apps/api/src/modules/alerts/` :
`evaluation-repository.ts` (tout le SQL : trace + zones, état de flotte,
configuration, insertion anti-rebond), `engine.ts` (précédence, appel,
persistance, diffusion). Le balayage périodique est une file pg-boss,
`apps/api/src/jobs/scheduler.ts`, cadencée `* * * * *`.

---

## 6. Cartographie hors-ligne

1. Extraire la zone d'intérêt d'OpenStreetMap (Geofabrik) au format `.osm.pbf`.
2. Générer les tuiles vectorielles avec `tilemaker` ou `planetiler` → `.mbtiles`.
3. Servir via `tileserver-gl` (conteneur) ou convertir en `.pmtiles` servi
   statiquement par le backend.
4. Le style MapLibre est **local** (`/public/styles/sentinel-dark.json`), les glyphes
   et sprites également. Aucune URL externe.
5. Couche relief optionnelle : terrain-RGB généré depuis SRTM 30 m.
6. Prévoir un script `tools/tiles/build.sh` documenté, et vérifier le poids : une
   région comme le Niger tient largement sous 2 Go en zoom 0–14.

**Test d'acceptation :** couper l'accès Internet du poste, recharger l'application,
tout doit fonctionner à l'identique.

**Ce qui a été retenu en phase 6**, et qui s'écarte des points ci-dessus :

- **(3) `tileserver-gl`**, pas de `.pmtiles` servi par le backend. L'image
  embarque les glyphes, qu'il faudrait sinon se procurer séparément — et c'est
  sans eux, pas sans tuiles, que la carte devient muette.
- **Le navigateur ne joint jamais le port 8080.** Il demande `/tiles/…` sur sa
  propre origine ; `apps/web/next.config.ts` réachemine vers
  `TILES_UPSTREAM_URL`. Sans cela, la CSP `default-src 'self'` de SECURITY.md §4
  refuserait les tuiles : servi localement n'est pas de même origine. Le même
  chemin vaut derrière le proxy inverse de la tâche 8.6.
- **(4) Les sprites sont dans `apps/web/public/styles/`**, versionnés (2 Ko),
  et non chez le serveur de tuiles : `tileserver-gl` n'expose de sprites que
  rattachés à un style qu'il héberge, ce qui aurait déplacé le style hors de
  l'emplacement fixé ici. Les glyphes, eux, restent hors dépôt.
- **(5) Copernicus DEM GLO-30**, pas SRTM : SRTM impose un compte Earthdata
  qu'aucun script ne peut automatiser. Et la couche relief n'est **pas déclarée
  par défaut** — `tileserver-gl` refuse de démarrer si une archive déclarée
  manque, ce qui ferait tomber le fond de carte entier sur un poste qui ne l'a
  pas construite.

Le détail est dans `tools/tiles/README.md`, les mesures dans `TASKS.md` phase 6.

---

## 7. Performance

- Partitionnement mensuel de `positions` (extension `pg_partman` ou script maison).
- Table `vehicle_last_position` maintenue à jour (upsert à chaque insertion) pour
  que le snapshot de flotte soit un seul `SELECT` sur 200 lignes, jamais un
  `DISTINCT ON` sur des millions.
- Simplification serveur des traces avant envoi. **Précision apportée en phase 3 :**
  la fonction employée est `ST_Simplify` (Douglas-Peucker, l'algorithme nommé par
  `PRD.md` §2 F3) et non `ST_SimplifyPreserveTopology`. Cette dernière passe par GEOS,
  qui travaille en 2D et **supprime l'ordonnée M** — celle qui porte l'horodatage de
  chaque point et permet de rendre une trace simplifiée gardant vitesse, cap et
  batterie. La préservation de topologie, elle, n'a rien à préserver sur une trace
  ouverte : elle sert aux polygones.
- Diffusion temps réel groupée : agréger les positions sur 500 ms et envoyer un lot,
  plutôt qu'un message WebSocket par trame.
- Agrégats quotidiens par véhicule (distance, durée en mouvement) calculés la nuit.
