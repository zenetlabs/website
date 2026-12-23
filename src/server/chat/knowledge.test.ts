import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { verifactuDeadlineNote } from '@/content/es/verifactu';
import { loadHomeContent, loadPricingContent } from '@/content/load';
import { legalEntity } from '@/lib/content';
import { locales } from '@/lib/i18n';
import { decodeEntities } from '@/lib/markdown';
import { formatPriceSummary } from '@/lib/money';
import { pagesIn, type SiteFlags } from '@/lib/page-registry';
import { PrivacyEn } from '@/routes/{-$locale}/-legal/privacy-en';
import { PrivacyEs } from '@/routes/{-$locale}/-legal/privacy-es';
import * as extrasEn from '@/routes/{-$locale}/-legal/privacy-extras-en';
import * as extrasEs from '@/routes/{-$locale}/-legal/privacy-extras-es';
import { buildKnowledge } from '@/server/chat/knowledge';
import { SPANISH } from '../../../test/landing';

const LIVE: SiteFlags = {
  calculator: { published: true },
  booking: { published: true },
};
const DARK: SiteFlags = {
  calculator: { published: false },
  booking: { published: false },
};
const LADDER = [
  'diagnostic',
  'integration',
  'agent',
  'web',
  'training',
  'maintenance',
  'growth',
] as const;

describe.each(locales)('buildKnowledge(%s)', (locale) => {
  it('carries every official price summary and every home FAQ question', async () => {
    const text = await buildKnowledge(locale, LIVE, 'chat');
    const { services } = await loadPricingContent(locale);
    for (const id of LADDER) {
      expect(text).toContain(formatPriceSummary(locale, services[id].prices));
    }
    const { faq } = await loadHomeContent(locale);
    for (const item of faq) expect(text).toContain(item.question);
  });

  it('states the two approved figures with their qualifiers', async () => {
    const text = await buildKnowledge(locale, LIVE, 'chat');
    expect(text).toContain(
      locale === 'en' ? '8 h (estimated)' : '8 h (estimación)',
    );
    expect(text).toContain(locale === 'en' ? 'about 40' : 'unos 40');
  });

  it('lists every published page id as a navigate target', async () => {
    for (const site of [LIVE, DARK]) {
      const text = await buildKnowledge(locale, site, 'chat');
      const section = text.slice(text.indexOf('NAVIGATE'));
      for (const id of pagesIn(locale, site)) {
        expect(section).toContain(`- ${id}:`);
      }
    }
  });

  it('leaves out pages whose flag is off', async () => {
    const text = await buildKnowledge(locale, DARK, 'chat');
    expect(text).not.toContain('- book:');
    expect(text).not.toContain('- calculator:');
    expect(await buildKnowledge(locale, LIVE, 'chat')).toContain('- book:');
  });

  it('holds no placeholder, null, link or Markdown link', async () => {
    const text = await buildKnowledge(locale, LIVE, 'chat');
    expect(text).not.toMatch(/TODO|\[X\]|\bnull\b|undefined|https?:|\]\(/);
  });

  it('stays within the size budget', async () => {
    expect(
      (await buildKnowledge(locale, LIVE, 'chat')).length,
    ).toBeLessThanOrEqual(24_000);
  });

  it('says the diagnostic is apart from every project price', async () => {
    const text = await buildKnowledge(locale, LIVE, 'chat');
    const { services } = await loadPricingContent(locale);
    const price = formatPriceSummary(locale, services.diagnostic.prices);
    expect(text).toContain(
      locale === 'en'
        ? `Project prices never include the automation diagnostic: it is a separate fixed price (${price})`
        : `Ningún precio de proyecto incluye el diagnóstico de automatización: es un precio fijo aparte (${price})`,
    );
  });

  it('points at nothing the chat visitor cannot see', async () => {
    const text = await buildKnowledge(locale, LIVE, 'chat');
    expect(text).not.toMatch(
      /the table|la tabla|this page|esta página|form on this|formulario de esta/i,
    );
  });

  it('quotes only its own market currency', async () => {
    const text = await buildKnowledge(locale, LIVE, 'chat');
    if (locale === 'es') {
      expect(text).not.toContain('S$ ');
      expect(text).toContain('euros');
    } else {
      expect(text).not.toContain('€');
    }
  });
});

const PRIVACY_PAGES = { en: PrivacyEn, es: PrivacyEs };

describe.each(locales)('buildKnowledge(%s) privacy', (locale) => {
  const pageText = () =>
    renderToStaticMarkup(
      createElement(PRIVACY_PAGES[locale], {
        title: 'Privacy',
        entity: legalEntity(locale),
      }),
    ).replace(/<[^>]+>/g, '');

  it.each(['chat', 'voice'] as const)(
    'states the %s retention in the privacy page words',
    async (channel) => {
      const text = await buildKnowledge(locale, LIVE, channel);
      const page = decodeEntities(pageText());
      const extras = locale === 'en' ? extrasEn : extrasEs;
      const stated = [
        channel === 'chat' ? extras.AssistantRetention : extras.VoiceRetention,
        extras.EnquiryRetention,
      ].map((part) =>
        decodeEntities(
          renderToStaticMarkup(createElement(part)).replace(/<[^>]+>/g, ''),
        ),
      );
      for (const sentence of stated) {
        expect(text).toContain(sentence);
        expect(page).toContain(sentence);
      }
      expect(text).toContain('get_page');
      expect(text).toContain('Google Analytics');
    },
  );

  it('keeps each channel to its own retention', async () => {
    const chat = await buildKnowledge(locale, LIVE, 'chat');
    const voice = await buildKnowledge(locale, LIVE, 'voice');
    expect(chat).not.toContain('ElevenLabs');
    expect(voice).toContain('ElevenLabs');
    expect(voice).not.toContain(
      locale === 'en'
        ? 'Assistant conversations'
        : 'Conversaciones del asistente',
    );
  });
});

describe('buildKnowledge differences', () => {
  it('states no Verifactu deadline nor postponement on any Spanish surface', async () => {
    const { home, faq } = await loadHomeContent('es');
    const surfaces = [
      JSON.stringify(home.verifactu),
      faq.find(({ id }) => id === 'verifactu')?.answer,
      JSON.stringify(SPANISH.verifactu),
      await buildKnowledge('es', LIVE, 'chat'),
    ];
    for (const text of surfaces) {
      expect(text).toContain('Verifactu');
      expect(text).not.toMatch(/BOE|2027|2028|[Aa]plaza/);
    }
  });

  it('has the Verifactu note and the Holded pages in Spanish only', async () => {
    const es = await buildKnowledge('es', LIVE, 'chat');
    const en = await buildKnowledge('en', LIVE, 'chat');
    expect(es).toContain('VERIFACTU');
    expect(es).toContain(verifactuDeadlineNote);
    expect(es).toContain('holdedPrestashop');
    expect(en).not.toContain('VERIFACTU');
  });

  it('keeps both locales to the same sections apart from the Spanish-only one', async () => {
    const headings = (text: string) =>
      text.split('\n').filter((line) => /^[A-ZÁÉÍÓÚÑ ]{3,}$/.test(line));
    const en = headings(await buildKnowledge('en', LIVE, 'chat'));
    const es = headings(await buildKnowledge('es', LIVE, 'chat')).filter(
      (h) => h !== 'VERIFACTU',
    );
    expect(es).toHaveLength(en.length);
  });

  it('does not offer a call while booking is dark', async () => {
    expect(await buildKnowledge('en', DARK, 'chat')).not.toContain(
      '30-minute call',
    );
    expect(await buildKnowledge('en', LIVE, 'chat')).toContain(
      '30-minute call',
    );
  });
});

describe('buildKnowledge Holded stock', () => {
  it('says which way the stock goes for the pairs that sync it', async () => {
    const text = await buildKnowledge('es', LIVE, 'chat');
    expect(text).toContain(
      'Stock (Stock por referencia (SKU)): De Holded a PrestaShop, o en los dos sentidos.',
    );
    expect(text).toContain(
      'Stock (Stock por SKU): De Holded a WooCommerce, o en los dos sentidos.',
    );
  });
});
