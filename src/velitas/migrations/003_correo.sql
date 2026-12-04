-- Correo de quien registra (recordatorio con la foto en el marco) y el enlace privado a esa imagen.
-- Los registros anteriores quedan con correo NULL: el formulario lo exige desde esta versión.
ALTER TABLE velitas_registros
  ADD COLUMN correo VARCHAR(150) NULL AFTER telefono,
  ADD COLUMN recuerdo_token CHAR(32) NULL AFTER foto_alto,
  ADD COLUMN correo_enviado_at DATETIME NULL AFTER recuerdo_token,
  ADD COLUMN correo_error VARCHAR(255) NULL AFTER correo_enviado_at,
  ADD UNIQUE KEY uq_velitas_registros_recuerdo (recuerdo_token);
