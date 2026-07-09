const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();

  const { chat_id, after } = req.query;
  if (!chat_id) return res.status(400).json({ error: 'chat_id required' });

  let query = supabase
    .from('mensajes')
    .select('id, wamid, direccion, texto, enviado_por_ia, agente_id, leido, enviado_at')
    .eq('chat_id', chat_id)
    .order('enviado_at', { ascending: true });

  if (after) query = query.gt('enviado_at', after);

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json(data || []);
};
