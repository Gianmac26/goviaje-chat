const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    const { estado, periodo, numero_id } = req.query;

    let query = supabase
      .from('pedidos')
      .select('id, cantidad, direccion, notas, estado, total_soles, created_at, updated_at, chat_id, contacto:contactos!inner(id, nombre, telefono)')
      .order('created_at', { ascending: false });

    if (estado && estado !== 'todos') query = query.eq('estado', estado);

    if (periodo === 'hoy') {
      query = query.gte('created_at', new Date().toISOString().split('T')[0]);
    } else if (periodo === 'semana') {
      query = query.gte('created_at', new Date(Date.now() - 7 * 86400000).toISOString());
    } else if (periodo === 'mes') {
      query = query.gte('created_at', new Date(Date.now() - 30 * 86400000).toISOString());
    }

    if (numero_id) {
      query = query.eq('contacto.numero_id', numero_id);
    }

    const { data, error } = await query;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data || []);
  }

  if (req.method === 'POST') {
    const { contacto_id, chat_id, cantidad, direccion, notas, total_soles } = req.body;
    if (!contacto_id || !cantidad) {
      return res.status(400).json({ error: 'contacto_id y cantidad requeridos' });
    }

    const { data, error } = await supabase
      .from('pedidos')
      .insert({
        contacto_id,
        chat_id: chat_id || null,
        cantidad,
        direccion,
        notas,
        total_soles,
        updated_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });
    return res.status(201).json(data);
  }

  if (req.method === 'PATCH') {
    const id = req.query.id;
    if (!id) return res.status(400).json({ error: 'id requerido' });

    const allowed = ['estado', 'cantidad', 'direccion', 'notas', 'total_soles'];
    const updates = { updated_at: new Date().toISOString() };
    for (const field of allowed) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    const { data, error } = await supabase
      .from('pedidos')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  return res.status(405).end();
};
