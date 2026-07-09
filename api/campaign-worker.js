const supabase = require('./_supabase');

const BATCH_SIZE = 20;
const DELAY_MS = 50;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  // Vercel Cron invoca con GET
  if (req.method !== 'GET') return res.status(405).end();

  // Tomar la primera campaña pendiente o procesando
  const { data: campana } = await supabase
    .from('campanas')
    .select('id, numero_id, plantilla_nombre, plantilla_params, estado, started_at')
    .in('estado', ['pendiente', 'procesando'])
    .order('created_at', { ascending: true })
    .limit(1)
    .single();

  if (!campana) return res.status(200).json({ ok: true, message: 'no pending' });

  // Marcar como procesando
  const updateFields = { estado: 'procesando' };
  if (campana.estado === 'pendiente') {
    updateFields.started_at = new Date().toISOString();
  }
  await supabase.from('campanas').update(updateFields).eq('id', campana.id);

  // Obtener phone_number_id del número
  const { data: numero } = await supabase
    .from('numeros')
    .select('phone_number_id')
    .eq('id', campana.numero_id)
    .single();

  if (!numero) return res.status(500).json({ error: 'numero not found for campaign' });

  // Tomar siguiente batch de pendientes
  const { data: destinatarios } = await supabase
    .from('campana_destinatarios')
    .select('id, telefono, nombre')
    .eq('campana_id', campana.id)
    .eq('estado', 'pendiente')
    .order('created_at', { ascending: true })
    .limit(BATCH_SIZE);

  if (!destinatarios || destinatarios.length === 0) {
    // No quedan pendientes → completar campaña
    await supabase.from('campanas').update({ estado: 'completada', completed_at: new Date().toISOString() }).eq('id', campana.id);
    return res.status(200).json({ ok: true, message: 'campaign completed' });
  }

  let enviados = 0;
  let fallidos = 0;

  for (let i = 0; i < destinatarios.length; i++) {
    const dest = destinatarios[i];
    try {
      // Construir componentes del template con parámetros
      const params = campana.plantilla_params || {};
      const components = Object.keys(params).length > 0
        ? [{ type: 'body', parameters: Object.values(params).map(v => ({ type: 'text', text: String(v) })) }]
        : [];

      const metaRes = await fetch(
        `https://graph.facebook.com/v19.0/${numero.phone_number_id}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${process.env.META_ACCESS_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: dest.telefono,
            type: 'template',
            template: {
              name: campana.plantilla_nombre,
              language: { code: 'es' },
              components,
            },
          }),
        }
      );

      if (metaRes.ok) {
        const data = await metaRes.json();
        const wamid = data.messages?.[0]?.id || null;
        await supabase.from('campana_destinatarios').update({ estado: 'enviado', wamid, procesado_at: new Date().toISOString() }).eq('id', dest.id);
        enviados++;
      } else {
        const err = await metaRes.json();
        await supabase.from('campana_destinatarios').update({ estado: 'fallido', error: JSON.stringify(err), procesado_at: new Date().toISOString() }).eq('id', dest.id);
        fallidos++;
      }
    } catch (e) {
      await supabase.from('campana_destinatarios').update({ estado: 'fallido', error: e.message, procesado_at: new Date().toISOString() }).eq('id', dest.id);
      fallidos++;
    }

    if (i < destinatarios.length - 1) await sleep(DELAY_MS);
  }

  // Actualizar contadores en la campaña
  await supabase.rpc('increment_campaign_counters', {
    p_campana_id: campana.id,
    p_enviados: enviados,
    p_fallidos: fallidos,
  });

  // Check if campaign is fully completed
  const { count } = await supabase
    .from('campana_destinatarios')
    .select('*', { count: 'exact', head: true })
    .eq('campana_id', campana.id)
    .eq('estado', 'pendiente');

  if (count !== null && count === 0) {
    await supabase.from('campanas').update({
      estado: 'completada',
      completed_at: new Date().toISOString(),
    }).eq('id', campana.id);
  }

  return res.status(200).json({ ok: true, procesados: enviados + fallidos, enviados, fallidos });
};
