import { BOOKING_ATTEMPTS } from '@/lib/booking-limits';
import { MINUTE_MS } from '@/lib/time';

// TODO(albert): review the call length, the model, the voices and the retention
export const VOICE_SETTINGS = {
  maxCallSeconds: 300,
  silenceEndSeconds: 20,
  sessionWindowMs: 15 * MINUTE_MS,
  toolCallsPerSession: 40,
  bookAttemptsPerSession: BOOKING_ATTEMPTS,
  // A booking that never reported back (the Worker died) stops blocking after this.
  bookingStaleMs: MINUTE_MS,
  llm: 'glm-52',
  temperature: 0.4,
  // Hosted by ElevenLabs, like the primary, so no other provider ever reads a call.
  backupLlms: ['deepseek-v41-flash', 'qwen35-397b-a17b'],
  ttsModel: { en: 'eleven_flash_v2', es: 'eleven_flash_v2_5' },
  // null leaves ElevenLabs' default voice for the language
  voices: { en: null, es: null },
  retentionDays: 30,
  concurrency: 2,
  asrKeywords: [
    'Zenet Labs',
    'Holded',
    'Verifactu',
    'HubSpot',
    'Shopify',
    'Xero',
    'PrestaShop',
    'WooCommerce',
  ],
} as const;
