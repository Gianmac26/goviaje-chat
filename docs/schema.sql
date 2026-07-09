-- NÚMEROS WHATSAPP
CREATE TABLE numeros (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number_id  TEXT NOT NULL UNIQUE,
  display_name     TEXT NOT NULL,
  numero_display   TEXT NOT NULL,
  activo           BOOLEAN DEFAULT true,
  created_at       TIMESTAMPTZ DEFAULT NOW()
);

-- ETIQUETAS CONFIGURABLES
CREATE TABLE etiquetas (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  numero_id  UUID REFERENCES numeros(id) ON DELETE CASCADE,
  nombre     TEXT NOT NULL,
  color_hex  TEXT NOT NULL DEFAULT '#004a7c',
  orden      INT DEFAULT 0
);

-- AGENTES
CREATE TABLE agentes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  numero_id  UUID REFERENCES numeros(id) ON DELETE CASCADE,
  nombre     TEXT NOT NULL,
  email      TEXT UNIQUE,
  avatar     TEXT,
  rol        TEXT NOT NULL DEFAULT 'agente'
               CHECK (rol IN ('admin', 'supervisor', 'agente')),
  activo     BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- CONTACTOS
CREATE TABLE contactos (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  numero_id   UUID NOT NULL REFERENCES numeros(id),
  telefono    TEXT NOT NULL,
  nombre      TEXT NOT NULL,
  avatar      TEXT,
  notas       TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (numero_id, telefono)
);

-- CHATS (un chat por contacto)
CREATE TABLE chats (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contacto_id       UUID NOT NULL REFERENCES contactos(id) ON DELETE CASCADE,
  agente_id         UUID REFERENCES agentes(id) ON DELETE SET NULL,
  etiqueta_id       UUID REFERENCES etiquetas(id) ON DELETE SET NULL,
  ultimo_mensaje    TEXT,
  ultimo_mensaje_at TIMESTAMPTZ,
  no_leidos         INT DEFAULT 0,
  ia_activa         BOOLEAN DEFAULT true,
  ventana_expira_at TIMESTAMPTZ,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (contacto_id)
);

-- MENSAJES
CREATE TABLE mensajes (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id        UUID NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  wamid          TEXT UNIQUE,
  direccion      TEXT NOT NULL CHECK (direccion IN ('entrante', 'saliente')),
  texto          TEXT NOT NULL,
  enviado_por_ia BOOLEAN DEFAULT false,
  agente_id      UUID REFERENCES agentes(id) ON DELETE SET NULL,
  leido          BOOLEAN DEFAULT false,
  enviado_at     TIMESTAMPTZ DEFAULT NOW()
);

-- PEDIDOS
CREATE TABLE pedidos (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contacto_id UUID NOT NULL REFERENCES contactos(id),
  chat_id     UUID REFERENCES chats(id) ON DELETE SET NULL,
  cantidad    INT NOT NULL DEFAULT 1,
  direccion   TEXT,
  notas       TEXT,
  estado      TEXT NOT NULL DEFAULT 'pendiente'
                CHECK (estado IN ('pendiente','en_ruta','entregado','cancelado')),
  total_soles NUMERIC(8,2),
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- CAMPAÑAS
CREATE TABLE campanas (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  numero_id           UUID NOT NULL REFERENCES numeros(id),
  nombre              TEXT NOT NULL,
  plantilla_nombre    TEXT NOT NULL,
  plantilla_params    JSONB,
  estado              TEXT NOT NULL DEFAULT 'pendiente'
                        CHECK (estado IN ('pendiente','procesando','completada','fallida')),
  total_destinatarios INT DEFAULT 0,
  enviados            INT DEFAULT 0,
  fallidos            INT DEFAULT 0,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  started_at          TIMESTAMPTZ,
  completed_at        TIMESTAMPTZ
);

-- COLA DE DESTINATARIOS
CREATE TABLE campana_destinatarios (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campana_id   UUID NOT NULL REFERENCES campanas(id) ON DELETE CASCADE,
  telefono     TEXT NOT NULL,
  nombre       TEXT,
  contacto_id  UUID REFERENCES contactos(id) ON DELETE SET NULL,
  estado       TEXT NOT NULL DEFAULT 'pendiente'
                 CHECK (estado IN ('pendiente','enviado','fallido')),
  wamid        TEXT,
  error        TEXT,
  procesado_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

-- PLANTILLAS HSM
CREATE TABLE plantillas_hsm (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  numero_id     UUID NOT NULL REFERENCES numeros(id) ON DELETE CASCADE,
  nombre        TEXT NOT NULL,
  nombre_meta   TEXT NOT NULL,
  texto_preview TEXT NOT NULL,
  idioma        TEXT NOT NULL DEFAULT 'es',
  categoria     TEXT NOT NULL DEFAULT 'MARKETING',
  activa        BOOLEAN DEFAULT true,
  UNIQUE (numero_id, nombre_meta)
);

-- ÍNDICES
CREATE INDEX ON mensajes (chat_id, enviado_at DESC);
CREATE INDEX ON chats (contacto_id);
CREATE INDEX ON campana_destinatarios (campana_id, estado);
CREATE INDEX ON pedidos (contacto_id, created_at DESC);

-- Atomic increment for chat unread counter
CREATE OR REPLACE FUNCTION increment_chat_unread(p_chat_id UUID)
RETURNS void AS $$
  UPDATE chats SET no_leidos = no_leidos + 1 WHERE id = p_chat_id;
$$ LANGUAGE sql;

-- Atomic increment for campaign sent/failed counters
CREATE OR REPLACE FUNCTION increment_campaign_counters(
  p_campana_id UUID,
  p_enviados INT,
  p_fallidos INT
) RETURNS void AS $$
  UPDATE campanas
  SET enviados = enviados + p_enviados,
      fallidos = fallidos + p_fallidos
  WHERE id = p_campana_id;
$$ LANGUAGE sql;
