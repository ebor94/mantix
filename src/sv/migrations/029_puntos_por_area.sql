-- =====================================================================
-- SerVentas CRM — Migración 029: puntos de atención por área
-- 1) sv_cfg_puntos_atencion.punto_area_id: NULL = el punto es de todas las
--    áreas (así quedan los que ya existen); con valor = solo de esa área.
-- 2) Punto TELE "Telemercadeo", solo para Prenecesidad.
-- Idempotente. Debe correr ANTES de desplegar el backend que lee la columna.
-- =====================================================================
SET NAMES utf8mb4;

SET @hay_columna := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'sv_cfg_puntos_atencion'
     AND COLUMN_NAME = 'punto_area_id'
);
SET @ddl := IF(@hay_columna = 0,
  'ALTER TABLE sv_cfg_puntos_atencion
     ADD COLUMN punto_area_id INT NULL AFTER punto_activo,
     ADD CONSTRAINT fk_punto_area FOREIGN KEY (punto_area_id) REFERENCES sv_cfg_areas_negocio(area_id)',
  'SELECT 1');
PREPARE paso FROM @ddl;
EXECUTE paso;
DEALLOCATE PREPARE paso;

INSERT INTO sv_cfg_puntos_atencion (punto_codigo, punto_nombre, punto_activo, punto_area_id)
SELECT 'TELE', 'Telemercadeo', 1, a.area_id
  FROM sv_cfg_areas_negocio a
 WHERE a.area_codigo = 'PRENEC'
ON DUPLICATE KEY UPDATE
  punto_nombre  = 'Telemercadeo',
  punto_activo  = 1,
  punto_area_id = a.area_id;
