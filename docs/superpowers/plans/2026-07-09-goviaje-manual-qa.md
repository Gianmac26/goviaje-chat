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
   as a recipient. **Note:** `vercel.json` has no `crons` entry pointing at
   `/api/campaign-worker` (this was already true before the GoViaje
   migration — campaigns were never auto-scheduled). A created campaign
   will sit in `pendiente` until you either add a Vercel Cron entry for
   `GET /api/campaign-worker` or trigger it manually/externally on a
   schedule. Hit `GET /api/campaign-worker` manually to process it now.
