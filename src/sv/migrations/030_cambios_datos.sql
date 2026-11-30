-- =====================================================================
-- SerVentas CRM — Migración 030: registro de cambios en los datos
-- sv_crm_cambios_datos: una fila por campo que un usuario cambió en una
-- persona (datos personales) o en un prospecto (datos comerciales y
-- productos de interés). Nada se borra.
-- Idempotente. Debe correr ANTES de desplegar el backend que escribe en ella.
-- =====================================================================
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS sv_crm_cambios_datos (
  cd_id          INT          AUTO_INCREMENT PRIMARY KEY,
  cd_entidad     VARCHAR(10)  NOT NULL,   -- persona, prospecto
  cd_entidad_id  INT          NOT NULL,   -- persona_id o prosp_id
  cd_campo       VARCHAR(40)  NOT NULL,   -- nombre de la columna, o 'productos'
  cd_antes       TEXT         NULL,
  cd_despues     TEXT         NULL,
  cd_usr_id      INT          NOT NULL,
  cd_created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_cd_entidad (cd_entidad, cd_entidad_id),
  CONSTRAINT fk_cd_usuario FOREIGN KEY (cd_usr_id) REFERENCES sv_org_usuarios(usr_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT 'SerVentas: cambios en los datos de personas y prospectos';
