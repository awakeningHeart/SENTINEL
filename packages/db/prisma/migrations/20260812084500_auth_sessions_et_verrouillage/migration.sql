-- Support de l'authentification (TASKS.md 2.1 et 2.5).
--
-- Deux états que le schéma de la phase 1 avait laissés ouverts :
--
--   - le verrouillage de compte, porté par deux colonnes de `users` plutôt que
--     dérivé du journal d'audit. Le journal est append-only : on ne peut pas y
--     effacer les échecs pour rouvrir un compte bloqué par erreur ;
--   - les familles de jetons de rafraîchissement. Le jeton lui-même n'est pas
--     stocké — c'est un JWT signé — seulement ce que sa signature ne dit pas :
--     a-t-il déjà servi, sa famille a-t-elle été révoquée.

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "failed_login_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "locked_until" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_expires_at_idx" ON "refresh_tokens"("user_id", "expires_at");

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
