-- GoViaje — esquema completo (viajeros/tramites/mensajes = producción,
-- el resto se agrega vía docs/migration_goviaje.sql)

CREATE TABLE public.viajeros (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL,
    apellido TEXT,
    email TEXT UNIQUE,
    telefono TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TYPE public.estado_tramite AS ENUM (
    'Contacto Inicial',
    'Recopilando Documentos',
    'Solicitud Enviada',
    'Cita Agendada',
    'En Resolución',
    'Aprobado',
    'Rechazado'
);

CREATE TYPE public.tipo_visa AS ENUM (
    'EE.UU. Turismo/Negocios (B1/B2)',
    'Canadá (Visitor Visa)',
    'México (Visa de Turista)'
);

CREATE TABLE public.tramites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    viajero_id UUID REFERENCES public.viajeros(id) ON DELETE CASCADE,
    numero_pasaporte TEXT,
    tipo_visa public.tipo_visa NOT NULL,
    estado public.estado_tramite DEFAULT 'Contacto Inicial',
    fecha_cita DATE,
    notas_internas TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE public.mensajes (
    id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
    tramite_id UUID REFERENCES public.tramites(id) ON DELETE CASCADE,
    remitente TEXT NOT NULL,
    contenido TEXT NOT NULL,
    wamid TEXT UNIQUE,
    created_at TIMESTAMPTZ DEFAULT now()
);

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

CREATE TABLE public.plantillas_hsm (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nombre TEXT NOT NULL,
    nombre_meta TEXT NOT NULL UNIQUE,
    texto_preview TEXT NOT NULL,
    idioma TEXT NOT NULL DEFAULT 'es',
    categoria TEXT NOT NULL DEFAULT 'MARKETING',
    activa BOOLEAN DEFAULT true
);

CREATE INDEX ON public.mensajes (tramite_id, created_at DESC);
CREATE INDEX ON public.tramites (viajero_id);
CREATE INDEX ON public.chats (viajero_id);
CREATE INDEX ON public.campana_destinatarios (campana_id, estado);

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
