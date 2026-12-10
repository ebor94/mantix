-- ═══════════════════════════════════════════════════════════════════════════
-- Laboratorio — hoja de actividades del 2026-12-09
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Reemplaza el catálogo por la hoja «DESINFECCIÓN DE LABORATORIO Y CUARTO
-- FRÍO». Se ejecuta UNA vez, a mano, contra producción.
--
-- Queda en 11 reglas activas: 8 de laboratorio y 3 de trampa de grasa.
--
-- POR QUÉ NADA SE BORRA. Hay 102 registros y 84 tareas hechas de historial
-- real. Borrar una actividad CASCADEA a su regla y de ahí a sus tareas, y deja
-- los registros con `regla_id` en NULL: el cumplimiento de estas dos semanas
-- quedaría incompleto. Todo lo que sale se desactiva, que es un UPDATE
-- reversible.
--
-- RENOMBRAR NO REESCRIBE EL PASADO. `h360_lab_tarea.actividad_nombre` y
-- `h360_lab_registro.actividad_nombre` guardan una COPIA del nombre, a
-- propósito, para que una auditoría lea cada cumplimiento con el nombre que la
-- actividad tenía ese día. Como acá SÍ hay historial, el listado va a mostrar
-- los dos nombres de varias actividades. Es correcto, no un error.
--
-- SET NAMES es obligatorio: sin él, `character_set_client` resuelve a latin1 en
-- varios clientes y las tildes entran como mojibake («DesinfecciÃ³n»).
SET NAMES utf8mb4;

SET @lab := (SELECT id FROM h360_lab ORDER BY id LIMIT 1);

-- ── 1. Los tres niveles de desinfección del laboratorio ────────────────────
--
-- Antes eran el apaño «— diaria / — semanal / — quincenal», que existía porque
-- la hoja anterior repetía el mismo nombre tres veces. Ahora el área les puso
-- nombre propio, así que el sufijo desaparece.
--
-- Las tres pasan a exigir EVIDENCIA: la hoja las marca «EVIDENCIA FOTOGRÁFICA».
-- Son las únicas tres del módulo que piden foto, y ninguna es diaria, así que
-- el volumen sobre `uploads` es bajo.
UPDATE h360_lab_actividad SET nombre = 'Desinfección de laboratorio y cuarto frío'
 WHERE nombre = 'Desinfección de laboratorio y cuarto de residuos — diaria';
UPDATE h360_lab_actividad SET nombre = 'Desinfección profunda'
 WHERE nombre = 'Desinfección de laboratorio y cuarto de residuos — semanal';
UPDATE h360_lab_actividad SET nombre = 'Desinfección intensiva'
 WHERE nombre = 'Desinfección de laboratorio y cuarto de residuos — quincenal';

-- La diaria pasa a POR_EVENTO (la hoja lo resalta en amarillo). `dia_semana` y
-- `cada_dias` van a NULL en el MISMO update: los CHECK del modelo exigen que
-- sean nulos salvo en SEMANAL y CADA_N_DIAS, y un update parcial los violaría.
UPDATE h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
   SET r.frecuencia = 'POR_EVENTO', r.dia_semana = NULL, r.cada_dias = NULL,
       r.tipo_registro = 'EVIDENCIA'
 WHERE a.nombre = 'Desinfección de laboratorio y cuarto frío' AND r.laboratorio_id = @lab;

-- Profunda: era semanal de sábado, pasa a cada 8 días. No es lo mismo: cada 8
-- días corre un día por semana respecto del sábado.
UPDATE h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
   SET r.frecuencia = 'CADA_N_DIAS', r.dia_semana = NULL, r.cada_dias = 8,
       r.tipo_registro = 'EVIDENCIA'
 WHERE a.nombre = 'Desinfección profunda' AND r.laboratorio_id = @lab;

UPDATE h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
   SET r.tipo_registro = 'EVIDENCIA'
 WHERE a.nombre = 'Desinfección intensiva' AND r.laboratorio_id = @lab;

-- ── 2. Instrumental: dos cadencias ─────────────────────────────────────────
--
-- La hoja le pone diario Y semanal. El modelo admite una regla por actividad y
-- laboratorio (`uk_lab_regla`), así que van como dos actividades. Es la segunda
-- vez que la hoja pide varias cadencias para una misma cosa; si vuelve a pasar,
-- conviene revisar esa restricción en vez de seguir sufijando nombres.
--
-- La semanal va en SÁBADO como las demás: la hoja no dice el día y el modelo
-- exige uno concreto.
UPDATE h360_lab_actividad SET nombre = 'Instrumental — diario' WHERE nombre = 'Instrumental';

INSERT IGNORE INTO h360_lab_actividad (nombre, bloque) VALUES
  ('Instrumental — semanal', 'LABORATORIO');

INSERT IGNORE INTO h360_lab_regla
  (laboratorio_id, actividad_id, frecuencia, dia_semana, cada_dias, momento, tipo_registro, activo)
SELECT @lab, a.id, 'SEMANAL', 6, NULL, 'CUALQUIERA', 'CONFIRMACION', 1
  FROM h360_lab_actividad a WHERE a.nombre = 'Instrumental — semanal';

-- ── 3. Cambios de frecuencia ───────────────────────────────────────────────
--
-- Lavado de tubería: era por evento («finalizado cada preservación»), pasa a
-- diario. Ninguna de las dos reglas que cambian de frecuencia acá tiene tareas
-- abiertas, verificado antes de correr esto: una tarea PENDIENTE cuya regla
-- deja de ser DIARIA quedaría colgada para siempre, porque el barrido nocturno
-- cierra filtrando justamente por `frecuencia = 'DIARIA'`.
UPDATE h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
   SET r.frecuencia = 'DIARIA', r.dia_semana = NULL, r.cada_dias = NULL
 WHERE a.nombre = 'Lavado de tubería' AND r.laboratorio_id = @lab;

-- EPP: era diaria, pasa a por evento (la hoja lo resalta en amarillo).
UPDATE h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
   SET r.frecuencia = 'POR_EVENTO', r.dia_semana = NULL, r.cada_dias = NULL
 WHERE a.nombre = 'Desinfección de EPP (delantal, gafas, máscara full face, botas)'
   AND r.laboratorio_id = @lab;

-- ── 4. Trampa de grasa: nombres de la hoja y se cae el turno de noche ──────
--
-- La hoja nueva no marca la revisión del sulfato como de turno de noche, así
-- que el 🌙 se quita. Era una etiqueta, nunca una validación: el backend no
-- mira a qué hora se registra.
UPDATE h360_lab_actividad SET nombre = 'Limpieza de trampas de grasa 1 y 2'
 WHERE nombre = 'Limpieza y recolección de residuos sólidos, trampas 1 y 2';
UPDATE h360_lab_actividad SET nombre = 'Limpieza de trampas de grasa 3 y 4'
 WHERE nombre = 'Desinfección de trampa 3 y 4';
UPDATE h360_lab_actividad
   SET nombre = 'Revisión de contenedor de sulfato de aluminio y aireador - trampas de grasa'
 WHERE nombre = 'Revisión de contenedor de sulfato de aluminio y aireador';

UPDATE h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
   SET r.momento = 'CUALQUIERA'
 WHERE a.nombre = 'Revisión de contenedor de sulfato de aluminio y aireador - trampas de grasa'
   AND r.laboratorio_id = @lab;

-- ── 5. Las cinco que salen de la hoja ──────────────────────────────────────
--
-- Confirmado por el usuario. Incluye las dos de residuos anatomopatológicos,
-- que eran las únicas con foto obligatoria hasta hoy; esa exigencia se traslada
-- a los tres niveles de desinfección del punto 1.
UPDATE h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
   SET r.activo = 0
 WHERE r.laboratorio_id = @lab
   AND a.nombre IN (
     'Recipiente de residuos anatomopatológicos',
     'Desinfección recipiente de residuos anatomopatológicos + lavado de troques',
     'Mangueras',
     'Limpieza de mesón, aplicación de detergente T-gras',
     'Lavado de tanque del sistema de vacío');

-- ── 6. Control ─────────────────────────────────────────────────────────────
--
-- Esperado: 11 activas — LABORATORIO 8, TRAMPA_GRASA 3 — y 3 con EVIDENCIA.
SELECT a.bloque, COUNT(*) AS activas
  FROM h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
 WHERE r.activo = 1 GROUP BY a.bloque;

SELECT a.bloque, a.nombre, r.frecuencia, r.dia_semana, r.cada_dias, r.momento, r.tipo_registro
  FROM h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
 WHERE r.activo = 1 ORDER BY a.bloque, a.nombre;
