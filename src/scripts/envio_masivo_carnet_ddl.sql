-- mantix-backend/src/scripts/envio_masivo_carnet_ddl.sql
-- Envío masivo de carnets por WhatsApp. Aplicar ANTES de reiniciar el backend.

CREATE TABLE IF NOT EXISTS envio_masivo_carnet (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  creado_por     INT NULL,
  nombre_archivo VARCHAR(255) NULL,
  total          INT NOT NULL DEFAULT 0,
  enviados       INT NOT NULL DEFAULT 0,
  fallidos       INT NOT NULL DEFAULT 0,
  estado         VARCHAR(20) NOT NULL DEFAULT 'EN_PROCESO',
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS envio_masivo_carnet_item (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  envio_id        INT NOT NULL,
  fila            INT NOT NULL DEFAULT 0,
  numero_documento VARCHAR(30) NULL,
  primer_nombre   VARCHAR(100) NULL,
  segundo_nombre  VARCHAR(100) NULL,
  primer_apellido VARCHAR(100) NULL,
  segundo_apellido VARCHAR(100) NULL,
  nombre_empresa  VARCHAR(150) NULL,
  vigencia_desde  DATE NULL,
  vigencia_hasta  DATE NULL,
  celular         VARCHAR(30) NULL,
  estado          VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
  carnet_url      VARCHAR(255) NULL,
  error           TEXT NULL,
  enviado_at      DATETIME NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_emc_item_envio (envio_id),
  INDEX idx_emc_item_estado (estado)
);
