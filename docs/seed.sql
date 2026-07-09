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
