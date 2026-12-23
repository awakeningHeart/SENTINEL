# Image de production de l'API (TASKS.md 8.6).
#
# Construite depuis la racine du dépôt (`docker-compose.prod.yml`,
# `build.context: .`) : `apps/api` dépend de `@sentinel/db` et
# `@sentinel/shared`, résolus par pnpm depuis la racine du workspace, pas
# depuis son seul dossier.
#
# Une seule étape, pas `pnpm deploy` : ce dernier réinstalle le paquet ciblé
# de façon isolée pour n'embarquer que lui et ses dépendances réelles — plus
# petit, en principe — mais cette réinstallation retombe sous l'approbation
# de script de pnpm (`pnpm-workspace.yaml`, `allowBuilds`) comme s'il
# s'agissait d'un paquet tiers, y compris pour `@sentinel/db`, dont le
# `postinstall` (`prisma generate`) a pourtant déjà tourné sans accroc à
# l'étape `pnpm install` ci-dessous. Plutôt qu'ajouter de la fragilité pour
# gagner quelques mégaoctets sur un démonstrateur, l'image
# embarque l'installation complète du workspace — le même environnement
# que `pnpm dev`, simplement dans un conteneur.
FROM node:22-alpine
RUN corepack enable
RUN addgroup -S sentinel && adduser -S sentinel -G sentinel
WORKDIR /repo

COPY . .
RUN pnpm install --frozen-lockfile
RUN chown -R sentinel:sentinel /repo
USER sentinel

# Désigne le moteur Prisma explicitement, plutôt que de laisser sa propre
# détection choisir : sur cette image, elle retombe sur la variante
# OpenSSL 1.1 (« defaulting to openssl-1.1.x », constaté à l'exécution) alors
# qu'Alpine 3.20+ (`node:22-alpine`) n'embarque qu'OpenSSL 3 — la bibliothèque
# `libssl.so.1.1` qu'elle réclame n'existe simplement plus dans les dépôts
# Alpine. `schema.prisma` déclare le bon moteur (`linux-musl-openssl-3.0.x`)
# dans ses `binaryTargets` ; ceci ne fait que pointer dessus sans ambiguïté.
ENV PRISMA_QUERY_ENGINE_LIBRARY=/repo/packages/db/src/generated/client/libquery_engine-linux-musl-openssl-3.0.x.so.node

ENV NODE_ENV=production
EXPOSE 4000

# Pas `--env-file` (le script `start` de développement) : dans un conteneur,
# les variables arrivent par `environment:`/`env_file:` du compose, jamais
# d'un fichier `.env` copié dans l'image — ce serait un secret embarqué dans
# une couche d'image (SECURITY.md §7).
CMD ["pnpm", "--filter", "@sentinel/api", "run", "start:container"]
