-- Canal empresarial: habilitar afiliación de mascotas por empresa.
-- Cuando permite_mascotas = 1, el formulario (asesor con canal EMPRESARIAL y
-- el autorregistro público por slug) ofrece agregar mascotas. Por defecto 0.
ALTER TABLE empresas ADD COLUMN permite_mascotas TINYINT(1) NOT NULL DEFAULT 0;
