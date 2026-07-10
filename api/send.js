const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).end();

  const { chat_id, texto, remitente } = req.body;
  if (!chat_id || !texto) return res.status(400).json({ error: 'chat_id and texto required' });

  const { data: chat, error: chatErr } = await supabase
    .from('chats')
    .select('id, tramite_activo_id, viajero:viajeros(telefono)')
    .eq('id', chat_id)
    .single();

  if (chatErr || !chat) return res.status(404).json({ error: 'chat not found' });
  if (!chat.tramite_activo_id) return res.status(409).json({ error: 'chat sin trámite activo' });

  const phoneNumberId = process.env.META_PHONE_NUMBER_ID;
  const to = chat.viajero.telefono;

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

  const { data: mensaje, error: mensajeError } = await supabase
    .from('mensajes')
    .insert({
      tramite_id: chat.tramite_activo_id,
      remitente: remitente || 'agente',
      contenido: texto,
      wamid,
    })
    .select('id, created_at')
    .single();
  if (mensajeError) {
    console.error('Error guardando mensaje saliente (el envío a WhatsApp ya se realizó):', mensajeError.message);
  }

  const { error: chatUpdateError } = await supabase
    .from('chats')
    .update({ ultimo_mensaje: texto, ultimo_mensaje_at: new Date().toISOString() })
    .eq('id', chat_id);
  if (chatUpdateError) {
    console.error('Error actualizando chats.ultimo_mensaje:', chatUpdateError.message);
  }

  return res.status(200).json({ ok: true, wamid, message: mensaje });
};
