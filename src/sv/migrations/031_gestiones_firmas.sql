-- =====================================================================
-- SerVentas CRM — Migración 031: firma del cliente en la gestión presencial
-- sv_crm_gestiones_firmas: una fila por gestión presencial de Prenecesidad,
-- con la firma del cliente (PNG como data URL) como constancia de la visita
-- y el nombre de quien firmó. Inmutable, como la gestión.
-- Idempotente. Debe correr ANTES de desplegar el backend que la lee: el
-- historial de gestiones la incluye y sin la tabla falla en todas las áreas.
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
