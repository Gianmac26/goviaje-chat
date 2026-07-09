const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  // ─── GET ────────────────────────────────────────────────────────────────────
  if (req.method === 'GET') {
    const { id, stats, periodo, incluir_stats } = req.query;

    // Single-agent stats: GET /api/agentes?id=<uuid>&stats=true[&periodo=hoy|semana|mes]
    if (id && stats === 'true') {
      const { data: agente, error: agenteError } = await supabase
        .from('agentes')
        .select('*')
        .eq('id', id)
        .single();

      if (agenteError || !agente) return res.status(404).json({ error: 'not found' });

      let since = new Date(0).toISOString();
      if (periodo === 'hoy') since = new Date().toISOString().split('T')[0];
      else if (periodo === 'semana') since = new Date(Date.now() - 7 * 86400000).toISOString();
      else if (periodo === 'mes') since = new Date(Date.now() - 30 * 86400000).toISOString();

      const { count: chats_atendidos } = await supabase
        .from('chats')
        .select('*', { count: 'exact', head: true })
        .eq('agente_id', id)
        .gte('created_at', since);

      const { count: mensajes_enviados } = await supabase
        .from('mensajes')
        .select('*', { count: 'exact', head: true })
        .eq('agente_id', id)
        .eq('direccion', 'saliente')
        .gte('enviado_at', since);

      return res.status(200).json({ ...agente, chats_atendidos, mensajes_enviados });
    }

    // List active agents
    const { data: agentes, error } = await supabase
      .from('agentes')
      .select('id, nombre, email, avatar, rol, activo, numero_id, created_at')
      .eq('activo', true)
      .order('nombre');

    if (error) return res.status(500).json({ error: error.message });

    // Optional per-agent stats: GET /api/agentes?incluir_stats=true
    if (incluir_stats === 'true') {
      const withStats = await Promise.all(
        (agentes || []).map(async (agente) => {
          const { count: chats_atendidos } = await supabase
            .from('chats')
            .select('*', { count: 'exact', head: true })
            .eq('agente_id', agente.id);

          const { count: mensajes_enviados } = await supabase
            .from('mensajes')
            .select('*', { count: 'exact', head: true })
            .eq('agente_id', agente.id)
            .eq('direccion', 'saliente');

          return { ...agente, chats_atendidos, mensajes_enviados };
        })
      );
      return res.status(200).json(withStats);
    }

    return res.status(200).json(agentes || []);
  }

  // ─── POST ───────────────────────────────────────────────────────────────────
  if (req.method === 'POST') {
    const { nombre, email, rol, numero_id, avatar: avatarInput, activo } = req.body || {};
    if (!nombre) return res.status(400).json({ error: 'nombre requerido' });

    const avatar =
      avatarInput ||
      nombre
        .split(' ')
        .map((w) => w[0])
        .join('')
        .toUpperCase()
        .slice(0, 2);

    const insertData = {
      nombre,
      email: email || null,
      avatar,
      rol: rol || 'agente',
      numero_id: numero_id || null,
    };
    if (activo !== undefined) insertData.activo = activo;

    const { data, error } = await supabase
      .from('agentes')
      .insert(insertData)
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });
    return res.status(201).json(data);
  }

  // ─── PATCH ──────────────────────────────────────────────────────────────────
  if (req.method === 'PATCH') {
    const id = req.query.id;
    if (!id) return res.status(400).json({ error: 'id requerido' });

    const allowed = ['nombre', 'email', 'rol', 'activo', 'avatar', 'numero_id'];
    const updates = {};
    for (const field of allowed) {
      if ((req.body || {})[field] !== undefined) updates[field] = req.body[field];
    }

    // Auto-derive avatar from nombre when nombre changes but avatar not explicitly set
    if (updates.nombre && updates.avatar === undefined) {
      updates.avatar = updates.nombre
        .split(' ')
        .map((w) => w[0])
        .join('')
        .toUpperCase()
        .slice(0, 2);
    }

    const { data, error } = await supabase
      .from('agentes')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  // ─── DELETE (soft) ──────────────────────────────────────────────────────────
  if (req.method === 'DELETE') {
    const id = req.query.id;
    if (!id) return res.status(400).json({ error: 'id requerido' });

    const { error } = await supabase
      .from('agentes')
      .update({ activo: false })
      .eq('id', id);

    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  return res.status(405).end();
};
