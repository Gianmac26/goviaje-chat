const crypto = require('crypto');
const supabase = require('./_supabase');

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

    // Validar X-Hub-Signature-256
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
    const phoneNumberId = value.metadata?.phone_number_id;
    const messages = value.messages || [];
    const contacts = value.contacts || [];

    if (messages.length === 0) return res.status(200).end();

    // Buscar numero_id en DB
    const { data: numero } = await supabase
      .from('numeros')
      .select('id')
      .eq('phone_number_id', phoneNumberId)
      .single();

    if (!numero) return res.status(200).end(); // número no registrado, ignorar

    for (const msg of messages) {
      if (msg.type !== 'text') continue;

      const telefono = msg.from;
      const contactInfo = contacts.find(c => c.wa_id === telefono);
      const nombre = contactInfo?.profile?.name || telefono;
      const avatar = nombre.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
      const texto = msg.text?.body || '';
      const wamid = msg.id;
      const enviadoAt = new Date(parseInt(msg.timestamp) * 1000).toISOString();

      // Upsert contacto
      const { data: contacto, error: contactoError } = await supabase
        .from('contactos')
        .upsert(
          { numero_id: numero.id, telefono, nombre, avatar },
          { onConflict: 'numero_id,telefono' }
        )
        .select('id')
        .single();
      if (contactoError || !contacto) continue; // skip this message, return 200 at end

      // Upsert chat (UNIQUE contacto_id)
      const ventanaExpiraAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const { data: chat, error: chatError } = await supabase
        .from('chats')
        .upsert(
          {
            contacto_id: contacto.id,
            ultimo_mensaje: texto,
            ultimo_mensaje_at: enviadoAt,
            ventana_expira_at: ventanaExpiraAt,
          },
          { onConflict: 'contacto_id', ignoreDuplicates: false }
        )
        .select('id, no_leidos')
        .single();
      if (chatError || !chat) continue; // skip this message

      // Insert mensaje idempotente
      const { error: insertError } = await supabase
        .from('mensajes')
        .insert({
          chat_id: chat.id,
          wamid,
          direccion: 'entrante',
          texto,
          enviado_at: enviadoAt,
        });

      // Solo incrementar no_leidos si el mensaje es nuevo (no duplicado)
      if (!insertError) {
        await supabase.rpc('increment_chat_unread', { p_chat_id: chat.id });
        await supabase
          .from('chats')
          .update({ ultimo_mensaje: texto, ultimo_mensaje_at: enviadoAt, ventana_expira_at: ventanaExpiraAt })
          .eq('id', chat.id);
      }
    }

    return res.status(200).end();
  }

  return res.status(405).end();
}

// Desactivar body parser de Vercel para acceder al raw body (HMAC requiere el body sin parsear)
handler.config = { api: { bodyParser: false } };
module.exports = handler;
