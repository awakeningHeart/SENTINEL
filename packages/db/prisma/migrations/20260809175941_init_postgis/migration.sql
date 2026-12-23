-- Active PostGIS.
--
-- L'image Docker `postgis/postgis` la fournit déjà activée, mais la migration
-- doit exister : elle garantit que le schéma se reconstruit sur une base
-- PostgreSQL vierge, sans dépendre de l'image utilisée en déploiement.
-- `IF NOT EXISTS` la rend rejouable sans effet.

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "postgis";
