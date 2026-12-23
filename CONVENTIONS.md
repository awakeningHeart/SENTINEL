# CONVENTIONS.md — Projet SENTINEL (nom de code)

> Système de suivi de flotte et de partage de situation opérationnelle.
> Ce fichier est la source de vérité pour le développement. Le lire avant toute action.

---

## 1. Contexte du projet

SENTINEL est une plateforme de **suivi de véhicules en temps réel** et de **partage
d'image opérationnelle commune** (Common Operational Picture) destinée à des centres
de commandement.

Chaque véhicule embarque un terminal (GPS + modem) qui transmet périodiquement sa
position. Les opérateurs, depuis un poste de commandement, visualisent la flotte sur
une carte, échangent des messages courts avec les équipages, reçoivent des alertes
automatiques et rejouent l'historique des déplacements.

**Statut actuel : prototype / démonstrateur.** Aucun matériel réel n'est connecté au
départ. Le développement se fait contre un **simulateur de terminaux** (voir §7). Le
protocole matériel réel sera branché plus tard derrière une interface d'ingestion
déjà prévue.

### Contraintes d'environnement (importantes, elles dictent l'architecture)

- **Connectivité faible et intermittente.** Le lien terminal → serveur peut tomber
  pendant des heures. Le système doit tolérer les trous, les paquets en retard et
  les paquets hors ordre.
- **Bande passante coûteuse.** Un point de position doit tenir en quelques dizaines
  d'octets utiles. Pas de JSON verbeux sur le lien radio/satellite (le simulateur
  peut envoyer du JSON, l'adaptateur réel fera la traduction).
- **Fonctionnement hors-ligne du poste de commandement.** Le serveur et les fonds de
  carte doivent tourner **sans accès Internet**. Fonds de carte servis localement
  (MBTiles / PMTiles). Aucune dépendance à Google Maps, Mapbox hébergé, ou une CDN
  publique en production.
- **Déploiement on-premise**, sur une machine unique, via Docker Compose.

---

## 2. Périmètre

### Dans le MVP (v1)
Voir `PRD.md` §2 pour le détail. En résumé : ingestion de positions, carte temps
réel, historique/replay, messagerie tactique, géorepérage + alertes, gestion des
utilisateurs et des rôles, journal d'audit.

### Hors périmètre (ne pas implémenter, ne pas « anticiper »)
- Toute fonction de ciblage, de calcul de tir, de désignation d'objectif ou
  d'aide à l'engagement. **Le système est un outil de localisation, de logistique
  et de coordination. Il ne produit aucune donnée d'emploi d'armement.**
- Intégration de capteurs vidéo / drones.
- Chiffrement propriétaire maison. On utilise TLS + primitives standard, rien d'autre.
- Application mobile native (v2).
- Multi-tenant / multi-organisation.

---

## 3. Stack technique imposée

| Couche | Choix | Version |
|---|---|---|
| Frontend | Next.js (App Router) + TypeScript | 15.x |
| Carte | MapLibre GL JS | 4.x |
| UI | Tailwind CSS + shadcn/ui | — |
| État client | Zustand + TanStack Query | — |
| Backend | Node.js + Express + TypeScript | Express 4.x |
| Temps réel | Socket.IO | 4.x |
| Base de données | PostgreSQL + **PostGIS** + TimescaleDB (optionnel) | PG 16 |
| ORM | Prisma (+ SQL brut pour les requêtes géo) | 5.x |
| Jobs / files | pg-boss | — |
| Auth | JWT access (15 min) + refresh (7 j), hash **argon2id** | — |
| Tuiles carto | tileserver-gl ou pmtiles servi par le backend | — |
| Tests | Vitest (unit) + Supertest (API) + Playwright (e2e) | — |
| Déploiement | Docker Compose | — |

**Ports :** frontend `3000`, backend `4000`, ingestion `4001`, Postgres `5432`,
tileserver `8080`.

**Découplage strict.** Le frontend ne parle au backend que via HTTP REST + Socket.IO.
Aucun accès direct à la base depuis Next.js. Pas de Server Actions qui touchent la DB.

---

## 4. Structure du dépôt

```
sentinel/
├── apps/
│   ├── web/                 # Next.js 15
│   │   ├── app/
│   │   │   ├── (auth)/login/
│   │   │   └── (app)/
│   │   │       ├── map/           # vue opérationnelle principale
│   │   │       ├── history/       # replay
│   │   │       ├── messages/
│   │   │       ├── alerts/
│   │   │       ├── fleet/         # véhicules & terminaux
│   │   │       └── admin/         # utilisateurs, zones, audit
│   │   ├── components/
│   │   └── lib/
│   ├── api/                 # Express : REST + Socket.IO
│   │   └── src/
│   │       ├── modules/     # auth, vehicles, positions, messages, geofences, alerts, audit
│   │       ├── realtime/
│   │       ├── jobs/
│   │       └── middleware/
│   └── ingest/              # service d'ingestion des terminaux (isolé)
│       └── src/adapters/    # http/, simulator/, [futur] tcp-binary/, mqtt/
├── packages/
│   ├── shared/              # types TS partagés, schémas Zod, codes messages
│   └── db/                  # schema.prisma, migrations, seed
├── tools/simulator/         # simulateur de flotte
├── docker/
└── docs/                    # PRD.md, ARCHITECTURE.md, SECURITY.md, API.md
```

---

## 5. Règles de développement

1. **TypeScript strict.** `strict: true`, pas de `any` (sauf justification en
   commentaire). Pas de `@ts-ignore`.
2. **Validation Zod à toutes les frontières** : body, query, params, payload
   Socket.IO, trame d'ingestion. Un schéma Zod = une source de vérité, exporté
   depuis `packages/shared`.
3. **Aucune donnée sensible en clair dans les logs.** Pas de positions dans les logs
   applicatifs de niveau `info`.
4. **Tout accès à une ressource passe par une vérification de permission explicite**
   (`can(user, action, resource)`), jamais par un simple `if (user.role === 'ADMIN')`
   éparpillé dans les contrôleurs.
5. **Idempotence de l'ingestion.** Une trame répétée (même terminal + même
   `deviceTime`) ne crée pas de doublon. Contrainte unique en base.
6. **Horodatage double** : `deviceTime` (donné par le terminal, fait foi) et
   `serverTime` (réception). Toujours les deux. Tout en **UTC**, `timestamptz`.
7. **Écrire les tests en même temps que le code**, pas après. Couverture minimale
   attendue sur les modules `positions`, `geofences`, `alerts`, `auth`.
8. **Migrations Prisma versionnées**, jamais de `db push` en dehors du tout premier
   prototypage.
9. Commits en français, format conventionnel : `feat(positions): ...`,
   `fix(alerts): ...`.

---

## 6. Méthode de travail attendue du développeur

- Travailler **tâche par tâche** en suivant `TASKS.md`, dans l'ordre. Ne pas sauter
  d'étape, ne pas commencer une phase avant que la précédente ne tourne.
- Avant chaque tâche : annoncer les fichiers qui vont être créés/modifiés.
- Après chaque tâche : `pnpm typecheck && pnpm test` doivent passer. Cocher la
  case dans `TASKS.md`.
- **Ne pas ajouter de dépendance** hors de celles listées en §3 sans le signaler et
  expliquer pourquoi.
- **Ne pas inventer de fonctionnalité** absente du `PRD.md`. En cas d'ambiguïté :
  poser la question plutôt que de deviner.
- Ne jamais écrire de secret en dur. Tout passe par `.env` + `env.ts` validé par Zod.

---

## 7. Simulateur (à construire en phase 1, avant l'UI)

`tools/simulator/` génère un trafic réaliste sans matériel :

- N véhicules (défaut 12) parcourant des itinéraires prédéfinis autour d'une zone
  configurable (par défaut : région de Niamey, `13.51 N, 2.11 E`).
- Émission d'une trame toutes les 10–60 s (configurable), avec bruit GPS (±5 m).
- Scénarios activables en CLI :
  `--scenario=nominal | perte-comm | immobilisation | sortie-de-zone | batterie-faible | rafale-differee`
- `rafale-differee` : le terminal accumule 30 minutes de points hors ligne puis les
  renvoie d'un coup, hors ordre → teste la robustesse de l'ingestion.

Le simulateur est un **outil de test de premier plan**, pas un gadget. Toute la
qualité du système se juge sur son comportement dans ces scénarios.

---

## 8. Commandes

```bash
pnpm install
pnpm db:up            # docker compose up postgres + postgis
pnpm db:migrate
pnpm db:seed          # utilisateurs de démo, véhicules, zones
pnpm dev              # web + api + ingest en parallèle
pnpm sim -- --vehicles=12 --scenario=nominal
pnpm typecheck
pnpm test
pnpm test:e2e
```

---

## 9. Note de cadrage

Ce dépôt est un **démonstrateur technique**. Un déploiement opérationnel réel
relève d'une autorisation de l'autorité compétente et impose des exigences
(homologation, chiffrement, certification du matériel, chaîne d'approvisionnement)
qui sortent du périmètre de ce code. Rien ici ne doit être considéré comme
homologué. Voir `SECURITY.md`.
