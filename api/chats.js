const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'PATCH') {
    const { id, no_leidos, ia_activa } = req.body;
    if (!id) return res.status(400).json({ error: 'id requerido' });
    const allowed = { no_leidos, ia_activa };
    const updates = Object.fromEntries(Object.entries(allowed).filter(([, v]) => v !== undefined));
    const { data, error } = await supabase.from('chats').update(updates).eq('id', id).select().single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  if (req.method !== 'GET') return res.status(405).end();

  const { data, error } = await supabase
    .from('chats')
    .select(`
      id, ia_activa, no_leidos, ultimo_mensaje, ultimo_mensaje_at,
      ventana_expira_at, tramite_activo_id,
      viajero:viajeros(id, nombre, apellido, telefono, email),
      tramite:tramites(id, tipo_visa, numero_pasaporte, estado, fecha_cita)
    `)
    .order('ultimo_mensaje_at', { ascending: false, nullsFirst: false });

  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json(data || []);
};
