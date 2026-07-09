const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).end();

  const { chat_id, texto, agente_id } = req.body;
  if (!chat_id || !texto) return res.status(400).json({ error: 'chat_id and texto required' });

  // Obtener teléfono y phone_number_id
  const { data: chat, error: chatErr } = await supabase
    .from('chats')
    .select('id, contacto:contactos(telefono, numero:numeros(phone_number_id))')
    .eq('id', chat_id)
    .single();

  if (chatErr || !chat) return res.status(404).json({ error: 'chat not found' });

  const phoneNumberId = chat.contacto.numero.phone_number_id;
  const to = chat.contacto.telefono;

  // Llamar Meta Cloud API
  const metaRes = await fetch(
    `https://graph.facebook.com/v19.0/${phoneNumberId}/messages`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.META_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: texto },
      }),
    }
  );

  if (!metaRes.ok) {
    const err = await metaRes.json();
    return res.status(502).json({ error: 'Meta API error', details: err });
  }

  const metaData = await metaRes.json();
  const wamid = metaData.messages?.[0]?.id || null;

  // Guardar mensaje saliente
  await supabase.from('mensajes').insert({
    chat_id,
    wamid,
    direccion: 'saliente',
    texto,
    agente_id: agente_id || null,
  });

  // Actualizar último mensaje del chat
  await supabase
    .from('chats')
    .update({ ultimo_mensaje: texto, ultimo_mensaje_at: new Date().toISOString() })
    .eq('id', chat_id);

  return res.status(200).json({ ok: true, wamid });
};
