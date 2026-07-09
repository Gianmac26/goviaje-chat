const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    const { numero_id } = req.query;
    if (!numero_id) return res.status(400).json({ error: 'numero_id requerido' });
    const { data, error } = await supabase
      .from('etiquetas')
      .select('*')
      .eq('numero_id', numero_id)
      .order('orden', { ascending: true })
      .order('nombre', { ascending: true });
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data || []);
  }

  if (req.method === 'POST') {
    const { numero_id, nombre, color_hex, orden } = req.body;
    if (!numero_id || !nombre || !color_hex) {
      return res.status(400).json({ error: 'numero_id, nombre y color_hex requeridos' });
    }
    if (!/^#[0-9A-Fa-f]{3,8}$/.test(color_hex)) {
      return res.status(400).json({ error: 'color_hex must be a valid hex color' });
    }
    const { data, error } = await supabase
      .from('etiquetas')
      .insert({ numero_id, nombre, color_hex, orden: orden ?? 0 })
      .select()
      .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(201).json(data);
  }

  if (req.method === 'PATCH') {
    const { id } = req.query;
    if (!id) return res.status(400).json({ error: 'id requerido' });
    const allowed = ['nombre', 'color_hex', 'orden'];
    const updates = {};
    for (const f of allowed) {
      if (req.body[f] !== undefined) updates[f] = req.body[f];
    }
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid fields provided' });
    }
    if (updates.color_hex && !/^#[0-9A-Fa-f]{3,8}$/.test(updates.color_hex)) {
      return res.status(400).json({ error: 'color_hex must be a valid hex color' });
    }
    const { data, error } = await supabase
      .from('etiquetas')
      .update(updates)
      .eq('id', id)
      .select()
      .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    const { id } = req.query;
    if (!id) return res.status(400).json({ error: 'id requerido' });
    const { error } = await supabase.from('etiquetas').delete().eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  return res.status(405).end();
};
