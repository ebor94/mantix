-- =====================================================================
-- SerVentas CRM — Migración 033: motivo de no compra y día de pago
-- 1) sv_crm_gestiones.gest_motivo_no_compra: motivo que anotó la gestión que
--    descartó al cliente de Prenecesidad (código; los nombres están en GenFlow).
-- 2) sv_crm_prospectos.prosp_motivo_no_compra: motivo actual del cliente; vuelve
--    a NULL cuando una gestión lo pasa a otro estado.
-- 3) sv_crm_prospectos.prosp_dia_pago: día del mes (1 a 31) en que el cliente paga;
--    se fija al cerrar la venta y se corrige desde la ficha (spec 2026-12-03).
-- Las columnas van al final de cada tabla, que es la forma más liviana de agregarlas.
-- Idempotente. Debe correr ANTES de desplegar el backend que la usa: los modelos
-- leen las columnas en toda consulta, y server.js (sequelize.sync con alter: false)
-- no agrega columnas a tablas existentes.
-- =====================================================================
SET NAMES utf8mb4;

SET @ex = (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'sv_crm_gestiones'
              AND COLUMN_NAME = 'gest_motivo_no_compra');
SET @sql = IF(@ex = 0,
  'ALTER TABLE sv_crm_gestiones ADD COLUMN gest_motivo_no_compra VARCHAR(30) NULL',
  'SELECT "gest_motivo_no_compra ya existe" AS info');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @ex = (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'sv_crm_prospectos'
              AND COLUMN_NAME = 'prosp_motivo_no_compra');
SET @sql = IF(@ex = 0,
  'ALTER TABLE sv_crm_prospectos ADD COLUMN prosp_motivo_no_compra VARCHAR(30) NULL',
  'SELECT "prosp_motivo_no_compra ya existe" AS info');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @ex = (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'sv_crm_prospectos'
              AND COLUMN_NAME = 'prosp_dia_pago');
SET @sql = IF(@ex = 0,
  'ALTER TABLE sv_crm_prospectos ADD COLUMN prosp_dia_pago TINYINT UNSIGNED NULL',
  'SELECT "prosp_dia_pago ya existe" AS info');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Comprobación: deben salir las tres columnas.
SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND ((TABLE_NAME = 'sv_crm_gestiones' AND COLUMN_NAME = 'gest_motivo_no_compra')
     OR (TABLE_NAME = 'sv_crm_prospectos' AND COLUMN_NAME IN ('prosp_motivo_no_compra', 'prosp_dia_pago')));
