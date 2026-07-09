const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).end();

  const { numero_id, nombre, plantilla_nombre, plantilla_params, destinatarios } = req.body;

  if (!numero_id || !plantilla_nombre || !destinatarios?.length) {
    return res.status(400).json({ error: 'numero_id, plantilla_nombre y destinatarios requeridos' });
  }

  // Deduplicar por teléfono
  const unicos = [...new Map(destinatarios.map(d => [d.telefono, d])).values()];

  // Crear campaña
  const { data: campana, error } = await supabase
    .from('campanas')
    .insert({
      numero_id,
      nombre,
      plantilla_nombre,
      plantilla_params: plantilla_params || null,
      total_destinatarios: unicos.length,
    })
    .select('id')
    .single();

  if (error) return res.status(500).json({ error: error.message });

  // Encolar destinatarios
  const { error: recipientError } = await supabase
    .from('campana_destinatarios')
    .insert(unicos.map(d => ({
      campana_id: campana.id,
      telefono: d.telefono,
      nombre: d.nombre || null,
      contacto_id: d.contacto_id || null,
    })));

  if (recipientError) return res.status(500).json({ error: recipientError.message });

  return res.status(201).json({ ok: true, campana_id: campana.id, total: unicos.length });
};
