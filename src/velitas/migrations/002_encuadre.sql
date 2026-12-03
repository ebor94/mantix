-- Encuadre manual de la foto dentro del marco, ajustado en el panel antes de aprobar.
-- NULL en las tres = encuadre automático. zoom 0,3–5 sobre el recorte que llena el hueco;
-- x, y = punto de la foto (0–100 %) que queda en el centro del hueco.
ALTER TABLE velitas_registros
  ADD COLUMN encuadre_zoom DECIMAL(4,2) NULL AFTER foto_alto,
  ADD COLUMN encuadre_x DECIMAL(5,2) NULL AFTER encuadre_zoom,
  ADD COLUMN encuadre_y DECIMAL(5,2) NULL AFTER encuadre_x;
