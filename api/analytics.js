const supabase = require('./_supabase');

function periodoStart(periodo) {
  const d = new Date();
  if (periodo === 'hoy') return d.toISOString().split('T')[0];
  if (periodo === 'mes') { d.setDate(1); return d.toISOString().split('T')[0]; }
  // semana (default)
  d.setDate(d.getDate() - 7);
  return d.toISOString().split('T')[0];
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();

  const { periodo = 'semana', numero_id } = req.query;
  const since = periodoStart(periodo);

  // Resolve contacto_ids for this numero_id (scopes all queries)
  let contactoIds = null;
  if (numero_id) {
    const { data: contactos, error: contactosError } = await supabase
      .from('contactos')
      .select('id')
      .eq('numero_id', numero_id);
    if (contactosError) return res.status(500).json({ error: contactosError.message });
    contactoIds = (contactos || []).map(c => c.id);
    if (contactoIds.length === 0) {
      return res.status(200).json({
        mensajes: {
          total_chats: 0,
          chats_con_ia: 0,
          chats_sin_ia: 0,
          mensajes_entrantes: 0,
          mensajes_salientes: 0,
          por_etiqueta: [],
        },
        ventas: {
          bidones_entregados: 0,
          ingresos_soles: 0.00,
          por_estado: { pendiente: 0, en_ruta: 0, entregado: 0, cancelado: 0 },
          top_clientes: [],
        },
      });
    }
  }

  // --- MENSAJES SECTION ---

  // Fetch chats in period with etiqueta join for aggregation
  let chatsQuery = supabase
    .from('chats')
    .select('id, ia_activa, etiqueta_id, etiqueta:etiquetas(nombre, color_hex)')
    .gte('ultimo_mensaje_at', since);
  if (contactoIds) chatsQuery = chatsQuery.in('contacto_id', contactoIds);
  const { data: chats, error: chatsError } = await chatsQuery;
  if (chatsError) return res.status(500).json({ error: chatsError.message });

  const chatList = chats || [];
  const totalChats = chatList.length;
  const chatsConIA = chatList.filter(c => c.ia_activa).length;
  const chatsSinIA = totalChats - chatsConIA;

  // Aggregate por_etiqueta in JS
  const etiquetaMap = {};
  chatList.forEach(c => {
    if (!c.etiqueta) return;
    const key = c.etiqueta.nombre;
    if (!etiquetaMap[key]) {
      etiquetaMap[key] = { etiqueta: key, color_hex: c.etiqueta.color_hex, count: 0 };
    }
    etiquetaMap[key].count++;
  });
  const porEtiqueta = Object.values(etiquetaMap);

  // mensajes counts scoped to chats in period (and numero_id)
  const chatIds = chatList.map(c => c.id);
  let mensajesEntrantes = 0;
  let mensajesSalientes = 0;

  if (chatIds.length > 0) {
    const [{ count: entrantes, error: entrantesError }, { count: salientes, error: salientesError }] = await Promise.all([
      supabase.from('mensajes')
        .select('*', { count: 'exact', head: true })
        .in('chat_id', chatIds)
        .eq('direccion', 'entrante')
        .gte('enviado_at', since),
      supabase.from('mensajes')
        .select('*', { count: 'exact', head: true })
        .in('chat_id', chatIds)
        .eq('direccion', 'saliente')
        .gte('enviado_at', since),
    ]);
    if (entrantesError) return res.status(500).json({ error: entrantesError.message });
    if (salientesError) return res.status(500).json({ error: salientesError.message });
    mensajesEntrantes = entrantes || 0;
    mensajesSalientes = salientes || 0;
  }

  // --- VENTAS SECTION ---

  let pedidosQuery = supabase
    .from('pedidos')
    .select('cantidad, total_soles, estado, contacto_id, contacto:contactos(nombre, telefono)')
    .gte('created_at', since);
  if (contactoIds) pedidosQuery = pedidosQuery.in('contacto_id', contactoIds);
  const { data: pedidos, error: pedidosError } = await pedidosQuery;
  if (pedidosError) return res.status(500).json({ error: pedidosError.message });

  let bidonesEntregados = 0;
  let ingresosSoles = 0;
  const porEstado = { pendiente: 0, en_ruta: 0, entregado: 0, cancelado: 0 };
  const clienteMap = {};

  (pedidos || []).forEach(p => {
    if (p.estado in porEstado) porEstado[p.estado]++;
    if (p.estado === 'entregado') {
      bidonesEntregados += p.cantidad || 0;
      ingresosSoles += parseFloat(p.total_soles || 0);
      // Aggregate top_clientes in JS
      const cid = p.contacto_id;
      if (!clienteMap[cid]) {
        clienteMap[cid] = {
          nombre: p.contacto?.nombre || '',
          telefono: p.contacto?.telefono || '',
          total_bidones: 0,
        };
      }
      clienteMap[cid].total_bidones += p.cantidad || 0;
    }
  });

  // top 5 by total_bidones DESC
  const topClientes = Object.values(clienteMap)
    .sort((a, b) => b.total_bidones - a.total_bidones)
    .slice(0, 5);

  return res.status(200).json({
    mensajes: {
      total_chats: totalChats,
      chats_con_ia: chatsConIA,
      chats_sin_ia: chatsSinIA,
      mensajes_entrantes: mensajesEntrantes,
      mensajes_salientes: mensajesSalientes,
      por_etiqueta: porEtiqueta,
    },
    ventas: {
      bidones_entregados: bidonesEntregados,
      ingresos_soles: parseFloat(ingresosSoles.toFixed(2)),
      por_estado: porEstado,
      top_clientes: topClientes,
    },
  });
};
