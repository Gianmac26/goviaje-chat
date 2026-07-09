const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'PATCH') {
    const { id, no_leidos, agente_id, etiqueta_id, ia_activa } = req.body;
    if (!id) return res.status(400).json({ error: 'id requerido' });
    const allowed = { no_leidos, agente_id, etiqueta_id, ia_activa };
    const updates = Object.fromEntries(Object.entries(allowed).filter(([, v]) => v !== undefined));
    const { data, error } = await supabase.from('chats').update(updates).eq('id', id).select().single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  if (req.method !== 'GET') return res.status(405).end();

  const { numero_id } = req.query;

  let query = supabase
    .from('chats')
    .select(`
      id, ia_activa, no_leidos, ultimo_mensaje, ultimo_mensaje_at,
      ventana_expira_at, agente_id, etiqueta_id,
      contacto:contactos!inner(id, nombre, telefono, avatar, numero_id),
      etiqueta:etiquetas(nombre, color_hex)
    `)
    .order('ultimo_mensaje_at', { ascending: false, nullsFirst: false });

  if (numero_id) {
    query = query.eq('contacto.numero_id', numero_id);
  }

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json(data || []);
};
