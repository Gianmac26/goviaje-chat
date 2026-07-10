const supabase = require('./_supabase');
const { isEstadoValido, isTipoVisaValido, ESTADO_INICIAL } = require('./_lib/constants');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    const { estado, tipo_visa, periodo, q } = req.query;

    let query = supabase
      .from('tramites')
      .select('id, numero_pasaporte, tipo_visa, estado, fecha_cita, notas_internas, created_at, updated_at, viajero_id, viajero:viajeros!inner(id, nombre, apellido, telefono)')
      .order('created_at', { ascending: false });

    if (estado && estado !== 'todos') query = query.eq('estado', estado);
    if (tipo_visa && tipo_visa !== 'todos') query = query.eq('tipo_visa', tipo_visa);

    if (periodo === 'hoy') {
      query = query.gte('created_at', new Date().toISOString().split('T')[0]);
    } else if (periodo === 'semana') {
      query = query.gte('created_at', new Date(Date.now() - 7 * 86400000).toISOString());
    } else if (periodo === 'mes') {
      query = query.gte('created_at', new Date(Date.now() - 30 * 86400000).toISOString());
    }

    if (q) {
      query = query.or(`nombre.ilike.%${q}%,apellido.ilike.%${q}%,telefono.ilike.%${q}%`, { foreignTable: 'viajeros' });
    }

    const { data, error } = await query;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data || []);
  }

  if (req.method === 'POST') {
    let { viajero_id, viajero, numero_pasaporte, tipo_visa, fecha_cita, notas_internas } = req.body;

    if (!viajero_id && viajero?.telefono) {
      const { data: v, error: vErr } = await supabase
        .from('viajeros')
        .upsert(
          { nombre: viajero.nombre, apellido: viajero.apellido || null, telefono: viajero.telefono },
          { onConflict: 'telefono' }
        )
        .select('id')
        .single();
      if (vErr) return res.status(500).json({ error: vErr.message });
      viajero_id = v.id;
    }

    if (!viajero_id || !tipo_visa) {
      return res.status(400).json({ error: 'viajero_id (o viajero) y tipo_visa requeridos' });
    }
    if (!isTipoVisaValido(tipo_visa)) {
      return res.status(400).json({ error: 'tipo_visa inválido' });
    }

    const { data, error } = await supabase
      .from('tramites')
      .insert({
        viajero_id,
        numero_pasaporte: numero_pasaporte || null,
        tipo_visa,
        estado: ESTADO_INICIAL,
        fecha_cita: fecha_cita || null,
        notas_internas: notas_internas || null,
        updated_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });

    // El trámite recién creado pasa a ser el activo en la bandeja de este viajero
    const { error: chatSyncError } = await supabase
      .from('chats')
      .upsert({ viajero_id, tramite_activo_id: data.id }, { onConflict: 'viajero_id' });
    if (chatSyncError) {
      console.error('Error sincronizando chats.tramite_activo_id:', chatSyncError.message);
    }

    return res.status(201).json(data);
  }

  if (req.method === 'PATCH') {
    const id = req.query.id;
    if (!id) return res.status(400).json({ error: 'id requerido' });

    const allowed = ['estado', 'tipo_visa', 'numero_pasaporte', 'fecha_cita', 'notas_internas'];
    const updates = { updated_at: new Date().toISOString() };
    for (const field of allowed) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }
    if (updates.estado !== undefined && !isEstadoValido(updates.estado)) {
      return res.status(400).json({ error: 'estado inválido' });
    }
    if (updates.tipo_visa !== undefined && !isTipoVisaValido(updates.tipo_visa)) {
      return res.status(400).json({ error: 'tipo_visa inválido' });
    }

    const { data, error } = await supabase
      .from('tramites')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  return res.status(405).end();
};
