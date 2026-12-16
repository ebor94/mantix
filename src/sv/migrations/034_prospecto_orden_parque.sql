-- =====================================================================
-- SerVentas CRM — Migración 034: número de orden de parque del cliente
-- sv_crm_prospectos.prosp_orden_parque: número de la orden de parque del ERP
-- Karingsoft (salas_ordenes con tipo = 1) que el asesor anota en los datos
-- comerciales. Lleva el cero adelante ('024132') y se guarda tal como viene.
-- VARCHAR(20), como orden_servicio en el ERP. Opcional y sin índice
-- (spec 2026-12-16).
-- Idempotente. Debe correr ANTES de desplegar el backend que la usa: el modelo
-- SvProspecto lee la columna en toda consulta de prospectos, y server.js
-- (sequelize.sync con alter: false) no agrega columnas a tablas existentes.
-- =====================================================================
SET NAMES utf8mb4;

SET @ex = (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'sv_crm_prospectos'
              AND COLUMN_NAME = 'prosp_orden_parque');
SET @sql = IF(@ex = 0,
  'ALTER TABLE sv_crm_prospectos ADD COLUMN prosp_orden_parque VARCHAR(20) NULL',
  'SELECT "prosp_orden_parque ya existe" AS info');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
