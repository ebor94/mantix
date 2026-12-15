-- mantix-backend/src/scripts/sarlaft_sucursal_ddl.sql
-- Ajustes SARLAFT (afiliados) + sucursal de pago en caja (recibos_caja).
-- Columnas sin AFTER para no depender del nombre de otra columna.
-- Aplicar ANTES de reiniciar el backend.

ALTER TABLE afiliados
  ADD COLUMN origen_recursos      VARCHAR(100) NULL,
  ADD COLUMN es_pep               VARCHAR(2)   NOT NULL DEFAULT 'NO',
  ADD COLUMN pep_vinculo_familiar VARCHAR(2)   NOT NULL DEFAULT 'NO',
  ADD COLUMN pep_nombre           VARCHAR(150) NULL,
  ADD COLUMN pep_cargo            VARCHAR(150) NULL,
  ADD COLUMN pep_entidad          VARCHAR(150) NULL;

ALTER TABLE recibos_caja
  ADD COLUMN sucursal VARCHAR(100) NULL;
