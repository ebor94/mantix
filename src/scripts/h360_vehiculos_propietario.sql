-- H360 · Dueño del vehículo (empresa o proveedor)
--
-- Algunos carros de proveedores están en `vehiculos` para poder asignarlos a
-- exequias (p. ej. RKK-688). Portería tomaba como propio todo lo que estuviera
-- en esta tabla; con `propietario` distingue los de la empresa de los de un
-- proveedor y, para estos, muestra la empresa sin que el guarda la escriba.
--
-- Se corre a mano en serfuweb ANTES de actualizar el backend: Portería lee
-- estas columnas. Se puede repetir: el ALTER va detrás de una guarda (MySQL 8
-- no tiene ADD COLUMN IF NOT EXISTS).
--
-- Deshacer (solo si nadie marcó proveedores y el backend volvió a la versión
-- anterior): ALTER TABLE vehiculos DROP COLUMN proveedor_empresa, DROP COLUMN propietario;

SET @faltan_columnas = (
  SELECT COUNT(*) = 0 FROM information_schema.columns
   WHERE table_schema = DATABASE()
     AND table_name   = 'vehiculos'
     AND column_name  = 'propietario');

SET @ddl = IF(@faltan_columnas,
  'ALTER TABLE vehiculos
     ADD COLUMN propietario ENUM(''EMPRESA'',''PROVEEDOR'') NOT NULL DEFAULT ''EMPRESA''
       COMMENT ''Dueño: EMPRESA o PROVEEDOR (Portería lo registra como proveedor de asistencias)'' AFTER tipo,
     ADD COLUMN proveedor_empresa VARCHAR(150) NULL
       COMMENT ''Empresa del proveedor; solo con propietario = PROVEEDOR'' AFTER propietario',
  'DO 0');
PREPARE aplicar FROM @ddl;
EXECUTE aplicar;
DEALLOCATE PREPARE aplicar;

-- Comprobación: todos quedan como EMPRESA hasta que alguien marque un proveedor.
SELECT propietario, COUNT(*) AS vehiculos FROM vehiculos GROUP BY propietario;
