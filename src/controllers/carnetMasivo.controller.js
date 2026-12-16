const { EnvioMasivoCarnet, EnvioMasivoCarnetItem, sequelize } = require('../models');
const AppError = require('../utils/AppError');

// Normaliza 'YYYY-MM-DD', 'YYYY' o fecha a DATEONLY 'YYYY-MM-DD' (o null).
function toDateOnly(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d{4}$/.test(s)) return `${s}-01-01`;
  const d = new Date(s);
  if (isNaN(d)) return null;
  return d.toISOString().slice(0, 10);
}

async function crear(req, res, next) {
  try {
    const { nombreArchivo, filas } = req.body;
    // Cabecera + ítems en una sola transacción: evita un envío EN_PROCESO con
    // total=N y 0 ítems (que el worker nunca marcaría COMPLETADO) si falla a mitad.
    const envio = await sequelize.transaction(async (t) => {
      const cab = await EnvioMasivoCarnet.create({
        creadoPor: req.usuario?.id || null,
        nombreArchivo: nombreArchivo || null,
        total: filas.length,
        enviados: 0,
        fallidos: 0,
        estado: 'EN_PROCESO'
      }, { transaction: t });
      const items = filas.map((f, i) => ({
        envioId: cab.id,
        fila: i + 1,
        numeroDocumento: f.numeroDocumento,
        primerNombre: f.primerNombre,
        segundoNombre: f.segundoNombre || null,
        primerApellido: f.primerApellido,
        segundoApellido: f.segundoApellido || null,
        nombreEmpresa: f.nombreEmpresa || null,
        vigenciaDesde: toDateOnly(f.vigenciaDesde),
        vigenciaHasta: toDateOnly(f.vigenciaHasta),
        celular: f.celular,
        estado: 'PENDIENTE'
      }));
      await EnvioMasivoCarnetItem.bulkCreate(items, { transaction: t });
      return cab;
    });
    const full = await EnvioMasivoCarnet.findByPk(envio.id, { include: [{ model: EnvioMasivoCarnetItem, as: 'items' }] });
    res.status(201).json({ success: true, data: full });
  } catch (err) { next(err); }
}

async function listar(req, res, next) {
  try {
    const envios = await EnvioMasivoCarnet.findAll({ order: [['id', 'DESC']], limit: 100 });
    res.json({ success: true, data: envios });
  } catch (err) { next(err); }
}

async function detalle(req, res, next) {
  try {
    const envio = await EnvioMasivoCarnet.findByPk(req.params.id, {
      include: [{ model: EnvioMasivoCarnetItem, as: 'items' }],
      order: [[{ model: EnvioMasivoCarnetItem, as: 'items' }, 'fila', 'ASC']]
    });
    if (!envio) return next(new AppError('Envío no encontrado', 404));
    res.json({ success: true, data: envio });
  } catch (err) { next(err); }
}

async function reintentarFallidos(req, res, next) {
  try {
    const envio = await EnvioMasivoCarnet.findByPk(req.params.id);
    if (!envio) return next(new AppError('Envío no encontrado', 404));
    const n = await EnvioMasivoCarnetItem.update(
      { estado: 'PENDIENTE', error: null },
      { where: { envioId: envio.id, estado: 'FALLIDO' } }
    );
    await envio.update({ fallidos: 0, estado: 'EN_PROCESO' });
    res.json({ success: true, data: { reencolados: Array.isArray(n) ? n[0] : n } });
  } catch (err) { next(err); }
}

module.exports = { crear, listar, detalle, reintentarFallidos };
