# Image de production du service d'ingestion (TASKS.md 8.6). Même
# construction que `apps/api/Dockerfile` — voir ses commentaires pour le
# détail de chaque choix, en particulier pourquoi pas `pnpm deploy`.
FROM node:22-alpine
RUN corepack enable
RUN addgroup -S sentinel && adduser -S sentinel -G sentinel
WORKDIR /repo

COPY . .
RUN pnpm install --frozen-lockfile
RUN chown -R sentinel:sentinel /repo
USER sentinel

# Voir le commentaire de `apps/api/Dockerfile` — même raison.
ENV PRISMA_QUERY_ENGINE_LIBRARY=/repo/packages/db/src/generated/client/libquery_engine-linux-musl-openssl-3.0.x.so.node

ENV NODE_ENV=production
EXPOSE 4001

CMD ["pnpm", "--filter", "@sentinel/ingest", "run", "start:container"]
