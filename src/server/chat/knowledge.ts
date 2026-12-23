import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { consent as consentEn } from '@/content/en/consent';
import { consent as consentEs } from '@/content/es/consent';
import { verifactuDates } from '@/content/es/verifactu';
import {
  loadContactContent,
  loadHoldedPairContent,
  loadHomeContent,
  loadPricingContent,
  loadSectorContent,
  loadServiceIncludes,
  loadServicePageContent,
  loadVerifactuContent,
} from '@/content/load';
import type { Rich, ServicesHubContent } from '@/content/types';
import { CONTENT, legalEntity } from '@/lib/content';
import type { Locale } from '@/lib/i18n';
import { decodeEntities } from '@/lib/markdown';
import { isMeasured, metricText } from '@/lib/metrics';
import { formatPriceSummary } from '@/lib/money';
import { NAVIGATE_SECTIONS } from '@/lib/navigate';
import { pageLead } from '@/lib/page-lead';
import {
  HOLDED_PAGE_IDS,
  isServicePage,
  type PageId,
  pagesIn,
  SERVICE_PAGE_IDS,
  type SiteFlags,
} from '@/lib/page-registry';
import { PUBLIC_EMAIL } from '@/lib/site';
import { titleText } from '@/lib/title-text';
import * as privacyEn from '@/routes/{-$locale}/-legal/privacy-extras-en';
import * as privacyEs from '@/routes/{-$locale}/-legal/privacy-extras-es';
import { LADDER } from '@/server/chat/guard';

type Labels = {
  about: string;
  services: string;
  how: string;
  problems: string;
  cases: string;
  pages: string;
  verifactu: string;
  faq: string;
  navigate: string;
  privacy: string;
  legalPages: string;
  question: string;
  answer: string;
  price: string;
  timeline: string;
  includes: string;
  market: string;
  diagnosticApart: (price: string) => string;
  contact: (booking: boolean) => string;
  operator: (name: string, country: string) => string;
};

const LABELS: Record<Locale, Labels> = {
  en: {
    about: 'ABOUT',
    services: 'SERVICES AND OFFICIAL PRICES',
    how: 'HOW WE WORK',
    problems: 'PROBLEMS WE SOLVE',
    cases: 'CASES',
    pages: 'SERVICE PAGES',
    verifactu: 'VERIFACTU',
    faq: 'FAQ',
    navigate: 'PAGES YOU CAN OPEN WITH NAVIGATE',
    privacy: 'PRIVACY AND COOKIES OF THIS WEBSITE',
    legalPages:
      'For more detail, read the privacy or cookies page with get_page.',
    question: 'Q',
    answer: 'A',
    price: 'Price',
    timeline: 'Timeline',
    includes: 'Includes',
    market:
      "Prices on this site are in Singapore dollars (S$) and exclude GST. The Spanish site, for clients in Spain, lists its own prices in euros; don't quote them here.",
    diagnosticApart: (price) =>
      `Project prices never include the automation diagnostic: it is a separate fixed price (${price}), paid first, and credited to the project if you continue in time.`,
    contact: (booking) =>
      `Contact: ${PUBLIC_EMAIL}, the contact page${booking ? ', or a 30-minute call' : ''}.`,
    operator: (name, country) => `Operated by ${name}, ${country}.`,
  },
  es: {
    about: 'SOBRE NOSOTROS',
    services: 'SERVICIOS Y PRECIOS OFICIALES',
    how: 'CÓMO TRABAJAMOS',
    problems: 'PROBLEMAS QUE RESOLVEMOS',
    cases: 'CASOS',
    pages: 'PÁGINAS DE SERVICIO',
    verifactu: 'VERIFACTU',
    faq: 'PREGUNTAS FRECUENTES',
    navigate: 'PÁGINAS QUE PUEDES ABRIR CON NAVIGATE',
    privacy: 'PRIVACIDAD Y COOKIES DE ESTA WEB',
    legalPages:
      'Para más detalle, lee la página de privacidad o de cookies con get_page.',
    question: 'P',
    answer: 'R',
    price: 'Precio',
    timeline: 'Plazo',
    includes: 'Incluye',
    market:
      'Los precios de esta web son en euros y no incluyen el IVA. La web en inglés, para Singapur, tiene sus propios precios en dólares de Singapur; no los cites aquí.',
    diagnosticApart: (price) =>
      `Ningún precio de proyecto incluye el diagnóstico de automatización: es un precio fijo aparte (${price}), que se paga antes, y se descuenta del proyecto si sigues adelante a tiempo.`,
    contact: (booking) =>
      `Contacto: ${PUBLIC_EMAIL}, la página de contacto${booking ? ' o una llamada de 30 minutos' : ''}.`,
    operator: (name, country) => `Opera ${name}, ${country}.`,
  },
};

// What the privacy page itself says, rendered from its own components, and the
// cookie banner while analytics ship. Each channel gets its own retention.
const PRIVACY = {
  en: { page: privacyEn, consent: consentEn },
  es: { page: privacyEs, consent: consentEs },
} as const;

export type KnowledgeChannel = 'chat' | 'voice';

function textOf(component: FunctionComponent): string {
  const html = renderToStaticMarkup(createElement(component));
  return decodeEntities(html.replace(/<[^>]+>/g, '')).trim();
}

function privacyLines(locale: Locale, channel: KnowledgeChannel): string[] {
  const { page, consent } = PRIVACY[locale];
  const { dialog } = consent;
  const retention =
    channel === 'chat'
      ? [page.AssistantRetention]
      : [page.VoiceRetention, page.VoiceTransfer];
  const cookies = [
    consent.text,
    `${dialog.necessary}: ${dialog.necessaryText}`,
    `${dialog.analytics}: ${dialog.analyticsText}`,
    `${dialog.attribution}: ${dialog.attributionText}`,
  ];
  return [
    ...[...retention, page.EnquiryRetention].map(textOf).filter(Boolean),
    ...(__GA4_ID__ === null ? [] : cookies),
    LABELS[locale].legalPages,
  ];
}

function pageTitle(hub: ServicesHubContent, id: PageId): string {
  if (isServicePage(id)) return hub.cards[id].name;
  if (id === 'services') return titleText(hub.title);
  const landing = Object.entries(hub.landing).find(([key]) => key === id);
  return landing?.[1] ?? id;
}

function richText(parts: Rich): string {
  return parts
    .map((part) => (typeof part === 'string' ? part : part.text))
    .join('');
}

function section(heading: string, lines: readonly string[]): string {
  return `${heading}\n${lines.join('\n')}`;
}

async function landingLeads(
  locale: Locale,
  site: SiteFlags,
): Promise<{ id: PageId; name: string; lead: string }[]> {
  const published = new Set(pagesIn(locale, site));
  const services = SERVICE_PAGE_IDS.filter((id) => published.has(id)).map(
    async (id) => {
      const { copy, hub } = await loadServicePageContent(locale, id);
      return { id, name: hub.cards[id].name, lead: pageLead(copy.hero) };
    },
  );
  if (locale !== 'es') return Promise.all(services);
  const holded = HOLDED_PAGE_IDS.filter((id) => published.has(id)).map(
    async (id) => {
      const { copy, hub } = await loadHoldedPairContent(id);
      const stock = copy.sync.rows.find((row) => row.id === 'stock');
      const stockLine = stock
        ? ` Stock (${stock.data}): ${stock.direction}. ${stock.when}.`
        : '';
      return {
        id,
        name: hub.landing[id] ?? id,
        lead: `${pageLead(copy.hero)}${stockLine}`,
      };
    },
  );
  const sector = published.has('travelAgencies')
    ? [
        loadSectorContent().then(({ copy, hub }) => ({
          id: 'travelAgencies' as const,
          name: hub.landing.travelAgencies ?? 'travelAgencies',
          lead: pageLead(copy.hero),
        })),
      ]
    : [];
  return Promise.all([...services, ...holded, ...sector]);
}

// The page says "the dates in the table"; the visitor of the chat sees no table.
const VERIFACTU_PENDING = `El ${verifactuDates.announcedOn}, Hacienda anunció que modificará el reglamento para aplicar estas obligaciones a partir de ${verifactuDates.announcedTo}. Hasta que esa modificación se publique en el BOE, siguen valiendo el ${verifactuDates.companies} para las sociedades y el ${verifactuDates.others} para el resto.`;

async function verifactuLines(locale: Locale, site: SiteFlags) {
  if (locale !== 'es' || !pagesIn(locale, site).includes('verifactu'))
    return [];
  const { copy, hub } = await loadVerifactuContent();
  const { deadlines } = copy;
  return [
    `- ${hub.landing.verifactu ?? 'Verifactu'}: ${pageLead(copy.hero)}`,
    ...deadlines.rows.map((row) => `- ${row.who}: ${row.date}`),
    `- ${VERIFACTU_PENDING}`,
    `- ${deadlines.producers}`,
    `- ${deadlines.checked}`,
  ];
}

export async function buildKnowledge(
  locale: Locale,
  site: SiteFlags,
  channel: KnowledgeChannel,
): Promise<string> {
  const labels = LABELS[locale];
  const [{ home, faq }, { page, services, hub }, includes, contact] =
    await Promise.all([
      loadHomeContent(locale),
      loadPricingContent(locale),
      loadServiceIncludes(locale),
      loadContactContent(locale),
    ]);
  const entity = legalEntity(locale);
  const { founder, countryNames } = CONTENT[locale];
  const [leads, verifactu] = await Promise.all([
    landingLeads(locale, site),
    verifactuLines(locale, site),
  ]);
  const booking = site.booking.published;

  const about = section(labels.about, [
    home.hero.lead,
    labels.operator(entity.legalName, countryNames[entity.address.country]),
    `${founder.name}, ${founder.role}. ${richText(founder.bio)}`,
    labels.market,
    labels.contact(booking),
  ]);
  const offer = section(labels.services, [
    ...LADDER.map((id) => {
      const { name, summary, prices } = services[id];
      const timeline = page.timelines[id];
      const parts = [
        `- ${name} [${id}]: ${summary}`,
        `${labels.price}: ${formatPriceSummary(locale, prices)}.`,
        timeline ? `${labels.timeline}: ${timeline}.` : '',
        `${labels.includes}: ${includes[id].join('; ')}.`,
      ];
      return parts.filter(Boolean).join(' ');
    }),
    labels.diagnosticApart(
      formatPriceSummary(locale, services.diagnostic.prices),
    ),
    page.taxNote,
  ]);
  const process = section(
    labels.how,
    home.process.steps.map((step) => `- ${step.label}: ${step.text}`),
  );
  const problems = section(
    labels.problems,
    home.problems.items.map(
      (item) =>
        `- ${item.title}: ${item.problem} ${home.problems.fixLabel}: ${item.fix}`,
    ),
  );
  const cases = section(
    labels.cases,
    home.cases.items.map((item) => {
      const metrics = item.metrics
        .filter(isMeasured)
        .map((metric) => `${metric.label}: ${metricText(locale, metric)}`);
      return [
        `- ${item.name} (${item.tag.join(', ')}): ${item.context}`,
        `${home.cases.automatedLabel}: ${item.automated.join('; ')}.`,
        ...metrics,
      ].join(' ');
    }),
  );
  const pages = section(
    labels.pages,
    leads.map((lead) => `- ${lead.name} [${lead.id}]: ${lead.lead}`),
  );
  const faqs = section(
    labels.faq,
    faq.flatMap((item) => [
      `${labels.question}: ${item.question}`,
      `${labels.answer}: ${item.answer}`,
    ]),
  );
  const targets = section(labels.navigate, [
    ...pagesIn(locale, site).map((id) => `- ${id}: ${pageTitle(hub, id)}`),
    // The contact page's booking door: agents keep `book` as a target.
    ...(booking ? [`- book: ${contact.doors.book.title}`] : []),
    `- home sections: ${NAVIGATE_SECTIONS.join(', ')}`,
  ]);
  return [
    about,
    offer,
    process,
    problems,
    cases,
    pages,
    ...(verifactu.length > 0 ? [section(labels.verifactu, verifactu)] : []),
    faqs,
    section(labels.privacy, privacyLines(locale, channel)),
    targets,
  ].join('\n\n');
}
