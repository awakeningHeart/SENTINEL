# SECURITY.md — SENTINEL

Un système qui centralise la position de véhicules est une cible : sa compromission
révèle exactement ce qu'il est censé protéger. Les règles ci-dessous ne sont pas
optionnelles.

## 1. Authentification

- Mots de passe : **argon2id** (`memoryCost` ≥ 19 MiB, `timeCost` ≥ 2, `parallelism` 1).
  Jamais bcrypt, jamais SHA-*.
- Politique : 12 caractères minimum, vérification contre une liste de mots de passe
  compromis courants, changement obligatoire à la première connexion.
- JWT access 15 min (mémoire côté client, jamais `localStorage`), refresh 7 j en
  cookie `httpOnly` + `Secure` + `SameSite=Strict`, **rotation à chaque usage** avec
  détection de réutilisation (un refresh rejoué → révocation de toute la famille).
- Verrouillage : 5 échecs → 15 min, journalisé avec IP.
- 2FA TOTP pour `ADMIN` et `COMMANDANT` — à prévoir en v1.5, l'interface doit déjà
  réserver la place.

## 2. Terminaux

- Clé de terminal : token aléatoire ≥ 256 bits, **affiché une seule fois** à la
  création, stocké hashé (argon2id). Un préfixe de 8 caractères est conservé en clair
  pour l'identification dans l'interface et les logs.
- Rotation et révocation immédiates depuis l'administration. Une clé révoquée est
  refusée en moins de 60 s (durée du cache).
- Rate limiting par terminal : débit soutenu de 60 positions/min
  (`INGEST_RATE_LIMIT_PER_MIN`), avec une réserve de rafale de 600
  (`INGEST_RATE_LIMIT_BURST`) pour absorber une remontée différée. Compté en
  positions, pas en requêtes. Au-delà → rejet + alerte système.
- Le service `ingest` se connecte à PostgreSQL avec un **rôle dédié** ayant
  uniquement `INSERT` sur `positions`, `messages`, `dead_letter`, `SELECT` sur
  `devices` et `EXECUTE` sur `partitions.ensure_positions_month`. Aucun accès aux
  tables `users`, `audit_log`, `device_assignments`.
- Cette fonction ne lit aucune donnée : elle crée la partition mensuelle manquante
  avant l'écriture d'un lot différé, dont l'horodatage peut précéder d'un mois la
  fenêtre ouverte au déploiement.
- Le rattachement d'une position à son véhicule n'est **pas** fourni par `ingest` :
  il est dérivé en base par le trigger `positions_resolve_vehicle`
  (`SECURITY DEFINER`), à partir de l'affectation en vigueur à l'heure de la trame.
  Le service le plus exposé du système n'a donc ni le droit de lire les affectations,
  ni celui de désigner un véhicule — une valeur qu'il présenterait serait écrasée.

## 3. Autorisation

- Une matrice centralisée `permissions.ts`, une seule fonction `can()`. Aucune
  vérification de rôle dispersée dans les contrôleurs.
- **Filtrage par unité appliqué au niveau de la requête SQL**, pas après coup en
  mémoire. Un identifiant deviné ne doit donner accès à rien.
- Même filtrage sur les rooms Socket.IO : l'abonnement est décidé côté serveur à
  partir du JWT, jamais demandé par le client.
- Tests obligatoires de tentative d'accès horizontal (unité A → unité B) et vertical
  (`OPERATEUR` → route `ADMIN`).

## 4. Transport et exposition

- TLS obligatoire partout, y compris sur l'ingestion. Certificat interne accepté,
  épinglage recommandé côté terminal.
- HSTS, `helmet` avec CSP stricte (`default-src 'self'` ; les tuiles sont locales,
  donc aucune exception de domaine n'est nécessaire — c'est un bénéfice direct du
  fonctionnement hors-ligne).
- CORS restreint à l'origine du frontend, pas de `*`. L'en-tête est une
  déclaration fixe, jamais un miroir de l'`Origin` reçu.
- Limitation de débit **par adresse** sur l'API : débit soutenu
  (`API_RATE_LIMIT_PER_MIN`, 300/min) et réserve de rafale
  (`API_RATE_LIMIT_BURST`, 600). Un second seau, plus serré, sur `/auth/login`
  (`AUTH_RATE_LIMIT_PER_MIN`, 10/min) : le verrouillage de compte ne voit pas
  l'essai d'un même mot de passe sur trois cents comptes, et chaque tentative
  coûte un argon2id. La clé est `req.ip`, donc l'`X-Forwarded-For` posé par le
  proxy inverse — raison de plus pour que le port 4000 ne soit pas exposé :
  un client direct pourrait le forger et changer de seau à volonté.
- Taille des corps bornée à trois paliers (4 ko pour des identifiants, 8 ko pour
  un formulaire, 256 ko pour une géométrie), plus un plafond global refusé sur
  le seul `Content-Length`, avant lecture.
- Le service `ingest` (4001) est le seul port exposé au réseau des terminaux ;
  l'API (4000) et le frontend (3000) restent sur le réseau du poste de commandement.

## 5. Données

- Chiffrement du disque de la machine hôte (responsabilité de déploiement, à
  documenter).
- Sauvegardes chiffrées, procédure de restauration **testée**, pas seulement écrite.
- Rétention : positions purgées après 180 jours (configurable), agrégats conservés.
- Exports : toujours journalisés (qui, quoi, quelle période, quel format). Un export
  est une extraction de données sensibles, il doit laisser une trace.
- Pas de position ni d'indicatif dans les logs de niveau `info`. Les erreurs
  n'exposent jamais de charge utile brute au client.

## 6. Journal d'audit

Append-only : aucune route `UPDATE` ni `DELETE`, révocation du droit au niveau SQL.
Événements minimaux : `LOGIN`, `LOGIN_FAILED`, `LOGOUT`, `EXPORT_HISTORY`,
`VIEW_HISTORY`, `GEOFENCE_CREATE/UPDATE/DELETE`, `DEVICE_KEY_ROTATE`,
`DEVICE_REVOKE`, `USER_CREATE/UPDATE/DISABLE`, `RULE_UPDATE`, `BROADCAST_MESSAGE`.

## 7. Développement

- `npm audit` / `pnpm audit` à chaque installation de dépendance ; versions figées
  (`lockfile` commité, pas de `^` sur les dépendances critiques).
- Aucun secret dans le dépôt. `.env` dans `.gitignore`, `.env.example` sans valeurs.
- Analyse statique en CI. Toute dépendance nouvelle doit être justifiée.

## 8. Limites assumées de ce prototype

Ce dépôt **n'est pas homologué** et ne doit pas être présenté comme tel :

- pas de chiffrement de bout en bout entre terminal et poste (TLS seulement) ;
- pas de certification du matériel embarqué ni de la chaîne d'approvisionnement ;
- pas d'évaluation d'assurance de sécurité par un tiers ;
- pas de résistance étudiée au brouillage ou à la mystification (*spoofing*) du
  signal GPS — un point à documenter explicitement, car c'est une limite réelle de
  toute solution reposant uniquement sur un récepteur GNSS civil ;
- pas d'anti-falsification de trame au-delà de la clé partagée.

Un usage opérationnel réel relève d'une décision de l'autorité compétente et
suppose une phase d'homologation qui dépasse largement le périmètre logiciel.
Documenter ces limites dans le rapport de projet est un signe de sérieux, pas une
faiblesse.
