const crypto = require('crypto');
const supabase = require('./_supabase');
const { ESTADO_INICIAL, TIPO_VISA_DEFAULT } = require('./_lib/constants');

async function getRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  // GET: verificación de Meta al configurar el webhook
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && token === process.env.META_WEBHOOK_VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).end();
  }

  // POST: mensajes entrantes
  if (req.method === 'POST') {
    const rawBody = await getRawBody(req);

    const sig = req.headers['x-hub-signature-256'];
    const expected = 'sha256=' + crypto
      .createHmac('sha256', process.env.META_APP_SECRET)
      .update(rawBody)
      .digest('hex');
    if (!sig || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return res.status(403).end();
    }

    let body;
    try { body = JSON.parse(rawBody.toString()); }
    catch { return res.status(400).end(); }

    const change = body.entry?.[0]?.changes?.[0];
    if (change?.field !== 'messages') return res.status(200).end();

    const value = change.value;
    const messages = value.messages || [];
    const contacts = value.contacts || [];

    if (messages.length === 0) return res.status(200).end();

    for (const msg of messages) {
      if (msg.type !== 'text') continue;

      const telefono = msg.from;
      const contactInfo = contacts.find(c => c.wa_id === telefono);
      const nombreCompleto = contactInfo?.profile?.name || telefono;
      const [nombre, ...resto] = nombreCompleto.trim().split(/\s+/);
      const apellido = resto.length > 0 ? resto.join(' ') : null;
      const texto = msg.text?.body || '';
      const enviadoAt = new Date(parseInt(msg.timestamp) * 1000).toISOString();

      // Upsert viajero (no pisar apellido con null si no vino en el profile)
      const viajeroPayload = { telefono, nombre: nombre || telefono };
      if (apellido) viajeroPayload.apellido = apellido;
      const { data: viajero, error: viajeroError } = await supabase
        .from('viajeros')
        .upsert(viajeroPayload, { onConflict: 'telefono' })
        .select('id')
        .single();
      if (viajeroError || !viajero) continue;

      // Buscar chat existente para no perder su tramite_activo_id
      const { data: chatExistente } = await supabase
        .from('chats')
        .select('id, tramite_activo_id')
        .eq('viajero_id', viajero.id)
        .maybeSingle();

      let tramiteActivoId = chatExistente?.tramite_activo_id || null;

      if (!tramiteActivoId) {
        const { data: tramite, error: tramiteError } = await supabase
          .from('tramites')
          .insert({ viajero_id: viajero.id, tipo_visa: TIPO_VISA_DEFAULT, estado: ESTADO_INICIAL })
          .select('id')
          .single();
        if (tramiteError || !tramite) continue;
        tramiteActivoId = tramite.id;
      }

      const ventanaExpiraAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const { data: chat, error: chatError } = await supabase
        .from('chats')
        .upsert(
          {
            viajero_id: viajero.id,
            tramite_activo_id: tramiteActivoId,
            ultimo_mensaje: texto,
            ultimo_mensaje_at: enviadoAt,
            ventana_expira_at: ventanaExpiraAt,
          },
          { onConflict: 'viajero_id' }
        )
        .select('id')
        .single();
      if (chatError || !chat) continue;

      const { error: insertError } = await supabase
        .from('mensajes')
        .insert({
          tramite_id: tramiteActivoId,
          remitente: 'viajero',
          contenido: texto,
          wamid: msg.id,
          created_at: enviadoAt,
        });

      // insertError.code === '23505' means this wamid already exists (Meta
      // retried a delivery) — skip incrementing unread for the duplicate.
      if (!insertError) {
        await supabase.rpc('increment_chat_unread', { p_chat_id: chat.id });
      } else if (insertError.code !== '23505') {
        console.error('Error insertando mensaje:', insertError.message);
      }
    }

    return res.status(200).end();
  }

  return res.status(405).end();
}

handler.config = { api: { bodyParser: false } };
module.exports = handler;
