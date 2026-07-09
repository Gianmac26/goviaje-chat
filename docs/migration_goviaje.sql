-- GoViaje migration: run manually on production Supabase.
-- Adds bandeja bookkeeping (chats) and campaign tables on top of the
-- existing viajeros/tramites/mensajes/estado_tramite/tipo_visa schema.
-- Does NOT touch or drop numeros/contactos/chats(old)/agentes/etiquetas/
-- pedidos/campanas(old) if they still exist — drop those manually once
-- you've confirmed GoViaje no longer needs them.

-- Modifies an EXISTING production table (mensajes) — the sole approved
-- exception to "match these exact fields", requested by the user so the
-- webhook can deduplicate Meta's retried deliveries.
ALTER TABLE public.mensajes ADD COLUMN wamid TEXT UNIQUE;

CREATE TABLE public.chats (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    viajero_id UUID NOT NULL REFERENCES public.viajeros(id) ON DELETE CASCADE,
    tramite_activo_id UUID REFERENCES public.tramites(id) ON DELETE SET NULL,
    ultimo_mensaje TEXT,
    ultimo_mensaje_at TIMESTAMPTZ,
    no_leidos INT DEFAULT 0,
    ia_activa BOOLEAN DEFAULT true,
    ventana_expira_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE (viajero_id)
);
CREATE INDEX ON public.chats (viajero_id);

CREATE TABLE public.campanas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL,
    plantilla_nombre TEXT NOT NULL,
    plantilla_params JSONB,
    filtro_estado_tramite public.estado_tramite,
    filtro_tipo_visa public.tipo_visa,
    estado TEXT NOT NULL DEFAULT 'pendiente'
      CHECK (estado IN ('pendiente','procesando','completada','fallida')),
    total_destinatarios INT DEFAULT 0,
    enviados INT DEFAULT 0,
    fallidos INT DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT now(),
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ
);

CREATE TABLE public.campana_destinatarios (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    campana_id UUID NOT NULL REFERENCES public.campanas(id) ON DELETE CASCADE,
    viajero_id UUID REFERENCES public.viajeros(id) ON DELETE SET NULL,
    telefono TEXT NOT NULL,
    nombre TEXT,
    estado TEXT NOT NULL DEFAULT 'pendiente'
      CHECK (estado IN ('pendiente','enviado','fallido')),
    wamid TEXT,
    error TEXT,
    procesado_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX ON public.campana_destinatarios (campana_id, estado);

CREATE TABLE public.plantillas_hsm (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL,
    nombre_meta TEXT NOT NULL UNIQUE,
    texto_preview TEXT NOT NULL,
    idioma TEXT NOT NULL DEFAULT 'es',
    categoria TEXT NOT NULL DEFAULT 'MARKETING',
    activa BOOLEAN DEFAULT true
);

CREATE OR REPLACE FUNCTION increment_chat_unread(p_chat_id UUID)
RETURNS void AS $$
  UPDATE chats SET no_leidos = no_leidos + 1 WHERE id = p_chat_id;
$$ LANGUAGE sql;

CREATE OR REPLACE FUNCTION increment_campaign_counters(
  p_campana_id UUID, p_enviados INT, p_fallidos INT
) RETURNS void AS $$
  UPDATE campanas SET enviados = enviados + p_enviados, fallidos = fallidos + p_fallidos
  WHERE id = p_campana_id;
$$ LANGUAGE sql;
