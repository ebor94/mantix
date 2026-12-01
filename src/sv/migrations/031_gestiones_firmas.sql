-- =====================================================================
-- SerVentas CRM — Migración 031: firma del cliente en la gestión presencial
-- sv_crm_gestiones_firmas: una fila por gestión presencial de Prenecesidad,
-- con la firma del cliente (PNG como data URL) como constancia de la visita
-- y el nombre de quien firmó. Inmutable, como la gestión.
-- Idempotente. Debe correr ANTES de desplegar el backend que la usa: server.js
-- ejecuta sequelize.sync({ alter: false }) al arrancar y, si la tabla no existe,
-- Sequelize la crea por su cuenta con otra llave foránea (…_ibfk_1, ON DELETE
-- CASCADE), sin el DEFAULT CURRENT_TIMESTAMP y sin el comentario; entonces esta
-- migración ya no hace nada y la tabla queda distinta de la prevista.
-- =====================================================================
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS sv_crm_gestiones_firmas (
  gf_gest_id     BIGINT       NOT NULL PRIMARY KEY,
  gf_imagen      MEDIUMTEXT   NOT NULL,
  gf_nombre      VARCHAR(150) NOT NULL,
  gf_created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_gf_gestion FOREIGN KEY (gf_gest_id) REFERENCES sv_crm_gestiones(gest_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT 'SerVentas: firma del cliente como constancia de la visita presencial (inmutable)';
