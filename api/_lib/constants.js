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
