const supabase = require('./_supabase');
const { ESTADOS_TRAMITE, TIPOS_VISA } = require('./_lib/constants');

function periodoStart(periodo) {
  const d = new Date();
  if (periodo === 'hoy') return d.toISOString().split('T')[0];
  if (periodo === 'mes') { d.setDate(1); return d.toISOString().split('T')[0]; }
  d.setDate(d.getDate() - 7);
  return d.toISOString().split('T')[0];
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();

  const { periodo = 'semana' } = req.query;
  const since = periodoStart(periodo);

  // --- MENSAJES SECTION ---
  const { data: chats, error: chatsError } = await supabase
    .from('chats')
    .select('id, ia_activa')
    .gte('ultimo_mensaje_at', since);
  if (chatsError) return res.status(500).json({ error: chatsError.message });

  const chatList = chats || [];
  const totalChats = chatList.length;
  const chatsConIA = chatList.filter(c => c.ia_activa).length;
  const chatsSinIA = totalChats - chatsConIA;

  const [{ count: entrantes, error: entrantesError }, { count: salientes, error: salientesError }] = await Promise.all([
    supabase.from('mensajes').select('*', { count: 'exact', head: true }).eq('remitente', 'viajero').gte('created_at', since),
    supabase.from('mensajes').select('*', { count: 'exact', head: true }).neq('remitente', 'viajero').gte('created_at', since),
  ]);
  if (entrantesError) return res.status(500).json({ error: entrantesError.message });
  if (salientesError) return res.status(500).json({ error: salientesError.message });

  // --- TRAMITES SECTION ---
  const { data: tramites, error: tramitesError } = await supabase
    .from('tramites')
    .select('id, estado, tipo_visa, fecha_cita, viajero_id, viajero:viajeros(nombre, apellido, telefono)')
    .gte('created_at', since);
  if (tramitesError) return res.status(500).json({ error: tramitesError.message });

  const porEstado = Object.fromEntries(ESTADOS_TRAMITE.map(e => [e, 0]));
  const porTipoVisa = Object.fromEntries(TIPOS_VISA.map(t => [t, 0]));
  const viajeroMap = {};

  (tramites || []).forEach(t => {
    if (t.estado in porEstado) porEstado[t.estado]++;
    if (t.tipo_visa in porTipoVisa) porTipoVisa[t.tipo_visa]++;
    const vid = t.viajero_id;
    if (!viajeroMap[vid]) {
      viajeroMap[vid] = {
        nombre: [t.viajero?.nombre, t.viajero?.apellido].filter(Boolean).join(' ') || '—',
        telefono: t.viajero?.telefono || '',
        total_tramites: 0,
      };
    }
    viajeroMap[vid].total_tramites++;
  });

  const topViajeros = Object.values(viajeroMap)
    .sort((a, b) => b.total_tramites - a.total_tramites)
    .slice(0, 5);

  const hoy = new Date().toISOString().split('T')[0];
  const en30dias = new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0];
  const proximasCitas = (tramites || [])
    .filter(t => t.fecha_cita && t.fecha_cita >= hoy && t.fecha_cita <= en30dias)
    .sort((a, b) => a.fecha_cita.localeCompare(b.fecha_cita))
    .map(t => ({
      fecha_cita: t.fecha_cita,
      nombre: [t.viajero?.nombre, t.viajero?.apellido].filter(Boolean).join(' ') || '—',
      tipo_visa: t.tipo_visa,
    }));

  return res.status(200).json({
    mensajes: {
      total_chats: totalChats,
      chats_con_ia: chatsConIA,
      chats_sin_ia: chatsSinIA,
      mensajes_entrantes: entrantes || 0,
      mensajes_salientes: salientes || 0,
    },
    tramites: {
      por_estado: porEstado,
      por_tipo_visa: porTipoVisa,
      proximas_citas: proximasCitas,
      top_viajeros: topViajeros,
    },
  });
};
