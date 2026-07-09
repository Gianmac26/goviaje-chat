# GoViaje: migración de Sierra Azul (gas) a agencia de visas de turismo

## Contexto

La bandeja conversacional actual está construida para Sierra Azul (delivery de bidones de agua): `contactos`, `pedidos`, `chats` (1:1 con `contactos`), `agentes`, `etiquetas`, `campanas`. Se está reutilizando para GoViaje, una gestoría de visas de turismo.

Producción Supabase ya corre un esquema nuevo con **solo** `viajeros`, `tramites`, `mensajes` (pegado por el usuario). No existen `numeros`, `contactos`, `chats`, `agentes`, `etiquetas`, `campanas`, `campana_destinatarios`, `plantillas_hsm` ni `pedidos` bajo ese esquema.

## Decisiones confirmadas con el usuario

1. **`chats` se recrea** como tabla nueva (bookkeeping de bandeja), con `viajero_id` único y `tramite_activo_id`. **Una tarjeta de bandeja por viajero**, no por trámite.
2. **Se elimina** soporte multi-número (`numeros`/`numero_id`), Agentes (`agentes.js` + UI) y Etiquetas (`etiquetas.js` + UI de configuración). Un solo número de WhatsApp vía env var `META_PHONE_NUMBER_ID`.
3. **Se conservan y adaptan** Campañas Masivas (`campaign.js`, `campaign-worker.js`) y Estadísticas (`analytics.js`), ahora basados en `viajeros`/`tramites` en vez de `contactos`/`pedidos`. Las campañas deben poder filtrar destinatarios por `estado` de trámite (y opcionalmente `tipo_visa`).
4. **Se agrega `wamid TEXT UNIQUE` a `mensajes`** vía `ALTER TABLE` (única modificación a una de las tres tablas que el usuario definió con columnas exactas). Es la única forma de deduplicar reintentos del webhook de Meta — sin esta columna, un reenvío del mismo mensaje entrante crearía un `mensaje` duplicado. Aprobado explícitamente por el usuario tras señalarlo como limitación.

## Esquema de base de datos (migración a correr en Supabase)

Se entrega `docs/migration_goviaje.sql` con:

```sql
-- Modifica una tabla EXISTENTE de producción (mensajes) — única excepción
-- a "no tocar las tablas que llegaron con columnas exactas", aprobada
-- explícitamente por el usuario para poder deduplicar el webhook de Meta.
ALTER TABLE public.mensajes ADD COLUMN wamid TEXT UNIQUE;

-- Bandeja: una fila por viajero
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

-- Campañas: ya no dependen de numeros (single-number vía env var)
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
```

No se incluyen `agentes`, `etiquetas`, `numeros`, `contactos`, `pedidos`. El DROP de esas tablas viejas (si aún existen en producción) **no se automatiza**; queda a criterio manual del usuario, ejecutándolo él mismo cuando confirme que ya no las necesita.

## Resolución de "trámite activo" y alcance de mensajes

- `chats.tramite_activo_id` es la fuente de verdad de qué trámite se muestra en la tarjeta (`tipo_visa`, `numero_pasaporte`, `estado`, `fecha_cita`).
- Viajero nuevo sin trámite (primer contacto por WhatsApp): se crea automáticamente un trámite con `estado='Contacto Inicial'` y `tipo_visa` por defecto (primer valor del enum), editable después desde el panel de Trámites.
- Cuando desde el panel de Trámites se crea un trámite nuevo para un viajero que ya tenía chat, `chats.tramite_activo_id` se actualiza a ese trámite nuevo.
- **La ventana de chat muestra TODOS los mensajes del viajero**, no solo los del trámite activo — es una sola conversación de WhatsApp aunque internamente haya varios trámites históricos. `messages.js` resuelve `viajero_id` desde el chat, obtiene todos los `tramites.id` de ese viajero, y consulta `mensajes` con `tramite_id IN (...)` ordenado por `enviado_at`.
- Los mensajes entrantes/salientes nuevos siempre se insertan con el `tramite_id` = `tramite_activo_id` vigente al momento del envío.
- **Idempotencia del webhook:** cada mensaje entrante se inserta con `wamid = msg.id` (el id de mensaje de Meta). Gracias al `UNIQUE` en `mensajes.wamid`, un reintento del webhook con el mismo `wamid` falla el insert (violación de unicidad) y el código lo trata como "ya existe" — no reintenta ni incrementa `no_leidos` de nuevo, igual que el comportamiento original de Sierra Azul.

## Cambios en `api/`

| Archivo | Cambio |
|---|---|
| `chats.js` | Lee `chats` con join a `viajeros` (nombre, apellido, telefono) y `tramites` (via `tramite_activo_id`: tipo_visa, numero_pasaporte, estado, fecha_cita). PATCH sigue actualizando `no_leidos`/`ia_activa`; se quitan `agente_id`/`etiqueta_id`. |
| `pedidos.js` → **renombrado `tramites.js`** | CRUD de `tramites`. GET admite filtro `estado`, `tipo_visa`, `periodo`, búsqueda de viajero (nombre/apellido/teléfono). POST crea trámite (y viajero si no existe) y actualiza `chats.tramite_activo_id`. PATCH actualiza `estado`/`fecha_cita`/`notas_internas`/`numero_pasaporte`/`tipo_visa`. |
| `messages.js` | Recibe `chat_id`; resuelve `viajero_id` → todos los `tramite_id` del viajero → `mensajes` filtrados por esos ids. Columnas nuevas: `remitente`, `contenido` (reemplaza `direccion`/`texto`/`enviado_por_ia`/`leido`). |
| `send.js` | Recibe `chat_id`; resuelve viajero + `tramite_activo_id`; inserta en `mensajes` (`remitente:'agente'`, `wamid` de la respuesta de Meta); llama Meta API con `META_PHONE_NUMBER_ID` (env var, ya no `numeros`). |
| `webhook.js` | Upsert `viajeros` por teléfono; upsert `chats` por `viajero_id`; crea trámite inicial si no existe `tramite_activo_id`; inserta `mensajes` (`remitente:'viajero'`, `tramite_id = tramite_activo_id`, `wamid = msg.id` para idempotencia); incrementa `no_leidos` solo si el insert no fue un duplicado. |
| `analytics.js` | Reescrito sin `numero_id`/`contactos`/`etiquetas`. Sección "mensajes": total chats, chats con/sin IA, entrantes/salientes (via `mensajes.tramite_id` → `tramites.viajero_id` → `chats`). Sección "trámites" (reemplaza "ventas", que no aplica sin monto): conteo por `estado`, conteo por `tipo_visa`, próximas citas (`fecha_cita` en el período), top viajeros por cantidad de trámites. |
| `campaign.js` | POST acepta `nombre`, `plantilla_nombre`, `plantilla_params`, y **o** `destinatarios` explícitos (CSV) **o** un filtro (`filtro_estado_tramite` y/o `filtro_tipo_visa`) que resuelve destinatarios consultando `tramites` JOIN `viajeros`. Inserta en `campana_destinatarios` con `viajero_id`. |
| `campaign-worker.js` | Misma lógica de batches vía cron; usa `META_PHONE_NUMBER_ID` (env var) en vez de `numeros`. |
| `agentes.js`, `etiquetas.js` | **Eliminados.** |

## Cambios en `index.html`

- Título/branding: "Sierra Azul" → "GoViaje".
- Tarjetas de bandeja: avatar con iniciales de `nombre`+`apellido`, nombre completo, badge `tipo_visa`, `numero_pasaporte`, chip de color por `estado` (mapa de color para los 7 valores del enum).
- Panel "Pedidos" → **"Trámites"**: filtro por los 7 estados del enum (reemplaza pendiente/en_ruta/entregado/cancelado), buscador de viajero, formulario con `tipo_visa` (select, 3 opciones), `numero_pasaporte`, `fecha_cita` (date input), `notas_internas`.
- Panel Analytics: sección "Trámites" (por estado / por tipo de visa / próximas citas / top viajeros) reemplaza la sección "Ventas" (bidones/soles, no aplica).
- Panel Campañas: selector de destinatarios gana una opción "Filtrar por estado de trámite" (dropdown 7 estados, + opcional tipo de visa) además de CSV/existentes.
- Se elimina: nav, paneles y modales de Agentes y de configuración de Etiquetas; ya no hay selector de agente/etiqueta en la ventana de chat.
- Terminología general en la UI: "cliente(s)" → "viajero(s)".

## Fuera de alcance

- Autenticación (si existe, no se toca).
- Estilos generales no relacionados a las secciones afectadas.
- Borrado automático de tablas viejas en producción — se entrega el SQL de creación, el DROP queda manual.
