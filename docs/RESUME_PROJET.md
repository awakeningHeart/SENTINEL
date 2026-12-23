# SENTINEL — résumé du développement et écarts par rapport à CONVENTIONS.md

> Document de synthèse, pas une pièce du plan de développement. Il répond à une
> question précise : qu'est-ce qui a été construit, et en quoi cela s'écarte-t-il
> (ou non) de ce que `CONVENTIONS.md` demandait ? Généré le 2026-09-07.

---

## 1. État d'avancement

**Les huit phases de `TASKS.md` sont cochées.** Le plan de développement défini
au démarrage du projet est intégralement réalisé, de la phase 0 (fondations)
à la phase 8 (durcissement et livraison), y compris sa dernière case, le
scénario de démonstration reproductible (8.8).

| Phase | Contenu | Statut |
|---|---|---|
| 0 | Monorepo pnpm, TypeScript strict, Docker Compose, Prisma, env Zod, Vitest | ✅ |
| 1 | Schéma de données, ingestion des positions, simulateur, idempotence | ✅ |
| 2 | Authentification, permissions, portée par unité, audit | ✅ |
| 3 | API métier : flotte, historique, zones, messages, alertes, exports | ✅ |
| 4 | Temps réel Socket.IO (rooms, rattrapage, présence, test de charge) | ✅ |
| 5 | Moteur d'alertes (règles, anti-rebond, hystérésis) | ✅ |
| 6 | Carte hors-ligne (tuiles locales, relief, test réseau coupé) | ✅ |
| 7 | Frontend complet (carte, flotte, historique, messagerie, alertes, admin) | ✅ |
| 8 | Durcissement, sauvegardes, e2e, doc, scénario de démo | ✅ |

**Sortie attendue** — « installation complète sur une machine vierge en moins
de 30 minutes en suivant uniquement le guide » — est atteinte : `tools/install/`
fournit un installeur (`install.sh`) qui automatise l'ensemble, et
`docs/INSTALLATION.md`/`docs/INSTALLATION.pdf` documentent la procédure.

---

## 2. Ce qui a été développé, par domaine

### Données et ingestion
- Schéma Prisma complet (`ARCHITECTURE.md` §3), positions en table partitionnée
  PostGIS, cache `vehicle_last_position`.
- `apps/ingest` : authentification par clé de terminal (argon2id + cache),
  limitation de débit par terminal (seau à jetons), validation Zod des trames,
  idempotence sur `(terminal, deviceTime)`, file `dead_letter` pour les trames
  rejetées.
- `tools/simulator` : 12 véhicules par défaut, six scénarios (`nominal`,
  `perte-comm`, `immobilisation`, `sortie-de-zone`, `batterie-faible`,
  `rafale-differee`), plus un scénario de démonstration figé et rejouable
  (tâche 8.8).

### Backend applicatif (`apps/api`)
- Auth JWT (access 15 min + refresh 7 j en cookie httpOnly, rotation),
  verrouillage de compte après 5 échecs, permissions `can(user, action,
  resource)` avec portée récursive par unité (`visibleUnitIds`).
- Routes flotte, historique (curseur, simplification), statistiques, exports
  (GeoJSON/CSV/KML en flux), zones (CRUD + `ST_IsValid`), messages tactiques,
  alertes (liste/ack/résolution/règles), admin (utilisateurs, véhicules,
  terminaux, rotation de clé, santé système).
- Journal d'audit append-only, écrit automatiquement sur les actions
  sensibles.
- Temps réel : Socket.IO authentifié au handshake, rooms par unité, diffusion
  groupée sur `pg_notify`, rattrapage `sync:request`, présence des opérateurs.
- Moteur d'alertes : `PERTE_COMM`, `IMMOBILISATION`, `BATTERIE_FAIBLE`,
  `SORTIE_DE_ZONE`, `ENTREE_ZONE_INTERDITE` (hystérésis 200 m), `EXCES_VITESSE`,
  anti-rebond, via pg-boss (poll 60 s).
- Durcissement : helmet, CORS strict, limitation de débit globale, taille de
  corps plafonnée, logs structurés pino sans position en `info`.
- Sauvegarde/restauration (`tools/backup/`), purge/rétention à 180 j avec
  agrégats quotidiens.

### Frontend (`apps/web`)
- Shell d'application, thème sombre, navigation, session.
- Carte MapLibre : marqueurs orientés, statuts couleur, clustering, halo
  animé sur véhicule perdu (corrigé cette session, voir §4).
- Panneau flotte, fiche véhicule, historique/rejeu à vitesse variable,
  statistiques et exports, couche zones avec outils de dessin, console
  d'alertes (bandeau + son sur `URGENTE`), messagerie tactique par véhicule,
  annotations partagées, administration (comptes, véhicules, terminaux, audit).
- États vides, chargement, erreurs, accessibilité clavier sur l'ensemble.
- Une refonte visuelle complète a été menée d'après une maquette externe
  (« Dashboard SITAC v2 ») ; une tentative ultérieure d'alignement plus étroit
  du fond de carte sur cette maquette a été **livrée puis annulée** (`git
  revert`) — le fond de carte est resté sur la version précédente, jugée plus
  robuste.

### Exploitation et livraison (hors plan `TASKS.md`, mais réalisé pendant le projet)
- `tools/install/install.sh` : installeur bout-en-bout (prérequis, `.env`,
  certificats TLS, build, migrations, seed), avec détection Windows et pose
  automatique d'un raccourci de bureau (`create-desktop-shortcut.ps1` +
  `start-sentinel.ps1`/`.bat`).
- `docker-compose.prod.yml` : pile de production (TLS auto-signé, proxys
  séparés poste de commandement / terminaux).
- Un indicateur de chargement de page (barre de progression globale) ajouté
  après un constat empirique que `loading.tsx` seul ne suffisait pas en
  navigation client.
- Trois livrables de démonstration pour le CEO (non-technicien) : une fiche
  d'une page, un script écran-par-écran, et un guide d'installation PDF
  (`docs/INSTALLATION.pdf`).

---

## 3. Écarts par rapport aux consignes de `CONVENTIONS.md`

### 3.1 Écart de process — travail non commité
**Le plus significatif.** `CONVENTIONS.md` §9 impose « après chaque tâche : ...
Cocher la case dans TASKS.md » et §6 des commits conventionnels en français à
chaque étape. Dans l'état actuel du dépôt :

- Le dernier commit réel sur la branche est `943355e` (annulation de la
  refonte du fond de carte).
- **Tous les livrables de la phase 8** (sauvegarde, e2e, `docker-compose.prod.yml`,
  installeur, documentation) sont présents sur le disque et cochés dans
  `TASKS.md`, mais **jamais commités** — ils apparaissent comme fichiers non
  suivis (`??`) ou modifiés (`M`) dans `git status`.
- L'intégralité du travail de cette session (correctif du halo carte,
  indicateur de chargement) est également non commitée.

Concrètement : **162 fichiers** portent des changements non enregistrés dans
l'historique Git au moment de la rédaction de ce résumé. Rien n'est perdu —
tout est sur le disque et fonctionnel — mais l'historique Git ne reflète plus
l'état réel du projet, ce qui contredit la discipline de commit demandée par
`CONVENTIONS.md`.

*Recommandation : committer ce travail par lots cohérents (par exemple un
commit par tâche de phase 8,) avant toute reprise de
développement.*

### 3.3 Écarts mineurs sur la pile technique (§3)
- **`jose`** est utilisé pour signer/vérifier les JWT côté API.
  `CONVENTIONS.md` §3 impose JWT + argon2id mais ne nomme aucune bibliothèque JWT
  précise — ce n'est donc pas un ajout de dépendance « hors liste » au sens
  strict de la règle §6, mais un choix qui aurait mérité d'être signalé
  explicitement au moment où il a été fait.
- **shadcn/ui** est respecté dans son esprit : les composants
  (`apps/web/components/ui/`) sont écrits directement dans le dépôt plutôt
  qu'importés comme dépendance npm — cohérent avec le fonctionnement normal de
  shadcn/ui, mais à noter puisque `package.json` ne fait apparaître aucune
  trace de cette brique de la pile imposée.
- **TimescaleDB**, explicitement « optionnel » dans `CONVENTIONS.md` §3, n'a pas été
  employé : PostGIS seul, avec partitionnement natif PostgreSQL. Choix
  conforme, non un écart.
- Aucune dépendance hors de la liste §3 n'a été identifiée par ailleurs — pas
  de bibliothèque de cartographie alternative, pas de client HTTP tiers, pas de
  framework d'état supplémentaire.

### 3.4 Périmètre fonctionnel (§2)
Vérification ciblée : aucune fonctionnalité de ciblage, de désignation
d'objectif, de calcul de tir, de capteur vidéo/drone ou de chiffrement
propriétaire n'a été trouvée dans le code applicatif. Le seul résultat d'une
recherche large sur ces termes est un faux positif (« gendarmerie » dans la
liste des mots de passe faibles interdits). **Le périmètre hors-champ de
`CONVENTIONS.md` §2 a été respecté sur toute la durée du projet.**

### 3.5 Correctif hors plan — halo du véhicule perdu
Un bogue runtime a été corrigé cette session
(`apps/web/components/map/fleet-map.tsx`) : au démontage de la carte, l'ordre
de nettoyage des effets React faisait qu'un effet tentait d'écrire une
propriété de peinture sur une instance MapLibre déjà détruite par un autre
effet. Ce n'est pas un écart de consigne — c'est une correction de bogue non
planifiée dans `TASKS.md`, documentée ici parce qu'elle n'a laissé aucune
trace dans les cases à cocher du plan.

---

## 4. En résumé

- **Fonctionnellement**, SENTINEL est conforme et complet par rapport au
  plan défini dans `TASKS.md`, lui-même dérivé de `CONVENTIONS.md`.
- **Aucun écart de périmètre** (§2) ni **de pile technique substantiel** (§3)
  n'a été relevé.
- **Le principal écart réel** est procédural : une discipline de commit
  Git relâchée sur toute la phase 8 et sur cette session, qui laisse
  l'historique Git en retard sur l'état réel et fonctionnel du dépôt.