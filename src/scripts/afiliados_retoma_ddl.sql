-- Retoma de afiliaciones anuladas.
-- es_retoma: marca que la afiliación es una retoma (suscripción la anuló, el
-- asesor la ajustó y reenvió). Al re-aprobar NO se genera carné/certificado/recibo
-- (ya se emitieron en la aprobación original); conserva recibo y vigencias.
ALTER TABLE afiliados
  ADD COLUMN es_retoma TINYINT(1) NOT NULL DEFAULT 0;
