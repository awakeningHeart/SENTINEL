# Image de production du frontend (TASKS.md 8.6).
#
# `output: 'standalone'` (next.config.ts) fait l'essentiel du travail :
# Next.js trace les imports réellement empruntés au moment du build et ne
# garde que les `node_modules` qu'ils requièrent — pas l'arborescence pnpm
# entière du monorepo. Construit depuis la racine du dépôt (voir
# `docker-compose.prod.yml`, `build.context: .`) : un paquet de workspace ne
# peut pas se construire à partir de son seul dossier, `pnpm-lock.yaml` et
# les autres paquets (`@sentinel/shared`) sont à la racine.

FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo

# `.dockerignore` retire déjà `node_modules`, `.git` et les artefacts de
# build du contexte envoyé ici — le `.env` racine compris. `next.config.ts`
# le lit d'ordinaire directement (`loadRootEnv`), mais un secret embarqué
# dans une couche d'image ne s'en efface jamais (SECURITY.md §7) ; ces deux-là
# ne sont pas des secrets — seulement les origines publiques que le
# navigateur doit joindre —, donc de simples arguments de construction.
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_SOCKET_URL
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_PUBLIC_SOCKET_URL=${NEXT_PUBLIC_SOCKET_URL}

COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @sentinel/web run build

FROM node:22-alpine AS runtime
RUN addgroup -S sentinel && adduser -S sentinel -G sentinel
WORKDIR /app

# Trois morceaux, comme la documentation Next.js du mode autonome le prescrit :
# le serveur et son `node_modules` minimal, les fichiers statiques (que le
# traçage ne suit pas, ce n'est pas du code), les fichiers publics.
COPY --from=build --chown=sentinel:sentinel /repo/apps/web/.next/standalone ./
COPY --from=build --chown=sentinel:sentinel /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=sentinel:sentinel /repo/apps/web/public ./apps/web/public

USER sentinel

# `HOSTNAME=0.0.0.0` : le serveur Next autonome écoute `localhost` par
# défaut, injoignable depuis un autre conteneur du même réseau Docker.
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
EXPOSE 3000

CMD ["node", "apps/web/server.js"]
