# Sauvegarde et restauration

TASKS.md 8.3, SECURITY.md §5 : « sauvegardes chiffrées, procédure de
restauration **testée**, pas seulement écrite ».

## Sauvegarde

```bash
pnpm db:backup
# ou : ./tools/backup/backup.sh
```

Fait un `pg_dump` au format personnalisé (`-Fc`) dans le conteneur
`postgres`, le chiffre en AES-256 sur l'hôte avec `openssl` (clé :
`BACKUP_ENCRYPTION_KEY`, requise dans `.env` — voir `.env.example`), et écrit
le résultat dans `tools/backup/archives/sentinel-<horodatage-UTC>.dump.enc`.
Une sortie de moins de 1 Ko est refusée plutôt que gardée : c'est le signe
d'un échec silencieux en amont (base inaccessible, `pg_dump` qui n'a écrit
qu'une en-tête), et une sauvegarde illisible découverte le jour où on en a
besoin est pire que pas de sauvegarde du tout.

Rotation intégrée : les archives de plus de `BACKUP_RETENTION_DAYS` (14 par
défaut) sont supprimées à chaque exécution. Sans rapport avec la rétention des
**positions** (TASKS.md 8.4, 180 jours) — deux mécanismes pour deux données.

**Planification** : voir `crontab.example`. Une exécution quotidienne, hors
heures de veille active, suffit pour un poste unique.

## Restauration

```bash
pnpm db:restore -- tools/backup/archives/sentinel-<horodatage>.dump.enc
# base cible par défaut : sentinel_restore_test (jamais la base en service)
```

Restaure par défaut dans `sentinel_restore_test`, une base distincte créée si
besoin — jamais dans `sentinel` sans le geste explicite `--target-db=sentinel
--confirm`. Une procédure de restauration qu'on ne peut essayer qu'en écrasant
la base en service ne serait jamais essayée ; c'est exactement la distinction
que fait SECURITY.md §5.

## Procédure testée le 01/09/2026

Contre la base de développement réelle (jeu de seed : 12 véhicules, 3 unités,
12 terminaux, 6 comptes, 22 alertes, ~18 800 positions) :

| Étape                                                                                                | Résultat                                                                   |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `./backup.sh`                                                                                        | archive de 944 736 octets, chiffrée                                        |
| `./restore.sh <archive> --target-db=sentinel_restore_test`                                           | base recréée, restauration sans erreur                                     |
| Extension `postgis` dans la base restaurée                                                           | présente                                                                   |
| `vehicles`, `units`, `devices`, `alerts`, `users`, `vehicle_last_position`, `positions`, `audit_log` | **effectifs identiques**, ligne à ligne, base en service vs base restaurée |
| Partitions de `positions` (table partitionnée)                                                       | les 10 restaurées                                                          |
| `./restore.sh <archive> --target-db=sentinel` (sans `--confirm`)                                     | refusé, code de sortie 1                                                   |
| `./backup.sh` sans `BACKUP_ENCRYPTION_KEY` dans `.env`                                               | refusé au démarrage, code de sortie 1                                      |

## Ce qui n'a pas été fait, et pourquoi

Pas de téléversement vers un stockage distant (S3, un second site) : le PRD
ne prévoit qu'un déploiement sur machine unique, et l'ajouter
inventerait une dépendance réseau à un système pensé pour fonctionner sans
Internet. `tools/backup/archives/` reste local — au déploiement, c'est ce
répertoire qu'une politique de sauvegarde externe (support amovible, second
disque) doit couvrir ; ça sort du périmètre de ce dépôt.

Pas de vérification automatique périodique de la restaurabilité (un
« restore drill » planifié) : `restore.sh` existe et a été exercé une fois
manuellement ci-dessus, mais l'automatiser reviendrait à ajouter une tâche
récurrente supplémentaire à `crontab.example`, non demandée par TASKS.md 8.3.
