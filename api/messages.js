const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();

  const { chat_id, after } = req.query;
  if (!chat_id) return res.status(400).json({ error: 'chat_id required' });

  const { data: chat, error: chatError } = await supabase
    .from('chats')
    .select('viajero_id')
    .eq('id', chat_id)
    .single();
  if (chatError || !chat) return res.status(404).json({ error: 'chat not found' });

  const { data: tramites, error: tramitesError } = await supabase
    .from('tramites')
    .select('id')
    .eq('viajero_id', chat.viajero_id);
  if (tramitesError) return res.status(500).json({ error: tramitesError.message });

  const tramiteIds = (tramites || []).map((t) => t.id);
  if (tramiteIds.length === 0) return res.status(200).json([]);

  let query = supabase
    .from('mensajes')
    .select('id, remitente, contenido, created_at')
    .in('tramite_id', tramiteIds)
    .order('created_at', { ascending: true });

  if (after) query = query.gt('created_at', after);

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json(data || []);
};
