# TASKS.md — SENTINEL

Exécuter dans l'ordre. Une phase n'est terminée que si son **critère de sortie** est
vérifié. Cocher au fur et à mesure.

---

## Phase 0 — Fondations (≈ 3 j)

- [x] 0.1 Monorepo pnpm workspaces : `apps/web`, `apps/api`, `apps/ingest`, `packages/shared`, `packages/db`, `tools/simulator`
- [x] 0.2 TypeScript strict partagé, ESLint + Prettier, config de base
- [x] 0.3 `docker-compose.yml` : postgres 16 + postgis, volume persistant
- [x] 0.4 `packages/db` : Prisma, connexion, extension `postgis` activée par migration
- [x] 0.5 `env.ts` validé par Zod dans chaque app, `.env.example` complet
- [x] 0.6 Vitest configuré, un test factice qui passe dans chaque package
- [x] 0.7 Scripts racine : `dev`, `build`, `typecheck`, `test`, `db:*`

**Sortie :** `pnpm dev` démarre les trois apps, `pnpm test` passe.

---

## Phase 1 — Données et ingestion (≈ 5 j)

- [x] 1.1 Schéma Prisma complet (cf. `ARCHITECTURE.md` §3)
- [x] 1.2 Migration SQL brute : table `positions` partitionnée, colonnes `geography`, index GiST
- [x] 1.3 Table `vehicle_last_position` + trigger ou upsert applicatif
- [x] 1.4 Seed : 3 unités, 6 utilisateurs (un par rôle), 12 véhicules, 12 terminaux, 3 zones
- [x] 1.5 `apps/ingest` : auth par `X-Device-Key` (argon2id + cache), rate limiting par terminal
- [x] 1.6 `POST /ingest/positions` : Zod, plausibilité, lots, idempotence, `dead_letter`
- [x] 1.7 `pg_notify('position_new')` après insertion effective
- [x] 1.8 `tools/simulator` complet avec tous les scénarios de `CONVENTIONS.md` §7
- [x] 1.9 Tests : trame valide, invalide, doublon, lot hors ordre, clé révoquée, clé inconnue

**Sortie :** le simulateur tourne 10 min, la base se remplit, aucun doublon, les
scénarios `perte-comm` et `rafale-differee` sont correctement absorbés.

---

## Phase 2 — Auth, permissions, audit (≈ 4 j)

- [x] 2.1 `POST /auth/login` argon2id, JWT access 15 min + refresh 7 j (rotation, refresh en cookie httpOnly)
- [x] 2.2 Middleware d'authentification + `requirePermission`
- [x] 2.3 `packages/shared/permissions.ts` : matrice rôle × action × ressource, testée exhaustivement
- [x] 2.4 Portée par unité : helper `visibleUnitIds(user)` (récursif), appliqué à **toutes** les requêtes de données
- [x] 2.5 Verrouillage de compte : 5 échecs → 15 min, journalisé
- [x] 2.6 `AuditLog` append-only + middleware d'écriture automatique sur les actions sensibles
- [x] 2.7 Tests : un `OPERATEUR` de l'unité A ne peut lire aucune donnée de l'unité B (API et Socket.IO)

**Sortie :** tests de permission verts, y compris tentatives de contournement par ID direct.

> **2.4 — « appliqué à toutes les requêtes de données ».** Aucune route métier
> n'existe encore : la phase 2 livre le mécanisme (`visibleUnitIds`,
> `unitScopeFilter`, `unitScopeArray`, `assertUnitVisible`) et l'éprouve contre
> la base seedée. Chaque lecture de la phase 3 doit passer par l'un de ces
> quatre points d'entrée — c'est la seule façon de tenir la promesse.
>
> **2.7 — volet Socket.IO livré en phase 4.** Le handshake appelle
> `visibleUnitIds` et n'abonne qu'aux rooms qui en découlent ; le cloisonnement
> sur socket est éprouvé sur de vrais clients dans
> `apps/api/tests/realtime-server.test.ts`. Le volet API l'était déjà
> (`apps/api/tests/authorization.test.ts`, `apps/api/tests/scope.db.test.ts`).

---

## Phase 3 — API métier (≈ 5 j)

- [x] 3.1 `GET /fleet/snapshot` (< 200 ms sur 200 véhicules)
- [x] 3.2 `GET /positions` avec `from/to/simplify`, pagination par curseur
- [x] 3.3 `GET /positions/stats` : distance (`ST_Length` sur trajectoire), arrêts, vitesses
- [x] 3.4 `GET /positions/export` : GeoJSON, CSV, KML (en flux, pas en mémoire) + audit
- [x] 3.5 CRUD `geofences` avec validation GeoJSON et vérification de polygone valide (`ST_IsValid`)
- [x] 3.6 Messages : `POST /messages`, liste, transitions d'état, `POST /ingest/messages`
- [x] 3.7 Alertes : liste, ack, resolve, CRUD des règles
- [x] 3.8 `GET /admin/health`
- [x] 3.9 Tests Supertest sur chaque route (cas nominal + 401 + 403 + 422)

**Sortie :** collection de requêtes (`.http` ou Bruno) couvrant toute l'API, tout vert.

> **3.9 — l'exhaustivité est vérifiée par le code, pas par la relecture.**
> `apps/api/tests/routes-matrix.test.ts` lit les routes montées sur la pile
> d'Express et les confronte à sa table : une route ajoutée sans cas de test
> fait échouer la suite. La collection `API.http` (racine) couvre les mêmes
> routes plus les deux du service d'ingestion, et a été jouée en réel contre
> les services démarrés — connexion, ingestion, historique, zones, messagerie,
> règles, administration, cloisonnement inter-unités.
>
> **Écart assumé à ARCHITECTURE.md §4.** Les routes `GET /vehicles`,
> `/vehicles/:id`, `/vehicles/:id/last-position` et le CRUD `/admin/users`
> `/admin/devices` n'existent pas : elles ne figurent dans aucune tâche de la
> phase 3. La fiche véhicule de PRD.md §2 F2 se compose de `/fleet/snapshot` et
> de `/messages?vehicleId=…` ; l'administration des comptes et des terminaux
> relève de la tâche 7.13, qui aura besoin de son propre module.
>
> **Complété en cours de route :** le trigger `positions_touch_device`
> (migration `20260813100000_device_last_seen`). `devices.last_seen_at` était
> décrit par le schéma comme « mis à jour à l'ingestion » sans que rien ne
> l'écrive — l'indicateur « terminaux actifs / silencieux » de la tâche 3.8
> aurait affiché zéro terminal actif en permanence.

---

## Phase 4 — Temps réel (≈ 3 j)

- [x] 4.1 Socket.IO avec authentification JWT au handshake
- [x] 4.2 Abonnement automatique aux rooms selon `visibleUnitIds` — **inclut le
      volet Socket.IO de la tâche 2.7** : un `OPERATEUR` de l'unité A ne reçoit
      aucun événement de l'unité B
- [x] 4.3 Écoute `pg_notify` → diffusion groupée toutes les 500 ms
- [x] 4.4 `sync:request { since }` : rattrapage après reconnexion
- [x] 4.5 Présence des opérateurs connectés
- [x] 4.6 Test de charge : 20 clients + 200 véhicules à 1 trame/10 s, latence mesurée

**Sortie :** deux navigateurs ouverts affichent le même mouvement en < 2 s ; couper
puis rétablir le réseau d'un client ne laisse aucun trou.

> **Mesure du 14/08/2026** (`pnpm loadtest`, valeurs par défaut = la charge de la
> tâche 4.6, sur un poste de développement) : 1 200 trames écrites à 20 /s — la
> cadence visée —, **24 000 réceptions sur 24 000 attendues (100 %)**, latence
> médiane 267 ms, p95 501 ms, p99 520 ms, maximum 560 ms. Le regroupement de
> 500 ms explique l'essentiel de ces chiffres (une trame attend 250 ms en
> moyenne) ; le critère des 2 s est tenu avec une marge d'un facteur trois sur
> le pire cas. L'outil crée sa propre flotte de 200 véhicules et la retire.
>
> **Une dépendance hors CONVENTIONS.md §3 : `pg`.** `LISTEN` n'est pas une requête
> mais un abonnement sur une connexion permanente ; Prisma n'expose rien de tel
> et son pool recyclerait la connexion, emportant l'abonnement avec elle. `pg`
> est le pilote sur lequel Prisma s'appuie côté Node et la dépendance de
> `pg-boss`, prévu au §3 pour la phase 5 : il entre dans l'arbre de toute façon.
> Il ne sert qu'à écouter — aucune lecture de données ne passe par lui.
>
> **Précisions sur les événements d'ARCHITECTURE.md §4**, reportées aussi dans
> ce fichier :
>
> - `position:update` porte **un lot** (`{ at, positions[] }`) et non une
>   position isolée : §7 impose l'agrégation sur 500 ms, et un événement par
>   trame l'aurait contredite. Une entrée par véhicule au plus — la position la
>   plus récente ; les points intermédiaires restent lisibles par
>   `GET /positions`, qui fait foi pour l'historique.
> - `presence:update` porte `{ at, operators[] }` plutôt qu'un tableau nu, et
>   **chaque poste reçoit une liste filtrée par sa portée** : la présence est
>   une donnée d'unité comme une autre.
> - `sync:response` porte un statut (`ok` / `too-old` / `invalid`) : une liste
>   vide a trois causes qui appellent trois conduites, et les confondre
>   laisserait une carte figée passer pour une flotte immobile.
> - `vehicle:status`, `message:*`, `alert:*` et `annotation:*` ne sont **pas**
>   émis : rien ne les produit encore (phases 5 et 7). Les déclarer dans le
>   contrat partagé laisserait croire le contraire.
>
> **Rattrapage : l'état, pas le journal.** `sync:request` rend la dernière
> position connue des véhicules ayant émis depuis la borne, lue sur
> `vehicle_last_position`. Rejouer les trames manquées une à une ferait sauter
> les marqueurs pour les laisser au même endroit, et `positions` n'est pas
> indexée sur `server_time` — la même sélection y balaierait toutes les
> partitions de la fenêtre. La trace détaillée d'une coupure se lit par
> `GET /positions`, qui est indexé pour cela.
>
> **Le socket ne survit pas à son jeton.** Un jeton d'accès vaut quinze minutes
> (SECURITY.md §1), un socket peut rester ouvert des heures : la connexion est
> coupée à l'expiration, à charge pour le client de rafraîchir, de reconnecter
> et d'appeler `sync:request`. Sans cela, ni une révocation ni une
> réorganisation d'unités ne rattraperait jamais une connexion établie.
>
> **Complété en cours de route :** `serverTime` dans la charge de `pg_notify`
> (migration `20260814090000_position_notify_server_time`). La charge d'origine
> ne portait que `deviceTime`, alors que CONVENTIONS.md §5.6 exige les deux
> horodatages ensemble — c'est leur écart qui distingue un véhicule immobile
> depuis trente minutes d'un lot différé arrivé à l'instant.

---

## Phase 5 — Moteur d'alertes (≈ 4 j)

- [x] 5.1 Interface `Rule` + registre
- [x] 5.2 Règles `PERTE_COMM`, `IMMOBILISATION`, `BATTERIE_FAIBLE` (via `onTick`, pg-boss 60 s)
- [x] 5.3 Règles `SORTIE_DE_ZONE`, `ENTREE_ZONE_INTERDITE` avec hystérésis 200 m + confirmation sur 2 points
- [x] 5.4 Règle `EXCES_VITESSE`
- [x] 5.5 Anti-rebond : pas de redéclenchement tant que l'alerte est active
- [x] 5.6 Diffusion `alert:new` + `alert:update`
- [x] 5.7 Tests unitaires par règle : nominal, limite, bruit GPS, trame en retard

**Sortie :** chaque scénario du simulateur produit exactement l'alerte attendue,
une seule fois.

> **Où vit quoi.** Les règles sont dans `packages/shared/src/rules/`, en
> fonctions pures (ARCHITECTURE.md §5) ; leur exécution est dans
> `apps/api/src/modules/alerts/` — `evaluation-repository.ts` porte tout le SQL
> de la phase, `engine.ts` ne fait que choisir la configuration, appeler et
> persister. Aucun seuil, aucune distance, aucune durée n'est écrite dans le
> moteur : un moteur qui « corrigerait » une décision de règle rendrait les
> tests de cette règle menteurs.
>
> **5.5 — « tant que l'alerte est active » se lit « tant qu'elle n'est pas
> close ».** PRD.md §2 F5 dit « ne se redéclenche pas avant résolution », et une
> alerte `ACQUITTEE` est prise en charge par quelqu'un : en rouvrir une seconde
> effacerait son geste. L'anti-rebond couvre donc `ACTIVE` **et** `ACQUITTEE`.
> Il est porté par un `INSERT ... SELECT ... WHERE NOT EXISTS` — une seule
> instruction, sans fenêtre entre le contrôle et l'écriture. Une contrainte
> d'unicité partielle l'exprimerait mieux, mais Prisma ne sait pas la décrire et
> la migration suivante la supprimerait : c'est l'arbitrage déjà consigné pour
> `DeviceAssignment` dans `schema.prisma`.
>
> **Les valeurs par défaut s'appliquent sans configuration préalable.** PRD.md
> §2 F5 donne un « paramètre défaut » à chaque règle ; une console où rien ne
> partirait tant qu'un administrateur n'a pas créé sept lignes serait un mauvais
> défaut, et l'oubli ne se verrait qu'à l'incident. Une ligne `alert_rules`
> **surcharge** ou **désactive**. Précédence : véhicule > unité la plus proche
> (ancêtres compris) > globale > défauts du registre. Deux règles de même type
> et de même portée ne sont pas interdites par le CRUD de la tâche 3.7 ; la plus
> ancienne l'emporte, et l'ordre est imposé par la requête plutôt que laissé à
> PostgreSQL.
>
> **`DEVIATION_ITINERAIRE` n'a pas de règle.** Le type figure dans
> l'énumération et dans le tableau de PRD.md §2 F5, mais aucune tâche de la
> phase ne la demande et le modèle de données ne porte **aucun itinéraire
> assigné** : il n'y a rien à quoi mesurer un écart. L'exclusion est nommée dans
> le type `RuleAlertType` plutôt que laissée comme un trou dans un `Record` —
> le jour où les itinéraires existeront, la retirer fera échouer la compilation
> tant que la règle manquera.
>
> **Sévérités.** Le PRD n'en fixe aucune. Retenu, et figé par un test :
> `ENTREE_ZONE_INTERDITE` URGENTE (seule des six — c'est le cas du bandeau
> sonore), `SORTIE_DE_ZONE` et `PERTE_COMM` HAUTE, `IMMOBILISATION` et
> `EXCES_VITESSE` NORMALE, `BATTERIE_FAIBLE` BASSE. Deux règles modulent :
> batterie sous 5 % et dépassement de plus de 30 km/h passent en HAUTE.
>
> **La confirmation sur deux points est relue en base, pas comptée en
> mémoire.** Un compteur incrémenté à chaque trame ne survivrait ni à un
> redémarrage, ni à une trame en retard — un lot différé remonte des points
> antérieurs à ce qui est déjà connu, et les compter comme consécutifs
> confirmerait une sortie vieille d'une demi-heure. La fenêtre est donc relue,
> ordonnée par `deviceTime` décroissant.
>
> **Deux cadences.** Les règles à la position sont regroupées sur 500 ms, comme
> la diffusion et sur le même flux `pg_notify` : sans regroupement, le coût du
> moteur suivrait le débit de trames au lieu de la taille de la flotte. Les
> règles par absence tournent au balayage pg-boss (`* * * * *`) — rien ne les
> réveillerait, leur déclencheur étant justement qu'il n'arrive rien.
>
> **Une dépendance, prévue au §3 : `pg-boss`.** Un `setInterval` de soixante
> secondes ferait la même chose en trois lignes ; deux propriétés le
> justifient — l'échéance est une ligne de table, donc elle survit au processus
> et s'observe (`apps/api/tests/alert-scheduler.db.test.ts` la lit), et le
> verrou est tenu par la base, de sorte que deux instances de l'API ne
> produisent pas deux balayages simultanés. La file est de toute façon
> l'endroit où viendront la purge de rétention et les agrégats (tâche 8.4).
>
> **`sync:request` ne rattrape pas les alertes**, et n'a pas à le faire. Le
> rattrapage de la phase 4 rend l'**état** des véhicules, pas un journal
> d'événements ; l'état des alertes, lui, se lit par
> `GET /alerts?status=ACTIVE`, qui est indexé pour cela
> (`@@index([status, triggeredAt])`) et applique la portée. Un poste qui
> reconnecte recharge donc sa console d'alertes par l'API, exactement comme il
> recharge l'instantané de flotte au premier affichage (tâche 7.8).
>
> **Vérification.** `apps/api/tests/alert-engine.db.test.ts` rejoue chaque
> situation contre les zones du seed et un vrai PostGIS : distance signée,
> hystérésis à 100 m de la frontière, portée des zones par unité, anti-rebond,
> réouverture après résolution, rafale différée.
>
> **Course du 17/08/2026** — `apps/ingest` + `apps/api` démarrés, `pnpm sim`
> avec 4 véhicules, une trame toutes les 10 s, sur un poste de développement.
> Chaque scénario ne dérange que le **premier** véhicule ; les trois autres
> roulent nominalement, et c'est ce contraste qui prouve que l'alerte vise le
> bon. Les alertes sont effacées 40 s après le départ du simulateur, une fois la
> flotte en route — les terminaux du seed portent sinon la fraîcheur de la
> session précédente, et le premier balayage ouvre un `PERTE_COMM` fondé mais
> sans rapport avec le scénario.
>
> | Scénario | Attendu | Observé |
> |---|---|---|
> | `nominal` | rien | **aucune alerte** |
> | `perte-comm` | `PERTE_COMM` | **1 × NIA-01**, `HAUTE`, datée du début du silence |
> | `immobilisation` | `IMMOBILISATION` | **1 × NIA-01**, `NORMALE`, `stationarySince` au premier point à l'arrêt |
> | `batterie-faible` | `BATTERIE_FAIBLE` | **1 × NIA-01**, `BASSE`, à 19 % pour un seuil de 20 |
> | `sortie-de-zone` | `SORTIE_DE_ZONE` | **1 × NIA-01**, rien sur les trois autres |
> | `rafale-differee` | rien | **aucune alerte** — 30 min de points hors ordre absorbés sans faux positif |
>
> Aucun refus d'ingestion sur aucune course. Les seuils de `PERTE_COMM` et
> d'`IMMOBILISATION` ont été abaissés à 2 min par des lignes `alert_rules` pour
> que chaque course tienne en quelques minutes : c'est la même chaîne, avec la
> configuration que le CRUD de la tâche 3.7 sait déjà écrire, et cela éprouve la
> surcharge de paramètres par la même occasion.
>
> **Trois enseignements du harnais**, qui valent d'être notés parce qu'ils
> décrivent le comportement du moteur devant une configuration maladroite — ce
> qu'aucun test ne vérifiait en conditions réelles :
>
> 1. Un champ étranger glissé dans `params` (`{ minutes: 2, origine: "e2e" }`)
>    est refusé par le schéma `.strict()`, et la règle **retombe sur son défaut**
>    au lieu de s'éteindre. Vingt minutes au lieu de deux : l'alerte n'est pas
>    partie. C'est le bon comportement — l'inverse aurait arrêté une surveillance
>    sans que rien ne le signale — mais il est silencieux, et une remontée de ces
>    replis dans `GET /admin/health` mériterait d'être envisagée en phase 8.
> 2. Deux règles globales de même type peuvent coexister ; la plus ancienne
>    l'emporte. Une règle désactivée mais plus ancienne **éteint** donc la règle
>    active créée à côté d'elle. Le CRUD de la tâche 3.7 ne l'interdit pas ;
>    l'interface d'administration (tâche 7.13) devrait au minimum le signaler.
> 3. La batterie s'est arrêtée à 20 % pile lors d'une première course : la règle
>    déclenchant strictement en dessous, rien n'est parti. Le paramètre se lit
>    exactement comme il s'écrit, et la course a été rallongée.

---

## Phase 6 — Carte hors-ligne (≈ 3 j)

- [x] 6.1 `tools/tiles/build.sh` : `.osm.pbf` → `.mbtiles` (planetiler), zoom 0–14
- [x] 6.2 Conteneur tileserver-gl, ou service `/tiles` dans le backend
- [x] 6.3 Style MapLibre sombre local + glyphes + sprites, aucune URL externe
- [x] 6.4 Couche relief (optionnelle)
- [x] 6.5 Test d'acceptation hors-ligne : réseau coupé, application pleinement fonctionnelle

**Sortie :** le fond de carte se construit, se sert et se contrôle sans qu'aucune
requête ne sorte de la machine. `tools/tiles/README.md` documente la chaîne.

> **6.2 — le conteneur, pas une route du backend.** Les deux étaient ouverts.
> `tileserver-gl` l'emporte pour une raison prosaïque : il embarque déjà les
> glyphes. Servir des tuiles depuis Express est facile ; se procurer hors ligne
> un jeu de plages `.pbf` de police ne l'est pas, et c'est pourtant sans elles
> que la carte devient muette. Le conteneur apporte les deux, sans ajouter la
> moindre dépendance npm. Il rejoint le port 8080 déjà réservé par CONVENTIONS.md §3
> et le schéma d'ARCHITECTURE.md §2.
>
> **Une seule origine, et c'est la vraie décision de la phase.** Le navigateur
> ne s'adresse jamais au port 8080 : il demande `/tiles/…` sur sa propre
> origine, que `apps/web/next.config.ts` réachemine côté serveur.
>
> SECURITY.md §4 promet une CSP `default-src 'self'` sans exception de domaine,
> « les tuiles sont locales ». Servi localement ne veut pas dire de même
> origine : `http://localhost:8080` en est une autre, et la CSP la refuserait —
> la promesse était donc fausse telle qu'écrite. Le proxy la rend littérale, et
> le style reste un fichier statique portant les mêmes chemins en développement
> et derrière le proxy inverse de la tâche 8.6. Aucun gabarit à substituer,
> aucune adresse à réécrire selon l'environnement.
>
> Conséquence : `NEXT_PUBLIC_TILES_URL` devient `TILES_UPSTREAM_URL`, sans
> préfixe public. Publier dans le bundle une adresse interne que le navigateur
> n'a pas le droit de joindre aurait entretenu exactement le malentendu que
> cette phase corrige. La variable a disparu de `apps/web/lib/env.ts`, où un
> commentaire dit pourquoi — sans quoi le prochain lecteur la « rétablira ».
>
> Le style ne passe pas non plus par un TileJSON (`"url"`) mais liste ses
> tuiles en clair : `tileserver-gl` construit les adresses d'un TileJSON depuis
> l'en-tête `Host`, qui ne survit pas à un proxy.
>
> **6.3 — cinq formes, pas cinq pictogrammes.** Les jeux d'icônes publics
> (Maki, Temaki) se récupèrent sur une CDN : hors sujet ici. `make-sprite.mjs`
> engendre la feuille sans aucune dépendance — `zlib` est dans Node, et un PNG
> n'est qu'un en-tête et des lignes compressées. À seize pixels un pictogramme
> devient une tache ; un cercle, une croix, un losange, un carré et un triangle
> restent distincts. La forme classe, le libellé nomme.
>
> Le sprite (2 Ko) est **versionné** auprès du style ; les glyphes (2,1 Mo de
> binaires) ne le sont pas. Ce n'est pas une incohérence : `tileserver-gl`
> n'expose de sprites que rattachés à un style qu'il héberge lui-même, ce qui
> aurait déplacé `sentinel-dark.json` hors de `apps/web/public/styles`,
> l'emplacement fixé par ARCHITECTURE.md §6.4.
>
> Une seule famille de police est disponible hors ligne, *Noto Sans Regular* :
> le style n'a donc **aucune graisse**, et hiérarchise ses libellés par la
> taille, la couleur et le halo. Un style réclamant « Noto Sans Bold »
> afficherait des libellés vides, avec pour seul signal un 404 dans la console
> — le genre de panne qui se découvre en démonstration. Le test l'interdit.
>
> **6.4 — le relief existe, il n'est pas branché, et c'est délibéré.**
> `tileserver-gl` **refuse de démarrer** si une archive déclarée manque : il
> boucle en répétant « Not valid input file » (constaté). Une couche relief
> laissée déclarée « au cas où » ferait donc tomber le fond de carte entier sur
> un poste qui ne l'a pas construite. `build-terrain.sh` ne l'ajoute à la
> configuration qu'une fois le fichier produit, et `--remove` l'en retire sans
> effacer l'archive.
>
> Source d'altitude : **Copernicus DEM GLO-30** et non SRTM comme le suggère
> ARCHITECTURE.md §6.5 — SRTM impose un compte Earthdata, qu'aucun script ne
> peut automatiser, et GLO-30 est plus récent à résolution égale.
>
> **Aucune dépendance npm ajoutée.** Trois images Docker, toutes épinglées
> (SECURITY.md §7) : `planetiler:0.10.2`, `tileserver-gl:v5.6.0`,
> `gdal:ubuntu-small-3.13.3`. Les deux dernières ne servent qu'à la
> construction ; seule `tileserver-gl` tourne en exploitation.
>
> **Course du 19/08/2026**, sur un poste de développement, emprise de Niamey
> (`--bbox=1.85,13.35,2.35,13.75`) :
>
> | Étape | Résultat |
> |---|---|
> | `build.sh`, zoom 0–14 | `sentinel.mbtiles` **5,3 Mo** — 30 min dont ~28 de téléchargement des 1,5 Go de sources planétaires |
> | `assets.sh` | **256** plages de glyphes, sprite 5 marques aux deux densités |
> | Tuiles servies | z0, z7, z12, z14 sur Niamey : **200**, 7,9 ko à 185 ko |
> | `build-terrain.sh` | `relief.mbtiles` **6,5 Mo** ; altitude source 200,11 m, encodée R=1 G=142 B=116 → **200,4 m** (le pixel voisin de 30 m) |
> | Origine unique | style, sprite, tuile et glyphe tous en **200 sur `localhost:3000`**, la tuile et le glyphe via la réécriture |
>
> **6.5 — ce qui est démontré, et ce qui reste à observer.** Le critère écrit
> est « réseau coupé, application pleinement fonctionnelle ». Deux des trois
> termes manquent encore à cette phase : l'application n'existe pas (phase 7),
> et couper une carte réseau n'est pas à la portée d'une suite de tests. Ce qui
> a été fait, et qui couvre la seule cause possible d'échec :
>
> - `tools/tiles/tests/offline.test.ts` (21 cas) refuse toute URL absolue dans
>   les artefacts servis au navigateur — style, index de sprites, configuration
>   du serveur — et vérifie que style, sprites et glyphes se répondent
>   mutuellement. Un `text-font` sans police, une icône sans marque, une image
>   Docker non épinglée ou une archive optionnelle déclarée font échouer la
>   suite.
> - `pnpm tiles:verify` demande une par une chacune des ressources que le style
>   réclamera : tuiles à trois zooms sur le centre déclaré, plages de glyphes,
>   fichiers de sprites. **Joué le 19/08/2026 : tout répond.**
> - La chaîne complète a été traversée sur l'origine du frontend, `next dev`
>   démarré (voir tableau ci-dessus).
>
> **Le débranchement physique reste un geste d'opérateur**, et il n'a pas été
> exécuté ici : c'est `pnpm tiles:verify` avec le câble retiré, une commande,
> documentée dans `tools/tiles/README.md`. Le dire plutôt que cocher en
> silence — un test d'acceptation dont on affirme le résultat sans l'avoir joué
> ne vaut rien.

---

## Phase 7 — Frontend (≈ 10 j)

- [x] 7.1 Shell d'application : layout, thème sombre, navigation, gestion de session
- [x] 7.2 Page de connexion + refresh automatique du token
- [x] 7.3 **Vue carte** : MapLibre, marqueurs orientés, couleurs de statut, clustering
- [x] 7.4 Panneau flotte : liste, recherche, filtres, sélection synchronisée avec la carte
- [x] 7.5 Fiche véhicule : dernière position, âge de la trame, batterie, derniers messages
- [x] 7.6 Branchement Socket.IO + indicateur de connexion et de fraîcheur des données
- [x] 7.7 Couche zones : affichage + outils de dessin (polygone, cercle) + édition
- [x] 7.8 Console d'alertes : bandeau, liste, son sur `URGENTE`, ack/résolution
- [x] 7.9 Messagerie : composition par code, fil par véhicule, diffusion, accusés
- [x] 7.10 **Historique** : sélection, trace, rejeu avec curseur temporel et vitesse variable
- [x] 7.11 Statistiques et exports
- [x] 7.12 Annotations partagées — **inclut le module API `/annotations`**, absent
      de la phase 3 (voir la note)
- [x] 7.13 Administration : utilisateurs, véhicules, terminaux (rotation/révocation de clé), audit
      — **inclut le module API `/admin` et les répertoires `/units` et `/vehicles`**,
      renvoyés ici par la note de la tâche 3.9
- [x] 7.14 États vides, états de chargement, gestion d'erreur, accessibilité clavier

**Sortie :** un opérateur peut suivre la flotte, réagir à une alerte et rejouer une
mission sans aucune instruction écrite.

> **7.1 — le thème est un jeu de jetons, pas une variante `dark:`.** Tailwind v4,
> sans `tailwind.config.js` : la configuration est dans `app/globals.css`. Les
> couleurs sont sémantiques (`bg-surface`, `text-ink-muted`, `text-alert`), le
> sombre est écrit dans `:root` et `html.light` le remplace. Un composant n'a
> donc **aucun** moyen de connaître le thème courant. L'usage habituel —
> `bg-white dark:bg-slate-900` sur chaque élément — fait porter deux thèmes à
> chaque composant, et il suffit d'en oublier la moitié une fois pour qu'un
> panneau reste blanc au milieu d'une carte noire. Le thème clair de PRD.md §5
> n'est pas un ajout à faire plus tard : il fonctionne dès maintenant, parce
> qu'il ne dépend d'aucune discipline de relecture.
>
> `@theme inline` et non `@theme` : la valeur d'un jeton est elle-même une
> variable, et sans `inline` Tailwind recopierait la valeur sombre au moment de
> la compilation — le thème clair n'aurait aucun effet.
>
> **Aucun script en ligne pour poser le thème.** La méthode courante consiste à
> lire `localStorage` dans un `<script>` du `<head>` pour éviter le
> scintillement. Elle obligerait la CSP de la tâche 8.1 à accepter
> `unsafe-inline` sur `script-src`, c'est-à-dire à ouvrir un vecteur d'injection
> pour supprimer un clignotement. La classe est posée après le montage ; le
> coût est un bref passage en sombre **pour les seuls postes ayant choisi le
> clair**, le défaut étant déjà celui du document rendu par le serveur.
>
> **Session : le jeton d'accès ne vit qu'en mémoire.** SECURITY.md §1 l'exige,
> et la conséquence est structurante : un rechargement de page perd le jeton,
> pas la session. Le cookie de rafraîchissement, `httpOnly`, est la seule chose
> qui survive ; `AccessTokenVault` le rejoue au premier appel. L'opérateur ne
> voit pas la différence, une injection de script si — c'est tout l'intérêt.
>
> **Un rafraîchissement à la fois, et c'est un correctif de sécurité, pas une
> optimisation.** La rotation invalide le jeton consommé : deux
> `POST /auth/refresh` concurrents rejouent le même `jti`, ce que le serveur
> traite — à raison — comme un vol, et il révoque la famille entière. Deux
> chemins y menaient. Cinq requêtes parallèles butant sur un jeton expiré (le
> coffre partage sa promesse), et le double montage d'effet du mode strict de
> React (`restore()` partage la sienne). Le second ne se serait manifesté qu'en
> développement, sous la forme d'une déconnexion spontanée au premier
> chargement.
>
> **Cinq états de session, cinq écrans.** `unknown` (rien n'a encore été
> demandé), `anonymous` (le serveur a répondu qu'il n'y a pas de session),
> `unreachable` (le serveur n'a pas répondu), `password-change-required`,
> `active`. La distinction qui compte est la troisième : confondre « serveur
> muet » et « pas connecté » enverrait l'opérateur sur un formulaire de
> connexion qui ne peut pas aboutir, en lui faisant croire que sa session a
> expiré alors que c'est le lien qui est tombé. L'écran « serveur injoignable »
> propose de réessayer et conserve la session.
>
> **`GET /auth/me` après chaque ouverture de session.** Un appel de plus, pour
> deux choses que la réponse de connexion ne donne pas : la portée par unité, et
> la preuve que le jeton qu'on vient de ranger fonctionne réellement. Un jeton
> accepté à l'émission et refusé à l'usage — horloge décalée, clé tournée
> entre-temps — se voit là plutôt qu'au premier écran, sous la forme d'une page
> qui se remplit de 401.
>
> **La navigation est dérivée de `can()`, l'accueil aussi.** Chaque entrée
> déclare la permission qu'elle exige ; aucun test de rôle n'est écrit dans
> l'interface (CONVENTIONS.md §5.4). L'`ANALYSTE` n'a pas `read` sur `position` :
> la carte disparaît de sa barre sans qu'une ligne le mentionne, et sa page
> d'accueil devient la première entrée qui lui reste — `/fleet`. Un accueil codé
> en dur à `/map` l'aurait fait rebondir sur un « accès refusé » à chaque
> ouverture. Masquer n'autorise rien : le serveur refait tous les contrôles
> (SECURITY.md §3), l'interface évite seulement d'afficher une porte qui
> répondra 403.
>
> **shadcn/ui sans son outillage.** Ses composants sont du code recopié dans le
> dépôt, ce que fait sa CLI — laquelle a besoin du réseau. Ils sont donc écrits
> à la main, dans ses conventions. Deux conséquences : pas de `lucide-react`
> (six icônes tracées à la main suffisent, et un jeu d'icônes sur CDN serait de
> toute façon exclu par le hors-ligne), pas de `class-variance-authority`
> (quatre variantes de bouton tiennent dans une table). Restent **deux
> dépendances hors CONVENTIONS.md §3 : `clsx` et `tailwind-merge`**, les deux briques
> du helper `cn()` — sans lui, une classe passée à l'appel ne l'emporte pas sur
> celle de la variante, l'ordre dépendant de la feuille compilée et non de
> l'appel.
>
> **Deux déclarations remontées dans `packages/shared`.** `ErrorCode`
> (`packages/shared/src/errors.ts`) et `UnitScope` (`auth.ts`) vivaient dans
> `apps/api`. Le frontend distingue `TOKEN_EXPIRED` — rafraîchir en silence — de
> `UNAUTHENTICATED` — retour à la connexion — sur ce code et sur rien d'autre.
> Deux listes parallèles auraient fini par diverger, et la divergence se serait
> manifestée par une reconnexion automatique qui cesse de fonctionner, sans
> erreur nulle part. `apps/api` les importe désormais et les réexporte là où
> elles se lisent.
>
> **Ce que la tâche ne livre pas, et qui est visible.** Les écrans `/login` et
> `/change-password` sont des jalons nommant la tâche 7.2 ; le cadre, la garde,
> la redirection `?next=` et l'aiguillage vers le changement imposé existent
> déjà. Les six pages applicatives sont des jalons nommant la tâche qui les
> remplira — une page vide laisserait se demander, devant chaque écran, s'il
> est cassé ou seulement à venir. Le rafraîchissement **anticipé** du jeton
> (minuterie avant expiration) relève de la tâche 7.2 : ici il est paresseux,
> déclenché au premier appel qui en a besoin, ce qui suffit à REST mais pas à un
> socket ouvert des heures (tâche 7.6).
>
> **Vérification.** 38 cas dans `apps/web/tests/` — coffre, client HTTP,
> magasin de session, navigation. Le magasin est éprouvé à travers le runtime
> complet, avec un faux serveur HTTP plutôt que des dépendances simulées une à
> une : c'est l'enchaînement `refresh` → jeton → `/auth/me` qui porte le
> comportement. `next build` passe, et l'application servie répond 200 sur
> chaque route avec les deux thèmes présents dans la feuille compilée.
>
> **Les composants React ne sont pas testés unitairement.** Il y faudrait
> `jsdom` et `@testing-library/react`, absents de CONVENTIONS.md §3, pour éprouver
> surtout du balisage. Toute la logique qui décide — états de session, retentative
> après expiration, filtrage de la navigation — est hors des composants,
> précisément pour être testable sans DOM. Le rendu, lui, relève des tests
> Playwright de la tâche 8.5.

> **7.2 — le rafraîchissement paresseux ne suffisait pas, et c'est la moitié de
> la tâche.** La phase 7.1 renouvelait le jeton au moment où une requête en
> réclamait un. Cela couvre REST, où chaque appel est une occasion de le faire ;
> pas un socket ouvert des heures. La connexion Socket.IO est coupée à
> l'expiration du jeton (note de la phase 4), et un socket n'émet aucune requête
> HTTP : un poste de veille laissé ouvert aurait perdu son flux temps réel
> toutes les quinze minutes, et l'aurait retrouvé au prochain clic. `TokenRenewal`
> renouvelle **soixante secondes avant** l'échéance — au-delà des trente
> secondes de marge du coffre, pour que l'anticipé arrive toujours le premier et
> que le paresseux ne serve plus que de filet.
>
> La boucle se referme sur elle-même : chaque nouveau jeton passe par
> `onChange` du coffre, qui reprogramme le suivant. Un seul endroit change le
> jeton détenu, donc aucun chemin n'échappe à la programmation — et `null`
> (déconnexion, session révoquée) désarme. Une minuterie survivant à une
> déconnexion rejouerait un cookie révoqué, ce que le serveur compte comme une
> tentative de rejeu et sanctionne par la révocation de la famille.
>
> **Un plancher de cinq secondes, contre une horloge fausse.** Si le poste est
> en avance sur le serveur, le jeton rendu est déjà expiré : le délai calculé
> devient négatif, le renouvellement part aussitôt et rend un jeton tout aussi
> expiré. Sans plancher, la boucle tourne aussi vite que le réseau le permet.
> Avec, elle retombe à une tentative toutes les cinq secondes — assez lent pour
> qu'on s'en aperçoive, et la correction reste assurée par le coffre côté
> requêtes.
>
> **`?next=` est une entrée comme une autre.** Le paramètre vient de l'URL,
> donc de n'importe qui : `…/login?next=https://exemple.invalid` ferait de
> l'écran de connexion du poste un tremplin vers un site tiers, avec l'adresse
> du poste dans la barre pendant toute la manœuvre. `safeNextPath` écarte
> quatre formes, et la deuxième est celle que rate un contrôle naïf :
>
> 1. ce qui ne commence pas par `/` (`https://…`, `javascript:…`) ;
> 2. `//hôte` — un chemin en apparence, une **autre origine** en pratique. « Ça
>    commence par un slash » la laisse passer ;
> 3. toute barre oblique inverse : plusieurs navigateurs normalisent `\` en `/`
>    *après* l'analyse, si bien que `/\exemple.invalid` redevient
>    `//exemple.invalid` une fois le contrôle franchi ;
> 4. caractères de contrôle et espaces, qui servent à faire passer les trois
>    premières inaperçues.
>
> Un second contrôle suit, qui n'est pas de sécurité : la destination doit être
> **atteignable par le rôle**. Un lien vers `/map` reçu par courrier et ouvert
> par un `ANALYSTE` — qui n'a pas le temps réel — le déposerait sur un « accès
> refusé » juste après une connexion réussie. Il est renvoyé chez lui.
>
> **L'écran de changement de mot de passe n'est pas un supplément.** Les six
> comptes du seed portent `mustChangePassword` (SECURITY.md §1) : sans cet
> écran, personne n'entre dans la console, jamais. Il est donc livré ici, avec
> la conséquence qui le rend déroutant si elle n'est pas annoncée — le serveur
> **révoque toutes les sessions**, y compris celle qui vient de changer le mot
> de passe. Ce n'est pas un défaut à contourner : quand on ignore pourquoi un
> mot de passe change, le supposer compromis est la seule position tenable, et
> laisser vivre les autres sessions annulerait l'opération. L'écran l'annonce
> avant, et la reconnexion conserve le `?next=` d'origine.
>
> **Un mot de passe courant erroné ne ferme pas la session.** Le serveur répond
> `INVALID_CREDENTIALS`, et la conduite tentante — tout effacer et renvoyer à
> la connexion — masquerait le motif derrière un écran qui n'en dit rien. La
> session est conservée, l'erreur se pose sous le champ fautif. Le formulaire
> avertit par ailleurs que cet échec **compte comme un échec de connexion** :
> le serveur l'inscrit au compteur de verrouillage, et cinq essais malheureux
> bloquent le compte un quart d'heure alors même que l'opérateur est connecté.
>
> **La politique est vérifiée avec le schéma du serveur, pas une copie.**
> `createChangePasswordSchema` et `checkPassword` viennent de
> `packages/shared` — la règle n'existe qu'une fois (CONVENTIONS.md §5.2). L'intérêt
> n'est pas la sécurité, le serveur revérifiant tout, mais le délai : sur un
> lien lent, un refus qui arrive après un aller-retour se confond avec une
> panne. Le refus s'affiche à la sortie du champ, jamais à chaque frappe — une
> erreur qui apparaît au troisième caractère de chaque saisie n'est plus lue.
>
> Côté serveur, un refus de politique est un 422 portant
> `details: [{ path, message }]`. `firstValidationMessage` en retient **le
> premier** : `checkPassword` s'arrête au premier manquement, et empiler des
> messages dont un seul est vrai à la fois brouillerait la correction à
> apporter.
>
> **Le formulaire n'apparaît que dans les deux états où se connecter veut dire
> quelque chose** — `anonymous` et `unreachable`. Pendant `unknown`, la session
> est en cours de restauration : afficher les champs ferait clignoter un écran
> de connexion devant quelqu'un qui a déjà une session, c'est-à-dire dans le cas
> le plus courant, celui de l'onglet rechargé.
>
> **Vérification.** 24 cas ajoutés (65 au total pour `apps/web`) : planificateur
> de renouvellement à minuteries feintes — échéance, remplacement,
> désarmement, jeton déjà expiré, échec absorbé —, le même câblé au runtime
> complet, `safeNextPath` sur les quatre formes écartées, `resolveDestination`
> sur le rôle, et le changement de mot de passe dans ses cinq issues.
>
> **Course du 29/08/2026**, API démarrée contre la base de développement. Le
> contrat dont dépend le frontend a été vérifié en réel, à la requête près :
> préflight CORS sur `/auth/login` (`Allow-Origin` nommé, `Allow-Credentials`),
> connexion refusée → `401 INVALID_CREDENTIALS` avec le corps attendu,
> rafraîchissement sans cookie → `401 UNAUTHENTICATED` accompagné d'un
> `Set-Cookie` d'effacement portant exactement les attributs de la pose
> (`Path=/auth; HttpOnly; Secure; SameSite=Strict`) — sans quoi le navigateur
> conserverait l'ancien.
>
> **Ce qui n'a pas été joué : le parcours dans un navigateur.** Enchaînement
> connexion → changement imposé → reconnexion → destination `?next=`, cookie
> réellement porté d'une origine à l'autre, et renouvellement anticipé après
> quatorze minutes d'onglet ouvert. Rien ici ne peut le faire : ce sont les
> tests Playwright de la tâche 8.5. Le dire plutôt que de cocher en silence.

> **7.3 — la carte ne décide de rien.** Tout ce qui se raisonne — le
> vieillissement d'un statut, la mise en couche de points, les expressions de
> couches, l'emprise — vit dans `apps/web/lib/map/`, en fonctions pures.
> `components/map/fleet-map.tsx` ne fait que le travail impératif que MapLibre
> impose : créer la carte, y verser des données, défaire à la sortie. C'est ce
> qui rend la tâche éprouvable sans navigateur : quarante cas de test portent
> sur les décisions, aucun sur le rendu.
>
> **Les marqueurs vieillissent tout seuls, et c'est le point central.** Un seul
> instantané est demandé ; **rien n'est réinterrogé**, la fraîcheur devant venir
> du flux Socket.IO (tâche 7.6). Un sondage périodique installé ici serait à
> retirer à ce moment-là, et vingt postes rechargeant leur flotte toutes les dix
> secondes produiraient une charge sans rapport avec l'activité réelle
> (ARCHITECTURE.md §7). L'affichage ne se fige pas pour autant : `statusAt()`
> recalcule le statut à chaque battement de trente secondes, et un véhicule qui
> cesse d'émettre passe en ambre puis en rouge sans qu'aucune requête ne parte.
> C'est très exactement ce que `@sentinel/shared/fleet` annonçait — « l'interface
> le recalcule entre deux trames pour faire vieillir un marqueur sans attendre
> une réponse du serveur » — et c'est ce qui empêche la carte de mentir entre
> deux réponses.
>
> **Une seule horloge sert au vieillissement, celle du poste.** `useElapsed`
> mesure l'écart entre `Date.now()` et `dataUpdatedAt` de TanStack Query,
> c'est-à-dire l'instant, pris sur le poste, où la réponse est arrivée. Ni
> `generatedAt` ni `deviceTime` n'entrent dans le calcul : ils viennent du
> serveur, et les comparer à l'horloge locale reviendrait à supposer les deux
> alignées. Une dérive de dix minutes ferait passer toute la flotte en rouge sur
> un poste dont la date est fausse. L'âge rendu par le serveur, lui, est une
> différence calculée côté serveur : il est juste, et on ne fait que lui ajouter
> du temps écoulé.
>
> **Un amas prend la couleur du pire statut qu'il contient.** MapLibre ne sait
> d'un amas que son effectif ; les `clusterProperties` y ajoutent un compteur par
> statut, et l'expression de couleur les lit dans l'ordre de `STATUS_PRIORITY`.
> Sans cela, un véhicule en liaison perdue disparaîtrait derrière onze véhicules
> verts au moment précis où il faut le voir. `PANNE` vient en dernier, **après**
> `EN_LIGNE` : un amas où roulent des véhicules et où un autre est au garage n'a
> pas à s'afficher en gris — le gris dit « rien à attendre d'ici », ce qui serait
> faux. L'ordre n'est écrit qu'une fois ; l'expression est construite à partir
> de lui.
>
> **Deux formes, pas seulement deux couleurs.** Une flèche quand le cap est
> connu, un disque quand il ne l'est pas. Un véhicule arrêté sans cap et un
> véhicule roulant plein nord seraient sinon dessinés à l'identique, et le second
> passerait pour le premier. La flèche est échancrée à la base : à vingt pixels,
> un triangle isocèle ne dit pas de quel côté il pointe.
>
> `icon-rotation-alignment: 'map'` et non `viewport`. Le cap est relevé par
> rapport au nord vrai ; aligné sur l'écran, un marqueur continuerait de pointer
> vers le haut de la fenêtre quelle que soit l'orientation de la carte et
> afficherait un cap faux dès que l'opérateur fait pivoter la vue.
>
> **Les huit images sont dessinées à l'exécution**, en `canvas`, plutôt que
> livrées en feuille de sprites. Trois raisons : elles dépendent d'une palette
> qui vit déjà dans le code et se désynchroniseraient d'un fichier binaire ; la
> feuille de la phase 6 est rattachée au style du fond de carte, dont les
> marqueurs n'ont pas à dépendre ; et aucun octet n'est ajouté au dépôt pour des
> formes qui tiennent en quinze lignes. Rien ne sort du poste — `canvas` est dans
> le navigateur.
>
> **La palette des marqueurs ne suit pas le thème de l'interface, et c'est
> délibéré.** Le fond de carte n'existe qu'en sombre : la phase 6 n'a produit que
> `sentinel-dark.json`. Des marqueurs qui basculeraient avec le thème clair
> deviendraient illisibles sur des tuiles restées noires. Les valeurs sont donc
> celles des jetons du thème sombre, recopiées dans `lib/map/status.ts` — MapLibre
> veut de toute façon des couleurs concrètes dans ses expressions, `var(--…)` ne
> l'atteint pas. **Écart assumé** : tant qu'un `sentinel-light.json` n'existe pas,
> la vue carte reste sombre dans un thème clair. Le noter plutôt que de laisser
> découvrir.
>
> **MapLibre est chargé dans l'effet, pas à l'import.** La bibliothèque touche
> `window` et pèse près d'un mégaoctet : un import statique la ferait entrer dans
> le rendu serveur, où il n'y a pas de fenêtre, et dans le premier lot envoyé au
> navigateur, où elle n'a rien à faire tant qu'on n'est pas sur la carte. Le
> résultat se lit à la construction : `/map` ajoute 7,7 ko au lot commun de
> 102 ko, la bibliothèque arrivant à la demande.
>
> **L'emprise n'est ajustée qu'une fois.** Après le premier cadrage, la vue
> appartient à l'opérateur : la recadrer à chaque mise à jour lui arracherait la
> carte des mains au moment où il examine un secteur. `maxZoom: 14` borne le cas
> d'un véhicule unique, dont l'emprise ponctuelle donnerait un zoom maximal —
> la carte se retrouverait sur un toit, sans repère autour.
>
> **Ce que la tâche ne fait pas.** Un clic sur un véhicule n'ouvre rien : la
> fiche est la tâche 7.5, et un panneau à moitié construit vaudrait moins que
> rien. Un clic sur un amas, en revanche, l'ouvre — c'est le seul geste par
> lequel on atteint les véhicules qu'il masque, donc une propriété du
> regroupement lui-même. Les véhicules sans position ne sont pas placés au centre
> de la carte : cela inventerait une position. Ils sont comptés dans un bandeau,
> et le panneau flotte (tâche 7.4) les listera.
>
> **Vérification.** 40 cas ajoutés (105 au total pour `apps/web`) : formats
> d'âge, de cap et de vitesse ; vieillissement local aux seuils exacts de
> `@sentinel/shared` ; mise en couche — ordre `[longitude, latitude]`, cap connu
> ou non, libellé portant l'âge seulement quand il compte, véhicules sans
> position écartés ; emprise ; et les spécifications de couches, où le test
> refuse une police autre que *Noto Sans Regular*, une URL absolue, un filtre
> d'amas mal complémenté ou un `icon-rotation-alignment` aligné sur l'écran.
>
> **Course du 29/08/2026**, application construite et servie, `tileserver`
> en marche. **Toutes les ressources que la carte demandera répondent sur
> l'origine du poste** — c'est la seule cause possible d'échec du fond de carte,
> et c'est la promesse de la phase 6 vérifiée depuis le frontend cette fois :
>
> | Ressource | Réponse |
> |---|---|
> | `/styles/sentinel-dark.json` | **200**, 12,2 ko, **aucune URL absolue** |
> | `/styles/sprite.json`, `sprite.png`, `sprite@2x.png` | **200** |
> | `/tiles/data/sentinel/{7,11,14}` sur Niamey | **200**, 7,4 ko à 116 ko |
> | `/tiles/fonts/Noto Sans Regular/{0-255,256-511}.pbf` | **200**, 76 ko et 127 ko |
> | `/map` | **200** |
>
> **Ce qui n'a pas été joué : le rendu lui-même.** Marqueurs effectivement
> dessinés, rotation au cap à l'écran, regroupement qui se défait au zoom,
> lisibilité des libellés sur deux cents véhicules. Cela demande un navigateur et
> une session ouverte ; ce sont les tests Playwright de la tâche 8.5, et une
> passe manuelle avec le simulateur. Rien de ce qui est affirmé ici ne repose sur
> ce rendu — mais rien ici ne le remplace non plus.

> **7.4 — la liste et la carte vieillissent sur la même horloge.** C'est la
> propriété qui tient tout le reste : le panneau reçoit le même `elapsed` que la
> carte et rappelle `statusAt()` sur chaque ligne. Afficher `vehicle.status`,
> figé à la génération de l'instantané, aurait suffi à ce qu'un marqueur ambre
> côtoie une ligne verte au bout de cinq minutes — et à ce que filtrer sur
> RETARD ne remonte pas le véhicule qui vient précisément d'y basculer. Les
> compteurs de statut et le filtre lui-même passent par le même recalcul.
>
> **La sélection connaît son origine, et c'est ce qui la rend supportable.** Une
> désignation venue de la **liste** amène la carte au véhicule ; une désignation
> venue de la **carte** ne la déplace pas, elle ramène seulement la ligne à
> l'écran. Sans cette distinction, cliquer un marqueur ferait sauter la vue sous
> le curseur au moment même où l'opérateur vient de le viser. Le recentrage ne
> dézoome jamais non plus : `Math.max(zoom courant, 14)` — quelqu'un qui a
> resserré sa vue sur un secteur ne doit pas la voir s'élargir parce qu'il a
> cliqué une ligne. Le plancher de 14 est au-dessus du `clusterMaxZoom`, sans
> quoi le véhicule qu'on vient de rejoindre resterait fondu dans un amas et
> l'anneau n'aurait rien à entourer.
>
> **L'anneau de sélection est un filtre de couche, pas un `feature-state`.**
> C'était le piège de la tâche : les identifiants de traits sont des index
> d'instantané, qui changent d'une réponse à l'autre. Un état attaché à
> l'index 3 aurait suivi la troisième ligne de la réponse suivante, pas le
> véhicule sélectionné — un anneau qui saute de véhicule à chaque mise à jour,
> et rien pour dire pourquoi. Le filtre porte sur `vehicleId`, qui ne bouge pas.
> La couche est glissée **entre** les amas et les véhicules : sous le marqueur,
> qu'elle ne doit pas masquer, au-dessus des amas, sans quoi l'anneau
> disparaîtrait sous un disque à la frontière d'un regroupement. Sa couleur est
> l'accent de l'interface et non une couleur de statut — un anneau vert ou ambre
> se lirait comme un état du véhicule, alors qu'il dit seulement « c'est celui
> que vous regardez ».
>
> **Une liste de filtres vide vaut « tout », jamais « rien ».** Décocher le
> dernier statut rend la flotte entière. L'inverse produit un panneau vide dont
> l'opérateur ne comprend pas la cause — et sur une console de veille, un
> panneau vide se lit « aucun véhicule », ce qui serait faux. Les deux vides
> possibles portent d'ailleurs deux phrases différentes : « aucun véhicule ne
> correspond aux filtres » se corrige en relâchant un filtre, « aucun véhicule
> dans votre périmètre » non.
>
> **Tri par indicatif, pas par gravité.** Le tri par statut est tentant et
> mauvais : la liste se réordonne toute seule au fil des minutes, un véhicule
> bascule en RETARD et saute six lignes plus haut, sous le curseur de quelqu'un
> qui s'apprêtait à cliquer ailleurs. La gravité est atteinte autrement, par les
> compteurs de statut qui servent de filtres en un clic. Le tri est numérique —
> `NIA-2` avant `NIA-10`, ce qu'une comparaison de chaînes fait à l'envers.
>
> **Le panneau montre les véhicules que la carte ne peut pas placer.** Ceux dont
> aucune trame n'est jamais arrivée n'ont pas de coordonnées ; la tâche 7.3 les
> écartait de la carte et les comptait dans un bandeau. Ils apparaissent
> maintenant dans la liste, marqués « jamais vu » — sans quoi ils n'existeraient
> nulle part dans l'interface.
>
> **Pas de filtre par unité, et c'est un manque assumé.** PRD.md §2 F2 le
> demande. L'instantané ne porte que des `unitId`, et **aucune route ne rend le
> nom d'une unité** — aucune tâche de la phase 3 n'en prévoit une, et
> l'« écart assumé » consigné en 7.3.9 note déjà l'absence de `GET /vehicles`
> et consorts. Une liste d'UUID ne serait pas un filtre, ce serait une énigme.
> Le mécanisme existe pourtant dans `applyFilters` et il est éprouvé : seul le
> contrôle attend des noms. Le jour où une route d'unités existera, il y aura
> trois lignes de JSX à écrire, pas un filtre à concevoir.
>
> **`/fleet` reçoit le même panneau.** La route figure dans la structure imposée
> par CONVENTIONS.md §4 et la barre de navigation y menait depuis la tâche 7.1 ;
> laisser un jalon derrière ce lien après avoir écrit le panneau aurait été un
> mensonge. C'est le même composant, à pleine hauteur, avec la **même clé de
> cache** — passer d'un écran à l'autre ne redemande rien au serveur. Le magasin
> d'interface étant partagé, la recherche, les filtres et la sélection survivent
> au passage, et le véhicule désigné dans la liste est celui que la carte
> rejoindra en y revenant.
>
> **Zustand pour ce que l'opérateur a fait, TanStack Query pour ce que le
> serveur a dit.** Un filtre ou une sélection n'ont aucune raison d'être
> invalidés parce qu'un instantané est arrivé, et c'est le partage des rôles que
> CONVENTIONS.md §3 prévoit en nommant les deux.
>
> **Vérification.** 28 cas ajoutés (133 au total pour `apps/web`) : réduction des
> accents, recherche, filtres par statut recalculé aux deux seuils, par type,
> par unité, combinaison, liste vide valant « tout », compteurs sur la flotte
> entière, tri numérique et non destructif ; le magasin dans ses six gestes,
> dont la désélection par second clic et la conservation de la sélection quand
> on relâche les filtres ; et l'anneau de sélection — filtre par identifiant,
> position dans la pile, absence de couleur de statut.
>
> Un de ces tests mérite d'être lu : vingt-cinq minutes après un instantané, la
> flotte entière est classée PERDU. Ce n'est pas un défaut, c'est la conduite
> honnête — rien ne prouve qu'un de ces véhicules émet encore. C'est aussi ce qui
> rend le flux temps réel de la tâche 7.6 nécessaire plutôt que confortable.
>
> **Course du 29/08/2026** : construction réussie, `/map` et `/fleet` répondent
> **200**. Le panneau partagé sort du lot commun — `/map` retombe à 4,1 ko et
> `/fleet` à 0,8 ko.
>
> **Ce qui n'a pas été joué**, comme en 7.3 : le comportement à l'écran. Anneau
> qui suit la sélection, liste qui défile jusqu'à la ligne d'un marqueur cliqué,
> repli du panneau, filtres sous la main. Il y faut un navigateur et une session
> ouverte — tâche 8.5.

> **7.5 — les deux âges, toujours les deux.** C'est la raison d'être de la fiche
> plus que la fiche elle-même. `FleetPosition` porte `ageMs` (âge de la position)
> **et** `receivedAgeMs` (âge de sa réception), et son commentaire dans
> `@sentinel/shared` disait déjà pourquoi : « l'opérateur doit pouvoir lire
> *position vieille de 30 min, reçue il y a 10 s* — sinon il confond une trace
> rattrapée avec un véhicule immobile ». La fiche écrit donc les deux lignes,
> sans condition, et les vieillit du même temps écoulé. L'écart entre elles, lui,
> est figé à l'arrivée de la trame : ce qui passe ensuite passe pour les deux.
>
> Au-delà de deux minutes d'écart, la fiche nomme la situation — « trame
> différée, relevée *n* avant d'arriver ». La borne est un jugement et non une
> règle du PRD : en marche normale le transit se compte en secondes, et deux
> minutes ne s'expliquent plus par la latence du lien mais par un terminal qui
> vide sa file (scénario `rafale-differee`, CONVENTIONS.md §7). Les deux âges restent
> affichés dans tous les cas ; c'est eux qui font foi, la phrase ne fait que
> désigner ce qu'ils disent.
>
> **La batterie bascule aux seuils exacts de la règle d'alerte, et un test le
> prouve pourcentage par pourcentage.** `batteryLevel` reprend
> `DEFAULT_BATTERY_THRESHOLD_PCT` et `BATTERY_CRITICAL_PCT` avec les mêmes
> comparaisons que `batterieFaibleRule` — strictement sous le seuil pour
> « faible », `<= 5` pour « critique ». Le test appelle **la règle elle-même**
> sur les cent une valeurs entières et vérifie qu'elle s'ouvre exactement quand
> la fiche cesse de dire « normal », et qu'elle hausse sa sévérité exactement
> quand la fiche dit « critique ». Un véhicule affiché « faible » sans alerte
> ouverte — ou l'inverse — ferait douter de l'un comme de l'autre, et c'est le
> genre d'écart qui ne se découvre qu'en exploitation.
>
> **Ouvrir une fiche ne coûte aucune requête.** Position, âges, cap, vitesse,
> contact et batterie sont déjà dans l'instantané de flotte en cache. Seuls les
> messages en demandent une, sous leur propre clé : les rattacher à l'instantané
> aurait rechargé la messagerie de toute la flotte à chaque rafraîchissement de
> la carte.
>
> **La section messagerie disparaît pour qui n'y a pas droit.** L'`ANALYSTE` n'a
> pas `read message` (PRD.md §1) ; lui présenter une section vide se lirait
> « aucun message » au lieu de « pas d'accès ». Le serveur refuserait de toute
> façon la requête — `can()` évite d'aller la chercher pour rien, et ne décide
> de rien d'autre.
>
> **Correctif d'un défaut introduit en tâche 7.4.** L'entrée de navigation
> `/fleet` exigeait `read vehicle`, que l'`ANALYSTE` possède, alors que la page
> appelle `GET /fleet/snapshot`, fermé par `read position`. Il voyait donc dans
> sa barre un lien qui le menait droit sur une erreur 403. C'est la permission
> du serveur qui a raison : le panneau affiche des positions courantes et des
> statuts de liaison, c'est-à-dire du temps réel, que PRD.md §1 lui refuse.
> L'entrée exige désormais `read position`, sa page d'accueil redevient
> l'historique — son métier — et un test vérifie que l'entrée réclame exactement
> ce que la route réclame, pour que la divergence ne puisse pas se reformer.
>
> Le défaut valait d'être cherché : il était invisible aux tests de la tâche 7.4,
> qui vérifiaient la cohérence de la navigation avec la **matrice de
> permissions** sans jamais la confronter à ce que les **routes** exigent
> réellement. C'est la seule espèce de bogue que cette architecture laisse
> passer, et elle mérite d'être surveillée à chaque entrée ajoutée.
>
> **Détails d'affichage retenus.** Coordonnées en degrés décimaux à cinq
> décimales — environ un mètre ici : au-delà on afficherait le bruit du GPS
> (±5 m) comme s'il était de l'information, en deçà on perdrait de quoi désigner
> un bâtiment ; et c'est la forme qui se recopie dans un autre outil sans
> conversion. Hémisphères en français (`O`, pas `W`). Cinq derniers messages
> seulement, avec une ligne disant que le fil est tronqué — la fiche sert à
> savoir où en est un véhicule, la conversation entière est la tâche 7.9. Un
> message de priorité `URGENTE` porte le mot « Urgent » à côté de sa couleur :
> le rouge reste réservé à ce qui appelle une réaction, et PRD.md §2 F4 en fait
> précisément partie.
>
> **Une approximation assumée, notée dans le code.** L'âge d'un message est
> calculé en comparant `deviceTime` à l'horloge du poste, ce que la carte
> s'interdit pour les positions. L'API ne rend pas d'âge précalculé pour la
> messagerie comme elle le fait pour les positions, et rien ne bascule de couleur
> sur ce calcul — aucun statut n'en dépend. La nuance est écrite à l'endroit où
> elle se lit, pour qu'on n'y voie pas un oubli.
>
> **Vérification.** 15 cas ajoutés (148 au total pour `apps/web`) : les deux âges
> qui vieillissent ensemble et l'écart qui ne bouge pas, le lot rattrapé et sa
> bascule au seuil exact, le transit négatif ramené à zéro, l'accord de la
> batterie avec la règle d'alerte sur cent une valeurs, les coordonnées à cinq
> décimales et leurs hémisphères, et la navigation `/fleet` confrontée à ce
> qu'exige la route. `next build` passe ; `/map` reste à 4,0 ko et `/fleet` à
> 1,0 ko.
>
> **Ce qui n'a pas été joué**, pour la troisième tâche d'affilée : le
> comportement à l'écran. Fiche qui s'ouvre au clic, bandeau de trame différée
> devant un véritable lot rattrapé, messages remontés d'un vrai véhicule. Il y
> faut un navigateur, une session et le simulateur — tâche 8.5.

> **7.6 — aucun écran n'a changé, et c'est la preuve que le découpage tenait.**
> Le fil ne parle ni à la carte, ni au panneau, ni à la fiche : il **réécrit
> l'instantané de flotte dans le cache de requêtes**, comme si le serveur venait
> d'en produire un nouveau. Les trois vues le lisaient déjà et continuent de le
> lire sans rien savoir du socket. Le pont n'affiche rien, et c'est délibéré.
>
> **La fusion d'un lot fait deux rebasages, et le second est celui qu'on
> oublie.** Les véhicules touchés reçoivent des âges calculés depuis l'instant du
> lot ; les autres — ceux qui n'ont rien émis — doivent vieillir de l'écart entre
> l'ancien `generatedAt` et le nouveau. Sans cela, leurs âges resteraient figés
> pendant que la référence avance : un véhicule silencieux depuis une heure
> afficherait indéfiniment l'âge qu'il avait au chargement de la page, et il
> resterait vert. Le statut est recalculé pour tout le monde, par la fonction
> partagée qui sert déjà à l'API et aux trois vues.
>
> Une seule référence pour tout l'instantané, et c'est le plus récent des deux
> instants. Un lot peut arriver daté d'avant l'instantané — une réponse de
> rattrapage doublée par un lot temps réel. Prendre `at` tel quel ferait
> cohabiter des âges calculés depuis deux instants différents.
>
> **Batterie et contact sont repris de la position précédente.** Le fil ne les
> transporte pas : sa charge utile est « de quoi déplacer un marqueur, rien de
> plus » (`PositionUpdate`). Les remettre à `null` ferait disparaître la batterie
> de la fiche véhicule à la première trame reçue, et l'opérateur y lirait « non
> rapportée » alors qu'elle est seulement plus ancienne que la position.
>
> **Une garde contre le recul, que le serveur ne peut pas poser.**
> `position-feed.ts` filtre déjà les trames en retard par `deviceTime`. Le client
> reprend la garde pour un cas hors de portée du serveur : après une
> reconnexion, la réponse de rattrapage peut arriver **après** un lot temps réel
> plus récent, les deux empruntant des chemins différents. Sans elle, le marqueur
> reculerait.
>
> **Le jeton est relu avant chaque tentative de connexion.** Socket.IO
> conserverait l'objet `auth` fourni à la création et le rejouerait tel quel ; or
> un jeton d'accès dure quinze minutes et le serveur coupe la connexion à son
> expiration (`handshake.ts`). La forme fonction d'`auth` demande un jeton frais
> au coffre, qui le renouvelle si besoin. C'est pour ce moment précis que le
> rafraîchissement anticipé de la tâche 7.2 a été écrit : sans lui, le socket
> tomberait toutes les quinze minutes et se rétablirait par un aller-retour de
> plus.
>
> **Trois refus, trois conduites.** `TOKEN_EXPIRED` se répare tout seul — la
> tentative suivante redemandera un jeton. `UNAUTHENTICATED` ferme la session :
> ce n'est pas au lien de la réparer. `FORBIDDEN` est **définitif** — ce rôle
> n'aura jamais le temps réel (PRD.md §1), et retenter toutes les secondes ne
> ferait que remplir le journal d'audit. Le lien n'est d'ailleurs pas ouvert du
> tout pour un `ANALYSTE` : même raisonnement qu'en navigation, ne pas pousser
> une porte qui répondra non.
>
> **Le rattrapage n'a lieu qu'à la re-connexion.** À la première, la carte vient
> de charger l'instantané complet — plus riche qu'un rattrapage et déjà à jour.
> La borne est le dernier instant **serveur** reçu, jamais l'horloge du poste :
> c'est le serveur qui répondra, et une borne issue d'une autre horloge
> produirait soit un trou, soit une fenêtre inutilement large. Elle est plafonnée
> à `SYNC_MAX_WINDOW_MS`, parce que demander une fenêtre qu'on sait refusée coûte
> un aller-retour pour rien. `too-old` recharge l'instantané complet ; `invalid`
> est un défaut du client, retenu dans le magasin pour le diagnostic et non
> retenté.
>
> **L'indicateur porte deux informations, pas une.** L'état du lien dit si le
> poste est branché ; l'âge du dernier lot dit si quelque chose arrive. Les
> confondre est l'erreur classique — un témoin vert sur un socket ouvert que plus
> rien n'alimente laisse un opérateur devant une carte figée en toute confiance.
> Au-delà de deux minutes de silence, alors que la flotte est censée émettre
> toutes les dix secondes (PRD.md §4), l'âge passe en ambre. C'est la lecture
> littérale de « ne jamais afficher une donnée sans son âge », y compris quand la
> donnée est l'absence de données.
>
> **Un véhicule inconnu recharge le répertoire, une fois.** Une position ne porte
> ni indicatif, ni type, ni unité : la ligne d'un véhicule mis en service pendant
> la session ne peut pas être inventée. Le pont redemande l'instantané complet —
> une seule fois par identifiant, sans quoi un véhicule durablement absent ferait
> recharger la flotte à chaque lot.
>
> **Ce qui n'est pas branché, et pourquoi.** `alert:new`, `alert:update` et
> `presence:update` sont reçus par le socket mais non traités : rien ne les
> affiche encore. La console d'alertes est la tâche 7.8, et la présence n'a
> d'écran dans aucune tâche de la phase 7. Les traiter maintenant produirait du
> code que personne ne peut voir fonctionner — la même règle que celle appliquée
> en phase 4 pour ne pas déclarer d'événements que rien n'émet.
>
> **Vérification.** 26 cas ajoutés (174 au total pour `apps/web`). La fusion :
> rebasage des deux âges, vieillissement des véhicules muets, statuts recalculés,
> batterie conservée, trame en retard ignorée mais vieillie tout de même,
> doublons d'un même lot, instantané qui ne recule pas, véhicules hors répertoire,
> horodatages illisibles. Le lien, contre un faux socket : jeton redemandé à
> chaque tentative, absence de rattrapage à la première connexion et présence à
> la seconde, borne plafonnée, borne qui ne recule pas, et les trois refus dans
> leurs trois conduites.
>
> **Course du 29/08/2026** — API démarrée, sonde Socket.IO réelle. **Le contrat
> de refus est confirmé sur le fil** : handshake sans jeton →
> `data = {"code":"UNAUTHENTICATED"}` ; handshake avec un jeton illisible → le
> même code, message différent. C'était la seule hypothèse non éprouvable en
> test — que le refus voyage bien dans `err.data.code` — et tout l'aiguillage du
> client en dépend.
>
> **Ce qui n'a pas été joué**, et cette fois cela porte sur le cœur de la tâche :
> un socket qui reçoit de vrais lots, une reconnexion qui rattrape, un indicateur
> qui bascule, des marqueurs qui bougent. Il y faut un navigateur, une session et
> le simulateur en marche. Les pièces sont éprouvées une à une ; leur
> enchaînement ne l'est pas.

> **7.7 — la carte n'a jamais su ce qu'est un cercle.** Elle émet des gestes
> géographiques — « un point a été cliqué ici », « le sommet 3 a été lâché
> là » — et un réducteur pur décide de ce qu'ils veulent dire. Le même clic pose
> un sommet, un centre ou un rayon selon l'outil en cours. C'est ce découpage
> qui rend le dessin **éprouvable sans navigateur** : 79 cas sur la géométrie,
> le réducteur, la mise en GeoJSON, les couches et le magasin, sans une ligne de
> MapLibre.
>
> **Le tracé de travail est ouvert.** Un anneau GeoJSON répète son premier point
> à la fin (RFC 7946 §3.1.6) ; le porter ainsi obligerait chaque geste —
> déplacer, insérer, supprimer — à réserver un cas particulier au sommet
> dédoublé, et il suffirait d'en oublier un pour produire un anneau que PostGIS
> refuse. La fermeture est faite une fois, au dernier moment, par `shapeOf`. Une
> enveloppe reprise pour correction est ouverte symétriquement, sans quoi
> l'opérateur déplacerait un sommet fantôme superposé au premier.
>
> **Le cercle part en cercle.** La conversion appartient au serveur
> (`ST_Buffer` en mètres sur une `geography`), et envoyer l'aperçu du navigateur
> à sa place ferait exister la décision en deux endroits — le second produisant
> une ellipse d'autant plus aplatie qu'on monte en latitude. L'aperçu à 64 côtés
> n'est qu'un aperçu : la zone relue après enregistrement est celle du serveur,
> légèrement différente, et c'est elle qui décidera des alertes.
>
> **Deux systèmes de mesure, et les confondre est l'erreur du domaine.** Les
> distances sont calculées sur la sphère, en mètres — c'est le rayon qui part au
> serveur. Les tests de forme sont menés dans le plan des coordonnées, en
> degrés : à l'échelle d'une zone, la déformation ne change aucun de leurs
> résultats, et les mener sur la sphère les rendrait lents et faux au premier
> arrondi.
>
> **L'auto-intersection est testée deux fois, et ce n'est pas un doublon.**
> PostGIS la refuse déjà (`ST_IsValid`), mais il la refuse **après**
> l'aller-retour, quand la souris a quitté le sommet fautif. Le test client la
> prononce pendant que le tracé est encore sous la main. Sa limite est assumée
> et écrite : un sommet posé exactement sur un côté opposé passe ici et se fait
> refuser là-bas — un cas que la souris ne produit à peu près jamais, contre un
> test bien plus fragile. Le motif du serveur est alors affiché tel quel, en
> anglais, parce qu'il **désigne le point fautif** ; le traduire en « géométrie
> invalide » ferait reprendre le polygone au hasard.
>
> **Rien n'est jamais grisé sans motif.** `sketchIssue` rend une phrase, jamais
> un booléen : « posez au moins trois sommets », « rayon trop petit : 20 m au
> minimum », « le tracé se croise ». Les seuils sont lus dans
> `@sentinel/shared`, pour que le message ne puisse pas annoncer une limite
> différente de celle que le serveur appliquera.
>
> **Le curseur n'entre pas dans le magasin, et le sommet glissé non plus.** La
> position du pointeur change soixante fois par seconde et ne concerne que la
> carte : la porter dans l'état ferait retracer le panneau et la fiche à chaque
> mouvement de souris. Pendant une saisie, le tracé est redessiné localement et
> le magasin n'apprend le déplacement **qu'au lâcher** — c'est là qu'il devient
> une modification.
>
> **Les zones inactives sont chargées, dessinées et nommées comme telles.** Les
> écarter les rendrait inatteignables au moment précis où il faut les
> réactiver : l'interface n'offrirait plus qu'un aller simple vers la
> suppression. Le contour passe en pointillés — `line-dasharray` n'acceptant pas
> d'expression pilotée par les données, il y a deux couches de contour — et le
> libellé porte le mot « inactive », parce que PRD.md §5 refuse qu'une
> information ne tienne qu'à un signe graphique.
>
> **Couche éteinte = source vide.** Une visibilité posée sur cinq couches
> devrait être remise à jour à chaque couche ajoutée, et il suffirait d'en
> oublier une pour qu'un contour survive à l'extinction.
>
> **Trois des quatre couleurs de zone sont celles des statuts de véhicule.** Le
> code couleur de l'interface est unique — vert nominal, ambre attention, rouge
> interdiction — et lui faire dire deux choses selon l'objet regardé demanderait
> deux légendes. La confusion est évitée par la **forme** : une zone est une
> surface translucide bordée d'un trait, un véhicule un marqueur ponctuel, et la
> légende met un carré en face de l'une, un disque en face de l'autre. Le rouge
> d'`INTERDITE` ne contredit pas « le rouge est réservé aux alertes » : cette
> frontière est précisément celle dont le franchissement lève
> `ENTREE_ZONE_INTERDITE`. Les quatre teintes étant prises, la **sélection** ne
> pouvait pas en être une cinquième : c'est un halo clair, glissé sous le
> contour pour ne pas masquer la couleur du type.
>
> **Un seul sujet dans le panneau de droite.** Véhicule, zone, tracé en cours :
> les trois s'y disputeraient la place. Désigner une zone relâche le véhicule et
> réciproquement ; le tracé en cours passe avant tout le reste, parce que c'est
> le geste qu'on est en train de faire. Un tracé ouvert, lui, ne se perd sur
> aucun clic : le magasin refuse de changer de sujet tant qu'il vit.
>
> **La suppression demande une confirmation, sur place.** Le bouton devient sa
> propre confirmation (PRD.md §5) plutôt qu'une boîte de dialogue : la carte
> reste visible pendant qu'on décide, et la phrase dit ce qui va cesser — « les
> alertes qu'elle produisait cesseront », qui est la vraie conséquence.
>
> **Ce qui n'est pas atteignable au clavier, et pourquoi.** Le **tracé** ne
> l'est pas : poser des sommets sur une carte n'a pas d'équivalent clavier
> raisonnable, et en inventer un produirait une commande que personne
> n'utiliserait. Tout le reste l'est — désigner une zone depuis la liste, la
> renommer, changer son type, l'activer, la supprimer. C'est le point à
> reprendre en tâche 7.14, qui devra au minimum l'écrire.
>
> **Ce qui n'est pas branché.** Aucun événement temps réel de zone : la phase 4
> n'en déclare pas, et une zone créée depuis un autre poste n'apparaît qu'au
> rechargement de la liste. C'est la même règle qu'ailleurs — ne pas écouter un
> événement que rien n'émet. L'unité d'une zone n'est pas **nommée** non plus :
> l'interface n'a pas de répertoire des unités, et inventer un nom serait pire
> que de n'en donner aucun ; la fiche distingue « toute la flotte » de
> « rattachée à une unité », ce qui est l'information qui change quelque chose.
>
> **Vérification.** 87 cas ajoutés : 86 pour `apps/web`, qui en compte 260, et
> un pour `apps/api`.
> Le réducteur : clic dédoublé d'un double-clic ignoré, rangs hors bornes sans
> effet, minimum de sommets défendu, trous conservés à la reprise, cercle sourd
> après son second clic, ordre du « défaire ». La géométrie : disque géodésique
> à rayon constant, nœud papillon refusé, côté de fermeture compté, côtés
> adjacents non comptés. Le rendu : curseur prolongeant le tracé mais ne posant
> pas de poignée, segment tant qu'il n'y a que deux sommets, poignées de milieu
> réservées à la correction, couche de sommets posée en dernier. Le contrat de
> réponse est éprouvé **contre le vrai routeur** dans `apps/api` : c'est le seul
> endroit où les deux côtés de la frontière se rencontrent, et une divergence de
> schéma s'y voit au lieu d'attendre un écran de démonstration.
>
> **Ce qui n'a pas été joué**, et c'est le cœur de la tâche : le dessin lui-même.
> Docker n'était pas démarré sur ce poste — pas de base, donc pas de PostGIS,
> donc aucune zone réellement enregistrée ni relue. Un polygone tracé à la
> souris, un cercle relu en polygone après conversion, un sommet glissé, un
> tracé refusé par `ST_IsValid` et son motif affiché : il y faut un navigateur,
> une session et la base. Les pièces sont éprouvées une à une ; leur
> enchaînement ne l'est pas.

> **7.8 — le bandeau et la console lisent la même entrée de cache, et c'est
> tout le montage.** Les filtres entrent dans la clé de requête ; la console
> démarre sur `ACTIVE_ONLY`, qui est exactement la valeur dont se sert le
> bandeau. Une seule requête, une seule liste, un seul compte à l'écran. Deux
> requêtes séparées auraient fini par afficher « 3 alertes » dans le bandeau
> au-dessus d'une console qui en montre quatre, et personne n'aurait su
> laquelle croire.
>
> **Le fil temps réel n'affiche rien, là encore.** Il fusionne l'alerte reçue
> dans cette entrée et laisse le bandeau la lire. Les listes **filtrées**, elles,
> sont invalidées et rechargées : le filtre est appliqué par le serveur, et le
> réimplémenter côté client en ferait une seconde vérité — celle qui diverge sur
> le cas qu'on n'avait pas prévu. Les alertes sont rares par construction
> (l'anti-rebond de la phase 5 y veille) : une requête de cinquante lignes par
> événement ne coûte rien.
>
> **Deux pièges de l'accrochage au fil, tous deux évités par omission.** Une
> alerte n'avance **pas** la borne de rattrapage : cette borne sert à redemander
> les *positions* manquées, et une alerte est publiée à l'instant où elle est
> décidée alors que les positions voyagent par lots de 500 ms — la retenir ferait
> sauter la reconnexion par-dessus des positions jamais envoyées. Elle ne compte
> **pas** non plus comme « lot reçu » pour l'indicateur de fraîcheur : celui-ci
> mesure l'alimentation de la carte, et une alerte qui le réarmerait masquerait
> exactement la panne qu'il sert à voir.
>
> **Une alerte est auto-suffisante, et il fallait qu'elle le soit.** L'indicatif
> du véhicule est figé dans son contexte au déclenchement : la console n'a donc
> besoin d'aucun instantané de flotte pour être lisible. Ce n'est pas une
> optimisation — l'`ANALYSTE` lit les alertes mais n'a pas `read position`
> (PRD.md §1), donc pas de flotte. Une console qui aurait croisé les deux lui
> aurait affiché des lignes sans nom. Corollaire assumé : l'indicatif est celui
> du **moment des faits**, ce qui est la lecture juste d'un journal d'incident.
>
> **Le contexte est lu champ par champ, jamais cru.** C'est une colonne `jsonb`
> écrite par la règle qui a décidé ; rien n'en garantit la forme à un poste plus
> ancien que le serveur. Chaque valeur est vérifiée, et une phrase amputée vaut
> mieux qu'un `undefined` au milieu d'une console. La phrase dit toujours **le
> fait et son seuil** — « batterie à 19 %, seuil 20 % » : le premier sans le
> second ne dit pas si c'est anormal, et le second sans le premier ne dit pas ce
> qui s'est passé. C'est accessoirement ce qui fait voir une règle mal
> configurée sans ouvrir l'administration.
>
> **Le son est synthétisé, pas joué depuis un fichier.** Le poste tourne sans
> Internet et se sert lui-même : un `.mp3` serait un actif de plus à embarquer,
> et un 404 silencieux le jour où il manque — c'est-à-dire une console muette
> dont personne ne s'aperçoit. Deux oscillateurs et une enveloppe de gain ne
> peuvent pas manquer à l'appel. L'enveloppe n'est pas un raffinement : un
> oscillateur démarré et arrêté sec claque sur toutes les fréquences.
>
> **Le refus du navigateur est une information, pas un échec silencieux.** Les
> politiques de lecture automatique suspendent tout contexte audio tant que
> l'opérateur n'a pas interagi avec la page — un poste de veille ouvert le matin
> et laissé tel quel est exactement ce cas. La console **sonde** l'état sans
> jouer, affiche « son bloqué par le navigateur » et propose un bouton dont le
> clic *est* le geste attendu. Sans cela, on croit veiller à l'oreille et on
> découvre le contraire en n'entendant pas la première entrée en zone interdite.
>
> **Le son appartient à l'arrivée, pas à la présence.** Il est déclenché par le
> pont — qui vit dans la disposition — et non par un écran : une console ouverte
> sur dix alertes urgentes ne sonne pas dix fois, et changer d'écran ne fait pas
> resonner ce qui est déjà connu. Une salve rapprochée ne produit qu'un signal
> (3 s de garde) : une console qui sonne cinq fois de suite se fait couper le
> son, après quoi elle ne sonne plus jamais.
>
> **L'acquittement est ce qui referme le bandeau**, et c'est la raison pour
> laquelle il n'a pas besoin d'un bouton « fermer » pour ceux qui peuvent
> acquitter : « vue et prise en compte » est déjà le geste. Le « masquer » offert
> aux autres est **daté** — il vaut jusqu'à une alerte plus récente, sans quoi un
> clic du matin éteindrait la surveillance pour la journée. Une écriture faite
> depuis ce poste est traduite en événement de fil (`statusEventOf`) et suit le
> même chemin qu'un acquittement venu d'un collègue : une seule façon de retirer
> une alerte de la liste, éprouvée une fois.
>
> **La console trie par urgence, la page du serveur par heure.** Les deux ont
> raison : une page se pagine par le temps, une console se lit par ce qui appelle
> une réaction. Une entrée en zone interdite d'il y a trois minutes passe devant
> une batterie faible d'il y a une minute. Et il n'y a **pas** de défilement
> infini : cinquante lignes, et une phrase qui dit qu'il en reste — « une console
> noyée d'alertes est une console ignorée », la réponse au « il en manque » est
> un filtre.
>
> **Ce qui n'est pas fait, et pourquoi.** L'`ANALYSTE` n'a pas de socket (pas de
> temps réel, PRD.md §1) : sa console est juste au chargement et ne bouge plus
> ensuite. C'est cohérent avec son métier — analyse post-mission — mais cela
> mérite d'être su. `DEVIATION_ITINERAIRE` n'a pas de phrase explicative : aucune
> règle ne l'écrit (note de la phase 5), il n'y a rien à décrire. Et il n'y a pas
> de « voir sur la carte » : aucune tâche de la phase ne demande cette navigation
> croisée, et les coordonnées du fait constaté sont affichées en clair — c'est de
> là que part une recherche.
>
> **Vérification.** 49 cas ajoutés (308 pour `apps/web`, un pour `apps/api`). La
> fusion : doublon d'une même alerte reçue deux fois, rang donné par
> `triggeredAt` et non par l'ordre d'arrivée, coupe qui rétablit le curseur,
> alerte acquittée qui quitte la liste, alerte inconnue sans effet. Le contexte :
> indicatif figé, phrases par règle, champ manquant, contexte illisible, type
> sans règle. Le carillon, contre un faux contexte audio : sondage sans son,
> blocage, reprise après le geste, salve rapprochée. Le fil : alertes transmises,
> borne de rattrapage **non** avancée. Le contrat de réponse est éprouvé contre
> le vrai routeur dans `apps/api`, pour la liste comme pour l'acquittement.
>
> **Ce qui n'a pas été joué.** Docker était éteint sur ce poste, donc ni base ni
> API : aucune alerte réelle n'a traversé la chaîne jusqu'à l'écran. Un bandeau
> qui s'ouvre sur une entrée en zone interdite produite par le simulateur, un son
> qui part, un acquittement qui le referme sur deux postes à la fois : il y faut
> un navigateur, une session et le moteur de la phase 5 en marche. Les pièces
> sont éprouvées une à une ; leur enchaînement ne l'est pas.

> **7.9 — la colonne des fils n'existe nulle part côté serveur.** L'API rend un
> fil filtré ou les derniers messages visibles ; elle ne rend aucun agrégat par
> véhicule. La colonne est donc **croisée** ici, entre le répertoire de la flotte
> — qui donne les indicatifs et l'existence des véhicules — et le dernier relevé
> de messages — qui donne l'activité. Ce n'est pas un contournement : les deux
> sources répondent chacune à une moitié de la question. Un fil doit exister pour
> un véhicule qui n'a jamais écrit (c'est là qu'on lui envoie un ordre), et un
> message peut n'appartenir à aucun véhicule (une diffusion).
>
> **Le compteur ne compte que ce qui attend l'opérateur.** `ENVOYE` et `RECU`
> précèdent l'accusé de lecture, mais seulement dans le sens véhicule → poste.
> Un message **parti** du poste attend un accusé du *terminal*, ce qui n'est le
> travail de personne ici : le compter ferait clignoter un fil pour un ordre
> qu'on vient soi-même de transmettre. Les fils se rangent ensuite par récence,
> puis par indicatif — trois critères qui disent la même chose dans trois
> langues : « où est le travail ? ».
>
> **Le fil est remis dans l'ordre de la conversation, sur `deviceTime`.**
> L'API rend le plus récent d'abord, ce qui est juste pour paginer vers le passé
> et faux pour lire. Et l'ordre est celui de l'instant **vécu par l'émetteur**,
> qui fait foi (CONVENTIONS.md §5.6) : un lot différé reprend ainsi sa place dans la
> conversation, là où un tri sur l'instant de réception l'aurait empilé à la fin
> comme s'il venait d'être dit.
>
> **Composer, c'est choisir un code — un geste, pas une frappe.** Les huit codes
> sont posés à plat en boutons : c'est ce qui rend la messagerie utilisable d'une
> main sur un poste de veille. Le champ de texte n'apparaît que pour `LIBRE`,
> seul code qui en porte un ; le proposer ailleurs obligerait à expliquer
> pourquoi le texte accompagnant un `RENFORT` n'est arrivé nulle part — le schéma
> partagé le refuse, et pour une bonne raison : ce serait un message à deux
> lectures, dont une que personne ne regarde.
>
> **La priorité est affichée, jamais choisie.** Elle vient du code (PRD.md §2
> F4) : une demande de renfort est urgente que l'équipage la coche ou non. La
> montrer sous les boutons dit ce que le message déclenchera à l'autre bout sans
> laisser croire qu'on en décide.
>
> **Les accusés ne sont proposés que sur les messages reçus.** `ENVOYE` → `RECU`
> → `LU` → `TRAITE` décrit un aller-retour, et les deux premiers états
> appartiennent au terminal. Le serveur accepterait un accusé posé sur un message
> que le poste vient d'envoyer — il ne connaît que la permission — ; l'interface
> ne le propose pas, parce que ce serait accuser réception de soi-même.
>
> **La diffusion passe par une confirmation explicite** (PRD.md §5) et le dit :
> « votre unité et toutes ses sous-unités », « journalisée à votre nom ». Elle
> atteint des équipages qui ne peuvent pas la refuser, et son droit est distinct
> de celui d'écrire à un véhicule. Elle a sa propre destination dans la colonne,
> avec son historique : en faire une case à cocher du formulaire aurait rendu
> invisible ce qui a déjà été diffusé.
>
> **Un sondage de vingt secondes, assumé, borné, et daté.** Le contrat temps réel
> ne porte aucun événement de messagerie : la note de la phase 4 le dit
> explicitement — `message:*` n'est pas déclaré parce que rien ne l'émet. Sans
> relève, un message reçu d'un équipage n'apparaîtrait qu'au changement de fil, ce
> qui d'une messagerie tactique ferait une boîte aux lettres. Le sondage porte
> donc sur deux requêtes, seulement pendant qu'un opérateur regarde cet écran :
> sans commune mesure avec celui que PRD.md §2 F2 interdit — deux cents postes
> rechargeant la flotte entière. C'est une **rustine**, et `MESSAGES_REFRESH_MS`
> disparaîtra avec l'événement qui la rendra inutile.
>
> **Ce qui n'est pas fait, et pourquoi.**
>
> - **Pas de son sur message urgent**, alors que PRD.md §2 F4 le demande. Le
>   déclencher demande de savoir qu'un message vient d'**arriver** ; sans
>   `message:new`, il faudrait le déduire d'une différence entre deux sondages —
>   ce qui sonnerait au premier chargement, et seulement tant que l'écran de
>   messagerie est ouvert. Une alarme qui ne se déclenche que devant celui qui
>   regarde déjà est pire qu'aucune : elle laisse croire à une veille. Le
>   carillon de la tâche 7.8 est prêt et éprouvé ; il ne lui manque que
>   l'événement.
> - **La diffusion par unité n'est pas offerte**, seulement la diffusion générale
>   — qui est, côté serveur, la propre branche de l'expéditeur. Choisir une autre
>   unité demanderait un répertoire des unités, qu'aucune route n'expose et
>   qu'aucune tâche de la phase 7 n'installe (même écart qu'en 7.7).
> - **Le fil n'est pas paginé** : cinquante messages, les plus récents. La
>   remontée dans le passé d'une conversation relève de l'historique, pas de la
>   conduite d'opération.
>
> **Vérification.** 25 cas ajoutés (332 pour `apps/web`, un pour `apps/api`). Les
> fils : dernier message choisi par son instant et non par son ordre d'arrivée,
> fil conservé pour un véhicule muet, diffusion jamais rattachée à un véhicule,
> compteur qui ignore le sens sortant, tri à trois critères. La conversation :
> ordre rétabli sur `deviceTime`, lot différé remis à sa place, départage stable
> à instant égal, liste du cache non modifiée. La composition : texte réclamé
> pour `LIBRE` et refusé ailleurs, longueur maximale, et — le contrôle qui
> compte — toute composition valide est acceptée par `createMessageSchema`,
> c'est-à-dire par la frontière elle-même. Le contrat de réponse est éprouvé
> contre le vrai routeur dans `apps/api`, pour le fil comme pour l'envoi.
>
> **Ce qui n'a pas été joué.** Docker était toujours éteint : ni base, ni API,
> donc aucun message n'a fait l'aller-retour. Un fil qui se remplit d'un message
> du simulateur, un accusé posé, une diffusion confirmée et retrouvée dans son
> historique : il y faut un navigateur, une session et le service d'ingestion en
> marche. Les pièces sont éprouvées une à une ; leur enchaînement ne l'est pas.

> **7.10 — une requête, la trace entière.** `simplify=true` avec la limite
> maximale, et ce couple n'est pas un réglage : c'est ce qui garantit une réponse
> complète dans les deux branches du serveur. Au-delà de 5 000 points, la fenêtre
> entière revient réduite par Douglas-Peucker et sans curseur ; en deçà, la
> limite maximale coïncide avec le seuil, donc la page contient tout. Dans les
> deux cas le rejeu dispose de la trace du premier au dernier point, sans
> pagination à recoudre — et la réponse dit lequel des deux cas s'est produit.
>
> **La consultation part d'un bouton, et c'est le journal d'audit qui l'impose.**
> Chaque appel écrit une ligne `VIEW_HISTORY` au nom de l'opérateur
> (SECURITY.md §6). Interroger à chaque frappe dans un champ de date remplirait
> ce journal de consultations que personne n'a voulues et qu'il faudrait pourtant
> justifier. D'où la séparation entre la **saisie** et la **sélection chargée**,
> et d'où `staleTime` infini : une trace passée ne change pas, revenir sur une
> fenêtre déjà consultée ne coûte ni requête, ni seconde ligne de journal.
>
> **Le rejeu n'interpole jamais à travers un trou, et c'est la décision centrale
> du module.** Deux positions séparées de dix secondes décrivent un déplacement
> continu : les relier donne un mouvement fidèle, et c'est tout l'intérêt d'un
> rejeu par rapport à une suite de sauts. Deux positions séparées d'une demi-heure
> de silence ne décrivent rien : faire glisser le marqueur entre elles montrerait
> un véhicule **suivi pendant une coupure de liaison**, c'est-à-dire une
> trajectoire que personne n'a mesurée. Au-delà de deux minutes — bien au-dessus
> de la cadence nominale d'un terminal, bien en dessous du seuil de `RETARD` — la
> position est maintenue et l'écran écrit « position figée · dernière trame il y
> a X ». C'est « ne jamais afficher une donnée sans son âge » transposé au passé.
>
> **Le cap n'est jamais moyenné.** Interpoler entre 350° et 10° donnerait 180°,
> l'exact opposé du mouvement. Le cap et la vitesse d'une image sont ceux du
> point de **départ** du segment : une direction est relevée à un instant, elle
> ne se moyenne pas.
>
> **Dix battements par seconde, et le temps réellement écoulé.** La cadence est
> celle qui suffit à donner le mouvement — le même raisonnement qu'au regroupement
> des positions temps réel sur 500 ms — et c'est parce qu'elle est basse que
> l'image du rejeu peut passer par React, ce que le curseur temporel impose de
> toute façon. Le croquis de zones fait l'inverse et reste hors de React : il suit
> la souris à soixante images par seconde. Les deux choix sont opposés et chacun
> est dicté par sa cadence. Le battement mesure l'écart réel entre deux réveils,
> jamais la période nominale : un onglet en arrière-plan les espace, et compter
> des périodes ferait prendre du retard au rejeu sur son propre curseur.
>
> **UTC sur le fil, heure locale à la saisie.** C'est la source d'erreur du
> domaine. Le raccourci `toISOString().slice(0, 16)` — celui que tout le monde
> écrit pour remplir un `datetime-local` — met l'heure **UTC** dans un champ que
> le navigateur lit en heure **locale** : sur un poste à UTC+1, l'opérateur
> demande 14 h 00 et reçoit 13 h 00, sans un message. La conversion est faite
> dans les deux sens à un seul endroit, et éprouvée par un aller-retour qui vaut
> quel que soit le fuseau de la machine qui exécute le test.
>
> **Le curseur temporel est un `<input type="range">`.** Pas une barre dessinée à
> la main : c'est le seul moyen d'être atteignable au clavier — flèches, Début,
> Fin — sans réécrire un comportement que le navigateur connaît déjà (PRD.md §5).
> Le déplacer met la lecture en pause : c'est le geste de quelqu'un qui cherche
> un instant, pas de quelqu'un qui regarde défiler.
>
> **L'emprise est ajustée à chaque trace**, alors que la carte opérationnelle ne
> le fait qu'une fois. La différence tient à ce que chaque écran fait : ici,
> charger une fenêtre est une demande dont la trace est la réponse — la montrer
> en entier, c'est répondre. Là-bas, la vue appartient à l'opérateur qui surveille
> un secteur, et la déplacer sous ses yeux serait une intrusion.
>
> **Un écart bloquant, et il touche le rôle même de cet écran.** La liste des
> véhicules n'existe que dans l'instantané de flotte, fermé par `read position`.
> L'`ANALYSTE` ne l'a pas — c'est la traduction de « pas de temps réel »
> (PRD.md §1) — alors que l'historique est précisément son métier et sa page
> d'accueil. Aucune route n'expose un répertoire de véhicules seul : l'écart est
> consigné depuis 3.9 (`GET /vehicles` et consorts n'existent pas). La requête
> n'est donc même pas tentée pour lui, et l'écran **le dit en clair** plutôt que
> d'afficher une liste vide. Le correctif tient en une route — `GET /vehicles`
> fermée par `read vehicle` — mais il appartient à l'API, pas à la phase 7 : il
> est signalé, pas improvisé ici.
>
> **Ce qui n'est pas fait, et pourquoi.**
>
> - **Un seul véhicule à la fois**, là où PRD.md §2 F3 écrit « véhicule(s) ». La
>   route d'historique est singulière par contrat (`vehicleId` obligatoire) :
>   plusieurs traces signifient plusieurs requêtes, donc plusieurs lignes
>   d'audit, et un rejeu dont les bornes ne coïncident pas — trois véhicules dont
>   les premières trames sont espacées d'un quart d'heure. Cela se conçoit, mais
>   pas en passant.
> - **Ni statistiques ni exports** : c'est la tâche 7.11, et `GET /positions/stats`
>   comme `/positions/export` n'ont pas été touchés.
> - **Pas de trace sur la carte opérationnelle** (« trace de la dernière heure
>   affichable par véhicule », PRD.md §2 F2). Elle relève de la carte, pas de cet
>   écran ; les couches et le format GeoJSON écrits ici la rendront simple à poser
>   le jour où une tâche la demandera.
>
> **Vérification.** 44 cas ajoutés (375 pour `apps/web`, un pour `apps/api`). Le
> rejeu : ordre rétabli, horodatage illisible écarté, interpolation entre deux
> trames, **absence** d'interpolation à travers un trou, cap non moyenné, bornes
> tenues sans faire disparaître le marqueur, recherche dichotomique sur cinq
> cents points, butée nette en fin de trace, temps écoulé négatif ignoré. La
> fenêtre : bornes inversées, fenêtre vide, date illisible, et l'aller-retour
> local ↔ UTC. La carte : ligne et bornes nommées, point unique sans ligne,
> marqueur en flèche ou en disque selon le cap, orientation sur le nord vrai. Le
> contrat de réponse est éprouvé contre le vrai routeur dans `apps/api`.
>
> **Ce qui n'a pas été joué.** Docker toujours éteint : aucune trace réelle n'a
> été chargée, donc ni rejeu, ni curseur, ni marqueur qui glisse. Le seuil de
> simplification n'a pas été franchi non plus — il faut plus de cinq mille points,
> c'est-à-dire une journée de simulateur. Les pièces sont éprouvées une à une ;
> leur enchaînement ne l'est pas.

> **7.11 — les chiffres viennent du serveur, l'interface n'en recalcule aucun.**
> La distance est une longueur géodésique (`ST_Length` sur la trajectoire
> reconstituée) ; la refaire en JavaScript par une somme de distances
> euclidiennes dériverait de plusieurs pour cent, et l'écran afficherait alors un
> kilométrage différent de celui de l'export du même trajet. Ce que le panneau
> ajoute est d'une autre nature : de la **lecture**.
>
> **Ce qu'il ajoute, c'est la couverture.** Une fenêtre de 24 h contenant deux
> heures de trace ne dit rien des vingt-deux autres. Le serveur le sait déjà —
> `movingMs` s'y compte sur la durée **couverte**, pas sur la fenêtre demandée —
> mais un panneau qui afficherait « 40 min à l'arrêt » sans dire sur quoi porte
> ce total le ferait lire comme un bilan de journée. Le rapport est donc écrit,
> et au-delà de 5 % d'écart une phrase dit ce qu'on ignore : hors de la période
> couverte, ni arrêt ni mouvement ne peuvent être déduits.
>
> **« Rien de mesuré » n'est pas « véhicule immobile ».** Une fenêtre sans trame
> rend une distance nulle et des vitesses **nulles au sens de `null`** — le
> schéma partagé les déclare nullables des deux côtés pour cette raison. Les
> afficher comme des résultats ferait passer un silence pour un stationnement ;
> le panneau dit « rien à mesurer » et s'arrête là.
>
> **Les arrêts sont le pont entre les deux moitiés de l'écran.** Cliquer un arrêt
> place le curseur de rejeu à son début (tâche 7.10). Sans ce geste, retrouver un
> arrêt de dix minutes dans une trace de six heures se ferait à la souris, au
> jugé — et c'est précisément ce qu'on vient chercher dans un historique.
>
> **L'export ne peut pas être un lien.** Un `<a href>` vers l'API ne porte pas
> l'en-tête `Authorization`, et mettre le jeton dans l'URL le ferait atterrir
> dans les journaux du proxy et l'historique du navigateur (SECURITY.md §1). Le
> fichier est donc récupéré par le client HTTP — d'où une méthode `download` qui
> rend le corps et le nom —, puis remis par une URL d'objet **révoquée** aussitôt
> après : elle retient le fichier entier en mémoire tant qu'elle vit.
>
> **Le nom du fichier vient du serveur.** Lui seul connaît l'indicatif du
> véhicule et les bornes qu'il a réellement appliquées à la fenêtre. Le repli
> local n'existe que pour le cas où un proxy aurait mangé l'en-tête : un fichier
> approximativement nommé vaut mieux qu'un « download » sans extension, que le
> système d'exploitation ne saura pas ouvrir.
>
> **L'extraction est annoncée avant le clic.** SECURITY.md §5 fait de tout export
> un acte tracé nominativement ; le panneau l'écrit sous les trois boutons.
> Apprendre après coup qu'on a laissé une trace nominative dans un journal est le
> genre de surprise qui fait éviter l'outil.
>
> **Une requête distincte de la trace, et sans cache d'export.** Les
> statistiques agrègent et détectent les arrêts — un balayage complet de la
> fenêtre — là où la trace se contente d'être dessinée : les fondre ferait payer
> la seconde à qui ne veut que la première. Les deux sont retenues indéfiniment
> (`staleTime` infini), une fenêtre passée ne changeant plus. L'export, lui,
> n'est **pas** mis en cache : ce n'est pas une donnée qu'on relit, c'est un
> fichier qu'on produit, et le mémoriser servirait deux fois le même contenu en
> écrivant deux lignes d'audit — le pire des deux mondes.
>
> **Course du 30/08/2026** — base, API, ingestion et simulateur démarrés
> (4 véhicules, trames toutes les 5 à 8 s). Un script rejoue ce que fait le
> poste, avec **les schémas partagés eux-mêmes** :
>
> | Appel | Observé |
> |---|---|
> | `GET /positions` (simplify, limite max) | 200, `positionsPageSchema` **OK** — 28 points, `simplified: false`, `nextCursor: null` |
> | `GET /positions/stats` | 200, `positionsStatsSchema` **OK** — 2 967 m, moyenne 62 km/h, max 62 km/h, 0 arrêt |
> | `GET /positions/export?format=geojson` | 200, `application/geo+json`, 7 452 o |
> | `…&format=csv` | 200, `text/csv`, 2 612 o, en-tête de colonnes conforme |
> | `…&format=kml` | 200, `application/vnd.google-earth.kml+xml`, 3 111 o |
> | Fenêtre sans trame | `positionsStatsSchema` **OK** — 0 point, moyenne `null`, max `null` |
>
> Trois choses que seule cette course pouvait établir. **Le couple
> `simplify=true` + limite maximale rend bien la fenêtre entière sans curseur** :
> c'est l'hypothèse sur laquelle repose tout le rejeu de la tâche 7.10.
> **`Content-Disposition` arrive dans la forme exacte que `filenameFrom` analyse**
> — `attachment; filename="sentinel-NIA-01-2026-08-30T152426-…​.geojson"` —, et le
> nom de repli produit la même forme, tirets de date compris. **Les vitesses
> reviennent bien à `null`** sur une fenêtre vide, ce qui est le cas que le
> panneau distingue d'un véhicule à l'arrêt.
>
> Et le journal d'audit confirme ce que l'interface promet : `3 × EXPORT_HISTORY`
> (un par format), `VIEW_HISTORY` en mode `exact` pour la trace et `statistiques`
> pour les deux appels de statistiques. La phrase « toute extraction est
> enregistrée à votre nom » n'est pas une formule de politesse.
>
> **Vérification.** 12 cas ajoutés (386 pour `apps/web`, un pour `apps/api`) :
> couverture partielle et couverture complète à 5 % près, fenêtre débordante
> plafonnée à 100 %, distinction entre « rien de mesuré » et « immobile »,
> horodatage d'arrêt illisible rendu sans `NaN`, lecture du nom de fichier dans
> ses deux formes (RFC 6266) et nom de repli.
>
> **Ce qui n'a pas été joué.** Aucun **arrêt** réel : il en faut un de plus de dix
> minutes sous 3 km/h, soit un quart d'heure de scénario `immobilisation` ; la
> détection elle-même est éprouvée contre un vrai PostGIS par
> `positions.db.test.ts`. Le franchissement du **seuil de simplification** n'a pas
> eu lieu non plus — il demande plus de cinq mille points, c'est-à-dire une
> journée de simulateur. Et le **téléchargement lui-même** — le clic qui écrit un
> fichier sur le poste — reste un geste de navigateur : la course a récupéré les
> trois formats et vérifié leurs en-têtes, pas la boîte de dialogue.

> **7.12 — la tâche n'avait pas de serveur, et c'est le premier constat.** La
> table `annotations` existait depuis la phase 1, les permissions
> `annotation` étaient dans la matrice, `annotation:*` était nommé dans
> ARCHITECTURE.md §4 — mais **aucune route** : aucune tâche de la phase 3 ne les
> demandait, et une annotation ne se partage pas sans elles. Le module API a donc
> été écrit ici, en phase 7, sur décision explicite. C'est un débordement de
> périmètre assumé, consigné plutôt que masqué.
>
> **Une annotation n'est pas une zone, et le module s'en déduit presque
> entièrement.** Une zone **décide** : un polygone qui se croise rend
> `ST_Contains` imprévisible, donc une alerte de franchissement aléatoire, d'où
> `ST_IsValid` et son refus motivé. Une annotation **dit** : un tracé maladroit
> reste un tracé maladroit. Il n'y a donc ni contrôle de validité en base, ni
> conversion, ni type imposé — mais une colonne `geography(Geometry)` qui accepte
> les trois formes, et une union discriminée à la frontière pour que le genre et
> la géométrie ne puissent pas diverger. Deux champs indépendants auraient laissé
> passer « marqueur + polygone », que la base aurait accepté et que la carte
> aurait dessiné n'importe comment.
>
> **Modifier appartient à l'auteur, retirer appartient à la portée.** C'est la
> seule décision de conception du module, et elle est asymétrique exprès. Un
> libellé réécrit resterait **attribué** à son auteur d'origine : c'est une
> falsification, et l'image commune est faite de paroles attribuées (PRD.md §2 F6
> demande l'auteur). Retirer, en revanche, fait partie de l'entretien de cette
> image : un trait périmé dont l'auteur est absent doit pouvoir disparaître,
> sans quoi la seule voie de nettoyage serait l'expiration — qu'il faut avoir
> pensé à poser. Le refus de modification n'est pas un refus de rôle : un `ADMIN`
> est refusé comme les autres, et les tests le fixent.
>
> **L'unité n'est pas un paramètre.** On annote **sa** carte : le serveur inscrit
> l'unité de l'auteur, jamais celle du corps de la requête. Écrire dans l'image
> commune d'une unité voisine n'est pas un besoin oublié, c'est une décision qui
> n'a pas été prise. Corollaire : il n'y a pas d'annotation globale, là où une
> zone peut l'être — une zone contraint, une annotation commente.
>
> **Le nom de l'auteur est joint, jamais recopié.** Un compte renommé se lit sous
> son nom actuel. Une copie figée afficherait indéfiniment l'ancien, et un UUID
> ne se lit pas — ce qui aurait vidé de sens l'exigence « avec auteur ».
>
> **L'échéance est comparée à l'horloge du serveur.** Une annotation échue n'est
> pas supprimée : elle cesse d'être affichée, et `includeExpired` la ramène — ce
> qui répond à « pourquoi ce marqueur a-t-il disparu » sans laisser croire à une
> suppression. La comparer à un instant fourni par le client aurait laissé un
> poste à l'heure fausse voir, ou masquer, ce que ses voisins ne voient pas.
>
> **Côté carte, une seule chose a vraiment été construite : l'abstraction du
> croquis.** La carte n'affiche qu'un tracé à la fois et ne sait plus ce qu'il
> deviendra — une zone ou une annotation. Elle reçoit une fonction de rendu, à
> laquelle elle donne la position du pointeur et le rang du sommet saisi ; c'est
> la page qui sait de quel dessin il s'agit. Sans cela, chaque nouvelle chose
> dessinable aurait dupliqué les couches du croquis, la boucle de saisie et les
> quatre rappels de gestes. Le refactorage a **supprimé** du code de la tâche 7.7
> au lieu d'en ajouter, et la propriété qui comptait — le sommet glissé reste
> hors de React, à soixante images par seconde — est préservée par le paramètre
> `dragging`.
>
> **Les annotations sont en encre, pas en couleur.** Toutes les teintes de la
> carte disent déjà quelque chose : vert, ambre et rouge portent l'état d'un
> véhicule et le type d'une zone ; le bleu d'accent porte la sélection et la
> trace d'historique. Une annotation n'est ni un état ni une règle — c'est la
> main d'un opérateur. L'encre la distingue de tout le reste sans rien affirmer,
> et le pointillé la sépare d'une zone y compris en niveaux de gris.
>
> **La relève plutôt que le fil, sur décision.** PRD.md §2 F6 veut la même image
> sur tous les postes « sans action de rafraîchissement » ; le contrat temps réel
> ne porte aucun événement d'annotation. Une relève de vingt secondes, bornée à
> l'écran ouvert, y répond avec quelques secondes de latence et sans toucher au
> contrat de la phase 4. C'est la même rustine qu'en messagerie, avec la même
> date de péremption : `annotation:new`.
>
> **Un seul croquis à la fois, imposé par la page.** Ouvrir un outil de zone
> abandonne le tracé d'annotation en cours, et réciproquement — plutôt que de
> laisser un croquis invisible continuer à vivre et resurgir plus tard. Seule la
> page voit les deux magasins ; c'est donc à elle de trancher.
>
> **Course du 30/08/2026** — base, API et poste réels, session `commandant`.
>
> | Appel | Observé |
> |---|---|
> | `POST` marqueur / ligne / surface | 201, `annotationViewSchema` **OK** pour les trois, géométries `Point` / `LineString` / `Polygon`, auteur « Chef de centre » |
> | `POST` marqueur **+ géométrie de ligne** | **422** — le refus vient bien de la frontière |
> | `GET /annotations` | 200, `annotationsResponseSchema` **OK** |
> | `PATCH` libellé par son auteur | 200 |
> | `PATCH` géométrie d'un autre genre | **422** |
> | Annotation échue | absente de la liste courante, présente avec `includeExpired` |
> | `DELETE` puis relecture | 204 puis **404** |
>
> Ce que seule cette course pouvait établir : les **trois formes traversent la
> même colonne** et reviennent intactes, et le **nom de l'auteur arrive par la
> jointure**. Les deux avaient déjà été vérifiés au niveau du dépôt par
> `annotations.db.test.ts` contre le même PostgreSQL ; la course y ajoute le
> routeur, la validation Zod et l'aller-retour HTTP complet.
>
> **Vérification.** 71 cas ajoutés : 31 pour `apps/web` (417 au total) — genres,
> gestes, fermeture d'anneau au dernier moment, ligne autorisée à se croiser mais
> pas une surface, rendu du croquis — et 40 pour `apps/api` (560 au total), dont
> 18 dans la matrice d'accès, 12 contre un vrai PostgreSQL et 10 sur les règles
> d'écriture.
>
> **Ce qui n'a pas été joué.** Le dessin lui-même : poser un marqueur à la souris,
> tirer une ligne, refermer une surface, voir apparaître l'annotation d'un
> collègue à la relève suivante. Il y faut un navigateur et deux sessions. Et
> **la matrice de routes ne couvre pas les préfixes de montage** : elle compare
> des chemins déclarés (`/`, `/:id`), identiques à ceux des zones — les nouvelles
> routes y ont donc été ajoutées à la main, et leur exhaustivité repose sur cette
> relecture plutôt que sur le test. La limite était déjà écrite dans ce fichier
> de test ; elle se paye ici pour la première fois.

> **7.13 — le module API que la phase 3 avait renvoyé ici.** La note de la tâche
> 3.9 était explicite : « l'administration des comptes et des terminaux relève de
> la tâche 7.13, qui aura besoin de son propre module ». Il a donc été écrit avec
> l'écran — comptes, véhicules, terminaux — et deux **répertoires** montés hors de
> `/admin`, parce que ce n'en sont pas : `GET /units` et `GET /vehicles` sont des
> lectures ouvertes à qui lit la carte. Les ranger sous `/admin` aurait laissé
> croire qu'il faut être administrateur pour lire le nom de sa propre unité.
>
> **`GET /vehicles` ferme un écart signalé en 7.10**, et c'était sa raison d'être
> autant que l'administration. L'écran d'historique lisait l'instantané de
> flotte, fermé par `read position` : l'`ANALYSTE` — à qui PRD.md §1 réserve
> pourtant l'historique — ne pouvait choisir aucun véhicule. Il obtient
> maintenant un indicatif et un identifiant, filtrés par sa portée, sans rien
> apprendre des positions courantes. La sélection de l'écran d'historique a été
> rebranchée dessus dans la foulée : c'est le correctif, pas une fonction de plus.
>
> **Trois secrets ne sortent qu'une fois, et c'est toute la conception du
> module.** Le mot de passe d'un compte créé, celui d'un compte réinitialisé, la
> clé d'un terminal : engendrés par le routeur, hachés avant d'atteindre le
> dépôt, rendus dans la réponse, jamais relisibles. Le dépôt ne les voit jamais
> en clair — un dépôt qui hacherait lui-même finirait par exposer une fonction
> « rendre la clé », qui est exactement ce qui ne doit pas exister. Et le journal
> d'audit n'en porte que **le fait** : l'identifiant et le rôle pour un compte, le
> **préfixe** pour une clé — huit caractères qui identifient sans permettre de
> s'en servir.
>
> **Le mot de passe n'est jamais choisi par l'appelant.** Un mot de passe transmis
> dans une requête d'administration traverserait les journaux du proxy et
> l'historique de l'outil qui l'a envoyée ; et laisser un administrateur en
> choisir un l'exposerait à en réemployer. Celui-ci est aléatoire, affiché une
> fois dans un encart qui **le dit**, et son changement est imposé à la première
> connexion.
>
> **Aucune suppression, ni de compte ni de véhicule.** Ce n'est pas un manque :
> les deux sont référencés par ce qui leur a survécu — zones créées, messages
> envoyés, annotations posées, positions, alertes, et chaque ligne du journal
> d'audit qui porte leur nom. La base refuserait d'ailleurs l'effacement
> (`onDelete: Restrict`). Le vocabulaire d'audit dit `USER_DISABLE`, pas
> « delete » : fermer un accès est l'opération réelle, et elle est réversible.
> ARCHITECTURE.md §4 annonçait un `DELETE /admin/users` ; il n'existe pas, et la
> raison est écrite plutôt que laissée à découvrir.
>
> **Deux traces pour une seule route.** Désactiver un compte n'est pas le
> modifier : SECURITY.md §6 donne à chacun son mot, et les confondre obligerait,
> lors d'une relecture d'incident, à ouvrir chaque `USER_UPDATE` pour savoir
> lesquels étaient des fermetures. La route en émet donc l'une **ou** l'autre.
>
> **Un administrateur ne se rétrograde pas lui-même.** C'est la seule façon de se
> fermer la porte de l'extérieur : le compte qui vient de se rétrograder n'a plus
> le droit de se rétablir, et il faudrait ouvrir la base pour réparer. La règle
> porte sur l'**acteur**, pas sur le rôle visé — rétrograder un autre
> administrateur reste possible.
>
> **Trois gestes sur un terminal, trois conséquences énoncées.** Renouveler la clé
> invalide l'ancienne immédiatement **et relève une révocation** — c'est le geste
> par lequel on remet en service un matériel retrouvé, sans avoir à créer un
> second terminal qui couperait l'historique d'affectation. Révoquer coupe
> l'émission **sans défaire l'affectation**. Réaffecter décide à quel véhicule les
> positions suivantes seront attribuées : c'est pour cela que `DEVICE_ASSIGN` a
> été **ajouté au vocabulaire d'audit**, que SECURITY.md §6 n'imposait pas — une
> trace d'incident qui ne dirait pas quand un terminal a changé de véhicule serait
> ininterprétable.
>
> **L'invariant « une seule affectation ouverte » est tenu par une transaction**,
> faute de contrainte : Prisma ne sait pas décrire une unicité partielle
> (`schema.prisma`). Fermer puis ouvrir hors transaction laisserait, sur deux
> réaffectations simultanées, deux affectations ouvertes — et l'ingestion
> attribuerait les positions au mauvais véhicule. C'est vérifié sur de vraies
> lignes.
>
> **Un code d'erreur ajouté au contrat : `CONFLICT`.** Une valeur déjà prise n'est
> pas une requête mal formée, et la correction n'est pas la même — « relisez votre
> saisie » contre « choisissez un autre identifiant ». Le champ fautif est nommé
> dans les détails, et l'écran le reprend. Un poste antérieur à ce code lira
> « réponse illisible » et retombera sur `INTERNAL`, ce qui reste un échec honnête.
>
> **Le journal d'audit est en lecture seule, et l'écran le dit.** Aucun bouton n'y
> est proposé — pas même « purger les anciennes lignes », qui est exactement ce
> qu'un journal d'audit doit rendre impossible ; le droit d'écriture lui est
> retiré au niveau SQL. La pagination descend par **curseur** : le journal grossit
> pendant qu'on le lit, et un `OFFSET` ferait sauter ou répéter des lignes. Une
> action venue d'une version plus récente que l'écran s'affiche telle quelle
> plutôt que de faire disparaître la ligne — c'est après une mise à jour qu'on
> relit un journal.
>
> **Course du 30/08/2026** — base, API et poste réels, session `admin`.
>
> | Acte | Observé |
> |---|---|
> | `GET /units` et `GET /vehicles` | schémas **OK** — 3 unités, 12 véhicules |
> | `POST /admin/users` | 201, mot de passe de 16 caractères, changement imposé |
> | Même identifiant, deux fois | **409 `CONFLICT`** |
> | Désactivation, puis réinitialisation | 200 ; second secret différent du premier |
> | `POST /admin/vehicles`, `POST /admin/devices` | 201 ; la clé commence bien par le préfixe rendu |
> | Rotation, affectation, révocation | clé changée ; véhicule affecté ; **affectation conservée** malgré la révocation |
> | `GET /admin/audit` | schéma **OK** ; `USER_CREATE`, `USER_DISABLE`, `USER_UPDATE`, `DEVICE_KEY_ROTATE`, `DEVICE_ASSIGN`, `DEVICE_REVOKE` tous présents |
> | Recherche des secrets dans le journal | **aucun** : ni les deux mots de passe, ni les deux clés |
>
> La dernière ligne est celle qui comptait. Une régression sur ce point ne
> casserait aucun test fonctionnel — le compte serait créé, l'écran
> fonctionnerait — et le secret dormirait en clair dans une table conçue pour
> être relue des mois plus tard.
>
> **Vérification.** 107 cas ajoutés : 11 pour `apps/web` (428 au total) et 96 pour
> `apps/api` (656), dont **71 dans la matrice d'accès** — celle-ci a d'ailleurs
> fait son travail cette fois, en signalant les treize routes montées sans être
> déclarées, là où les annotations lui avaient échappé faute de préfixe de
> montage. Sept cas tournent contre un vrai PostgreSQL : transaction
> d'affectation, historique conservé, jointure de l'indicatif, réouverture d'un
> compte verrouillé.
>
> **Ce qui n'a pas été fait, et pourquoi.** Pas de CRUD d'**unités** : le PRD le
> mentionne (F7) mais la ligne de tâche ne le nomme pas, et l'organigramme d'un
> centre d'opérations ne change pas au rythme d'un écran d'administration — il se
> déclare au déploiement. La lecture, elle, existe désormais. Pas d'écran non plus
> pour les **règles d'alerte** (`/alert-rules`, CRUD écrit en phase 3) : la ligne
> de tâche ne les nomme pas davantage, et l'écart relevé en phase 5 — deux règles
> globales de même type dont la plus ancienne l'emporte — mériterait d'être
> signalé par cet écran le jour où il existera.
>
> **Ce qui n'a pas été joué** : l'écran lui-même. Créer un compte au clavier,
> lire le mot de passe dans son encart, le copier, affecter un terminal depuis une
> liste déroulante. La chaîne complète a été jouée par programme, ce qui éprouve
> le serveur et les schémas mais pas la mise en page.

> **7.14 — la règle tient en une phrase : on ne dit « rien » que lorsqu'on
> sait.** Le défaut était partout et se voyait nulle part : une liste qui teste
> « est-elle vide ? » avant « est-elle en cours de chargement ? » affiche « aucun
> véhicule dans votre périmètre » pendant la seconde où la réponse arrive. Le
> message est faux, il est affirmatif, et il apparaît exactement au moment où
> l'opérateur ouvre l'écran — c'est-à-dire qu'il est lu. `lib/ui/list-state.ts`
> porte l'ordre de décision une fois pour toute l'interface, et les quatorze
> répertoires s'y branchent au lieu de le réinventer chacun à leur façon.
>
> **L'échec passe avant le chargement**, et c'est le seul point de l'ordre qui ne
> va pas de soi. Une requête qui a échoué et qu'on rejoue laisse `isPending` vrai :
> annoncer « chargement » ferait disparaître la panne sans que l'opérateur ait
> appris qu'elle a eu lieu — un indicateur qui tourne, et rien d'autre.
>
> **Trois états, trois traitements, et le vide n'est pas une alerte.** L'attente
> s'annonce en `role="status"`, l'échec en `role="alert"` **avec le geste qui le
> répare** — une erreur sans bouton oblige à recharger la page, ce qui perd la
> sélection, les filtres et la vue. Le vide, lui, est une phrase ordinaire en
> encre atténuée : deux écrans le présentaient en encadré d'information
> (« aucune trame dans cette fenêtre », « rien à mesurer »), ce qui apprend à
> ignorer les encadrés. Ils ont été ramenés à la phrase.
>
> **Une panne de contexte se dit, même quand elle ne bloque rien.** Trois requêtes
> d'administration ne servent qu'à traduire : les unités, les véhicules, les
> comptes. Leur échec n'empêche aucune table de s'afficher — et c'est justement
> pourquoi il faut l'écrire : sans phrase, la panne se lit comme une donnée
> (un UUID à la place d'un nom, une liste d'affectation vide) et on la prend pour
> la réalité. Même chose pour le répertoire de l'écran d'historique, dont la
> liste déroulante vide se lisait « aucun véhicule ».
>
> **Ce qui est atteignable au clavier, et ce qui ne l'est pas.** La note de la
> tâche 7.7 demandait que ce point soit au moins écrit ; il l'est. Atteignables :
> la navigation (lien « aller au contenu » en premier élément focalisable),
> l'ensemble des commandes, la désignation d'une zone, d'une annotation ou d'un
> véhicule **depuis les listes**, tous les formulaires, le rejeu, les exports.
> Échap ferme désormais la fiche véhicule comme elle abandonnait déjà un tracé —
> la croix était le seul chemin de sortie, et au clavier elle se trouve en
> remontant toute la fiche. Les en-têtes de colonnes portent leur `scope`, et la
> colonne d'actions un nom, faute de quoi un lecteur d'écran annonce
> « colonne 6 ».
>
> **Le tracé reste à la souris, et ce n'est pas un oubli.** Poser des sommets sur
> une carte n'a pas d'équivalent clavier raisonnable ; en inventer un produirait
> une commande que personne n'utiliserait et qu'il faudrait maintenir. Un
> opérateur qui ne peut pas pointer ne dessine pas de zone — il peut tout le reste,
> y compris renommer, activer, désactiver et supprimer celles qui existent.
>
> **Vérification.** 5 cas ajoutés (`apps/web` : 433), tous sur l'ordre de décision
> — c'est la seule chose que le module contient, et chaque cas correspond à un
> défaut vu à l'écran plutôt qu'à une branche du code. `pnpm typecheck`, `eslint`,
> `prettier` et `next build` passent.
>
> **Ce qui n'a pas été fait.** Aucune vérification d'accessibilité **automatisée**
> (axe, `@axe-core/playwright`) : elle demande un navigateur, donc Playwright,
> donc la tâche 8.5 — l'ajouter ici aurait dupliqué l'outillage à quinze jours
> d'écart. Aucune écoute au lecteur d'écran non plus : les rôles et les libellés
> sont posés d'après la règle, ils n'ont pas été entendus. Et les états eux-mêmes
> n'ont pas été **joués dans un navigateur** : ils sont éprouvés en fonctions
> pures et vérifiés à la compilation, ce qui ne dit rien de leur apparence à
> l'écran. Un état de chargement mal placé dans une colonne reste possible.

---

## Phase 8 — Durcissement et livraison (≈ 4 j)

- [x] 8.1 Helmet, CORS strict, rate limiting global, taille de corps limitée
- [x] 8.2 Journalisation structurée (pino) sans données de position en `info`
- [x] 8.3 Sauvegarde/restauration : `pg_dump` planifié + procédure de restauration testée
- [x] 8.4 Job de rétention/purge (180 j) + agrégats quotidiens
- [x] 8.5 Tests e2e Playwright : connexion → carte → alerte → ack → historique → export
- [x] 8.6 `docker-compose.prod.yml`, TLS (reverse proxy), variables d'environnement documentées
- [x] 8.7 `README.md`, guide d'installation, guide opérateur (5 pages, captures)
- [x] 8.8 Jeu de démonstration reproductible : scénario scripté de 10 min

**Sortie :** installation complète sur une machine vierge en moins de 30 minutes en
suivant uniquement le guide.

> **8.8 — réutiliser le simulateur plutôt que lui ajouter un septième
> scénario.** CONVENTIONS.md §7 fixe la liste des scénarios du simulateur à six ;
> en ajouter un pour la démonstration aurait élargi un contrat déjà éprouvé
> par ses propres tests pour un besoin distinct — présenter le poste, pas
> mettre l'ingestion à l'épreuve. `pnpm demo` (`tools/demo/run.mjs`) ne fait
> donc que rejouer `sortie-de-zone` avec une graine, une flotte et une durée
> fixées (42, 12 véhicules, 600 s) : deux lancements produisent exactement le
> même déroulé, sans toucher au moteur de simulation.
>
> **`sortie-de-zone` plutôt qu'un des cinq autres.** `PERTE_COMM` (20 min) et
> `IMMOBILISATION` (30 min) dépassent une course de dix minutes avec leurs
> seuils par défaut ; les abaisser pour la démonstration reviendrait à
> montrer un système différent de celui qui tourne en usage réel. Une sortie
> de zone, elle, se voit sur la carte — un véhicule qui part en ligne droite
> hors du dispositif, plutôt qu'une mesure qui franchit un seuil hors champ —
> et couvre trois écrans d'un même fil narratif : carte, fiche véhicule
> (acquittement, message), historique (rejeu, export).
>
> **Le déroulé annonce une fenêtre, pas une minute pile.** `SORTIE_DE_ZONE`
> se confirme sur deux positions consécutives à 200 m de marge (PRD.md §2 F5,
> `packages/shared/src/rules/zone.ts`) ; l'instant exact dépend de la
> position de `NIA-01` sur son itinéraire au moment où le cap change. La
> graine fixe garantit que cet instant est identique à chaque lancement, pas
> qu'il tombe à une minute ronde — `docs/DEMONSTRATION.md` l'annonce comme
> « ≈ 06:00–07:00 » plutôt que comme une échéance exacte, pour ne pas
> décrédibiliser le script au premier lancement qui tombe à 06:42.
>
> **Vérifié :** `node --check` sur le script, une course tronquée à quelques
> secondes (`devices.local.json` détecté, simulateur lancé avec les bons
> paramètres — graine, scénario, durée — confirmés dans sa propre bannière de
> démarrage), `pnpm typecheck` sur l'ensemble du dépôt. Non rejoué : les dix
> minutes complètes jusqu'à l'alerte et son acquittement dans l'interface —
> la mécanique de détection et son délai sont déjà couverts par les tests de
> la phase 5, et ce que ce script ajoute est l'orchestration, pas une
> nouvelle logique de détection.

> **8.1 — quatre protections que rien n'exerce.** Aucune fonctionnalité ne
> passe par un en-tête de sécurité, une origine refusée ou un plafond de taille :
> ils ne se constatent que dans un test écrit pour eux, et c'est la raison pour
> laquelle `hardening.test.ts` existe. Une régression sur l'un d'eux ne casserait
> rien de visible.
>
> **La limitation de débit n'a coûté aucune dépendance.** Le seau à jetons des
> terminaux (phase 2, SECURITY.md §2) a été remonté dans `@sentinel/shared` et
> l'API s'y branche avec une autre clé — une adresse au lieu d'un numéro de
> série. `express-rate-limit` aurait fait le même travail ; il aurait aussi
> introduit une seconde mécanique, avec une fenêtre fixe là où nous avions un
> seau, et deux comportements à expliquer au lieu d'un. Ce que le seau apporte
> ici est exactement ce qu'il apportait là-bas : le débit soutenu et la rafale
> se règlent séparément, et **un refus ne consomme rien** — un client en boucle
> se rétablit à l'heure dite au lieu de creuser sa dette.
>
> **Ce que la limite protège n'est pas la bande passante, c'est PostgreSQL.**
> Une requête d'historique parcourt des dizaines de milliers de points ; un
> client en boucle, authentifié et dans son périmètre, met le poste à genoux
> sans violer une seule permission. La limite est donc posée **avant**
> l'authentification — un anonyme coûte déjà un argon2id sur `/auth/login`.
>
> **Deux seaux, deux raisons.** Le global (300/min, réserve 600) est large à
> dessein : une limite qui gêne le travail normal est désactivée le premier
> jour. Celui de la connexion (10/min) est serré parce que le verrouillage de
> compte (SECURITY.md §1) arrête l'acharnement sur **un** compte et ne voit rien
> de l'essai d'un même mot de passe sur trois cents comptes — lequel ne
> déclenche aucun verrou. Les deux s'ajoutent : franchir l'un n'exonère pas de
> l'autre.
>
> **Le refus ne se journalise pas.** Écrire une ligne par requête refusée
> offrirait à qui inonde l'API de quoi inonder aussi le disque : la protection
> deviendrait l'amplificateur. Le débit dépassé se lit sur les compteurs, pas
> ligne à ligne.
>
> **La pré-vérification du navigateur ne compte pas.** Le limiteur est monté
> après CORS : un `OPTIONS` est répondu avant de l'atteindre. Le compter
> reviendrait à rationner un navigateur pour son propre protocole — et à diviser
> par deux le budget réel d'un poste.
>
> **`X-Forwarded-For` est la faiblesse assumée.** La clé est `req.ip`, donc
> l'adresse que le proxy inverse déclare. Un client qui parlerait
> **directement** à l'API pourrait la forger et changer de seau à chaque
> requête. C'est la raison pour laquelle le port 4000 n'est pas exposé
> (SECURITY.md §4), et elle y est désormais écrite plutôt que sous-entendue.
>
> **CORS : une déclaration, pas un miroir.** L'en-tête nomme toujours l'origine
> du poste, quelle que soit celle qui demande ; c'est le navigateur qui compare
> et jette. Le défaut classique — renvoyer l'`Origin` reçu — autorise tout le
> monde en ayant l'air de filtrer. Un cas de test tient cette ligne.
>
> **Trois paliers de taille, déclarés une fois.** 4 ko pour des identifiants,
> 8 ko pour un formulaire, 256 ko pour une géométrie — un polygone de zone porte
> jusqu'à cinq cents sommets. C'était jusqu'ici une constante `MAX_BODY` recopiée
> dans six routeurs : trois valeurs, six copies, et aucun endroit où lire la
> règle. S'y ajoute un plafond global refusé sur le seul `Content-Length`, avant
> lecture — il ne remplace pas les paliers, il couvre le routeur qui les
> oublierait.
>
> **La CSP qui compte n'est pas celle de l'API.** `helmet` en pose une sur des
> réponses JSON, qu'aucun navigateur n'exécute ; elle est là parce qu'il suffit
> d'un export téléchargé ou d'une future route de tuiles pour que « ce n'est que
> du JSON » cesse d'être vrai. La vraie est dans `apps/web/next.config.ts`, et
> elle a deux concessions qu'il vaut mieux nommer que laisser découvrir :
> `'unsafe-inline'` sur les scripts, parce que Next place son amorce dans des
> balises en ligne et que l'alternative — un `nonce` par réponse — imposerait un
> rendu dynamique aux dix pages aujourd'hui statiques ; et `blob:` sur les
> scripts et les *workers*, parce que MapLibre fabrique le sien par
> `URL.createObjectURL` (vérifié dans le bundle, pas supposé). Le bénéfice réel
> est ailleurs : **aucune origine extérieure**, ce qui est la promesse du
> fonctionnement hors-ligne (CONVENTIONS.md §1). Le style de carte et la page servie
> ne référencent que `/tiles` et `/styles`.
>
> **Une dépendance ajoutée : `helmet`** (api et ingest). Elle est nommée par
> cette ligne de tâche et par SECURITY.md §4 ; l'écrire à la main aurait produit
> une liste d'en-têtes à maintenir contre l'évolution des navigateurs.
>
> **Course du 30/08/2026** — services réels, plafonds resserrés par variables
> d'environnement pour être observables.
>
> | Acte | Observé |
> |---|---|
> | `GET /health` (api, ingest) | CSP, HSTS, `nosniff`, COOP présents ; `X-Powered-By` absent |
> | `Cross-Origin-Resource-Policy` | `cross-origin` — le frontend est sur une autre origine |
> | `Origin: http://ailleurs.example` | en-tête rendu : `http://localhost:3000`, jamais l'origine reçue |
> | Rafale de 3, puis 4ᵉ requête | **429**, `Retry-After: 4`, corps `RATE_LIMITED` |
> | Attente de 22 s | **200** — le seau se remplit au rythme annoncé |
> | Trois connexions (seau 2/min) | 401, 401, **429**, tandis que `/health` reste **200** |
> | `Content-Length: 400000` | **413** sans lecture du corps |
> | Connexion de 8 ko (palier 4 ko) | **413**, message générique — aucun fragment du mot de passe |
> | `next start` | CSP, `frame-ancestors 'none'`, `Permissions-Policy` sur toutes les réponses |
>
> **Vérification.** 13 cas ajoutés (`apps/api` : 669 ; 1543 au total).
> `pnpm typecheck`, `eslint . --max-warnings=0`, `prettier` et `next build`
> passent.
>
> **Ce qui n'a pas été fait, et pourquoi.** Aucune limite sur le **transport
> temps réel** : Socket.IO se greffe sur le serveur HTTP sans passer par
> Express, et un middleware de connexion n'aurait limité que la poignée de main,
> jamais les événements qui suivent. Le cloisonnement des `rooms` est décidé
> côté serveur (SECURITY.md §3) et un client ne peut rien demander de coûteux
> hors `sync` — c'est une raison de ne pas s'inquiéter, pas une limite.
> Rien non plus sur l'ingestion au niveau HTTP : elle est déjà limitée **par
> terminal et en positions** (SECURITY.md §2), ce qui est la bonne unité ; y
> superposer un seau par adresse pénaliserait un relais qui porte le trafic de
> dix véhicules. Et la CSP du frontend **n'a pas été exercée dans un navigateur** :
> les en-têtes sont vérifiés sur la réponse, les directives sont justifiées par
> le contenu du bundle, mais une violation ne se constate qu'à l'écran.

> **8.2 — le niveau existait, rien ne le lisait.** `LOG_LEVEL` était validé par
> le schéma Zod des deux services depuis la phase 1, sans le moindre effet :
> `apps/api` et `apps/ingest` écrivaient sur `console.warn`/`console.error`,
> qui ne connaissent pas de niveau. La tâche était donc moins « ajouter des
> journaux » que « brancher ce qui prétendait déjà exister ».
>
> **`createLogger` vit dans `@sentinel/shared`, mais pas dans son index
> principal.** `apps/web` importe `@sentinel/shared` jusque dans le navigateur
> (voir `packages/shared/src/index.ts`) ; `pino` est du Node pur, et un import
> accidentel depuis le frontend échouerait au chargement plutôt qu'à la
> compilation. Il vit derrière un sous-chemin, `@sentinel/shared/logger`,
> exactement comme `crypto.ts` avant lui — « volontairement à l'écart ».
>
> **Le logger ne dépend pas d'`env.ts`.** Le réflexe naturel était de lui
> passer `env.LOG_LEVEL`, déjà validé. Mais `env.ts` valide `LOG_LEVEL` **dans
> le même objet** que `DATABASE_URL` et `JWT_SECRET`, requis au complet dès
> l'import ; et `logger.ts` est importé par la quasi-totalité de la source —
> jusque dans ce que `pnpm test` exerce sans base ni secret sur un dépôt
> fraîchement cloné (`vitest.config.mts` : « doit rester exécutable sans
> Docker »). Une première version l'a fait échouer sur les 88 fichiers de
> test d'un coup. Le niveau se lit donc seul, dans `createLogger`, directement
> sur `process.env.LOG_LEVEL` — retombant sur `'info'` si absent ou invalide,
> le même défaut que le schéma Zod, qui reste la validation qui compte au
> démarrage réel (`index.ts` importe toujours `env`).
>
> **Le filet de sécurité n'est pas la garantie.** `redact` couvre les clés
> `password`, `token`, `refreshToken` et les en-têtes d'autorisation/cookie —
> les fuites les plus probables si un objet entier finissait un jour dans
> `logger.*` par inadvertance. Rien ne filtre `lat`/`lon`/`position` : la
> discipline existait déjà dans le code converti (`errors.ts`, `app.ts`
> d'ingestion) — ne journaliser que `error.type`/`error.name`, jamais
> `error.message`, parce que celui de `body-parser` recopie le fragment de
> corps fautif où une coordonnée peut figurer (CONVENTIONS.md §5.3) — et cette
> conversion l'a préservée plutôt que la remplacer par un filtrage
> automatique auquel il aurait fallu faire confiance à l'aveugle.
>
> **Trois tests vérifiaient jusqu'ici le contenu de `console.warn`/`.error`**
> (`ingest/tests/http.test.ts` : la clé de terminal n'apparaît jamais en
> entier ; `ne renvoie ni ne journalise le corps fautif`). Convertis pour
> espionner `logger.warn`/`.error` au lieu de `console.*`, avec un changement
> nécessaire : `mock.calls.flat().join(' ')` réduisait un objet structuré à
> `[object Object]` et aurait laissé passer une fuite sans la voir.
> `JSON.stringify(mock.calls)` la lirait vraiment.
>
> **Ce qui n'a pas été fait, et pourquoi.** Pas de journal d'accès HTTP
> (`pino-http` ou équivalent) : TASKS.md ne le demande pas, PRD.md ne le
> prévoit pas, et l'ajouter aurait été inventer une fonctionnalité plutôt que
> convertir celle qui existait (CONVENTIONS.md §6). Pas de sortie « jolie »
> (`pino-pretty`) en développement : une dépendance de plus pour un confort de
> terminal, quand `pnpm dev | npx pino-pretty` l'obtient sans toucher au
> dépôt. Le JSON brut sur stdout est aussi ce que Docker Compose capture tel
> quel en production — la sortie de développement et celle qui compte sont la
> même.

> **8.3 — `pg_dump` tourne dans le conteneur, le chiffrement sur l'hôte.**
> `docker compose exec postgres pg_dump` évite d'installer les outils client
> PostgreSQL sur le poste — seul Docker est requis, déjà nécessaire à tout le
> reste (CONVENTIONS.md §3). Le chiffrement (`openssl enc -aes-256-cbc -pbkdf2`),
> lui, se fait **après** le pipe, sur l'hôte : la clé
> (`BACKUP_ENCRYPTION_KEY`) ne doit jamais transiter par le conteneur ni
> apparaître dans ses journaux. Même famille de primitives que le reste du
> dépôt — CONVENTIONS.md §2 : « TLS et primitives standard, rien d'autre ».
>
> **Format personnalisé (`-Fc`), pas un export SQL brut.** `pg_restore` peut
> chercher (`seek`) dans un fichier `-Fc` pour restaurer par sections ; c'est
> aussi ce qui a dicté de copier le dump déchiffré **dans** le conteneur
> (`docker compose cp`) plutôt que de le tuyauter vers `pg_restore` — un flux
> `stdin` ne permet pas ce `seek`.
>
> **Restaurer n'écrase jamais la base en service sans un geste explicite.**
> `restore.sh` cible par défaut `sentinel_restore_test`, une base distincte
> créée au besoin ; viser `sentinel` elle-même exige `--target-db=sentinel
> --confirm`. Une procédure qu'on ne peut essayer qu'en écrasant la production
> ne serait jamais essayée — et SECURITY.md §5 distingue justement une
> procédure **testée** d'une procédure seulement écrite.
>
> **Testé pour de vrai, contre la base de développement réelle** (jeu de
> seed : 12 véhicules, 3 unités, 12 terminaux, 6 comptes, 22 alertes,
> ~18 800 positions) — pas une base jetable construite pour l'occasion, la
> même que celle que l'API sert.
>
> | Étape | Observé |
> |---|---|
> | `./backup.sh` | archive de 944 736 octets, chiffrée |
> | `./restore.sh <archive> --target-db=sentinel_restore_test` | base recréée, restauration sans erreur |
> | Extension `postgis` dans la base restaurée | présente |
> | `vehicles`, `units`, `devices`, `alerts`, `users`, `vehicle_last_position`, `positions`, `audit_log` | effectifs **identiques**, base en service vs restaurée |
> | Partitions de `positions` (table partitionnée) | les 10 restaurées |
> | `./restore.sh <archive> --target-db=sentinel` sans `--confirm` | refusé, code de sortie 1 |
> | `./backup.sh` sans `BACKUP_ENCRYPTION_KEY` dans `.env` | refusé au démarrage, code de sortie 1 |
>
> **Un vrai bogue trouvé et corrigé pendant cet essai, pas après.** Une
> première version exportait `MSYS_NO_PATHCONV=1` dans les deux scripts pour
> contourner la traduction de chemin de Git Bash sur les arguments internes au
> conteneur — et cassait au passage la résolution des chemins **hôte**
> (`openssl`, `docker compose -f`), qui en avait besoin. Gardé seulement là où
> il sert (`restore.sh`, sur l'unique argument nu passé à `pg_restore`), retiré
> de `backup.sh`, qui n'a jamais eu ce problème puisqu'aucun de ses arguments
> ne désigne un chemin interne au conteneur.
>
> **Ce qui n'a pas été fait, et pourquoi.** Pas de téléversement vers un
> stockage distant (S3, un second site) : CONVENTIONS.md §1 ne prévoit qu'un
> déploiement sur machine unique, et l'ajouter inventerait une dépendance
> réseau à un système pensé pour fonctionner sans Internet —
> `tools/backup/archives/` reste local, et c'est à la politique de sauvegarde
> du déploiement (support amovible, second disque) de le couvrir. Pas de
> répétition automatique et périodique de l'essai de restauration : la
> procédure existe et a été exercée manuellement ci-dessus, l'automatiser
> ajouterait une tâche récurrente que TASKS.md 8.3 ne demande pas.

> **8.4 — deux tâches partagent une seule primitive pg-boss, enfin.** Le
> balayage d'alertes (TASKS.md 5.2) portait déjà tout le câblage pg-boss dont
> celui-ci avait besoin — son propre commentaire l'annonçait depuis la phase 5
> (« la file est déjà l'endroit où viendront la purge de rétention et les
> agrégats quotidiens »). Généralisé en `jobs/cron-job.ts` (`createCronJob`,
> paramétré par file/cron/nom d'application) ; `jobs/scheduler.ts` en devient
> un habillage de trois lignes, `jobs/retention-scheduler.ts` un autre. Le test
> existant (`alert-scheduler.db.test.ts`) n'a pas bougé — il n'exerce que
> l'API publique, inchangée.
>
> **La purge dépose des partitions entières avant de nettoyer la frontière.**
> `partitions.purge_positions_before` (nouvelle fonction SQL, migration
> `positions_purge_function`, aux côtés d'`ensure_positions_month`) déclare
> chaque partition antérieure au seuil et la dépose d'un `DROP TABLE` — l'espace
> est rendu tout de suite, sans le `VACUUM` qu'un `DELETE` sur des millions de
> lignes imposerait. Seule la partition à cheval sur le seuil reçoit un `DELETE`
> ordinaire, que le *pruning* de PostgreSQL borne à elle seule. Le mois d'une
> partition se lit dans son **nom** (`positions_AAAA_MM`, imposé par
> `ensure_positions_month`) plutôt que dans sa borne — reconstruire une date à
> partir de `pg_get_expr(relpartbound, oid)` aurait ajouté une surface d'erreur
> pour ne rien gagner, puisque cette fonction ne connaît que ses propres
> partitions.
>
> **Les agrégats existent parce que la purge les rend nécessaires.**
> `vehicle_daily_stats` (une ligne par véhicule et par jour UTC — distance,
> durée « en mouvement », vitesses moyenne/max, nombre de points) est calculée
> **avant** la purge à chaque exécution : au-delà de 180 jours, c'est tout ce
> qu'il reste d'une journée (SECURITY.md §5). « En mouvement » reprend le seuil
> de détection d'arrêt de l'historique (`STOP_MAX_SPEED_KMH`,
> `@sentinel/shared`) — sans quoi le mot voudrait dire deux choses différentes
> selon l'écran.
>
> **Une fenêtre de rappel, pas seulement « hier ».** L'ingestion accepte des
> trames vieilles de 48 h (CONVENTIONS.md §7, `rafale-differee`) ; un agrégat
> calculé la nuit suivant un jour manquerait les positions rattrapées après
> coup. Chaque exécution recalcule donc les derniers `DEFAULT_AGGREGATE_
> LOOKBACK_DAYS` jours (dérivé de `POSITION_MAX_AGE_MS`, arrondi au jour, plus
> un jour de marge — trois en pratique), et l'écriture est un `ON CONFLICT ...
> DO UPDATE` : rejouer un jour déjà à jour ne fait que réécrire la même ligne.
>
> **Les jetons de rafraîchissement expirés partent aussi**, sans fenêtre
> propre — `schema.prisma` l'annonçait déjà sur `RefreshToken` depuis la phase
> 2 (« purgées par le job de rétention »). Une famille révoquée garde son
> `expiresAt` d'origine, jamais raccourci par la révocation : elle reste
> consultable jusqu'à son expiration naturelle, comme le commentaire du modèle
> le voulait — « le temps de comprendre ce qui s'est passé ».
>
> **Testé contre une vraie base, en isolation délibérée.** La fonction de purge
> opère sur *toutes* les partitions de `positions`, pas seulement celles d'un
> véhicule : l'exercer avec un seuil quelconque contre la base de développement
> partagée aurait pu effacer les positions que le simulateur y écrit en continu.
> Les cas qui dressent réellement une partition travaillent donc dans des mois
> de 2020 — des années avant toute donnée réelle de ce dépôt — où aucun seuil
> choisi pour le test ne peut jamais atteindre une partition qui en contient.
> `apps/api/tests/retention.db.test.ts` (7 cas) et
> `retention-scheduler.db.test.ts` (câblage pg-boss) vérifient, contre
> PostgreSQL : la distance géodésique et la durée « en mouvement » sur une
> trace connue à la main, l'upsert qui ne duplique pas, la partition
> entièrement déposée, la partition à cheval qui ne perd que ses lignes
> anciennes, les jetons expirés purgés sans toucher aux autres. Vérifié après
> coup que la base de développement partagée était intacte (18 838 positions,
> 10 partitions, inchangées).
>
> **Un test de convention corrigé, pas contourné.** `packages/db/tests/
> schema.test.ts` imposait `@db.Timestamptz(6)` à toute colonne `DateTime` du
> schéma — exact pour un *instant*, mais `VehicleDailyStat.date` désigne un
> **jour calendaire**, sans heure. Lui imposer `timestamptz` aurait réintroduit
> l'ambiguïté que la règle existe pour écarter (minuit UTC d'un jour n'est pas
> toujours le même jour local) : le test a été élargi pour accepter `@db.Date`
> comme exception nommée, pas assoupli en silence.
>
> **Ce qui n'a pas été fait, et pourquoi.** Aucune route REST n'expose
> `vehicle_daily_stats` : TASKS.md 8.4 demande le job, pas un écran qui le
> consulte — PRD.md F3 ne prévoit des statistiques qu'à la demande, calculées
> à la volée sur `positions` (`GET /positions/stats`, TASKS.md 3.3), pas de
> tableau de bord d'agrégats. L'ajouter aurait inventé une fonctionnalité hors
> du périmètre de cette tâche (CONVENTIONS.md §6). Aucune purge du rebut
> d'ingestion (`dead_letter`) : ni SECURITY.md ni `schema.prisma` ne
> l'annoncent comme relevant de ce job, à la différence des positions et des
> jetons de rafraîchissement.

> **8.5 — un nouveau paquet, pas un dossier dans `apps/web`.** Le parcours
> traverse trois services (base, API, frontend) et a besoin d'écrire des
> fixtures directement en base pour être reproductible — exactement ce que
> CONVENTIONS.md §3 interdit à `apps/web` (« aucun accès direct à la base depuis
> Next.js »). `tools/e2e` suit le patron déjà posé par `tools/loadtest` :
> un outil qui pilote un système déjà démarré de l'extérieur, avec
> `@sentinel/db` en dépendance directe parce que c'est précisément son rôle.
>
> **Prérequis documentés, pas orchestrés.** Comme `pnpm test:db` avant lui
> (« doit rester exécutable sans Docker »), `playwright.config.ts` ne
> démarre ni la base ni les services applicatifs — il les suppose déjà en
> route (`pnpm db:up && pnpm db:deploy && pnpm dev`) et échoue tout de suite,
> lisiblement, si ce n'est pas le cas. Les enchaîner depuis `webServer`
> referait, en moins visible, ce que `pnpm dev` fait déjà.
>
> **Les fixtures sont écrites en base, jamais produites par le simulateur ou
> l'ingestion.** Un véhicule en ligne, une demi-heure de trace, une alerte
> active : attendre que le trafic simulé produise cette situation par hasard
> aurait fait un test que personne ne relance deux fois de suite.
> `fixtures/setup.ts` les pose directement, idempotentes comme
> `packages/db/prisma/seed.ts` — chaque exécution retrouve exactement la même
> situation, jamais empilée sur celle de la veille.
>
> **Deux bogues d'interopérabilité trouvés en l'écrivant, aucun des deux
> dans le code applicatif.**
>
> Le premier : `@sentinel/db` important son client généré par un chemin de
> répertoire (`from './generated/client'`) plutôt qu'un fichier explicite.
> `tsx` (api, ingest, et jusqu'ici tous les tests) le résolvait tout seul —
> une extension qu'il apporte au-delà de ce que Node fait nativement en ESM
> strict — mais le chargeur de Playwright, plus strict, refusait un « import
> de répertoire ». Corrigé une fois, dans `packages/db/src/index.ts`
> (`./generated/client/index.js`), au bénéfice de tous les consommateurs :
> plus correct partout, pas seulement compatible avec `tsx`.
>
> Le second : Playwright n'offre pas d'équivalent à `tsx --env-file`, et
> `DATABASE_URL` restait absente de `process.env` au moment où `getDb()`
> construisait le client. Corrigé par un chargeur du `.env` racine
> (`fixtures/env.ts`, le même geste que `loadRootEnv` dans
> `apps/web/next.config.ts`) et un `getDb()` rendu paresseux dans
> `fixtures/setup.ts` — il ne s'appelait plus au chargement du module, avant
> que le chargeur n'ait eu la main.
>
> **Un troisième problème, réel mais côté application, contourné plutôt que
> corrigé.** Constaté à la main, hors Playwright (extension Chrome) pour
> confirmer que ce n'était pas un artefact du test : un premier clic sur un
> lien de la barre de navigation juste après l'arrivée sur `/map` peut se
> perdre — la carte MapLibre monte son rendu WebGL au même instant, et le
> clic n'aboutit à rien de visible ; un second clic sur le même lien aboutit
> toujours. `navigateVia()` (`tests/fleet-command.spec.ts`) réessaie une fois.
> Ce n'est pas réglé pour de bon — seulement fiabilisé côté test — parce que
> corriger la cause exacte (une course entre l'hydratation de la barre de
> navigation et le rendu initial de la carte) sort du périmètre d'une tâche
> de tests e2e.
>
> **`pnpm test` exclut désormais `tools/e2e`.** Sans configuration Vitest
> propre (à la différence de `tools/loadtest`, `tools/simulator`), son
> `fleet-command.spec.ts` correspondait au motif d'inclusion par défaut de
> Vitest (`*.spec.ts`) et se faisait collecter comme un test Vitest ordinaire
> — où `test()` de `@playwright/test` n'a pas de sens. Exclu explicitement
> dans `vitest.config.mts` (`'!tools/e2e'`) plutôt que déplacé ou renommé :
> `pnpm test:e2e` reste sa seule porte d'entrée, comme le veut la séparation
> déjà en place entre `pnpm test` et `pnpm test:db`.
>
> **Un service laissé en route a fait échouer `pnpm test:db`, sans rapport
> avec le code.** En rétablissant l'API pour que `pnpm test:e2e` puisse
> tourner, son ordonnanceur pg-boss s'est mis à consommer les mêmes files que
> les tests d'intégration des tâches planifiées (`alert-scheduler.db.test.ts`,
> le nouveau `retention-scheduler.db.test.ts`) — deux travailleurs sur la même
> file, et le travail déposé par le test partait parfois vers l'autre. Arrêté
> avant de relancer `pnpm test:db` (18 fichiers, 200 tests, propre), puis
> rétabli pour laisser l'environnement de développement tel qu'il a été
> trouvé. Noté ici parce que quiconque relance `pnpm test:db` avec l'API déjà
> en route rencontrera la même chose.
>
> **Testé pour de vrai, deux fois de suite.** `pnpm test:e2e` contre la pile
> de développement réelle (Postgres, API, frontend) — pas une capture d'écran
> statique ni un test qui suppose un serveur qu'il n'a jamais démarré. Rejoué
> une seconde fois immédiatement après pour vérifier que les fixtures
> idempotentes ne laissent rien d'un run à l'autre qui ferait échouer le
> suivant.
>
> **Ce qui n'a pas été fait, et pourquoi.** Un seul test, pas une suite par
> écran : TASKS.md 8.5 nomme un **parcours** (« connexion → carte → alerte →
> ack → historique → export »), pas une couverture exhaustive de chaque page.
> Étendre à d'autres rôles (`ANALYSTE`, `ADMIN`) ou à la messagerie tactique
> inventerait une portée que la tâche ne demande pas. Aucune exécution en CI
> configurée : TASKS.md ne prévoit une CI qu'à la phase 8.7 (documentation)
> et au-delà — ajouter un flux d'intégration continue ici aurait anticipé une
> tâche non encore engagée.

> **8.6 — `docker-compose.prod.yml` complète `docker-compose.yml`, ne le
> remplace pas.** `postgres` et `tileserver` y restent définis une seule fois ;
> ce fichier n'ajoute que `api`, `ingest`, `web` et les deux proxys TLS
> (`docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d`).
> `postgres` reste publié sur la boucle locale comme en développement — les
> migrations et le seed se lancent depuis l'hôte (`pnpm db:deploy`,
> `pnpm db:seed`), un conteneur de migration dédié aurait dupliqué un
> outillage qui existe déjà.
>
> **Deux proxys, pas un.** `proxy-hq` (réseau `hq` : web + API) et
> `proxy-terminals` (réseau `terminals` : ingestion seule) — la segmentation
> de SECURITY.md §4 vaudrait peu si un seul proxy TLS pouvait atteindre les
> deux réseaux à la fois. `proxy-terminals` ne peut joindre ni la base, ni
> l'API, ni le frontend, même si `ingest`, le service qu'il sert, est
> lui-même à cheval sur les deux réseaux pour écrire en base.
>
> **Certificats auto-signés pour évaluer, jamais pour déployer.**
> `tools/tls/generate-self-signed.sh` (SECURITY.md §4 : « certificat interne
> accepté ») en produit deux, un par réseau — un certificat commun aurait
> effacé la frontière que la segmentation établit déjà. SECURITY.md §8 le dit
> sans détour : ce dépôt n'est pas homologué, et un déploiement réel fournit
> ses propres certificats sous `docker/tls/`, jamais versionnés
> (`.gitignore`, `.dockerignore` — un secret qui finirait dans une couche
> d'image ne s'en efface jamais, SECURITY.md §7).
>
> **`NEXT_PUBLIC_*` : construits une fois, relus à chaque démarrage.** Next.js
> inline ces valeurs dans le paquet navigateur au moment du `next build` — un
> `.env` copié dans l'image pour les lui donner aurait embarqué
> `POSTGRES_PASSWORD` et `JWT_SECRET` dans une couche, alors que ces deux-là
> ne sont même pas des secrets. `apps/web/Dockerfile` les reçoit donc comme
> arguments de construction (`build.args`), et `docker-compose.prod.yml` les
> repasse aussi en variables d'exécution : `next.config.ts` les relit au
> démarrage du serveur pour construire la CSP (`connect-src`) et la
> réécriture `/tiles`, indépendamment de ce qui a été inliné côté navigateur.
> Vérifié à la main : la CSP servie contenait bien
> `connect-src 'self' https://localhost:8443 wss://localhost:8443`, pas les
> noms internes des conteneurs.
>
> **`DATABASE_URL` construite dans le compose, jamais reprise de `.env`.**
> Celle du fichier nomme `localhost`, correcte pour Prisma lancé depuis
> l'hôte (migrations, seed) — mais fausse depuis un conteneur du réseau `hq`,
> où `localhost` désigne le conteneur lui-même, pas `postgres`. Un piège
> qu'un simple `${DATABASE_URL}` aurait laissé à qui suit la documentation à
> la lettre ; `docker-compose.prod.yml` la reconstruit à partir des seuls
> identifiants (`POSTGRES_USER`/`PASSWORD`/`DB`, déjà requis).
>
> **`pnpm deploy` abandonné pour les images `api`/`ingest`, après l'avoir fait
> fonctionner.** Isoler un seul paquet et ses dépendances réelles aurait donné
> une image plus petite, mais sa réinstallation isolée retombe sous
> l'approbation de script de pnpm (`pnpm-workspace.yaml`, `allowBuilds`)
> comme s'il s'agissait d'un paquet tiers — y compris pour `@sentinel/db`,
> dont le `postinstall` (`prisma generate`) avait pourtant déjà tourné sans
> accroc à l'étape `pnpm install` précédente. Plutôt qu'ajouter de la
> fragilité pour gagner quelques mégaoctets sur un démonstrateur
> (CONVENTIONS.md §1), l'image embarque l'installation complète du workspace — le
> même environnement que `pnpm dev`, simplement dans un conteneur. `apps/web`
> garde `output: 'standalone'` (next.config.ts) : le traçage de Next n'a pas
> ce problème, l'image en profite (315 Mo contre 2,9 Go pour `api`/`ingest`).
>
> **Le moteur Prisma se désigne, il ne se laisse plus deviner.** Constaté à
> l'exécution du conteneur, pas à sa construction : la détection automatique
> de Prisma choisit la variante OpenSSL 1.1 (« defaulting to openssl-1.1.x »)
> alors qu'Alpine 3.20+ (`node:22-alpine`) n'embarque qu'OpenSSL 3 — la
> bibliothèque réclamée n'existe plus dans ses dépôts, et `openssl1.1-compat`
> (le correctif habituel) en a disparu aussi. `schema.prisma` déclare
> désormais `binaryTargets = ["native", "linux-musl-openssl-3.0.x"]` — `native`
> pour le développement (Windows, macOS), le second pour l'image ; et
> `PRISMA_QUERY_ENGINE_LIBRARY` (`apps/api|ingest/Dockerfile`) pointe
> explicitement sur ce second moteur, plutôt que de faire confiance à une
> détection déjà prise en défaut deux fois dans ce seul fichier.
>
> **Un nom de service Docker ne se résout qu'une fois — sans `resolver`.**
> `proxy_pass http://api:4000` figeait l'IP du conteneur `api` à la première
> connexion ; un redéploiement (nouvelle IP, même nom) laissait le proxy
> servir du 502 jusqu'à son propre redémarrage manuel. Constaté en recréant
> le conteneur `api` sans toucher `proxy-hq` : 502 immédiat, guéri seul une
> fois le nouveau conteneur levé et le DNS réinterrogé — `resolver 127.0.0.11`
> (le DNS embarqué de Docker sur un réseau défini par l'utilisateur) et un
> `proxy_pass` sur une variable plutôt qu'un nom nu, dans les deux gabarits
> nginx.
>
> **HSTS : un en-tête, une seule fois.** `helmet` (apps/api) pose déjà
> `Strict-Transport-Security` sur chaque réponse de l'API ; l'ajouter aussi
> côté `proxy-hq` doublait l'en-tête. Retiré du bloc API du proxy, gardé sur
> le bloc `web` — `next.config.ts` ne le pose pas lui-même (HSTS n'a pas de
> sens en développement, sur HTTP), c'est donc bien au proxy TLS de le porter
> pour ce seul service.
>
> **Testé pour de vrai, la pile complète.** `docker compose -f
> docker-compose.yml -f docker-compose.prod.yml build` (trois images) puis
> `up -d` — sept conteneurs, `https://localhost` (web), `https://localhost:8443`
> (API), `https://localhost:8444` (ingestion) tous vérifiés : `/login` rendu,
> `/health` à 200, une tentative de connexion avec un compte inexistant
> répond bien 401 après un aller-retour complet TLS → nginx → API →
> argon2id → PostgreSQL. En-têtes vérifiés à la main (CSP, HSTS, CORS,
> `X-Frame-Options`) plutôt que supposés corrects parce que le code les émet
> — c'est précisément le trajet où un mauvais `NEXT_PUBLIC_API_URL` ou un
> `WEB_ORIGIN` mal formé se découvre. Stack redescendue et images de test
> nettoyées après coup ; les serveurs de développement, arrêtés le temps des
> tests d'intégration (le seau pg-boss se partage mal avec un serveur en
> service, TASKS.md 8.5), ont été rétablis.
>
> **Ce qui n'a pas été fait, et pourquoi.** Pas de renouvellement automatique
> de certificat (ACME/Let's Encrypt) : CONVENTIONS.md §1 exige un fonctionnement
> sans Internet, et ACME en a besoin par construction — SECURITY.md §4
> accepte explicitement un certificat interne pour cette raison précise.
> Aucune haute disponibilité (plusieurs répliques d'`api`, bascule de
> `postgres`) : hors du périmètre d'un déploiement « machine unique »
> (CONVENTIONS.md §1). Le guide d'installation pas-à-pas et le calcul du « moins
> de 30 minutes » restent pour TASKS.md 8.7 — celui-ci pose ce sur quoi ce
> guide s'appuiera, pas le guide lui-même.

> **8.7 — trois documents, trois publics distincts.** `README.md` (racine) :
> point d'entrée, contraintes d'architecture, table de renvoi vers les autres
> documents — un lecteur qui clone le dépôt sans autre contexte doit y trouver
> où aller. `docs/INSTALLATION.md` : la procédure `docker-compose.prod.yml`
> (tâche 8.6) posée en étapes chronométrées, machine vierge à poste
> fonctionnel. `docs/GUIDE_OPERATEUR.md` : les cinq écrans qu'un rôle
> `OPERATEUR` utilise au quotidien — tableau de bord, carte opérationnelle,
> alertes, historique, messagerie tactique —, chacun avec une capture réelle.
> Les écrans `Véhicules`, `Zones` et `Admin` (rôles commandant/administrateur)
> en sont explicitement exclus : TASKS.md nomme un guide **opérateur**, pas
> un guide de toute la console.
>
> **Le guide d'installation, chronométré pour de vrai, pas par estimation.**
> Suivi lui-même de bout en bout sur ce poste : `.env` copié et renseigné,
> certificats générés (`tools/tls/generate-self-signed.sh`), `build` puis
> `up -d` de la pile complète, tuiles, migrations, seed, connexion. Chaque
> section porte la durée observée à cette course, pas un chiffre rond choisi
> a priori — la somme reste sous les 30 minutes du critère de sortie de la
> phase, premier `build` Docker inclus (le poste le plus lent du parcours).
>
> **Les captures viennent d'une session réelle, pas de maquettes.** Base,
> API, ingestion et simulateur démarrés, connexion `operateur.niamey`,
> changement de mot de passe imposé passé pour de vrai — cinq captures
> prises écran par écran (tableau de bord flotte au vert, carte avec fiche
> véhicule ouverte, console d'alertes filtrée, historique avec trace rejouée,
> messagerie avec un échange ouvert), choisies parmi une vingtaine pour leur
> état le plus lisible plutôt que le premier venu. Copiées dans
> `docs/images/`, référencées par chemin relatif — le guide reste consultable
> hors ligne, sans dépendance à un service d'image externe (CONVENTIONS.md §1).
>
> **Un bogue produit trouvé en cours de route, pas anticipé.** La capture de
> l'écran Historique a révélé le badge « 1 Issue » des outils de
> développement Next.js : `Failed to construct 'Request': Failed to parse
> URL from /tiles/data/sentinel/…` — la même erreur déjà corrigée une fois
> pour `FleetMap` (URL de tuiles relative, non résolvable dans le *worker*
> `blob:` de MapLibre), mais `TrackMap` en portait sa propre copie, jamais
> corrigée. Deux copies du même correctif avaient fini par diverger, comme
> prévisible. Extrait en un module partagé, `apps/web/lib/map/style.ts`
> (`loadMapStyle()`) : les deux composants l'appellent désormais, une seule
> source pour la résolution d'URL. Vérifié par `pnpm typecheck` et par
> rechargement de l'écran en direct — plus de badge d'erreur, plus d'entrée
> en console, la trace s'affiche sur la carte. Documenté ici plutôt que
> corrigé en silence : c'est le genre de duplication que ce guide, en
> forçant à revisiter chaque écran pour de vrai, est précisément fait pour
> débusquer.
>
> **Ce qui n'a pas été fait, et pourquoi.** Pas de guide pour les rôles
> `COMMANDANT`, `ANALYSTE` ou `ADMIN` : TASKS.md nomme un guide opérateur, pas
> une couverture de tous les rôles — en ajouter un aurait anticipé une tâche
> non demandée. Pas de captures pour les écrans `Véhicules`/`Zones`/`Admin`,
> même raison. Aucune automatisation de capture d'écran (script Playwright
> dédié) : cinq images figées pour un guide qui ne changera plus au rythme du
> code, l'effort n'en valait pas la maintenance continue. Vérification finale
> de la phase : `pnpm typecheck`, `pnpm test` (89 fichiers, 1580 tests,
> tous verts) et `pnpm lint` passent sans erreur ; `pnpm format:check`
> révèle des avertissements sur deux fichiers d'un handoff de design archivé
> hors du périmètre de cette tâche (non touchés), les trois documents ajoutés
> ici sont conformes.

> **8.7 (suite) — le guide restait un parcours à neuf commandes manuelles pour
> quelqu'un qui n'est pas du métier.** Le critère de sortie de la phase
> (« moins de 30 minutes ») était tenu, mais seulement pour qui sait générer
> un secret en ligne de commande et éditer un `.env` sans faute de frappe.
> `tools/install/install.sh` + `tools/install/configure-env.mjs` enchaînent
> désormais les neuf étapes en une seule commande : vérification des outils
> présents (message clair sur celui qui manque, pas un échec en cours de
> route), génération des trois secrets sans défaut, certificats, images,
> démarrage, fond de carte, migrations, comptes de démonstration. Le guide
> d'installation présente ce chemin en premier ; le détail pas-à-pas reste en
> dessous, pour qui diagnostique un blocage ou préfère garder la main.
>
> **`.env` en Node, pas en `sed`/`awk`.** Corriger une valeur existante ligne
> par ligne en shell est fragile dès qu'une valeur contient elle-même un
> `=` — le cas de `DATABASE_URL`, avec son `?schema=public`. Isolé dans
> `configure-env.mjs`, qui traite le fichier comme du texte plutôt que comme
> un motif à faire correspondre.
>
> **Un bogue trouvé en se forçant à l'utiliser pour de vrai, pas en le
> relisant.** La première version écrasait sans le dire `WEB_ORIGIN`,
> `NEXT_PUBLIC_API_URL`/`_SOCKET_URL` et `DATABASE_URL` à chaque exécution —
> constaté en le lançant contre le `.env` de développement de ce dépôt, qui
> s'est retrouvé avec une origine `https://poste.exemple.local` à la place de
> `http://localhost:3000`, restauré aussitôt. Un script qui se prétend
> « rejouable sans risque » et écrase une valeur qu'un opérateur a
> personnalisée à la main ment sur ce qu'il annonce. Corrigé pour ne toucher
> que ce qui vaut encore la valeur par défaut de `.env.example` (fichier
> neuf, ou ligne jamais éditée depuis) — testé par deux passes successives
> sur un fichier isolé, la seconde avec une adresse différente et une valeur
> personnalisée à la main : elle ressort intacte, seule la valeur restée par
> défaut a bougé.
>
> **Ce qui n'a pas été testé de bout en bout, et pourquoi.** La construction
> des images et le `db:seed` réels n'ont pas été rejoués ici : ils tournent
> sur la même base PostgreSQL que l'environnement de développement de ce
> dépôt, et `db:seed` réécrit le mot de passe de chaque compte à chaque
> passage (`upsert` avec `mustChangePassword: true`) — le relancer aurait
> invalidé le mot de passe personnalisé d'`operateur.niamey` établi plus tôt
> dans cette session. Un essai dans un arbre de travail Git isolé a buté sur
> l'ampleur du travail non encore commité de la phase 8 (Dockerfiles,
> `docker-compose.prod.yml`, `docker/` : rien de tout cela n'existe encore
> dans l'historique) ; le reconstituer aurait revalidé une chaîne déjà
> éprouvée en 8.6 (« sept conteneurs… tous vérifiés ») plutôt que la logique
> propre à cet ajout. Vérifiés à la place, sans effet de bord : la syntaxe
> des deux scripts (`bash -n`, `node --check`), `docker compose config`
> contre le dépôt réel (valide le YAML et les variables requises sans rien
> démarrer), et `configure-env.mjs` sur des fichiers `.env` jetables, dans
> les deux scénarios ci-dessus.

> **8.7 (suite, 2) — le dernier geste restait « ouvrir un terminal ».** Même
> avec `install.sh`, l'usage courant du poste (le rouvrir un autre jour,
> après une mise en veille) demandait encore de savoir ce qu'est un
> terminal — ce que la personne qui présentera ce poste, à Niamey, n'a pas à
> savoir. `tools/install/start-sentinel.ps1` fait ce que ferait quelqu'un qui
> s'y connaît : vérifier que Docker Desktop tourne (le démarrer sinon,
> patienter), s'assurer que les conteneurs sont levés, attendre que le site
> réponde pour de vrai plutôt que de deviner un délai, puis ouvrir le
> navigateur sur la bonne page. `start-sentinel.bat` l'appelle — un `.ps1`
> ouvert seul déclenche l'avertissement de stratégie d'exécution de Windows,
> un `.bat` non. `create-desktop-shortcut.ps1` pose l'icône « SENTINEL » sur
> le bureau ; `install.sh` l'appelle lui-même en toute fin d'installation
> quand `$OS` vaut `Windows_NT`, pour qu'il ne reste aucun geste manuel
> après le script d'installation.
>
> **Un vrai bogue de plateforme, trouvé en analysant l'erreur plutôt qu'en
> la supposant réglée.** Les deux scripts `.ps1`, écrits avec des accents
> français normaux, refusaient de s'exécuter sous Windows PowerShell 5.1 —
> `ParseFile` rapportait un jeton inattendu à un endroit qui n'en contenait
> aucun. Isolé en comparant `Get-Content` du fichier avec ses octets bruts
> (`Format-Hex`) : PowerShell 5.1 lit un `.ps1` sans BOM avec la page de code
> ANSI du système, pas en UTF-8 — un « é » encodé sur deux octets UTF-8
> devient deux caractères qui n'ont plus de sens pour le système, et l'un
> d'eux cassait la lecture d'une chaîne plus loin dans le fichier. Un piège
> connu de PowerShell 5.1, jamais rencontré ailleurs dans ce dépôt parce que
> c'est le premier script `.ps1` qu'il contient. Corrigé en réécrivant les
> deux fichiers avec un BOM UTF-8 explicite (`New-Object
> System.Text.UTF8Encoding($true)`) — et, par prudence, en retirant aussi les
> symboles décoratifs les plus exotiques (✓, ✗, guillemets français) des
> chaînes affichées, pour ne plus dépendre de la présence du BOM sur une
> machine qu'on ne contrôle pas.
>
> **Testé pour de vrai, sur ce poste Windows.** `ParseFile` propre sur les
> deux scripts après correction ; la vérification de disponibilité de Docker
> (`Test-DockerReady`), la lecture de `WEB_ORIGIN` depuis le vrai `.env`, et
> l'attente HTTP avec confiance au certificat auto-signé (`Invoke-WebRequest`
> contre le serveur de développement déjà en service) rejouées isolément et
> toutes correctes ; `create-desktop-shortcut.ps1` exécuté pour de vrai —
> raccourci posé sur le bureau, cible, dossier de travail, icône et
> description vérifiés, puis retiré pour ne rien laisser derrière soi. Non
> rejoué : le parcours complet bouton-poussé sur la pile de production
> (même raison qu'au paragraphe précédent — la base de données partagée avec
> l'environnement de développement de cette session).

