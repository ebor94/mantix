-- ╔═════════════════════════════════════════════════════════════════════════╗
-- ║  SUPERSEDIDO. Lo reemplaza h360_laboratorio_actividades_20261209.sql.    ║
-- ║                                                                         ║
-- ║  NO HACE FALTA VOLVER A CORRERLO, y antes del guard de abajo volver a    ║
-- ║  correrlo HACÍA DAÑO: sus INSERT IGNORE llavean sobre el nombre de la    ║
-- ║  actividad, y el script de diciembre renombró las tres «Desinfección de  ║
-- ║  laboratorio y cuarto de residuos — …» a «… y cuarto frío / profunda /   ║
-- ║  intensiva». Con los nombres viejos ya inexistentes, el IGNORE no        ║
-- ║  ignoraba nada: las recreaba como actividades nuevas, duplicando en el   ║
-- ║  tablero lo que ya estaba y sin exigencia de foto. Pasó el 2026-12-09.   ║
-- ║                                                                         ║
-- ║  El guard de abajo lo vuelve inofensivo: si la hoja de diciembre está    ║
-- ║  aplicada, los INSERT no insertan nada.                                  ║
-- ╚═════════════════════════════════════════════════════════════════════════╝

-- ═══════════════════════════════════════════════════════════════════════════
-- Laboratorio — lista de actividades confirmada por el área (2026-11-27)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Ajusta el catálogo sembrado el 2026-11-25 a la hoja que el área terminó de
-- confirmar. Se ejecuta UNA vez, a mano, contra la base de producción.
--
-- Qué hace:
--   · 5 actividades nuevas con su regla (4 de laboratorio, 1 de trampa de grasa)
--   · desactiva 2 reglas: «Camillas» y «Cobertores»
--
-- Qué NO hace:
--   · no borra nada. Las dos que salen se desactivan, no se eliminan: borrar la
--     actividad CASCADEA a la regla y de ahí a las tareas, y dejaría los
--     registros con `regla_id` en NULL. Hoy no hay trabajo registrado contra
--     esas dos, pero desactivar es reversible con un UPDATE y borrar no.
--   · no toca el bloque OPERATIVA, que el usuario eliminó el 2026-11-26 porque
--     ya no aplica. Se verificó que ese borrado no dejó registros huérfanos.
--
-- SET NAMES es obligatorio: sin él, `character_set_client` resuelve a latin1 en
-- varios clientes y las tildes entran como mojibake («DesinfecciÃ³n»).
SET NAMES utf8mb4;

-- Hay un solo laboratorio. Se resuelve por consulta y no se escribe «1» a mano
-- para que el script no siembre en el laboratorio equivocado si mañana hay dos.
SET @lab := (SELECT id FROM h360_lab ORDER BY id LIMIT 1);

-- Guard: 1 si la hoja del 2026-12-09 ya está aplicada. Los INSERT de abajo
-- quedan en nada cuando vale 1, para que correr este script de nuevo no
-- recree con los nombres viejos lo que diciembre renombró.
SET @ya_diciembre := (SELECT COUNT(*) FROM h360_lab_actividad
                       WHERE nombre IN ('Desinfección profunda', 'Desinfección intensiva'));

-- ── 1. Las 5 actividades nuevas ────────────────────────────────────────────
--
-- «Desinfección de laboratorio y cuarto de residuos» aparece TRES veces en la
-- hoja, con tres cadencias. No se puede modelar como una sola actividad: el
-- nombre es único (`uk_lab_actividad_nombre`) y solo se admite una regla por
-- actividad y laboratorio (`uk_lab_regla`). Se crean como tres actividades con
-- la cadencia en el nombre, que es lo que decidió el usuario. El costo
-- conocido: si mañana cambia una frecuencia, el nombre queda mintiendo hasta
-- que alguien lo renombre.
INSERT IGNORE INTO h360_lab_actividad (nombre, bloque)
SELECT v.nombre, v.bloque FROM (
            SELECT 'Desinfección de laboratorio y cuarto de residuos — diaria'    AS nombre, 'LABORATORIO'  AS bloque
  UNION ALL SELECT 'Desinfección de laboratorio y cuarto de residuos — semanal',     'LABORATORIO'
  UNION ALL SELECT 'Desinfección de laboratorio y cuarto de residuos — quincenal',   'LABORATORIO'
  UNION ALL SELECT 'Lavado de tanque del laboratorio',                               'LABORATORIO'
  UNION ALL SELECT 'Limpieza de mesón, aplicación de detergente T-gras',             'TRAMPA_GRASA'
) v WHERE @ya_diciembre = 0;

-- ── 2. Sus reglas ──────────────────────────────────────────────────────────
--
-- Las dos semanales van en SÁBADO (dia_semana = 6), como las dos semanales que
-- ya existen: la hoja no dice el día para las del laboratorio y el modelo exige
-- uno concreto, así que el usuario eligió sábado.
--
-- Todas en CONFIRMACION: la hoja no pide foto en ninguna de las cinco. Las tres
-- que exigen evidencia siguen siendo las de residuos anatomopatológicos y
-- peligrosos.
INSERT IGNORE INTO h360_lab_regla
  (laboratorio_id, actividad_id, frecuencia, dia_semana, cada_dias, momento, tipo_registro, activo)
SELECT @lab, a.id, v.frecuencia, v.dia_semana, v.cada_dias, 'CUALQUIERA', 'CONFIRMACION', 1
  FROM h360_lab_actividad a
  JOIN (
    SELECT 'Desinfección de laboratorio y cuarto de residuos — diaria'    AS nombre, 'DIARIA'      AS frecuencia, NULL AS dia_semana, NULL AS cada_dias
    UNION ALL SELECT 'Desinfección de laboratorio y cuarto de residuos — semanal',   'SEMANAL',     6,    NULL
    UNION ALL SELECT 'Desinfección de laboratorio y cuarto de residuos — quincenal', 'CADA_N_DIAS', NULL, 15
    UNION ALL SELECT 'Lavado de tanque del laboratorio',                             'SEMANAL',     6,    NULL
    UNION ALL SELECT 'Limpieza de mesón, aplicación de detergente T-gras',           'DIARIA',      NULL, NULL
  ) v ON v.nombre = a.nombre
 WHERE @ya_diciembre = 0;

-- ── 3. Las dos que salen de la lista ───────────────────────────────────────
--
-- No están en la hoja confirmada. Se desactiva la REGLA, no la actividad: así
-- dejan de generar tareas y de aparecer en el tablero, el historial de lo ya
-- registrado se conserva, y volver atrás es un solo UPDATE.
UPDATE h360_lab_regla r
  JOIN h360_lab_actividad a ON a.id = r.actividad_id
   SET r.activo = 0
 WHERE a.nombre IN ('Camillas', 'Cobertores')
   AND r.laboratorio_id = @lab;

-- ── 4. Control ─────────────────────────────────────────────────────────────
--
-- Esperado después de correrlo:
--   actividades = 17   (12 + 5)
--   reglas      = 17   activas = 15   (las 17 menos Camillas y Cobertores)
--   LABORATORIO activas = 10 · TRAMPA_GRASA activas = 5   ← la hoja confirmada
SELECT
  (SELECT COUNT(*) FROM h360_lab_actividad)             AS actividades,
  (SELECT COUNT(*) FROM h360_lab_regla)                 AS reglas,
  (SELECT COUNT(*) FROM h360_lab_regla WHERE activo= 1) AS activas;

SELECT a.bloque, COUNT(*) AS activas
  FROM h360_lab_regla r JOIN h360_lab_actividad a ON a.id = r.actividad_id
 WHERE r.activo = 1
 GROUP BY a.bloque;

-- ── 5. Renombre confirmado por el usuario (2026-11-27) ─────────────────────
--
-- En la base la actividad 10 decía «Limpieza y recolección de residuos
-- sólidos, trampas 3 y 4». El nombre bueno, confirmado por el área, es
-- «Desinfección de trampa 3 y 4».
--
-- Renombrar NO reescribe el pasado: `h360_lab_tarea.actividad_nombre` y
-- `h360_lab_registro.actividad_nombre` guardan una COPIA del nombre, a
-- propósito, para que una auditoría lea cada cumplimiento con el nombre que la
-- actividad tenía ese día. Acá no hay nada que partir: se verificó que ninguna
-- tarea y ningún registro llevan el nombre viejo, porque es semanal de sábado
-- y el tablero solo ha generado del 25 al 27 de noviembre.
UPDATE h360_lab_actividad
   SET nombre = 'Desinfección de trampa 3 y 4'
 WHERE nombre = 'Limpieza y recolección de residuos sólidos, trampas 3 y 4';
