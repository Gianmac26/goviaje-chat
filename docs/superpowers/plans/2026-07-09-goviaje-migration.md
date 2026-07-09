# GoViaje Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate the Sierra Azul (gas delivery) inbox codebase to GoViaje (visa gestoría): rename `pedidos`→`tramites` and `contactos`/"clientes"→`viajeros`, adapt the DB layer to the new production Supabase schema, and keep Campañas Masivas + Analytics working against the new entities.

**Architecture:** A new `chats` table (one row per `viajero`, holding inbox bookkeeping and a `tramite_activo_id` pointer) bridges the old chat-centric UI to the new `viajeros`/`tramites`/`mensajes` schema. `agentes` and `etiquetas` (and multi-number support) are removed since they have no home in the new schema. `campanas`/`campana_destinatarios`/`plantillas_hsm` are kept and adapted to target `viajeros`, with campaigns now able to filter recipients by `tramites.estado`/`tipo_visa`.

**Tech Stack:** Vercel serverless functions (`api/*.js`, Node.js CommonJS), `@supabase/supabase-js`, a single static `index.html` (Tailwind CDN + vanilla JS, no build step), Meta WhatsApp Cloud API.

## Global Constraints

- Exact columns for `viajeros`, `tramites`, `mensajes` must match the production schema the user provided verbatim — do not add/rename/remove columns on those three tables. `estado_tramite` enum values (exactly, in order): `Contacto Inicial`, `Recopilando Documentos`, `Solicitud Enviada`, `Cita Agendada`, `En Resolución`, `Aprobado`, `Rechazado`. `tipo_visa` enum values (exactly, in order): `EE.UU. Turismo/Negocios (B1/B2)`, `Canadá (Visitor Visa)`, `México (Visa de Turista)`.
- `mensajes` gets one column added beyond the user's original exact-match list: `wamid TEXT UNIQUE`, added via `ALTER TABLE` in Task 1. This is the sole approved exception to "match these exact fields" — the user explicitly asked for it after this plan flagged webhook-retry duplication as a risk. Every other column on `viajeros`/`tramites`/`mensajes` must still match verbatim.
- No multi-number support: use env var `META_PHONE_NUMBER_ID` everywhere the old code used `numeros.phone_number_id`.
- `agentes.js`, `etiquetas.js`, and their UI panels/modals are deleted, not adapted.
- `campaign.js`, `campaign-worker.js`, `analytics.js` are kept and adapted, not deleted.
- No automated test framework exists in this repo (`package.json` has zero `devDependencies`) and there are no reachable Supabase/Meta credentials in the dev environment. Verification per task therefore uses: (1) `node -c <file>` syntax check on every created/modified `.js` file, (2) real `node --test` unit tests only for the pure-logic module in Task 2, (3) a documented manual curl/browser checklist (Task 19) for the user to run once `docs/migration_goviaje.sql` is applied and env vars are set. Do not claim a handler "works" beyond what `node -c` and code review can confirm.
- Follow existing code style: CommonJS (`require`/`module.exports`), no semicolons omitted, 2-space indent, template literals for HTML strings in `index.html` (matches current file).

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `docs/migration_goviaje.sql` | create | SQL for the user to run manually on production Supabase (new `chats`, `campanas`, `campana_destinatarios`, `plantillas_hsm` tables + RPC functions). |
| `docs/schema.sql` | modify | Rewritten to document the *full* resulting schema (source-of-truth doc, mirrors the migration). |
| `docs/seed.sql` | modify | Rewritten with GoViaje-appropriate seed data (plantillas HSM, no `numeros`/`agentes`/`etiquetas` seeds). |
| `api/_lib/constants.js` | create | Pure logic: `ESTADOS_TRAMITE`, `TIPOS_VISA`, defaults, validators. Shared by `tramites.js`, `webhook.js`, `analytics.js`, `campaign.js`. |
| `api/_lib/constants.test.js` | create | `node --test` unit tests for the above. |
| `api/chats.js` | modify | Bandeja: list chats joined to `viajeros` + active `tramite`; PATCH `no_leidos`/`ia_activa`. |
| `api/tramites.js` | create | Replaces `api/pedidos.js`. CRUD on `tramites`, creates/upserts `viajeros`, maintains `chats.tramite_activo_id`. |
| `api/pedidos.js` | delete | Superseded by `api/tramites.js`. |
| `api/messages.js` | modify | Returns all `mensajes` for a viajero (across all their `tramites`), given a `chat_id`. |
| `api/send.js` | modify | Sends outbound WhatsApp message, inserts into `mensajes` against `tramite_activo_id`. |
| `api/webhook.js` | modify | Upserts `viajeros`/`chats`, auto-creates an initial `tramite` when needed, inserts inbound `mensajes`. |
| `api/agentes.js` | delete | Feature removed (no `agentes` table in new schema). |
| `api/etiquetas.js` | delete | Feature removed (no `etiquetas` table in new schema). |
| `api/analytics.js` | modify | Stats rewritten around `tramites`/`viajeros` instead of `pedidos`/`contactos`/`etiquetas`. |
| `api/campaign.js` | modify | Accepts explicit `destinatarios` and/or `filtro_estado_tramite`/`filtro_tipo_visa`. |
| `api/campaign-worker.js` | modify | Same batch-send logic, uses `META_PHONE_NUMBER_ID` instead of `numeros`. |
| `package.json` | modify | Adds `"test": "node --test api/_lib"` script. |
| `index.html` | modify | Branding, inbox cards, chat window, Trámites panel (replaces Pedidos), Analytics panel, Campaign modal, removal of Agentes/Config panels. |

---

## Task 1: SQL migration + schema docs

**Files:**
- Create: `docs/migration_goviaje.sql`
- Modify: `docs/schema.sql`
- Modify: `docs/seed.sql`

**Interfaces:**
- Produces: the exact table/column names every later backend task queries against (`mensajes.wamid`; `chats.viajero_id`, `chats.tramite_activo_id`, `chats.ultimo_mensaje`, `chats.ultimo_mensaje_at`, `chats.no_leidos`, `chats.ia_activa`, `chats.ventana_expira_at`; `campanas.filtro_estado_tramite`, `campanas.filtro_tipo_visa`; `campana_destinatarios.viajero_id`; RPC `increment_chat_unread(p_chat_id)`, RPC `increment_campaign_counters(p_campana_id, p_enviados, p_fallidos)`).

- [ ] **Step 1: Write `docs/migration_goviaje.sql`**

```sql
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
```

- [ ] **Step 2: Rewrite `docs/schema.sql`**

Replace the entire file with:

```sql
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
```

- [ ] **Step 3: Rewrite `docs/seed.sql`**

Replace the entire file with:

```sql
-- Plantillas HSM iniciales para GoViaje
INSERT INTO plantillas_hsm (nombre, nombre_meta, texto_preview) VALUES
  ('Bienvenida', 'goviaje_bienvenida',
   'Hola {{1}}, gracias por contactar a GoViaje. Cuéntanos a qué país deseas viajar y te ayudamos con tu trámite de visa.'),
  ('Documentos pendientes', 'goviaje_documentos_pendientes',
   'Hola {{1}}, para avanzar con tu trámite de visa {{2}} nos falta que envíes: {{3}}. ¿Puedes enviarlo hoy?'),
  ('Recordatorio de cita', 'goviaje_recordatorio_cita',
   'Hola {{1}}, te recordamos tu cita para la visa {{2}} el {{3}}. Llega 15 minutos antes con tus documentos originales.'),
  ('Resultado de trámite', 'goviaje_resultado_tramite',
   'Hola {{1}}, tenemos una actualización sobre tu trámite de visa {{2}}: {{3}}. Escríbenos si tienes dudas.');
```

- [ ] **Step 4: Verify SQL against the spec checklist**

Manually re-read `docs/migration_goviaje.sql` and `docs/schema.sql` against `docs/superpowers/specs/2026-07-08-goviaje-migration-design.md` §"Esquema de base de datos": confirm `chats` has `viajero_id UNIQUE` + `tramite_activo_id`, `campanas` has `filtro_estado_tramite`/`filtro_tipo_visa`, `campana_destinatarios` has `viajero_id` (not `contacto_id`), and `mensajes` gains `wamid TEXT UNIQUE` via `ALTER TABLE` (the one approved exception to the exact-fields rule). No automated check possible (no local Postgres) — this is a manual read-back.

- [ ] **Step 5: Commit**

```bash
git add docs/migration_goviaje.sql docs/schema.sql docs/seed.sql
git commit -m "docs: add GoViaje migration SQL and update schema/seed docs"
```

---

## Task 2: Shared constants module (`api/_lib/constants.js`)

**Files:**
- Create: `api/_lib/constants.js`
- Test: `api/_lib/constants.test.js`

**Interfaces:**
- Produces: `ESTADOS_TRAMITE` (string[]), `TIPOS_VISA` (string[]), `ESTADO_INICIAL` (string), `TIPO_VISA_DEFAULT` (string), `isEstadoValido(v)` (boolean), `isTipoVisaValido(v)` (boolean). Consumed by Tasks 4, 7, 9, 10.

- [ ] **Step 1: Write the failing test**

```js
// api/_lib/constants.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ESTADOS_TRAMITE,
  TIPOS_VISA,
  ESTADO_INICIAL,
  TIPO_VISA_DEFAULT,
  isEstadoValido,
  isTipoVisaValido,
} = require('./constants');

test('ESTADOS_TRAMITE has the 7 production enum values in order', () => {
  assert.deepEqual(ESTADOS_TRAMITE, [
    'Contacto Inicial',
    'Recopilando Documentos',
    'Solicitud Enviada',
    'Cita Agendada',
    'En Resolución',
    'Aprobado',
    'Rechazado',
  ]);
});

test('TIPOS_VISA has the 3 production enum values in order', () => {
  assert.deepEqual(TIPOS_VISA, [
    'EE.UU. Turismo/Negocios (B1/B2)',
    'Canadá (Visitor Visa)',
    'México (Visa de Turista)',
  ]);
});

test('ESTADO_INICIAL and TIPO_VISA_DEFAULT are the first list entries', () => {
  assert.equal(ESTADO_INICIAL, ESTADOS_TRAMITE[0]);
  assert.equal(TIPO_VISA_DEFAULT, TIPOS_VISA[0]);
});

test('isEstadoValido accepts valid values and rejects garbage', () => {
  assert.equal(isEstadoValido('Aprobado'), true);
  assert.equal(isEstadoValido('aprobado'), false);
  assert.equal(isEstadoValido('pendiente'), false);
  assert.equal(isEstadoValido(undefined), false);
});

test('isTipoVisaValido accepts valid values and rejects garbage', () => {
  assert.equal(isTipoVisaValido('Canadá (Visitor Visa)'), true);
  assert.equal(isTipoVisaValido('Canada'), false);
  assert.equal(isTipoVisaValido(''), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test api/_lib/constants.test.js`
Expected: FAIL — `Cannot find module './constants'`

- [ ] **Step 3: Write the implementation**

```js
// api/_lib/constants.js
const ESTADOS_TRAMITE = [
  'Contacto Inicial',
  'Recopilando Documentos',
  'Solicitud Enviada',
  'Cita Agendada',
  'En Resolución',
  'Aprobado',
  'Rechazado',
];

const TIPOS_VISA = [
  'EE.UU. Turismo/Negocios (B1/B2)',
  'Canadá (Visitor Visa)',
  'México (Visa de Turista)',
];

const ESTADO_INICIAL = ESTADOS_TRAMITE[0];
const TIPO_VISA_DEFAULT = TIPOS_VISA[0];

function isEstadoValido(v) {
  return ESTADOS_TRAMITE.includes(v);
}

function isTipoVisaValido(v) {
  return TIPOS_VISA.includes(v);
}

module.exports = {
  ESTADOS_TRAMITE,
  TIPOS_VISA,
  ESTADO_INICIAL,
  TIPO_VISA_DEFAULT,
  isEstadoValido,
  isTipoVisaValido,
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test api/_lib/constants.test.js`
Expected: PASS — 5 tests, 0 failures

- [ ] **Step 5: Commit**

```bash
git add api/_lib/constants.js api/_lib/constants.test.js
git commit -m "feat: add shared estado/tipo_visa constants with tests"
```

---

## Task 3: Rewrite `api/chats.js`

**Files:**
- Modify: `api/chats.js` (full rewrite, currently 37 lines)

**Interfaces:**
- Consumes: Supabase tables `chats`, `viajeros`, `tramites` (from Task 1's migration).
- Produces: `GET /api/chats` → array of `{ id, ia_activa, no_leidos, ultimo_mensaje, ultimo_mensaje_at, ventana_expira_at, tramite_activo_id, viajero: {id, nombre, apellido, telefono, email}, tramite: {id, tipo_visa, numero_pasaporte, estado, fecha_cita} | null }`. `PATCH /api/chats` body `{id, no_leidos?, ia_activa?}`. Consumed by Task 15 (`loadInitialData`).

- [ ] **Step 1: Write the file**

```js
const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'PATCH') {
    const { id, no_leidos, ia_activa } = req.body;
    if (!id) return res.status(400).json({ error: 'id requerido' });
    const allowed = { no_leidos, ia_activa };
    const updates = Object.fromEntries(Object.entries(allowed).filter(([, v]) => v !== undefined));
    const { data, error } = await supabase.from('chats').update(updates).eq('id', id).select().single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  if (req.method !== 'GET') return res.status(405).end();

  const { data, error } = await supabase
    .from('chats')
    .select(`
      id, ia_activa, no_leidos, ultimo_mensaje, ultimo_mensaje_at,
      ventana_expira_at, tramite_activo_id,
      viajero:viajeros(id, nombre, apellido, telefono, email),
      tramite:tramites(id, tipo_visa, numero_pasaporte, estado, fecha_cita)
    `)
    .order('ultimo_mensaje_at', { ascending: false, nullsFirst: false });

  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json(data || []);
};
```

- [ ] **Step 2: Verify syntax**

Run: `node -c api/chats.js`
Expected: no output (exit code 0)

- [ ] **Step 3: Manual verification note**

Add to a running checklist (used in Task 19): once `docs/migration_goviaje.sql` is applied and `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` are set, `curl $API/api/chats` should return `[]` on an empty DB, or an array of chat objects shaped as above after a viajero has messaged.

- [ ] **Step 4: Commit**

```bash
git add api/chats.js
git commit -m "feat: rewrite chats.js for viajeros/tramites schema"
```

---

## Task 4: Create `api/tramites.js`, delete `api/pedidos.js`

**Files:**
- Create: `api/tramites.js`
- Delete: `api/pedidos.js`

**Interfaces:**
- Consumes: `api/_lib/constants.js` (`isEstadoValido`, `isTipoVisaValido`, `ESTADO_INICIAL`) from Task 2.
- Produces: `GET /api/tramites?estado&tipo_visa&periodo&q` → array of tramites with embedded `viajero`. `POST /api/tramites` body `{viajero_id?, viajero?: {nombre, apellido?, telefono}, numero_pasaporte?, tipo_visa, fecha_cita?, notas_internas?}` → creates tramite (+ viajero if needed) and sets it as `chats.tramite_activo_id`. `PATCH /api/tramites?id=` body any of `{estado, tipo_visa, numero_pasaporte, fecha_cita, notas_internas}`. Consumed by Task 16 (Trámites panel).

- [ ] **Step 1: Delete the old file**

```bash
git rm api/pedidos.js
```

- [ ] **Step 2: Write `api/tramites.js`**

```js
const supabase = require('./_supabase');
const { isEstadoValido, isTipoVisaValido, ESTADO_INICIAL } = require('./_lib/constants');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    const { estado, tipo_visa, periodo, q } = req.query;

    let query = supabase
      .from('tramites')
      .select('id, numero_pasaporte, tipo_visa, estado, fecha_cita, notas_internas, created_at, updated_at, viajero_id, viajero:viajeros!inner(id, nombre, apellido, telefono)')
      .order('created_at', { ascending: false });

    if (estado && estado !== 'todos') query = query.eq('estado', estado);
    if (tipo_visa && tipo_visa !== 'todos') query = query.eq('tipo_visa', tipo_visa);

    if (periodo === 'hoy') {
      query = query.gte('created_at', new Date().toISOString().split('T')[0]);
    } else if (periodo === 'semana') {
      query = query.gte('created_at', new Date(Date.now() - 7 * 86400000).toISOString());
    } else if (periodo === 'mes') {
      query = query.gte('created_at', new Date(Date.now() - 30 * 86400000).toISOString());
    }

    if (q) {
      query = query.or(`nombre.ilike.%${q}%,apellido.ilike.%${q}%,telefono.ilike.%${q}%`, { foreignTable: 'viajeros' });
    }

    const { data, error } = await query;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data || []);
  }

  if (req.method === 'POST') {
    let { viajero_id, viajero, numero_pasaporte, tipo_visa, fecha_cita, notas_internas } = req.body;

    if (!viajero_id && viajero?.telefono) {
      const { data: v, error: vErr } = await supabase
        .from('viajeros')
        .upsert(
          { nombre: viajero.nombre, apellido: viajero.apellido || null, telefono: viajero.telefono },
          { onConflict: 'telefono' }
        )
        .select('id')
        .single();
      if (vErr) return res.status(500).json({ error: vErr.message });
      viajero_id = v.id;
    }

    if (!viajero_id || !tipo_visa) {
      return res.status(400).json({ error: 'viajero_id (o viajero) y tipo_visa requeridos' });
    }
    if (!isTipoVisaValido(tipo_visa)) {
      return res.status(400).json({ error: 'tipo_visa inválido' });
    }

    const { data, error } = await supabase
      .from('tramites')
      .insert({
        viajero_id,
        numero_pasaporte: numero_pasaporte || null,
        tipo_visa,
        estado: ESTADO_INICIAL,
        fecha_cita: fecha_cita || null,
        notas_internas: notas_internas || null,
        updated_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });

    // El trámite recién creado pasa a ser el activo en la bandeja de este viajero
    await supabase
      .from('chats')
      .upsert({ viajero_id, tramite_activo_id: data.id }, { onConflict: 'viajero_id' });

    return res.status(201).json(data);
  }

  if (req.method === 'PATCH') {
    const id = req.query.id;
    if (!id) return res.status(400).json({ error: 'id requerido' });

    const allowed = ['estado', 'tipo_visa', 'numero_pasaporte', 'fecha_cita', 'notas_internas'];
    const updates = { updated_at: new Date().toISOString() };
    for (const field of allowed) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }
    if (updates.estado !== undefined && !isEstadoValido(updates.estado)) {
      return res.status(400).json({ error: 'estado inválido' });
    }
    if (updates.tipo_visa !== undefined && !isTipoVisaValido(updates.tipo_visa)) {
      return res.status(400).json({ error: 'tipo_visa inválido' });
    }

    const { data, error } = await supabase
      .from('tramites')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data);
  }

  return res.status(405).end();
};
```

- [ ] **Step 3: Verify syntax**

Run: `node -c api/tramites.js`
Expected: no output (exit code 0)

- [ ] **Step 4: Commit**

```bash
git add api/tramites.js api/pedidos.js
git commit -m "feat: replace pedidos.js with tramites.js"
```

---

## Task 5: Rewrite `api/messages.js`

**Files:**
- Modify: `api/messages.js` (full rewrite, currently 21 lines)

**Interfaces:**
- Produces: `GET /api/messages?chat_id=&after=` → array of `{id, remitente, contenido, created_at}`, spanning **all** tramites belonging to the chat's viajero (continuous WhatsApp thread), ordered by `created_at` ascending. Consumed by Task 15 (`seleccionarChat`, `iniciarPolling`).

- [ ] **Step 1: Write the file**

```js
const supabase = require('./_supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();

  const { chat_id, after } = req.query;
  if (!chat_id) return res.status(400).json({ error: 'chat_id required' });

  const { data: chat, error: chatError } = await supabase
    .from('chats')
    .select('viajero_id')
    .eq('id', chat_id)
    .single();
  if (chatError || !chat) return res.status(404).json({ error: 'chat not found' });

  const { data: tramites, error: tramitesError } = await supabase
    .from('tramites')
    .select('id')
    .eq('viajero_id', chat.viajero_id);
  if (tramitesError) return res.status(500).json({ error: tramitesError.message });

  const tramiteIds = (tramites || []).map((t) => t.id);
  if (tramiteIds.length === 0) return res.status(200).json([]);

  let query = supabase
    .from('mensajes')
    .select('id, remitente, contenido, created_at')
    .in('tramite_id', tramiteIds)
    .order('created_at', { ascending: true });

  if (after) query = query.gt('created_at', after);

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json(data || []);
};
```

- [ ] **Step 2: Verify syntax**

Run: `node -c api/messages.js`
Expected: no output (exit code 0)

- [ ] **Step 3: Commit**

```bash
git add api/messages.js
git commit -m "feat: rewrite messages.js to span all of a viajero's tramites"
```

---

## Task 6: Rewrite `api/send.js`

**Files:**
- Modify: `api/send.js` (full rewrite, currently 64 lines)

**Interfaces:**
- Consumes: env var `META_PHONE_NUMBER_ID` (new), `META_ACCESS_TOKEN` (existing).
- Produces: `POST /api/send` body `{chat_id, texto, remitente?}` → sends via Meta Cloud API, inserts into `mensajes` against `chats.tramite_activo_id` (including the Meta-returned `wamid`), returns `{ok, wamid, message: {id, created_at}}`. Consumed by Task 15 (`enviarMensaje`).

- [ ] **Step 1: Write the file**

```js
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

  const { data: mensaje } = await supabase
    .from('mensajes')
    .insert({
      tramite_id: chat.tramite_activo_id,
      remitente: remitente || 'agente',
      contenido: texto,
      wamid,
    })
    .select('id, created_at')
    .single();

  await supabase
    .from('chats')
    .update({ ultimo_mensaje: texto, ultimo_mensaje_at: new Date().toISOString() })
    .eq('id', chat_id);

  return res.status(200).json({ ok: true, wamid, message: mensaje });
};
```

- [ ] **Step 2: Verify syntax**

Run: `node -c api/send.js`
Expected: no output (exit code 0)

- [ ] **Step 3: Commit**

```bash
git add api/send.js
git commit -m "feat: rewrite send.js for tramite_activo_id and single-number env var"
```

---

## Task 7: Rewrite `api/webhook.js`

**Files:**
- Modify: `api/webhook.js` (full rewrite of the POST branch; GET verification branch and HMAC validation are unchanged)

**Interfaces:**
- Consumes: `api/_lib/constants.js` (`ESTADO_INICIAL`, `TIPO_VISA_DEFAULT`) from Task 2. Consumes `mensajes.wamid` (Task 1's `ALTER TABLE`).
- Produces: on inbound WhatsApp text message — upserts `viajeros` by `telefono`, upserts `chats` by `viajero_id`, auto-creates a `tramite` (`estado: 'Contacto Inicial'`) if the chat has no `tramite_activo_id` yet, inserts into `mensajes` with `remitente: 'viajero'` and `wamid: msg.id`, calls `increment_chat_unread` only when the insert wasn't a duplicate (unique-violation on `wamid` from a retried Meta delivery is treated as already-processed and silently skipped, matching the original Sierra Azul behavior).

- [ ] **Step 1: Write the file**

```js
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
```

- [ ] **Step 2: Verify syntax**

Run: `node -c api/webhook.js`
Expected: no output (exit code 0)

- [ ] **Step 3: Commit**

```bash
git add api/webhook.js
git commit -m "feat: rewrite webhook.js for viajeros/chats/tramites"
```

---

## Task 8: Delete `api/agentes.js` and `api/etiquetas.js`

**Files:**
- Delete: `api/agentes.js`
- Delete: `api/etiquetas.js`

**Interfaces:**
- None — no other backend task depends on these files after Task 3 (which already dropped `agente_id`/`etiqueta_id` from `chats.js`).

- [ ] **Step 1: Delete both files**

```bash
git rm api/agentes.js api/etiquetas.js
```

- [ ] **Step 2: Confirm nothing else in `api/` still references them**

Run: `grep -rl "agentes\|etiquetas" api/ --include=*.js`
Expected: no output (all references already removed in Tasks 3, 4, 5, 6, 7)

- [ ] **Step 3: Commit**

```bash
git commit -m "chore: remove agentes/etiquetas API endpoints (no longer in schema)"
```

---

## Task 9: Rewrite `api/analytics.js`

**Files:**
- Modify: `api/analytics.js` (full rewrite, currently 155 lines)

**Interfaces:**
- Consumes: `api/_lib/constants.js` (`ESTADOS_TRAMITE`, `TIPOS_VISA`) from Task 2.
- Produces: `GET /api/analytics?periodo=hoy|semana|mes` → `{ mensajes: {total_chats, chats_con_ia, chats_sin_ia, mensajes_entrantes, mensajes_salientes}, tramites: {por_estado: {<estado>: count, ...}, por_tipo_visa: {<tipo>: count, ...}, proximas_citas: [{fecha_cita, nombre, tipo_visa}], top_viajeros: [{nombre, telefono, total_tramites}]} }`. Consumed by Task 17.

- [ ] **Step 1: Write the file**

```js
const supabase = require('./_supabase');
const { ESTADOS_TRAMITE, TIPOS_VISA } = require('./_lib/constants');

function periodoStart(periodo) {
  const d = new Date();
  if (periodo === 'hoy') return d.toISOString().split('T')[0];
  if (periodo === 'mes') { d.setDate(1); return d.toISOString().split('T')[0]; }
  d.setDate(d.getDate() - 7);
  return d.toISOString().split('T')[0];
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();

  const { periodo = 'semana' } = req.query;
  const since = periodoStart(periodo);

  // --- MENSAJES SECTION ---
  const { data: chats, error: chatsError } = await supabase
    .from('chats')
    .select('id, ia_activa')
    .gte('ultimo_mensaje_at', since);
  if (chatsError) return res.status(500).json({ error: chatsError.message });

  const chatList = chats || [];
  const totalChats = chatList.length;
  const chatsConIA = chatList.filter(c => c.ia_activa).length;
  const chatsSinIA = totalChats - chatsConIA;

  const [{ count: entrantes, error: entrantesError }, { count: salientes, error: salientesError }] = await Promise.all([
    supabase.from('mensajes').select('*', { count: 'exact', head: true }).eq('remitente', 'viajero').gte('created_at', since),
    supabase.from('mensajes').select('*', { count: 'exact', head: true }).neq('remitente', 'viajero').gte('created_at', since),
  ]);
  if (entrantesError) return res.status(500).json({ error: entrantesError.message });
  if (salientesError) return res.status(500).json({ error: salientesError.message });

  // --- TRAMITES SECTION ---
  const { data: tramites, error: tramitesError } = await supabase
    .from('tramites')
    .select('id, estado, tipo_visa, fecha_cita, viajero_id, viajero:viajeros(nombre, apellido, telefono)')
    .gte('created_at', since);
  if (tramitesError) return res.status(500).json({ error: tramitesError.message });

  const porEstado = Object.fromEntries(ESTADOS_TRAMITE.map(e => [e, 0]));
  const porTipoVisa = Object.fromEntries(TIPOS_VISA.map(t => [t, 0]));
  const viajeroMap = {};

  (tramites || []).forEach(t => {
    if (t.estado in porEstado) porEstado[t.estado]++;
    if (t.tipo_visa in porTipoVisa) porTipoVisa[t.tipo_visa]++;
    const vid = t.viajero_id;
    if (!viajeroMap[vid]) {
      viajeroMap[vid] = {
        nombre: [t.viajero?.nombre, t.viajero?.apellido].filter(Boolean).join(' ') || '—',
        telefono: t.viajero?.telefono || '',
        total_tramites: 0,
      };
    }
    viajeroMap[vid].total_tramites++;
  });

  const topViajeros = Object.values(viajeroMap)
    .sort((a, b) => b.total_tramites - a.total_tramites)
    .slice(0, 5);

  const hoy = new Date().toISOString().split('T')[0];
  const en30dias = new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0];
  const proximasCitas = (tramites || [])
    .filter(t => t.fecha_cita && t.fecha_cita >= hoy && t.fecha_cita <= en30dias)
    .sort((a, b) => a.fecha_cita.localeCompare(b.fecha_cita))
    .map(t => ({
      fecha_cita: t.fecha_cita,
      nombre: [t.viajero?.nombre, t.viajero?.apellido].filter(Boolean).join(' ') || '—',
      tipo_visa: t.tipo_visa,
    }));

  return res.status(200).json({
    mensajes: {
      total_chats: totalChats,
      chats_con_ia: chatsConIA,
      chats_sin_ia: chatsSinIA,
      mensajes_entrantes: entrantes || 0,
      mensajes_salientes: salientes || 0,
    },
    tramites: {
      por_estado: porEstado,
      por_tipo_visa: porTipoVisa,
      proximas_citas: proximasCitas,
      top_viajeros: topViajeros,
    },
  });
};
```

- [ ] **Step 2: Verify syntax**

Run: `node -c api/analytics.js`
Expected: no output (exit code 0)

- [ ] **Step 3: Commit**

```bash
git add api/analytics.js
git commit -m "feat: rewrite analytics.js around tramites/viajeros"
```

---

## Task 10: Rewrite `api/campaign.js`

**Files:**
- Modify: `api/campaign.js` (full rewrite, currently 44 lines)

**Interfaces:**
- Consumes: `api/_lib/constants.js` (`isEstadoValido`, `isTipoVisaValido`) from Task 2.
- Produces: `POST /api/campaign` body `{nombre?, plantilla_nombre, plantilla_params?, destinatarios?: [{telefono, nombre?, viajero_id?}], filtro_estado_tramite?, filtro_tipo_visa?}` → resolves recipients from `destinatarios` and/or a live query against `tramites`/`viajeros` filtered by the given estado/tipo_visa, dedupes by phone, inserts a `campanas` row + `campana_destinatarios` rows. Consumed by Task 18.

- [ ] **Step 1: Write the file**

```js
const supabase = require('./_supabase');
const { isEstadoValido, isTipoVisaValido } = require('./_lib/constants');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).end();

  const { nombre, plantilla_nombre, plantilla_params, destinatarios, filtro_estado_tramite, filtro_tipo_visa } = req.body;

  if (!plantilla_nombre) {
    return res.status(400).json({ error: 'plantilla_nombre requerido' });
  }
  if (filtro_estado_tramite && !isEstadoValido(filtro_estado_tramite)) {
    return res.status(400).json({ error: 'filtro_estado_tramite inválido' });
  }
  if (filtro_tipo_visa && !isTipoVisaValido(filtro_tipo_visa)) {
    return res.status(400).json({ error: 'filtro_tipo_visa inválido' });
  }

  let resueltos = [...(destinatarios || [])];

  if (filtro_estado_tramite || filtro_tipo_visa) {
    let query = supabase
      .from('tramites')
      .select('viajero_id, viajero:viajeros!inner(id, telefono, nombre, apellido)');
    if (filtro_estado_tramite) query = query.eq('estado', filtro_estado_tramite);
    if (filtro_tipo_visa) query = query.eq('tipo_visa', filtro_tipo_visa);

    const { data: tramites, error: tramitesError } = await query;
    if (tramitesError) return res.status(500).json({ error: tramitesError.message });

    (tramites || []).forEach(t => {
      resueltos.push({
        telefono: t.viajero.telefono,
        nombre: [t.viajero.nombre, t.viajero.apellido].filter(Boolean).join(' '),
        viajero_id: t.viajero.id,
      });
    });
  }

  const unicos = [...new Map(resueltos.filter(d => d.telefono).map(d => [d.telefono, d])).values()];
  if (unicos.length === 0) {
    return res.status(400).json({ error: 'destinatarios o filtro requeridos, y deben resolver al menos 1 contacto' });
  }

  const { data: campana, error } = await supabase
    .from('campanas')
    .insert({
      nombre: nombre || null,
      plantilla_nombre,
      plantilla_params: plantilla_params || null,
      filtro_estado_tramite: filtro_estado_tramite || null,
      filtro_tipo_visa: filtro_tipo_visa || null,
      total_destinatarios: unicos.length,
    })
    .select('id')
    .single();

  if (error) return res.status(500).json({ error: error.message });

  const { error: recipientError } = await supabase
    .from('campana_destinatarios')
    .insert(unicos.map(d => ({
      campana_id: campana.id,
      telefono: d.telefono,
      nombre: d.nombre || null,
      viajero_id: d.viajero_id || null,
    })));

  if (recipientError) return res.status(500).json({ error: recipientError.message });

  return res.status(201).json({ ok: true, campana_id: campana.id, total: unicos.length });
};
```

- [ ] **Step 2: Verify syntax**

Run: `node -c api/campaign.js`
Expected: no output (exit code 0)

- [ ] **Step 3: Commit**

```bash
git add api/campaign.js
git commit -m "feat: rewrite campaign.js to filter by tramite estado/tipo_visa"
```

---

## Task 11: Update `api/campaign-worker.js`

**Files:**
- Modify: `api/campaign-worker.js:31-38` (removes the `numeros` lookup) and its one downstream use at what is currently line 68 (`numero.phone_number_id`)

**Interfaces:**
- Consumes: env var `META_PHONE_NUMBER_ID`.
- Produces: same behavior as before (Vercel Cron hits this via GET, processes one pending campaign in batches of 20), just without the `numeros` table dependency.

- [ ] **Step 1: Replace the `numeros` lookup block**

Remove the block currently at lines 31-38:

```js
  // Obtener phone_number_id del número
  const { data: numero } = await supabase
    .from('numeros')
    .select('phone_number_id')
    .eq('id', campana.numero_id)
    .single();

  if (!numero) return res.status(500).json({ error: 'numero not found for campaign' });
```

Replace with:

```js
  const phoneNumberId = process.env.META_PHONE_NUMBER_ID;
```

- [ ] **Step 2: Update the Meta API call**

Change `${numero.phone_number_id}` (currently line 68) to `${phoneNumberId}`.

- [ ] **Step 3: Update the initial campaign SELECT**

Change (currently line 16):

```js
    .select('id, numero_id, plantilla_nombre, plantilla_params, estado, started_at')
```

to:

```js
    .select('id, plantilla_nombre, plantilla_params, estado, started_at')
```

- [ ] **Step 4: Verify syntax**

Run: `node -c api/campaign-worker.js`
Expected: no output (exit code 0)

- [ ] **Step 5: Verify no `numeros` references remain**

Run: `grep -n "numeros\|numero_id\|numero\." api/campaign-worker.js`
Expected: no output

- [ ] **Step 6: Commit**

```bash
git add api/campaign-worker.js
git commit -m "feat: use META_PHONE_NUMBER_ID env var in campaign-worker.js"
```

---

## Task 12: `package.json` test script

**Files:**
- Modify: `package.json`

**Interfaces:**
- Produces: `npm test` runs the Task 2 unit tests.

- [ ] **Step 1: Add the test script**

Replace the file with:

```json
{
  "name": "goviaje",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "test": "node --test api/_lib"
  },
  "dependencies": {
    "@supabase/supabase-js": "^2.45.0"
  }
}
```

- [ ] **Step 2: Run it**

Run: `npm test`
Expected: PASS — 5 tests, 0 failures (same as Task 2 Step 4)

- [ ] **Step 3: Commit**

```bash
git add package.json
git commit -m "chore: rename package to goviaje, add test script"
```

---

## Task 13: `index.html` — branding, navigation, remove Agentes/Config UI

**Files:**
- Modify: `index.html` (HTML: title, sidebar brand, nav items, search placeholder, removal of Panel Agentes / Panel Config / Modal Agente; JS: removal of agentes + etiquetas-config functions, `init()`/`navegarA()` rewiring)

**Interfaces:**
- Produces: page loads with "GoViaje" branding, only Inbox / Trámites / Analytics in the nav (Trámites panel itself is built in Task 16 — this task only fixes the nav wiring so it doesn't 404 on a missing function), no Agentes or Configuración anywhere. Depended on by Tasks 14-18 (they assume this cleanup already happened).

- [ ] **Step 1: Title**

At line 6, replace:
```html
  <title>Sierra Azul · Bandeja de Mensajes</title>
```
with:
```html
  <title>GoViaje · Bandeja de Trámites</title>
```

- [ ] **Step 2: Sidebar brand block**

Replace lines 83-97 (the `<div class="w-10 h-10 shrink-0" ...>` logo block through the closing `</div>` of the title/status block):

```html
        <div class="w-10 h-10 shrink-0" style="border-radius: 10px; overflow: hidden;">
          <svg viewBox="0 0 40 40" width="40" height="40" xmlns="http://www.w3.org/2000/svg">
            <rect width="40" height="40" rx="10" fill="var(--azul-egeo)" />
            <path d="M20 7 C20 7 11 18 11 25 a9 9 0 0 0 18 0 C29 18 20 7 20 7 Z" fill="var(--celeste-agua)" opacity="0.35" />
            <text x="20" y="26" text-anchor="middle" font-family="Inter, sans-serif" font-size="14" font-weight="800" fill="#ffffff">SA</text>
          </svg>
        </div>
        <div>
          <h1 class="font-extrabold leading-tight" style="color: var(--azul-egeo); font-size: 18px;">Sierra Azul</h1>
          <div class="flex items-center gap-1.5 mt-0.5">
            <span class="w-2 h-2 rounded-full" style="background: var(--verde-vivo);"></span>
            <span style="color: var(--texto-secundario); font-size: 11px;">9:30 - 19:30h | En Línea</span>
          </div>
        </div>
```

with:

```html
        <div class="w-10 h-10 shrink-0" style="border-radius: 10px; overflow: hidden;">
          <svg viewBox="0 0 40 40" width="40" height="40" xmlns="http://www.w3.org/2000/svg">
            <rect width="40" height="40" rx="10" fill="var(--azul-egeo)" />
            <path d="M8 28 L20 10 L32 28 Z" fill="var(--celeste-agua)" opacity="0.35" />
            <text x="20" y="26" text-anchor="middle" font-family="Inter, sans-serif" font-size="14" font-weight="800" fill="#ffffff">GV</text>
          </svg>
        </div>
        <div>
          <h1 class="font-extrabold leading-tight" style="color: var(--azul-egeo); font-size: 18px;">GoViaje</h1>
          <div class="flex items-center gap-1.5 mt-0.5">
            <span class="w-2 h-2 rounded-full" style="background: var(--verde-vivo);"></span>
            <span style="color: var(--texto-secundario); font-size: 11px;">Gestoría de visas | En Línea</span>
          </div>
        </div>
```

- [ ] **Step 3: Nav items — Trámites replaces Pedidos, Agentes removed**

Replace lines 109-127:

```html
      <div class="flex-1 px-3 mt-2 flex flex-col gap-1">
        <div class="nav-item active" data-nav="inbox" onclick="navegarA('inbox')">
          <span class="material-symbols-outlined icon-fill">inbox</span>
          <span>Inbox</span>
          <span id="inbox-badge" class="ml-auto text-white rounded-full px-2 py-0.5 text-[11px] font-bold" style="background: var(--azul-egeo);">0</span>
        </div>
        <div class="nav-item" data-nav="pedidos" onclick="navegarA('pedidos')">
          <span class="material-symbols-outlined">water_drop</span>
          <span>Pedidos</span>
        </div>
        <div class="nav-item" data-nav="analytics" onclick="navegarA('analytics')">
          <span class="material-symbols-outlined">leaderboard</span>
          <span>Analytics</span>
        </div>
        <div class="nav-item" data-nav="agentes" onclick="navegarA('agentes')">
          <span class="material-symbols-outlined">group</span>
          <span>Agentes</span>
        </div>
      </div>
```

with:

```html
      <div class="flex-1 px-3 mt-2 flex flex-col gap-1">
        <div class="nav-item active" data-nav="inbox" onclick="navegarA('inbox')">
          <span class="material-symbols-outlined icon-fill">inbox</span>
          <span>Inbox</span>
          <span id="inbox-badge" class="ml-auto text-white rounded-full px-2 py-0.5 text-[11px] font-bold" style="background: var(--azul-egeo);">0</span>
        </div>
        <div class="nav-item" data-nav="tramites" onclick="navegarA('tramites')">
          <span class="material-symbols-outlined">flight_takeoff</span>
          <span>Trámites</span>
        </div>
        <div class="nav-item" data-nav="analytics" onclick="navegarA('analytics')">
          <span class="material-symbols-outlined">leaderboard</span>
          <span>Analytics</span>
        </div>
      </div>
```

- [ ] **Step 4: Remove the Configuración nav item**

Delete lines 129-134:

```html
      <div class="px-3 mt-auto">
        <div id="nav-config" class="nav-item" data-nav="config" onclick="navegarA('config')">
          <span class="material-symbols-outlined">settings</span>
          <span>Configuración</span>
        </div>
      </div>
```

- [ ] **Step 5: Search placeholder**

At (originally) line 150, replace:
```html
          <input id="search-input" type="text" placeholder="Buscar cliente o chat..."
```
with:
```html
          <input id="search-input" type="text" placeholder="Buscar viajero o chat..."
```

- [ ] **Step 6: Remove Panel Agentes**

Delete the entire block (originally lines 277-288):

```html
    <!-- PANEL AGENTES -->
    <section id="panel-agentes" class="hidden flex-1 flex flex-col min-w-0 overflow-hidden" style="background: var(--surface-bg);">
      <header class="h-[72px] shrink-0 px-6 flex items-center justify-between border-b bg-white" style="border-color: var(--border-soft);">
        <h2 class="font-bold text-lg" style="color: var(--texto-principal);">Agentes</h2>
        <button id="btn-nuevo-agente" class="flex items-center gap-2 px-4 py-2 rounded-lg text-white text-sm font-semibold transition-colors" style="background: var(--azul-egeo);"
          onmouseover="this.style.background='var(--azul-egeo-dark)'" onmouseout="this.style.background='var(--azul-egeo)'">
          <span class="material-symbols-outlined text-[18px]">person_add</span> Nuevo agente
        </button>
      </header>

      <div id="agentes-grid" class="flex-1 overflow-y-auto custom-scroll p-4 grid grid-cols-1 gap-4 content-start" style="grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));"></div>
    </section>
```

- [ ] **Step 7: Remove Panel Configuración**

Delete the entire block (originally lines 303-335, `<!-- PANEL CONFIGURACIÓN -->` through its closing `</section>`).

- [ ] **Step 8: Remove Modal Agente**

Delete the entire block (originally lines 337-369, `<!-- MODAL AGENTE -->` through its closing `</div>`).

- [ ] **Step 9: Remove the etiquetas-config JS functions**

Delete the entire block from `// ─── CONFIGURACIÓN ETIQUETAS ─────` through the end of `initConfigEtiquetas()` (originally lines 868-968).

- [ ] **Step 10: Remove the agentes JS section**

Delete the entire block from `// ─── AGENTES ─────` through the end of `initAgentes()` (originally lines 1383-1586), **except** keep the `AVATAR_COLORS` array — rename it and move it just above `renderChatList` since Task 14 reuses it for viajero avatars:

```js
    const AVATAR_COLORS = [
      { bg: 'var(--celeste-claro)',  color: 'var(--azul-egeo)' },
      { bg: '#fef3c7',               color: '#b45309' },
      { bg: '#dcfce7',               color: '#15803d' },
      { bg: '#fce7f3',               color: '#be185d' },
      { bg: '#ede9fe',               color: '#6d28d9' },
      { bg: '#fee2e2',               color: '#b91c1c' },
    ];
```

(Task 14 adds `viajeroInitials`/`viajeroAvatarColor` next to this array — don't duplicate it there.)

- [ ] **Step 11: Update `init()`**

Replace (originally lines 1117-1135):

```js
    async function init() {
      navegarA('inbox');
      await loadInitialData();
      renderFilterChips();
      renderChatList();
      actualizarInboxBadge();

      if (CHATS.length > 0) {
        await seleccionarChat(CHATS[0].id);
      } else {
        renderChatWindow();
      }

      renderPlantillas();
      initPedidos();
      initAgentes();
      initAnalytics();
      initCampanas();
      initConfigEtiquetas();
```

with:

```js
    async function init() {
      navegarA('inbox');
      await loadInitialData();
      renderFilterChips();
      renderChatList();
      actualizarInboxBadge();

      if (CHATS.length > 0) {
        await seleccionarChat(CHATS[0].id);
      } else {
        renderChatWindow();
      }

      renderPlantillas();
      initTramites();
      initAnalytics();
      initCampanas();
```

(the rest of `init()`, lines 1137-1165, is unchanged)

- [ ] **Step 12: Update `navegarA()`**

Replace (originally lines 1168-1203):

```js
    function navegarA(seccion) {
      // Ocultar todas las vistas
      ['chat-list', 'chat-window', 'panel-pedidos', 'panel-agentes', 'panel-analytics', 'panel-config'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
      });

      // Detener polling si salimos del inbox
      if (seccion !== 'inbox' && pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
      }

      // Mostrar la vista seleccionada
      if (seccion === 'inbox') {
        document.getElementById('chat-list').classList.remove('hidden');
        document.getElementById('chat-window').classList.remove('hidden');
      } else if (seccion === 'pedidos') {
        document.getElementById('panel-pedidos').classList.remove('hidden');
        cargarPedidos();
      } else if (seccion === 'agentes') {
        document.getElementById('panel-agentes').classList.remove('hidden');
        cargarAgentes();
      } else if (seccion === 'analytics') {
        document.getElementById('panel-analytics').classList.remove('hidden');
        cargarAnalytics();
      } else if (seccion === 'config') {
        document.getElementById('panel-config').classList.remove('hidden');
        cargarConfigEtiquetas();
      }

      // Actualizar nav item activo
      document.querySelectorAll('.nav-item[data-nav]').forEach(el => el.classList.remove('active'));
      const activeItem = document.querySelector(`.nav-item[data-nav="${seccion}"]`);
      if (activeItem) activeItem.classList.add('active');
    }
```

with:

```js
    function navegarA(seccion) {
      // Ocultar todas las vistas
      ['chat-list', 'chat-window', 'panel-tramites', 'panel-analytics'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
      });

      // Detener polling si salimos del inbox
      if (seccion !== 'inbox' && pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
      }

      // Mostrar la vista seleccionada
      if (seccion === 'inbox') {
        document.getElementById('chat-list').classList.remove('hidden');
        document.getElementById('chat-window').classList.remove('hidden');
      } else if (seccion === 'tramites') {
        document.getElementById('panel-tramites').classList.remove('hidden');
        cargarTramites();
      } else if (seccion === 'analytics') {
        document.getElementById('panel-analytics').classList.remove('hidden');
        cargarAnalytics();
      }

      // Actualizar nav item activo
      document.querySelectorAll('.nav-item[data-nav]').forEach(el => el.classList.remove('active'));
      const activeItem = document.querySelector(`.nav-item[data-nav="${seccion}"]`);
      if (activeItem) activeItem.classList.add('active');
    }
```

Note: `panel-tramites` doesn't exist yet — it's created in Task 16, and `cargarTramites`/`initTramites` are defined in Task 16. The page will have a dangling reference until Task 16 lands; that's expected mid-plan and is fine since tasks are applied in order within one branch before shipping.

- [ ] **Step 13: Verify no dangling references to removed functions**

Run: `grep -n "cargarAgentes\|initAgentes\|cargarConfigEtiquetas\|initConfigEtiquetas\|crearEtiqueta\|panel-agentes\|panel-config\|modal-agente" index.html`
Expected: no output

- [ ] **Step 14: Commit**

```bash
git add index.html
git commit -m "feat(ui): GoViaje branding, remove Agentes/Config panels and nav"
```

---

## Task 14: `index.html` — inbox cards and chat window rendering

**Files:**
- Modify: `index.html` (JS: `renderChatList`, `renderChatWindow`, plus new `ESTADO_TRAMITE_STYLE`/`viajeroInitials` helpers)

**Interfaces:**
- Consumes: `AVATAR_COLORS` (kept from Task 13 Step 10). Consumes the `CHATS` array shape produced by Task 15's `loadInitialData` — but is written first so Task 15 has a render target: each `CHATS[i]` will have `{id, viajeroNombre, telefono, tipoVisa, numeroPasaporte, estado, ultimoMensaje, hora, noLeidos, minutosRestantes, iaActiva, tramiteActivoId, mensajes: []}`.
- Produces: inbox tiles showing `nombre + apellido`, `tipo_visa` badge, `numero_pasaporte`, and an `estado` color chip; chat window messages rendered from `remitente`/`contenido`.

- [ ] **Step 1: Add estado styling + viajero avatar helpers**

Insert just before `function renderChatList()` (originally line 513) — right after the `AVATAR_COLORS` array kept from Task 13:

```js
    const ESTADO_TRAMITE_STYLE = {
      'Contacto Inicial':          { bg: '#e0f2fe', color: '#0369a1' },
      'Recopilando Documentos':    { bg: '#fef3c7', color: '#b45309' },
      'Solicitud Enviada':         { bg: '#ede9fe', color: '#6d28d9' },
      'Cita Agendada':             { bg: '#dbeafe', color: '#1d4ed8' },
      'En Resolución':             { bg: '#ffedd5', color: '#c2410c' },
      'Aprobado':                  { bg: '#dcfce7', color: '#15803d' },
      'Rechazado':                 { bg: '#fee2e2', color: '#b91c1c' },
    };

    const TIPO_VISA_CORTO = {
      'EE.UU. Turismo/Negocios (B1/B2)': 'EE.UU. B1/B2',
      'Canadá (Visitor Visa)': 'Canadá',
      'México (Visa de Turista)': 'México',
    };

    function viajeroInitials(nombreCompleto) {
      const parts = (nombreCompleto || '').trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) return '??';
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }

    function viajeroAvatarColor(nombreCompleto) {
      let hash = 0;
      for (let i = 0; i < (nombreCompleto || '').length; i++) hash = (hash * 31 + nombreCompleto.charCodeAt(i)) >>> 0;
      return AVATAR_COLORS[hash % AVATAR_COLORS.length];
    }
```

- [ ] **Step 2: Rewrite `renderChatList()`**

Replace the whole function (originally lines 513-576):

```js
    function renderChatList() {
      const cont = $("#tiles");
      cont.innerHTML = "";

      const q = textoBusqueda.trim().toLowerCase();
      const visibles = CHATS.filter((c) => {
        if (filtroActivo !== "Todos" && c.estado !== filtroActivo) return false;
        if (q) {
          const enNombre = c.nombre.toLowerCase().includes(q);
          const enMensaje = c.ultimoMensaje.toLowerCase().includes(q);
          if (!enNombre && !enMensaje) return false;
        }
        return true;
      });

      if (visibles.length === 0) {
        cont.innerHTML =
          '<div class="flex flex-col items-center justify-center h-48 gap-2" style="color: var(--texto-placeholder);">' +
          '<span class="material-symbols-outlined text-4xl">search_off</span>' +
          '<span class="text-sm">Sin resultados</span></div>';
        return;
      }

      visibles.forEach((c) => {
        const activo = c.id === chatActivoId;
        const win = getWindowStyle(c.minutosRestantes);
        const estadoStyle = ESTADO_TRAMITE_STYLE[c.estado] || { bg: 'var(--celeste-claro)', color: 'var(--azul-egeo)' };

        const tile = document.createElement("div");
        tile.className = "tile cursor-pointer border-b px-4 py-3";
        tile.style.borderColor = "var(--border-soft)";
        tile.style.borderLeft = activo ? "3px solid var(--azul-egeo)" : "3px solid transparent";
        tile.style.background = activo ? "rgba(0,74,124,0.07)" : "transparent";
        if (!activo) {
          tile.addEventListener("mouseover", () => (tile.style.background = "var(--surface-mid)"));
          tile.addEventListener("mouseout", () => (tile.style.background = "transparent"));
        }

        const badge =
          c.noLeidos > 0
            ? '<span class="shrink-0 text-white text-[10px] font-bold rounded-full px-1.5 py-0.5 min-w-[18px] text-center leading-none" style="background: var(--azul-egeo);">' +
              c.noLeidos +
              "</span>"
            : "";

        const tipoVisaCorto = TIPO_VISA_CORTO[c.tipoVisa] || c.tipoVisa || '—';

        tile.innerHTML =
          '<div class="flex items-center justify-between gap-2 mb-1">' +
            '<span class="font-bold text-sm truncate" style="color: var(--texto-principal);">' + escapeHtml(c.nombre) + "</span>" +
            '<span class="shrink-0 text-[11px]" style="color: var(--texto-secundario);">' + escapeHtml(c.hora) + "</span>" +
          "</div>" +
          '<div class="flex items-center justify-between gap-2 mb-2">' +
            '<span class="text-sm truncate" style="color: var(--texto-secundario);">' + escapeHtml(c.ultimoMensaje) + "</span>" +
            badge +
          "</div>" +
          '<div class="flex items-center gap-2 flex-wrap">' +
            '<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded inline-flex items-center gap-1" style="background:' + win.bg + ";color:" + win.color + ';">' +
              '<span class="material-symbols-outlined text-[12px]">timer</span>' + win.texto +
            "</span>" +
            '<span class="text-[10px] font-medium px-1.5 py-0.5 rounded" style="background: var(--celeste-claro); color: var(--azul-egeo);">' + escapeHtml(tipoVisaCorto) + "</span>" +
            (c.numeroPasaporte ? '<span class="text-[10px]" style="color: var(--texto-secundario);">Pasaporte: ' + escapeHtml(c.numeroPasaporte) + "</span>" : "") +
            '<span class="text-[10px] font-medium px-1.5 py-0.5 rounded" style="background: ' + estadoStyle.bg + '; color: ' + estadoStyle.color + ';">' + escapeHtml(c.estado || '—') + "</span>" +
          "</div>";

        tile.addEventListener("click", () => seleccionarChat(c.id));
        cont.appendChild(tile);
      });
    }
```

- [ ] **Step 3: Rewrite `renderChatWindow()`**

Replace the whole function (originally lines 578-657):

```js
    function renderChatWindow() {
      const chat = getChat(chatActivoId);
      const header = $("#chat-header");
      const msgs = $("#messages");

      if (!chat) {
        header.innerHTML = "";
        msgs.innerHTML =
          '<div class="flex flex-col items-center justify-center h-full gap-3" style="color: var(--texto-placeholder);">' +
          '<span class="material-symbols-outlined text-5xl">chat_bubble_outline</span>' +
          '<span class="text-sm">Selecciona un chat para comenzar</span></div>';
        return;
      }

      const iaOn = chat.iaActiva;
      const avatarColor = viajeroAvatarColor(chat.nombre);
      header.innerHTML =
        '<div class="flex items-center gap-3 min-w-0">' +
          '<div class="w-10 h-10 rounded-full flex items-center justify-center font-bold shrink-0" style="background: ' + avatarColor.bg + '; color: ' + avatarColor.color + ';">' + escapeHtml(viajeroInitials(chat.nombre)) + "</div>" +
          '<div class="min-w-0">' +
            '<div class="font-bold text-[15px] truncate" style="color: var(--texto-principal);">' + escapeHtml(chat.nombre) + "</div>" +
            '<div class="text-[13px] truncate" style="color: var(--texto-secundario);">' + escapeHtml(chat.telefono) + " · " + escapeHtml(TIPO_VISA_CORTO[chat.tipoVisa] || chat.tipoVisa || '—') + "</div>" +
          "</div>" +
        "</div>" +
        '<div class="flex items-center gap-3 shrink-0">' +
          '<button id="ia-toggle" class="flex items-center gap-2 px-3 py-1.5 rounded-full border" style="border-color: var(--border-soft);">' +
            '<span class="relative inline-block w-8 h-5 rounded-full ia-track" style="background:' + (iaOn ? "var(--verde-vivo)" : "var(--border-soft)") + ';">' +
              '<span class="ia-knob absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow" style="transform: translateX(' + (iaOn ? "12px" : "0") + ');"></span>' +
            "</span>" +
            '<span class="text-sm font-medium flex items-center gap-1" style="color:' + (iaOn ? "var(--verde-vivo)" : "var(--texto-secundario)") + ';">' +
              '<span class="material-symbols-outlined text-[16px] icon-fill">smart_toy</span>' + (iaOn ? "IA Activa" : "IA Pausada") +
            "</span>" +
          "</button>" +
          '<button class="p-2 rounded-full transition-colors" style="color: var(--texto-secundario);" onmouseover="this.style.background=\'var(--surface-mid)\'" onmouseout="this.style.background=\'transparent\'">' +
            '<span class="material-symbols-outlined">more_vert</span>' +
          "</button>" +
        "</div>";

      $("#ia-toggle").addEventListener("click", () => toggleIA(chat.id));

      let html =
        '<div class="flex justify-center my-1">' +
        '<span class="text-[11px] px-3 py-1 rounded-full bg-white border" style="border-color: var(--border-soft); color: var(--texto-secundario);">' +
        fechaSeparador(chat) + "</span></div>";

      chat.mensajes.forEach((m) => {
        const esSaliente = m.de === "agente" || m.de === "ia";
        if (esSaliente) {
          const iconoIA = m.de === "ia"
            ? '<span class="material-symbols-outlined text-[14px]">smart_toy</span>'
            : "";
          html +=
            '<div class="self-end max-w-[78%]">' +
              '<div class="px-3.5 py-2 text-white text-sm" style="background: var(--azul-egeo); border-radius: 16px; border-bottom-right-radius: 4px;">' +
                '<p class="whitespace-pre-wrap break-words leading-snug">' + escapeHtml(m.texto) + "</p>" +
                '<div class="flex items-center justify-end gap-1 mt-1" style="color: rgba(255,255,255,0.7);">' +
                  iconoIA +
                  '<span class="text-[10px] leading-none">' + escapeHtml(m.hora) + "</span>" +
                "</div>" +
              "</div>" +
            "</div>";
        } else {
          html +=
            '<div class="self-start max-w-[78%]">' +
              '<div class="px-3.5 py-2 bg-white text-sm border" style="border-color: var(--border-soft); border-radius: 16px; border-bottom-left-radius: 4px; color: var(--texto-principal);">' +
                '<p class="whitespace-pre-wrap break-words leading-snug">' + escapeHtml(m.texto) + "</p>" +
                '<div class="flex justify-end mt-1">' +
                  '<span class="text-[10px] leading-none" style="color: var(--texto-secundario);">' + escapeHtml(m.hora) + "</span>" +
                "</div>" +
              "</div>" +
            "</div>";
        }
      });

      msgs.innerHTML = html;
      msgs.scrollTop = msgs.scrollHeight;
    }
```

Note: `chat.mensajes[i].de` is now one of `'viajero' | 'agente' | 'ia'` (mapped from `remitente` in Task 15), replacing the old `'cliente' | 'agente'` + separate `leido`/`ia` booleans. The read-receipt checkmark is dropped — there is no per-message `leido` column in the new `mensajes` schema.

- [ ] **Step 4: Verify no leftover references to the old tag/etiqueta filter field**

Run: `grep -n "c.tag\b\|c\.tagColor" index.html`
Expected: no output

- [ ] **Step 5: Commit**

```bash
git add index.html
git commit -m "feat(ui): render inbox cards and chat window from tramite/viajero data"
```

---

## Task 15: `index.html` — data loading and message mapping

**Files:**
- Modify: `index.html` (JS: `let CHATS/ETIQUETAS/NUMERO_ID` globals, `renderFilterChips`, `loadInitialData`, `seleccionarChat`, `iniciarPolling`, `enviarMensaje`)

**Interfaces:**
- Consumes: `GET /api/chats` (Task 3), `GET /api/messages` (Task 5), `POST /api/send` (Task 6).
- Produces: the `CHATS` array shape assumed by Task 14's render functions; filter chips driven by `ESTADOS_TRAMITE` instead of etiquetas.

- [ ] **Step 1: Replace the global state + filter chip source**

Replace (originally lines 423-430):

```js
    let CHATS = [];
    let ETIQUETAS = ['Todos'];
    let chatActivoId = null;
    let filtroActivo = 'Todos';
    let textoBusqueda = '';
    let pollingInterval = null;
    let ultimoMensajeAt = null;
    let NUMERO_ID = null;
```

with:

```js
    const ESTADOS_TRAMITE = [
      'Contacto Inicial',
      'Recopilando Documentos',
      'Solicitud Enviada',
      'Cita Agendada',
      'En Resolución',
      'Aprobado',
      'Rechazado',
    ];
    const TIPOS_VISA = [
      'EE.UU. Turismo/Negocios (B1/B2)',
      'Canadá (Visitor Visa)',
      'México (Visa de Turista)',
    ];

    let CHATS = [];
    let ESTADOS_FILTRO = ['Todos', ...ESTADOS_TRAMITE];
    let chatActivoId = null;
    let filtroActivo = 'Todos';
    let textoBusqueda = '';
    let pollingInterval = null;
    let ultimoMensajeAt = null;
```

- [ ] **Step 2: Point `renderFilterChips()` at the new list**

At (originally) line 494, replace:
```js
      ETIQUETAS.forEach((tag) => {
```
with:
```js
      ESTADOS_FILTRO.forEach((tag) => {
```

- [ ] **Step 3: Rewrite `loadInitialData()`**

Replace the whole function (originally lines 659-698):

```js
    async function loadInitialData() {
      try {
        const chRes = await fetch(`${API}/api/chats`);
        if (!chRes.ok) throw new Error('Error cargando chats: ' + chRes.status);
        const chats = await chRes.json();

        CHATS = chats.map(c => {
          const nombreCompleto = [c.viajero?.nombre, c.viajero?.apellido].filter(Boolean).join(' ') || '—';
          return {
            id: c.id,
            viajero_id: c.viajero?.id,
            nombre: nombreCompleto,
            telefono: c.viajero?.telefono || '',
            tipoVisa: c.tramite?.tipo_visa || null,
            numeroPasaporte: c.tramite?.numero_pasaporte || null,
            estado: c.tramite?.estado || null,
            fechaCita: c.tramite?.fecha_cita || null,
            tramiteActivoId: c.tramite_activo_id || c.tramite?.id || null,
            ultimoMensaje: c.ultimo_mensaje || '',
            hora: c.ultimo_mensaje_at ? formatHora(c.ultimo_mensaje_at) : '—',
            noLeidos: c.no_leidos || 0,
            minutosRestantes: c.ventana_expira_at ? calcMinutosRestantes(c.ventana_expira_at) : 0,
            iaActiva: c.ia_activa,
            mensajes: [],
          };
        });
      } catch (e) {
        console.error('Error cargando chats:', e);
      }
    }
```

- [ ] **Step 4: Update the `remitente`→`de` mapping in `seleccionarChat()`**

Replace (originally lines 700-744):

```js
    async function seleccionarChat(id) {
      chatActivoId = id;
      cerrarPlantillas();
      ultimoMensajeAt = null;

      if (pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
      }

      try {
        const res = await fetch(`${API}/api/messages?chat_id=${id}`);
        if (!res.ok) throw new Error('Error cargando mensajes: ' + res.status);
        const mensajes = await res.json();

        const chat = getChat(id);
        if (chat) {
          chat.mensajes = mensajes.map(m => ({
            de: m.direccion === 'saliente' ? 'agente' : 'cliente',
            texto: m.texto,
            hora: formatHora(m.enviado_at),
            leido: m.leido,
            ia: m.enviado_por_ia,
          }));
          if (mensajes.length > 0) {
            ultimoMensajeAt = mensajes[mensajes.length - 1].enviado_at;
          }
          chat.noLeidos = 0;
        }
      } catch (e) {
        console.error('Error cargando mensajes:', e);
      }

      // Optimistic: mark no_leidos = 0 in DB (best effort)
      fetch(`${API}/api/chats`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, no_leidos: 0 }),
      }).catch(() => {});

      renderChatList();
      actualizarInboxBadge();
      renderChatWindow();
      iniciarPolling(id);
    }
```

with:

```js
    async function seleccionarChat(id) {
      chatActivoId = id;
      cerrarPlantillas();
      ultimoMensajeAt = null;

      if (pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
      }

      try {
        const res = await fetch(`${API}/api/messages?chat_id=${id}`);
        if (!res.ok) throw new Error('Error cargando mensajes: ' + res.status);
        const mensajes = await res.json();

        const chat = getChat(id);
        if (chat) {
          chat.mensajes = mensajes.map(m => ({
            de: m.remitente === 'viajero' ? 'viajero' : m.remitente,
            texto: m.contenido,
            hora: formatHora(m.created_at),
          }));
          if (mensajes.length > 0) {
            ultimoMensajeAt = mensajes[mensajes.length - 1].created_at;
          }
          chat.noLeidos = 0;
        }
      } catch (e) {
        console.error('Error cargando mensajes:', e);
      }

      // Optimistic: mark no_leidos = 0 in DB (best effort)
      fetch(`${API}/api/chats`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, no_leidos: 0 }),
      }).catch(() => {});

      renderChatList();
      actualizarInboxBadge();
      renderChatWindow();
      iniciarPolling(id);
    }
```

- [ ] **Step 5: Update `iniciarPolling()`**

Replace (originally lines 746-777):

```js
    function iniciarPolling(chatId) {
      if (pollingInterval) clearInterval(pollingInterval);
      pollingInterval = setInterval(async () => {
        if (!chatId) return;
        const url = ultimoMensajeAt
          ? `${API}/api/messages?chat_id=${chatId}&after=${encodeURIComponent(ultimoMensajeAt)}`
          : `${API}/api/messages?chat_id=${chatId}`;
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const nuevos = await res.json();
          if (nuevos.length > 0) {
            const chat = getChat(chatId);
            if (chat) {
              nuevos.forEach(m => {
                chat.mensajes.push({
                  de: m.direccion === 'saliente' ? 'agente' : 'cliente',
                  texto: m.texto,
                  hora: formatHora(m.enviado_at),
                  leido: m.leido,
                  ia: m.enviado_por_ia,
                });
              });
              ultimoMensajeAt = nuevos[nuevos.length - 1].enviado_at;
              renderChatWindow();
            }
          }
        } catch (e) {
          console.error('Error en polling:', e);
        }
      }, 3000);
    }
```

with:

```js
    function iniciarPolling(chatId) {
      if (pollingInterval) clearInterval(pollingInterval);
      pollingInterval = setInterval(async () => {
        if (!chatId) return;
        const url = ultimoMensajeAt
          ? `${API}/api/messages?chat_id=${chatId}&after=${encodeURIComponent(ultimoMensajeAt)}`
          : `${API}/api/messages?chat_id=${chatId}`;
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const nuevos = await res.json();
          if (nuevos.length > 0) {
            const chat = getChat(chatId);
            if (chat) {
              nuevos.forEach(m => {
                chat.mensajes.push({
                  de: m.remitente === 'viajero' ? 'viajero' : m.remitente,
                  texto: m.contenido,
                  hora: formatHora(m.created_at),
                });
              });
              ultimoMensajeAt = nuevos[nuevos.length - 1].created_at;
              renderChatWindow();
            }
          }
        } catch (e) {
          console.error('Error en polling:', e);
        }
      }, 3000);
    }
```

- [ ] **Step 6: Update `enviarMensaje()`**

At (originally) lines 806-826, replace:

```js
      const chat = getChat(chatActivoId);
      if (chat) {
        chat.mensajes.push({ de: "agente", texto, hora: horaActual(), leido: false });
        chat.ultimoMensaje = texto;
        chat.hora = horaActual();
        renderChatList();
        renderChatWindow();
      }

      try {
        const res = await fetch(`${API}/api/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatActivoId, texto }),
        });
        if (!res.ok) {
          console.error("Error al enviar:", await res.json());
        } else {
          const data = await res.json();
          ultimoMensajeAt = data.message?.enviado_at || new Date().toISOString();
        }
      } catch (e) {
        console.error("Error de red al enviar:", e);
      }
```

with:

```js
      const chat = getChat(chatActivoId);
      if (chat) {
        chat.mensajes.push({ de: "agente", texto, hora: horaActual() });
        chat.ultimoMensaje = texto;
        chat.hora = horaActual();
        renderChatList();
        renderChatWindow();
      }

      try {
        const res = await fetch(`${API}/api/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatActivoId, texto }),
        });
        if (!res.ok) {
          console.error("Error al enviar:", await res.json());
        } else {
          const data = await res.json();
          ultimoMensajeAt = data.message?.created_at || new Date().toISOString();
        }
      } catch (e) {
        console.error("Error de red al enviar:", e);
      }
```

- [ ] **Step 7: Verify no leftover references to removed fields**

Run: `grep -n "direccion\|enviado_at\|NUMERO_ID\|ETIQUETAS\b" index.html`
Expected: no output

- [ ] **Step 8: Commit**

```bash
git add index.html
git commit -m "feat(ui): load/poll/send against viajeros+tramites shaped API responses"
```

---

## Task 16: `index.html` — Trámites panel (replaces Pedidos)

**Files:**
- Modify: `index.html` (HTML: replace Panel Pedidos block; JS: replace the Pedidos section)

**Interfaces:**
- Consumes: `GET/POST/PATCH /api/tramites` (Task 4).
- Produces: `#panel-tramites` referenced by Task 13's `navegarA()`, `cargarTramites()`/`initTramites()` referenced by Task 13's `init()`.

- [ ] **Step 1: Replace the Panel Pedidos HTML block**

Replace the entire block (originally lines 206-275, `<!-- PANEL PEDIDOS -->` through its closing `</section>`):

```html
    <!-- PANEL TRÁMITES -->
    <section id="panel-tramites" class="hidden flex-1 flex flex-col min-w-0 overflow-hidden" style="background: var(--surface-bg);">
      <header class="h-[72px] shrink-0 px-6 flex items-center justify-between border-b bg-white" style="border-color: var(--border-soft);">
        <h2 class="font-bold text-lg" style="color: var(--texto-principal);">Trámites</h2>
        <button id="btn-nuevo-tramite" class="flex items-center gap-2 px-4 py-2 rounded-lg text-white text-sm font-semibold" style="background: var(--azul-egeo);">
          <span class="material-symbols-outlined text-[18px]">add</span> Nuevo trámite
        </button>
      </header>

      <!-- Stats bar -->
      <div id="tramites-stats" class="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 shrink-0"></div>

      <!-- Filtros -->
      <div class="px-4 pb-3 flex items-center gap-3 flex-wrap shrink-0">
        <select id="tramites-filtro-estado" class="rounded-lg border px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);">
          <option value="todos">Todos los estados</option>
          <option value="Contacto Inicial">Contacto Inicial</option>
          <option value="Recopilando Documentos">Recopilando Documentos</option>
          <option value="Solicitud Enviada">Solicitud Enviada</option>
          <option value="Cita Agendada">Cita Agendada</option>
          <option value="En Resolución">En Resolución</option>
          <option value="Aprobado">Aprobado</option>
          <option value="Rechazado">Rechazado</option>
        </select>
        <select id="tramites-filtro-tipo-visa" class="rounded-lg border px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);">
          <option value="todos">Todos los tipos de visa</option>
          <option value="EE.UU. Turismo/Negocios (B1/B2)">EE.UU. Turismo/Negocios (B1/B2)</option>
          <option value="Canadá (Visitor Visa)">Canadá (Visitor Visa)</option>
          <option value="México (Visa de Turista)">México (Visa de Turista)</option>
        </select>
        <select id="tramites-filtro-periodo" class="rounded-lg border px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);">
          <option value="">Todos</option>
          <option value="hoy">Hoy</option>
          <option value="semana">Esta semana</option>
          <option value="mes">Este mes</option>
        </select>
      </div>

      <!-- Tabla -->
      <div class="flex-1 overflow-y-auto custom-scroll px-4">
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b" style="border-color: var(--border-soft);">
              <th class="text-left py-2 px-2 font-semibold" style="color: var(--texto-secundario);">Viajero</th>
              <th class="text-left py-2 px-2 font-semibold" style="color: var(--texto-secundario);">Tipo de visa</th>
              <th class="text-left py-2 px-2 font-semibold" style="color: var(--texto-secundario);">Pasaporte</th>
              <th class="text-left py-2 px-2 font-semibold" style="color: var(--texto-secundario);">Estado</th>
              <th class="text-left py-2 px-2 font-semibold" style="color: var(--texto-secundario);">Cita</th>
              <th class="py-2 px-2"></th>
            </tr>
          </thead>
          <tbody id="tramites-tbody"></tbody>
        </table>
      </div>

      <!-- Modal nuevo trámite -->
      <div id="modal-tramite" class="hidden fixed inset-0 z-50 flex items-center justify-center" style="background: rgba(0,0,0,0.4);">
        <div class="bg-white rounded-xl p-6 w-full max-w-md shadow-xl">
          <h3 class="font-bold text-base mb-4">Nuevo trámite</h3>
          <div class="flex flex-col gap-3">
            <input id="tramite-buscar-viajero" type="text" placeholder="Buscar viajero existente por nombre o teléfono..."
              class="border rounded-lg px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);" />
            <div id="tramite-viajero-resultado" class="hidden max-h-40 overflow-y-auto border rounded-lg" style="border-color: var(--border-soft);"></div>
            <div class="grid grid-cols-2 gap-3">
              <input id="tramite-nombre" type="text" placeholder="Nombre *"
                class="border rounded-lg px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);" />
              <input id="tramite-apellido" type="text" placeholder="Apellido"
                class="border rounded-lg px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);" />
            </div>
            <input id="tramite-telefono" type="text" placeholder="Teléfono *"
              class="border rounded-lg px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);" />
            <select id="tramite-tipo-visa" class="border rounded-lg px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);">
              <option value="">Tipo de visa *</option>
              <option value="EE.UU. Turismo/Negocios (B1/B2)">EE.UU. Turismo/Negocios (B1/B2)</option>
              <option value="Canadá (Visitor Visa)">Canadá (Visitor Visa)</option>
              <option value="México (Visa de Turista)">México (Visa de Turista)</option>
            </select>
            <input id="tramite-pasaporte" type="text" placeholder="N° de pasaporte"
              class="border rounded-lg px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);" />
            <input id="tramite-fecha-cita" type="date"
              class="border rounded-lg px-3 py-2 text-sm outline-none" style="border-color: var(--border-soft);" />
            <textarea id="tramite-notas" rows="2" placeholder="Notas internas (opcional)"
              class="border rounded-lg px-3 py-2 text-sm outline-none resize-none" style="border-color: var(--border-soft);"></textarea>
          </div>
          <div class="flex gap-2 mt-4 justify-end">
            <button id="btn-cancelar-tramite" class="px-4 py-2 rounded-lg text-sm" style="color: var(--texto-secundario);">Cancelar</button>
            <button id="btn-guardar-tramite" class="px-4 py-2 rounded-lg text-sm text-white font-semibold" style="background: var(--azul-egeo);">Guardar trámite</button>
          </div>
        </div>
      </div>
    </section>
```

- [ ] **Step 2: Replace the Pedidos JS section**

Replace the whole block (originally lines 1205-1381, from `// ─── PEDIDOS ─────` through the end of `initPedidos()`):

```js
    // ─── TRÁMITES ────────────────────────────────────────────────────────────
    let tramiteViajeroSeleccionado = null;

    async function cargarTramites() {
      const estado = $('#tramites-filtro-estado').value;
      const tipoVisa = $('#tramites-filtro-tipo-visa').value;
      const periodo = $('#tramites-filtro-periodo').value;
      const params = new URLSearchParams();
      if (estado !== 'todos') params.set('estado', estado);
      if (tipoVisa !== 'todos') params.set('tipo_visa', tipoVisa);
      if (periodo) params.set('periodo', periodo);

      try {
        const res = await fetch(`${API}/api/tramites?${params}`);
        if (!res.ok) return;
        const tramites = await res.json();

        // Render stats cards
        const conteo = Object.fromEntries(ESTADOS_TRAMITE.map(e => [e, 0]));
        tramites.forEach(t => { if (conteo[t.estado] !== undefined) conteo[t.estado]++; });
        $('#tramites-stats').innerHTML = ESTADOS_TRAMITE.map((estado) => {
          const s = ESTADO_TRAMITE_STYLE[estado];
          return `<div class="bg-white rounded-xl p-4 border" style="border-color: var(--border-soft);">
            <div class="text-2xl font-bold" style="color: ${s.color};">${conteo[estado]}</div>
            <div class="text-xs mt-1" style="color: var(--texto-secundario);">${escapeHtml(estado)}</div>
          </div>`;
        }).join('');

        // Render tabla
        const tbody = $('#tramites-tbody');
        if (tramites.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" class="text-center py-8" style="color: var(--texto-placeholder);">Sin trámites para este filtro</td></tr>';
          return;
        }
        tbody.innerHTML = tramites.map(t => {
          const s = ESTADO_TRAMITE_STYLE[t.estado] || ESTADO_TRAMITE_STYLE['Contacto Inicial'];
          const options = ESTADOS_TRAMITE
            .map((e) => `<option value="${e}" ${e === t.estado ? 'selected' : ''}>${e}</option>`)
            .join('');
          const nombreViajero = [t.viajero?.nombre, t.viajero?.apellido].filter(Boolean).join(' ') || '—';
          const chatDelViajero = CHATS.find(c => c.viajero_id === t.viajero_id);
          return `<tr class="border-b hover:bg-gray-50 transition-colors" style="border-color: var(--border-soft);">
            <td class="py-3 px-2 font-medium">${escapeHtml(nombreViajero)}</td>
            <td class="py-3 px-2 text-sm">${escapeHtml(TIPO_VISA_CORTO[t.tipo_visa] || t.tipo_visa)}</td>
            <td class="py-3 px-2 text-sm" style="color: var(--texto-secundario);">${escapeHtml(t.numero_pasaporte || '—')}</td>
            <td class="py-3 px-2">
              <select data-tramite-id="${t.id}" class="tramite-estado-select text-xs rounded px-2 py-1 font-semibold border-0 outline-none cursor-pointer"
                style="background: ${s.bg}; color: ${s.color};">${options}</select>
            </td>
            <td class="py-3 px-2 text-sm">${t.fecha_cita || '—'}</td>
            <td class="py-3 px-2">
              ${chatDelViajero ? `<button data-chat-id="${chatDelViajero.id}" class="tramite-ir-chat p-1 rounded hover:bg-gray-100 transition-colors" title="Ver chat">
                <span class="material-symbols-outlined text-[18px]" style="color: var(--azul-egeo);">chat</span>
              </button>` : ''}
            </td>
          </tr>`;
        }).join('');

        // Event listeners para cambio de estado
        tbody.querySelectorAll('.tramite-estado-select').forEach(sel => {
          sel.addEventListener('change', async () => {
            const nuevoEstado = sel.value;
            const nuevoEstiloData = ESTADO_TRAMITE_STYLE[nuevoEstado] || ESTADO_TRAMITE_STYLE['Contacto Inicial'];
            sel.style.background = nuevoEstiloData.bg;
            sel.style.color = nuevoEstiloData.color;
            try {
              await fetch(`${API}/api/tramites?id=${sel.dataset.tramiteId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ estado: nuevoEstado }),
              });
              await cargarTramites();
              await loadInitialData();
              renderChatList();
            } catch (e) {
              console.error('Error cambiando estado:', e);
            }
          });
        });

        // Ir al chat del trámite
        tbody.querySelectorAll('.tramite-ir-chat').forEach(btn => {
          btn.addEventListener('click', () => {
            navegarA('inbox');
            seleccionarChat(btn.dataset.chatId);
          });
        });
      } catch (e) {
        console.error('Error cargando trámites:', e);
      }
    }

    function initTramites() {
      $('#tramites-filtro-estado').addEventListener('change', cargarTramites);
      $('#tramites-filtro-tipo-visa').addEventListener('change', cargarTramites);
      $('#tramites-filtro-periodo').addEventListener('change', cargarTramites);

      $('#btn-nuevo-tramite').addEventListener('click', () => {
        tramiteViajeroSeleccionado = null;
        $('#tramite-buscar-viajero').value = '';
        $('#tramite-nombre').value = '';
        $('#tramite-apellido').value = '';
        $('#tramite-telefono').value = '';
        $('#tramite-tipo-visa').value = '';
        $('#tramite-pasaporte').value = '';
        $('#tramite-fecha-cita').value = '';
        $('#tramite-notas').value = '';
        $('#tramite-viajero-resultado').classList.add('hidden');
        $('#modal-tramite').classList.remove('hidden');
      });

      $('#btn-cancelar-tramite').addEventListener('click', () => {
        $('#modal-tramite').classList.add('hidden');
      });

      $('#modal-tramite').addEventListener('click', e => {
        if (e.target === $('#modal-tramite')) $('#modal-tramite').classList.add('hidden');
      });

      // Buscar viajero existente en el modal (autocompletar)
      $('#tramite-buscar-viajero').addEventListener('input', async e => {
        const q = e.target.value.trim().toLowerCase();
        const div = $('#tramite-viajero-resultado');
        if (q.length < 2) { div.classList.add('hidden'); return; }
        const coincidencias = CHATS.filter(c =>
          c.nombre.toLowerCase().includes(q) || (c.telefono && c.telefono.includes(q))
        ).slice(0, 6);
        if (coincidencias.length === 0) { div.classList.add('hidden'); return; }
        div.classList.remove('hidden');
        div.innerHTML = coincidencias.map(c =>
          `<button class="tramite-viajero-opcion w-full text-left px-3 py-2 text-sm hover:bg-gray-50 transition-colors"
            data-viajero-id="${escapeHtml(c.viajero_id)}" data-nombre="${escapeHtml(c.nombre)}" data-telefono="${escapeHtml(c.telefono)}">
            <span class="font-medium">${escapeHtml(c.nombre)}</span>
            <span class="ml-2 text-xs" style="color: var(--texto-secundario);">${escapeHtml(c.telefono || '')}</span>
          </button>`
        ).join('');
        div.querySelectorAll('.tramite-viajero-opcion').forEach(btn => {
          btn.addEventListener('click', () => {
            tramiteViajeroSeleccionado = btn.dataset.viajeroId;
            const [nombre, ...resto] = btn.dataset.nombre.split(' ');
            $('#tramite-nombre').value = nombre || '';
            $('#tramite-apellido').value = resto.join(' ');
            $('#tramite-telefono').value = btn.dataset.telefono;
            $('#tramite-buscar-viajero').value = btn.dataset.nombre;
            div.classList.add('hidden');
          });
        });
      });

      $('#btn-guardar-tramite').addEventListener('click', async () => {
        const nombre = $('#tramite-nombre').value.trim();
        const telefono = $('#tramite-telefono').value.trim();
        const tipoVisa = $('#tramite-tipo-visa').value;
        if (!tipoVisa) { alert('Selecciona el tipo de visa'); return; }
        if (!tramiteViajeroSeleccionado && (!nombre || !telefono)) {
          alert('Selecciona un viajero existente o ingresa nombre y teléfono para uno nuevo');
          return;
        }

        const body = {
          tipo_visa: tipoVisa,
          numero_pasaporte: $('#tramite-pasaporte').value.trim() || null,
          fecha_cita: $('#tramite-fecha-cita').value || null,
          notas_internas: $('#tramite-notas').value.trim() || null,
        };
        if (tramiteViajeroSeleccionado) {
          body.viajero_id = tramiteViajeroSeleccionado;
        } else {
          body.viajero = { nombre, apellido: $('#tramite-apellido').value.trim() || null, telefono };
        }

        try {
          const res = await fetch(`${API}/api/tramites`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (res.ok) {
            $('#modal-tramite').classList.add('hidden');
            await cargarTramites();
            await loadInitialData();
            renderChatList();
          } else {
            const err = await res.json().catch(() => ({}));
            alert('Error guardando trámite: ' + (err.error || res.status));
          }
        } catch (e) {
          console.error('Error creando trámite:', e);
          alert('Error de red al guardar el trámite');
        }
      });
    }
```

- [ ] **Step 3: Verify no leftover Pedidos references**

Run: `grep -n "pedido\|cliente" index.html`
Expected: no output (the last remaining "cliente" mentions should already be gone after Tasks 13-15; this step catches anything missed)

- [ ] **Step 4: Commit**

```bash
git add index.html
git commit -m "feat(ui): add Trámites panel replacing Pedidos"
```

---

## Task 17: `index.html` — Analytics panel rendering

**Files:**
- Modify: `index.html` (JS: `renderAnalytics`, `cargarAnalytics` unchanged in shape but confirm it still just calls `/api/analytics`)

**Interfaces:**
- Consumes: the new `GET /api/analytics` shape from Task 9 (`mensajes`, `tramites.por_estado/por_tipo_visa/proximas_citas/top_viajeros`).

- [ ] **Step 1: Rewrite `renderAnalytics()`**

Replace the whole function (originally lines 1603-1678):

```js
    function renderAnalytics() {
      if (!analyticsData) return;
      const { mensajes, tramites } = analyticsData;
      const content = document.getElementById('analytics-content');
      if (!content) return;

      const porEstado = tramites.por_estado || {};
      const estadoCards = ESTADOS_TRAMITE.map((estado) =>
        estadoCard(estado, porEstado[estado] ?? 0, ESTADO_TRAMITE_STYLE[estado].color)
      ).join('');

      const porTipoVisa = tramites.por_tipo_visa || {};
      const tipoVisaRows = TIPOS_VISA.map((tipo) => {
        const count = porTipoVisa[tipo] ?? 0;
        return `<tr class="border-b border-gray-100">
          <td class="py-2 text-sm">${escapeHtml(tipo)}</td>
          <td class="py-2 text-sm font-semibold text-right">${count}</td>
        </tr>`;
      }).join('');

      const proximasCitasRows = tramites.proximas_citas?.length
        ? tramites.proximas_citas.map(c =>
            `<tr class="border-b border-gray-100">
              <td class="py-2 text-sm">${escapeHtml(c.fecha_cita)}</td>
              <td class="py-2 text-sm">${escapeHtml(c.nombre)}</td>
              <td class="py-2 text-sm" style="color:var(--texto-secundario)">${escapeHtml(TIPO_VISA_CORTO[c.tipo_visa] || c.tipo_visa)}</td>
            </tr>`
          ).join('')
        : '<tr><td colspan="3" class="py-4 text-center text-sm" style="color:var(--texto-secundario)">Sin citas próximas</td></tr>';

      const topViajerosRows = tramites.top_viajeros?.length
        ? tramites.top_viajeros.map(v =>
            `<tr class="border-b border-gray-100">
              <td class="py-2 text-sm">${escapeHtml(v.nombre || '—')}</td>
              <td class="py-2 text-sm" style="color:var(--texto-secundario)">${escapeHtml(v.telefono || '—')}</td>
              <td class="py-2 text-sm font-semibold text-right">${v.total_tramites ?? 0}</td>
            </tr>`
          ).join('')
        : '<tr><td colspan="3" class="py-4 text-center text-sm" style="color:var(--texto-secundario)">Sin datos</td></tr>';

      content.innerHTML = `
        <!-- MENSAJES -->
        <div class="mb-8">
          <h3 class="text-xs font-semibold uppercase tracking-wide mb-4 pb-2 border-b" style="color:var(--texto-secundario)">Mensajes</h3>
          <div class="grid grid-cols-2 sm:grid-cols-5 gap-3">
            ${metricCard('Conversaciones', mensajes.total_chats ?? 0)}
            ${metricCard('Con IA', mensajes.chats_con_ia ?? 0)}
            ${metricCard('Sin IA', mensajes.chats_sin_ia ?? 0)}
            ${metricCard('Entrantes', mensajes.mensajes_entrantes ?? 0)}
            ${metricCard('Salientes', mensajes.mensajes_salientes ?? 0)}
          </div>
        </div>

        <!-- TRÁMITES -->
        <div>
          <h3 class="text-xs font-semibold uppercase tracking-wide mb-4 pb-2 border-b" style="color:var(--texto-secundario)">Trámites</h3>
          <h4 class="text-sm font-medium mb-3">Por estado</h4>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">${estadoCards}</div>

          <h4 class="text-sm font-medium mb-3">Por tipo de visa</h4>
          <table class="w-full mb-6">
            <tbody>${tipoVisaRows}</tbody>
          </table>

          <h4 class="text-sm font-medium mb-3">Próximas citas (30 días)</h4>
          <table class="w-full mb-6">
            <thead>
              <tr class="border-b-2" style="border-color:var(--border-soft)">
                <th class="text-left py-2 text-xs font-semibold" style="color:var(--texto-secundario)">Fecha</th>
                <th class="text-left py-2 text-xs font-semibold" style="color:var(--texto-secundario)">Viajero</th>
                <th class="text-left py-2 text-xs font-semibold" style="color:var(--texto-secundario)">Visa</th>
              </tr>
            </thead>
            <tbody>${proximasCitasRows}</tbody>
          </table>

          <h4 class="text-sm font-medium mb-3">Top 5 viajeros por cantidad de trámites</h4>
          <table class="w-full">
            <thead>
              <tr class="border-b-2" style="border-color:var(--border-soft)">
                <th class="text-left py-2 text-xs font-semibold" style="color:var(--texto-secundario)">Viajero</th>
                <th class="text-left py-2 text-xs font-semibold" style="color:var(--texto-secundario)">Teléfono</th>
                <th class="text-right py-2 text-xs font-semibold" style="color:var(--texto-secundario)">Trámites</th>
              </tr>
            </thead>
            <tbody>${topViajerosRows}</tbody>
          </table>
        </div>
      `;
    }
```

`metricCard()` and `estadoCard()` (originally lines 1680-1692) are unchanged — leave them as-is.

- [ ] **Step 2: Verify no leftover "ventas"/"bidones"/"por_etiqueta" references**

Run: `grep -n "ventas\|bidon\|por_etiqueta\|top_clientes" index.html`
Expected: no output

- [ ] **Step 3: Commit**

```bash
git add index.html
git commit -m "feat(ui): rewrite Analytics panel around tramites"
```

---

## Task 18: `index.html` — Campaign modal filter + plantillas content

**Files:**
- Modify: `index.html` (HTML: destinatarios section of `#modal-campana`; JS: `PLANTILLAS_HSM`, `actualizarTotalCampana`, `initCampanas`'s submit handler)

**Interfaces:**
- Consumes: `POST /api/campaign` (Task 10) with `{filtro_estado_tramite?, filtro_tipo_visa?}`.

- [ ] **Step 1: Update `PLANTILLAS_HSM`**

Replace (originally lines 416-421):

```js
    const PLANTILLAS_HSM = [
      { nombre: "Confirmación de pedido", nombre_meta: "confirmacion_pedido", texto: "Hola {{nombre}}, tu pedido de {{cantidad}} bidón(es) fue confirmado. Llegará entre {{hora_inicio}} y {{hora_fin}}. Sierra Azul 💧" },
      { nombre: "Recordatorio de recarga", nombre_meta: "recordatorio_recarga", texto: "Hola {{nombre}}, notamos que hace {{dias}} días no realizas una recarga. ¿Necesitas agua ozonizada? Escríbenos al 959 349 049." },
      { nombre: "Seguimiento post-entrega", nombre_meta: "seguimiento_post_entrega", texto: "Hola {{nombre}}, ¿llegó bien tu pedido de Sierra Azul? Tu satisfacción es importante para nosotros." },
      { nombre: "Oferta primer bidón", nombre_meta: "oferta_primer_bidon", texto: "Hola {{nombre}}, te ofrecemos tu primer bidón de agua ozonizada Sierra Azul a S/5. Calidad certificada, entrega a domicilio en Huanta." }
    ];
```

with:

```js
    const PLANTILLAS_HSM = [
      { nombre: "Bienvenida", nombre_meta: "goviaje_bienvenida", texto: "Hola {{nombre}}, gracias por contactar a GoViaje. Cuéntanos a qué país deseas viajar y te ayudamos con tu trámite de visa." },
      { nombre: "Documentos pendientes", nombre_meta: "goviaje_documentos_pendientes", texto: "Hola {{nombre}}, para avanzar con tu trámite de visa nos falta que envíes algunos documentos. ¿Puedes enviarlos hoy?" },
      { nombre: "Recordatorio de cita", nombre_meta: "goviaje_recordatorio_cita", texto: "Hola {{nombre}}, te recordamos tu cita para la visa. Llega 15 minutos antes con tus documentos originales." },
      { nombre: "Resultado de trámite", nombre_meta: "goviaje_resultado_tramite", texto: "Hola {{nombre}}, tenemos una actualización sobre tu trámite de visa. Escríbenos si tienes dudas." }
    ];
```

- [ ] **Step 2: Replace the destinatarios section of the campaign modal HTML**

Replace (originally lines 383-395):

```html
          <div>
            <div class="text-sm font-semibold mb-2">Destinatarios</div>
            <label class="flex items-center gap-2 text-sm mb-2 cursor-pointer">
              <input type="checkbox" id="campana-usar-existentes" checked class="accent-[var(--azul-egeo)]" />
              Contactos existentes en la bandeja
            </label>
            <label class="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" id="campana-usar-csv" class="accent-[var(--azul-egeo)]" />
              Subir CSV (columnas: telefono, nombre)
            </label>
            <input id="campana-csv" type="file" accept=".csv" class="hidden mt-2 text-sm" />
            <div id="campana-csv-info" class="hidden text-xs mt-1" style="color: var(--texto-secundario);"></div>
          </div>
```

with:

```html
          <div>
            <div class="text-sm font-semibold mb-2">Destinatarios</div>
            <label class="flex items-center gap-2 text-sm mb-2 cursor-pointer">
              <input type="checkbox" id="campana-usar-existentes" checked class="accent-[var(--azul-egeo)]" />
              Viajeros existentes en la bandeja
            </label>
            <label class="flex items-center gap-2 text-sm mb-2 cursor-pointer">
              <input type="checkbox" id="campana-usar-csv" class="accent-[var(--azul-egeo)]" />
              Subir CSV (columnas: telefono, nombre)
            </label>
            <input id="campana-csv" type="file" accept=".csv" class="hidden mt-2 text-sm" />
            <div id="campana-csv-info" class="hidden text-xs mt-1" style="color: var(--texto-secundario);"></div>
            <label class="flex items-center gap-2 text-sm mt-2 cursor-pointer">
              <input type="checkbox" id="campana-usar-filtro" class="accent-[var(--azul-egeo)]" />
              Filtrar por estado de trámite / tipo de visa
            </label>
            <div id="campana-filtro-campos" class="hidden flex gap-2 mt-2">
              <select id="campana-filtro-estado" class="border rounded-lg px-3 py-2 text-sm outline-none flex-1" style="border-color: var(--border-soft);">
                <option value="">Cualquier estado</option>
                <option value="Contacto Inicial">Contacto Inicial</option>
                <option value="Recopilando Documentos">Recopilando Documentos</option>
                <option value="Solicitud Enviada">Solicitud Enviada</option>
                <option value="Cita Agendada">Cita Agendada</option>
                <option value="En Resolución">En Resolución</option>
                <option value="Aprobado">Aprobado</option>
                <option value="Rechazado">Rechazado</option>
              </select>
              <select id="campana-filtro-tipo-visa" class="border rounded-lg px-3 py-2 text-sm outline-none flex-1" style="border-color: var(--border-soft);">
                <option value="">Cualquier tipo de visa</option>
                <option value="EE.UU. Turismo/Negocios (B1/B2)">EE.UU. Turismo/Negocios (B1/B2)</option>
                <option value="Canadá (Visitor Visa)">Canadá (Visitor Visa)</option>
                <option value="México (Visa de Turista)">México (Visa de Turista)</option>
              </select>
            </div>
          </div>
```

- [ ] **Step 3: Wire the filter checkbox and update the submit handler**

Inside `initCampanas()`, after the existing `document.getElementById('campana-usar-existentes').addEventListener('change', actualizarTotalCampana);` line (originally line 1047), add:

```js
      document.getElementById('campana-usar-filtro').addEventListener('change', e => {
        document.getElementById('campana-filtro-campos').classList.toggle('hidden', !e.target.checked);
        actualizarTotalCampana();
      });
```

Then replace the submit handler body (originally lines 1059-1104, the `document.getElementById('btn-enviar-campana').addEventListener(...)` block):

```js
      document.getElementById('btn-enviar-campana').addEventListener('click', async () => {
        const nombre = document.getElementById('campana-nombre').value.trim();
        const plantilla = document.getElementById('campana-plantilla').value;
        if (!plantilla) { alert('Selecciona una plantilla'); return; }

        const destinatariosSeleccionados = document.getElementById('campana-usar-existentes').checked
          ? CHATS.map(c => ({ telefono: c.telefono, nombre: c.nombre, viajero_id: c.viajero_id }))
          : [];
        const csvPart = document.getElementById('campana-usar-csv').checked ? csvDestinatarios : [];
        const destinatarios = [...destinatariosSeleccionados, ...csvPart];

        const usarFiltro = document.getElementById('campana-usar-filtro').checked;
        const filtroEstado = usarFiltro ? (document.getElementById('campana-filtro-estado').value || undefined) : undefined;
        const filtroTipoVisa = usarFiltro ? (document.getElementById('campana-filtro-tipo-visa').value || undefined) : undefined;

        if (destinatarios.length === 0 && !usarFiltro) {
          alert('Selecciona al menos un grupo de destinatarios o activa el filtro por estado de trámite');
          return;
        }

        const btnEnviar = document.getElementById('btn-enviar-campana');
        btnEnviar.textContent = 'Enviando...';
        btnEnviar.disabled = true;

        try {
          const res = await fetch(`${API}/api/campaign`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              nombre,
              plantilla_nombre: plantilla,
              plantilla_params: null,
              destinatarios,
              filtro_estado_tramite: filtroEstado,
              filtro_tipo_visa: filtroTipoVisa,
            }),
          });
          const data = await res.json();
          document.getElementById('modal-campana').classList.add('hidden');
          if (res.ok) {
            mostrarToast(`Campaña "${nombre || plantilla}" encolada con ${data.total ?? destinatarios.length} destinatarios.`);
          } else {
            alert('Error al crear campaña: ' + (data.error || res.status));
          }
        } catch (e) {
          console.error('Error enviando campaña:', e);
          alert('Error de red al enviar la campaña');
        } finally {
          btnEnviar.textContent = 'Enviar campaña';
          btnEnviar.disabled = false;
        }
      });
```

- [ ] **Step 4: Update `abrirModalCampana()` to reset the new filter fields**

In `abrirModalCampana()` (originally lines 971-983), after the line `document.getElementById('campana-usar-existentes').checked = true;`, add:

```js
      document.getElementById('campana-usar-filtro').checked = false;
      document.getElementById('campana-filtro-campos').classList.add('hidden');
      document.getElementById('campana-filtro-estado').value = '';
      document.getElementById('campana-filtro-tipo-visa').value = '';
```

- [ ] **Step 5: Verify syntax of the HTML/script (basic sanity)**

Run: `node -e "require('fs').readFileSync('index.html','utf8')" && echo OK`
Expected: `OK` (this only confirms the file is readable/valid UTF-8, not that the embedded JS is syntactically correct — see Task 19 Step 2 for a real JS syntax check)

- [ ] **Step 6: Commit**

```bash
git add index.html
git commit -m "feat(ui): add tramite estado/tipo_visa filter to campaign modal"
```

---

## Task 19: End-to-end verification checklist

**Files:** none (verification only)

**Interfaces:** none

- [ ] **Step 1: Syntax-check every backend file**

Run:
```bash
for f in api/*.js api/_lib/*.js; do node -c "$f" || echo "FAILED: $f"; done
```
Expected: no `FAILED` lines.

- [ ] **Step 2: Extract and syntax-check the inline `<script>` from `index.html`**

```bash
node -e "
const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const match = html.match(/<script>([\s\S]*)<\/script>/);
fs.writeFileSync('/tmp/goviaje-inline.js', match[1]);
"
node -c /tmp/goviaje-inline.js
```
Expected: no output (exit code 0). If it fails, the error line number is relative to the extracted script, not `index.html` — locate the matching content in `index.html` to fix it.

- [ ] **Step 3: Run the unit tests**

Run: `npm test`
Expected: PASS, 5 tests, 0 failures.

- [ ] **Step 4: Grep sweep for leftover old terminology**

```bash
grep -rniE "\bpedido|\bcliente\b|contacto_id|numero_id|agente_id|etiqueta_id|\bcontactos\b" index.html api/*.js api/_lib/*.js
```
Expected: no output. (If something legitimately needs the substring — e.g. a future comment mentioning migration history — re-check it's not a functional leftover before ignoring.)

- [ ] **Step 5: Serve the static file and confirm it boots without a backend**

```bash
cd /Users/gianmac/goviaje-chat/goviaje-chat && python3 -m http.server 8931 &
sleep 1
curl -sf http://localhost:8931/index.html | grep -o "GoViaje · Bandeja de Trámites"
kill %1
```
Expected: prints `GoViaje · Bandeja de Trámites`. This only confirms the file is served and titled correctly — it cannot exercise the JS (no browser available in this environment) or the API (no Supabase/Meta credentials available). Flag to the user that a real browser click-through against a deployed/linked Vercel project is still needed before shipping.

- [ ] **Step 6: Write the manual QA checklist for the user**

Create `docs/superpowers/plans/2026-07-09-goviaje-manual-qa.md`:

```markdown
# Manual QA — GoViaje migration

Run these once `docs/migration_goviaje.sql` is applied to production Supabase
and `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `META_ACCESS_TOKEN`,
`META_PHONE_NUMBER_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` are set
in the Vercel project (or `.env` for `vercel dev`).

1. `vercel dev`, then in the browser: inbox loads with no console errors,
   shows "Sin resultados" or existing chats (no crash on empty DB).
2. Send yourself a WhatsApp message to the GoViaje number → confirm a new
   card appears in the inbox with your name, a default trámite badge
   ("EE.UU. Turismo/Negocios (B1/B2)"), and estado "Contacto Inicial".
3. Open the chat, send a reply from the UI → confirm it appears in
   WhatsApp and the card's "último mensaje" updates.
4. Go to Trámites → confirm your test viajero appears; change the estado
   via the dropdown → confirm the inbox card's estado chip updates after
   reopening Inbox.
5. Create a second trámite for the same viajero from the Trámites panel →
   confirm the inbox still shows ONE card for that viajero (not two), now
   reflecting the new trámite's tipo_visa/estado, and that the chat window
   still shows the full message history from before the second trámite.
6. Go to Analytics → confirm "Por estado" and "Por tipo de visa" counts
   match what's in the Trámites table for the selected período.
7. Go to the campaign modal → check "Filtrar por estado de trámite", pick
   "Contacto Inicial", pick a plantilla, send → confirm `campanas` and
   `campana_destinatarios` rows appear in Supabase with your test viajero
   as a recipient (worker cron will pick it up on its next run, or hit
   `GET /api/campaign-worker` manually to process it immediately).
```

- [ ] **Step 7: Commit**

```bash
git add docs/superpowers/plans/2026-07-09-goviaje-manual-qa.md
git commit -m "docs: add manual QA checklist for GoViaje migration"
```

---

## Self-Review Notes

- **Spec coverage:** every bullet in `docs/superpowers/specs/2026-07-08-goviaje-migration-design.md` maps to a task — DB migration (Task 1), API table (Tasks 3-11), UI table (Tasks 13-18), the "una tarjeta por viajero" / continuous-history decision (Tasks 3, 5, 7, 14, 15), campaigns filter-by-estado (Tasks 10, 18).
- **Type consistency checked:** `chats.js` embeds `viajero`/`tramite` keys → `loadInitialData` (Task 15) reads `c.viajero`/`c.tramite` → `renderChatList`/`renderChatWindow` (Task 14) read `c.nombre`/`c.tipoVisa`/`c.estado` set by `loadInitialData`. `messages.js` returns `remitente`/`contenido`/`created_at` → `seleccionarChat`/`iniciarPolling` (Task 15) map those exact field names → `renderChatWindow` (Task 14) reads `m.de`/`m.texto`/`m.hora` set by that mapping. `tramites.js` accepts `viajero_id` or `viajero:{nombre,apellido,telefono}` → Task 16's modal sends exactly that shape.
- **Resolved:** the earlier draft of this plan flagged missing `wamid` dedup on `mensajes` as a known limitation (the user's exact-fields schema had no such column). The user reviewed this and explicitly approved adding `wamid TEXT UNIQUE` via `ALTER TABLE` (Task 1) as the one approved exception to that rule; Tasks 6 and 7 now write and rely on it for idempotency.
