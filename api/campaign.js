const supabase = require('./_supabase');
const { isEstadoValido, isTipoVisaValido } = require('./_lib/constants');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).end();

  const { nombre, plantilla_nombre, plantilla_params, destinatarios, filtro_estado_tramite, filtro_tipo_visa } = req.body;

  if (!plantilla_nombre) {
    return res.status(400).json({ error: 'plantilla_nombre requerido' });
  }
  if (filtro_estado_tramite && !isEstadoValido(filtro_estado_tramite)) {
    return res.status(400).json({ error: 'filtro_estado_tramite inválido' });
  }
  if (filtro_tipo_visa && !isTipoVisaValido(filtro_tipo_visa)) {
    return res.status(400).json({ error: 'filtro_tipo_visa inválido' });
  }

  let resueltos = [...(destinatarios || [])];

  if (filtro_estado_tramite || filtro_tipo_visa) {
    let query = supabase
      .from('tramites')
      .select('viajero_id, viajero:viajeros!inner(id, telefono, nombre, apellido)');
    if (filtro_estado_tramite) query = query.eq('estado', filtro_estado_tramite);
    if (filtro_tipo_visa) query = query.eq('tipo_visa', filtro_tipo_visa);

    const { data: tramites, error: tramitesError } = await query;
    if (tramitesError) return res.status(500).json({ error: tramitesError.message });

    (tramites || []).forEach(t => {
      resueltos.push({
        telefono: t.viajero.telefono,
        nombre: [t.viajero.nombre, t.viajero.apellido].filter(Boolean).join(' '),
        viajero_id: t.viajero.id,
      });
    });
  }

  const unicos = [...new Map(resueltos.filter(d => d.telefono).map(d => [d.telefono, d])).values()];
  if (unicos.length === 0) {
    return res.status(400).json({ error: 'destinatarios o filtro requeridos, y deben resolver al menos 1 contacto' });
  }

  const { data: campana, error } = await supabase
    .from('campanas')
    .insert({
      nombre: nombre || null,
      plantilla_nombre,
      plantilla_params: plantilla_params || null,
      filtro_estado_tramite: filtro_estado_tramite || null,
      filtro_tipo_visa: filtro_tipo_visa || null,
      total_destinatarios: unicos.length,
    })
    .select('id')
    .single();

  if (error) return res.status(500).json({ error: error.message });

  const { error: recipientError } = await supabase
    .from('campana_destinatarios')
    .insert(unicos.map(d => ({
      campana_id: campana.id,
      telefono: d.telefono,
      nombre: d.nombre || null,
      viajero_id: d.viajero_id || null,
    })));

  if (recipientError) return res.status(500).json({ error: recipientError.message });

  return res.status(201).json({ ok: true, campana_id: campana.id, total: unicos.length });
};
