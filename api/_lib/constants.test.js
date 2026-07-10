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
