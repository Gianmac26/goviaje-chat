-- Insertar el número de Sierra Azul Huanta
-- Reemplazar 'TU_PHONE_NUMBER_ID' con el valor real de Meta Dashboard
INSERT INTO numeros (phone_number_id, display_name, numero_display)
VALUES ('TU_PHONE_NUMBER_ID', 'Sierra Azul Huanta', '+51 959 349 049');

-- Etiquetas iniciales
INSERT INTO etiquetas (numero_id, nombre, color_hex, orden)
SELECT id, 'Pedidos Nuevos', '#15803d', 1 FROM numeros LIMIT 1;
INSERT INTO etiquetas (numero_id, nombre, color_hex, orden)
SELECT id, 'Recargas', '#1d4ed8', 2 FROM numeros LIMIT 1;
INSERT INTO etiquetas (numero_id, nombre, color_hex, orden)
SELECT id, 'Consultas Distribuidores', '#b45309', 3 FROM numeros LIMIT 1;

-- Plantillas HSM iniciales
INSERT INTO plantillas_hsm (numero_id, nombre, nombre_meta, texto_preview)
SELECT id,
  'Confirmación de pedido',
  'confirmacion_pedido',
  'Hola {{1}}, tu pedido de {{2}} bidón(es) fue confirmado. Llegará entre {{3}} y {{4}}. Sierra Azul 💧'
FROM numeros LIMIT 1;

INSERT INTO plantillas_hsm (numero_id, nombre, nombre_meta, texto_preview)
SELECT id,
  'Recordatorio de recarga',
  'recordatorio_recarga',
  'Hola {{1}}, notamos que hace {{2}} días no realizas una recarga. ¿Necesitas agua ozonizada?'
FROM numeros LIMIT 1;

-- Agente inicial (Braulio)
INSERT INTO agentes (nombre, email, avatar, rol)
VALUES ('Braulio Ruiz', 'braulio@sierraazul.pe', 'BR', 'admin');
