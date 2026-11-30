export const DEMO_NUMBER_ID = 'demo-phone-1';

export const demoContacts = {
  valentina: { name: 'Valentina Rossi', phone: '5491155550101' },
  joaquin: { name: 'Joaquín Medina', phone: '5491155550102' },
  camila: { name: 'Camila Ortiz', phone: '5491155550103' },
  nuevo: { name: 'Contacto sin registrar', phone: '5491155550104' },
} as const;

export function demoWebhookBody(input: { phoneNumberId: string; phone: string; messageId: string; text: string; type: string; now: Date }) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'SIM', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: input.phoneNumberId },
      messages: [{
        from: input.phone, id: input.messageId, timestamp: String(Math.floor(input.now.getTime() / 1000)), type: input.type,
        ...(input.type === 'text' ? { text: { body: input.text } } : {}),
      }],
    } }] }],
  });
}
