-- =====================================================================
-- SerVentas CRM — Migración 032: número de orden (contrato) del prospecto
-- sv_crm_prospectos.prosp_orden_servicio: número de la orden de servicio del
-- ERP Karingsoft que el asesor anota en los datos comerciales, o que se copia
-- del homenaje al atender desde Salas. VARCHAR(20), como orden_servicio en el
-- ERP. Opcional y sin índice: no se busca por él (spec 2026-12-01).
-- Idempotente. Debe correr ANTES de desplegar el backend que la usa: el modelo
-- SvProspecto lee la columna en toda consulta de prospectos, y server.js
-- (sequelize.sync con alter: false) no agrega columnas a tablas existentes.
-- =====================================================================
SET NAMES utf8mb4;

SET @ex = (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'sv_crm_prospectos'
              AND COLUMN_NAME = 'prosp_orden_servicio');
SET @sql = IF(@ex = 0,
  'ALTER TABLE sv_crm_prospectos ADD COLUMN prosp_orden_servicio VARCHAR(20) NULL AFTER prosp_sap_contrato_id',
  'SELECT "prosp_orden_servicio ya existe" AS info');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
