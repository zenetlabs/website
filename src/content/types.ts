import type { HolidayRegion } from '@/content/booking-holidays';
import type { BookingZone } from '@/content/booking-rules';
import type { ClosedReason } from '@/lib/booking-calendar';
import type {
  ProjectType,
  ToolId,
  Urgency,
  Volume,
} from '@/lib/calculator-answers';
import type { NavigateSection, NavigateTarget } from '@/lib/navigate';
import type { LandingPageId, PageId, ServicePageId } from '@/lib/page-registry';
import type { PortfolioKey } from '@/lib/portfolio';
import type { WebMcpToolName } from '@/lib/webmcp/names';

export type Currency = 'SGD' | 'EUR';
export type Country = 'SG' | 'ES';

export type PostalAddress = {
  streetAddress: string;
  postalCode: string;
  locality: string;
  region?: string;
  country: Country;
};

export type SpanishLegalClauses = {
  controller: string;
  dataProtectionOfficer: string;
  holder: string;
  formAcknowledgement: string;
  processors: string;
  transferPlaces: string;
  recordsRetention: string;
  authorities: string;
  governingLaw: string;
};

export type LegalEntity = {
  kind: 'company' | 'sole-trader';
  legalName: string;
  taxId: { scheme: 'UEN' | 'NIF'; value: string };
  address: PostalAddress | null;
  foundingYear?: string;
  founder?: string;
  jsonLd: {
    type: 'Organization' | 'ProfessionalService';
    idPath: `/${string}`;
    urlPath: `/${string}`;
  };
};

export type PublishedEntity = LegalEntity & { address: PostalAddress };

export type PageMeta = {
  title: string;
  metaTitle: string;
  description: string;
};

export type TitleParts = { before: string; emphasis: string; after: string };
export type RichPart = string | { text: string; href: string };
export type Rich = readonly RichPart[];

export type ServiceId =
  | 'diagnostic'
  | 'integration'
  | 'agent'
  | 'web'
  | 'training'
  | 'maintenance'
  | 'growth';

export const PRICE_UNITS = ['one-off', 'month', 'day'] as const;
export type PriceUnit = (typeof PRICE_UNITS)[number];

export type Price = {
  id: string;
  label?: string;
  note?: string;
  min: number;
  max?: number;
  qualifier?: 'from';
  unit: PriceUnit;
  currency: Currency;
};

export type Service = {
  id: ServiceId;
  name: string;
  summary: string;
  prices: readonly [Price, ...Price[]];
};
export type Services = Record<ServiceId, Service>;

export type FaqItem = {
  id: string;
  question: string;
  answer: string;
  group?: FaqGroupId;
};

export type FaqGroupId = 'scope' | 'terms' | 'trust';
export type HomeFaqItem = FaqItem & { group: FaqGroupId };
export type FaqGroup = { id: FaqGroupId; label: string };

// `approx` is the word before a rounded figure ("about"), `estimate` the word
// that marks a figure we estimated rather than counted.
export type Metric = {
  id: string;
  label: string;
  value: number | null;
  unit: string;
  approx?: string;
  estimate?: string;
};
export type PageLink = { page: PageId; label: string };

export type FlowActor = 'tool' | 'agent' | 'human';
// The customer's tools drawn in a flow figure, in their own colours.
export type FlowTool =
  | 'shopify'
  | 'xero'
  | 'sheets'
  | 'hubspot'
  | 'gmail'
  | 'whatsapp'
  | 'woocommerce'
  | 'prestashop'
  | 'holded';
// A tile in a flow row: a tool, a custom app, our agent or the person.
export type FlowTile = FlowTool | 'app' | 'agent' | 'human';
export type FlowStep = { actor: FlowActor; label: string; tool?: FlowTool };
export type CaseFlow = { caption: string; steps: readonly FlowStep[] };
export type FlowSectionCopy = SectionCopy & CaseFlow;
export type ApprovalCopy = {
  title: string;
  detail: string;
  approve: string;
  hold: string;
};

export type CaseStudy = {
  id: 'viatsy' | 'taplany';
  name: string;
  tag: readonly string[];
  context: string;
  automated: readonly string[];
  metrics: readonly Metric[];
  link?: PageLink;
  flow?: CaseFlow;
};

export type Photo = { src: `/${string}`; width: number; height: number };
export type Founder = {
  name: string;
  role: string;
  bio: Rich;
  photo: Photo | null;
  sameAs: readonly string[];
};

export type CompanyCopy = Record<
  PortfolioKey,
  { category: string; description: string }
>;

export type SectionCopy = { title: TitleParts; lead?: string };

// The tiles of the home hero's switchboard: the customer's tools and the person.
export type StageTile =
  | 'shopify'
  | 'woocommerce'
  | 'prestashop'
  | 'gmail'
  | 'whatsapp'
  | 'sheets'
  | 'xero'
  | 'hubspot'
  | 'human';
export type StageJob = 'orders' | 'invoices' | 'customers';
export type StageCopy = {
  agent: string;
  tools: Record<StageTile, string>;
  jobs: Record<StageJob, { name: string; text: string }>;
  skip: string;
  replay: string;
  // Read after the visible word, so the button's name is "Skip the animation"
  control: string;
};

export type HomeContent = {
  hero: {
    title: TitleParts;
    lead: string;
    // `{price}` is the diagnostic's price from the ladder.
    fact: string;
    primary: string;
    stage: StageCopy;
  };
  desk: DeskCopy;
  companies: { title: string; items: CompanyCopy };
  problems: SectionCopy & {
    todayLabel: string;
    fixLabel: string;
    items: readonly {
      id: 'orders' | 'invoices' | 'customers';
      title: string;
      problem: string;
      fix: string;
    }[];
  };
  verifactu?: {
    title: TitleParts;
    paragraphs: readonly string[];
    cta: string;
    checked: string;
  };
  services: SectionCopy & {
    more: string;
    calculator: string;
    book: string;
    oneOff: string;
    timeline: string;
    plan: { title: string; items: readonly string[] };
  };
  process: SectionCopy & {
    steps: readonly {
      id: 'diagnose' | 'pilot' | 'scale' | 'maintain';
      label: string;
      text: string;
    }[];
  };
  cases: SectionCopy & {
    more?: string;
    automatedLabel: string;
    actors: Record<FlowActor, string>;
    items: readonly CaseStudy[];
  };
  faq: SectionCopy & { groups: readonly FaqGroup[] };
  contact: SectionCopy & {
    mail: string;
    human: string;
    book: string;
    // Present only while voice is published; the loader drops it otherwise.
    voice?: { text: string; button: string };
  };
  // The doors in the closing band. `call` is present only while voice is
  // published; the loader drops it otherwise.
  doors: {
    call?: DoorCopy;
    write: DoorCopy;
  };
};

export type DoorCopy = { title: string; text: string };

// What the closing desk of home and of the service and landing pages says
export type DeskCloseCopy = {
  desk: DeskCopy;
  doors: HomeContent['doors'];
  human: string;
};

export type AssistantIntro = {
  title: string;
  badge: string;
  welcome: string;
  welcomeBooking: string;
  suggestions: readonly [string, string];
  inputLabel: string;
  placeholder: string;
  send: string;
};

export type DeskCopy = {
  label: string;
  intro: AssistantIntro;
  // The desk while the assistant is dark: a person answers by email.
  human: { title: string; welcome: string; label: string; placeholder: string };
  // Present only while voice is published; the loader drops it otherwise.
  call?: { button: string; label: string };
  slots: {
    title: string;
    meta: string;
    group: string;
    timesIn: string;
    seeAll: string;
    seeAvailable: string;
    unavailable: string;
    message: string;
  };
};

export type VoiceCopy = {
  title: string;
  noticeShort: string;
  noticeToggle: string;
  badge: string;
  notice: string;
  privacyLink: string;
  micNote: string;
  start: string;
  cancel: string;
  connecting: string;
  verifyTick: string;
  listening: string;
  speaking: string;
  mute: string;
  unmute: string;
  end: string;
  transcript: string;
  you: string;
  assistant: string;
  opened: string;
  pending: string;
  ended: string;
  again: string;
  micDenied: string;
  unsupported: string;
  errorBudget: string;
  errorRate: string;
  errorCaptcha: string;
  errorCall: string;
  fallbackText: string;
  fallbackBook: string;
  fallbackForm: string;
  close: string;
  pages: ChatCopy['pages'];
  sections: ChatCopy['sections'];
};

export type PricingPageContent = {
  meta: PageMeta;
  catalog: string;
  title: TitleParts;
  lead: string;
  taxNote: string;
  labels: {
    price: string;
    includes: string;
    timeline: string;
    more: string;
  };
  timelines: Partial<Record<ServiceId, string>>;
  plan: readonly string[];
  how: { title: string; items: readonly Card[] };
  calculator: { title: string; text: string; link: string };
  faq: { title: TitleParts };
  cta: { title: string; text: string; button: string };
};

export type AboutPageContent = {
  meta: PageMeta;
  title: TitleParts;
  lead: string;
  story: readonly { id: string; parts: Rich }[];
  principles: {
    title: string;
    items: readonly LedgerItem[];
  };
  companies: { title: string; lead: string; cases: string };
  vision: { title: string; text: string };
  cta: { title: string; text: string; button: string };
};

export type ContactDoorId = 'book' | 'message' | 'ai';

export type ContactPageContent = {
  meta: PageMeta;
  title: TitleParts;
  lead: string;
  // `short` is the door's label in the phone row, below `md`
  doors: Record<ContactDoorId, DoorCopy & { short: string }>;
  slots: DeskCopy['slots'];
  form: Omit<HomeContent['contact'], 'book' | 'human'>;
  next: ProcessCopy;
};

export type CasesHubContent = {
  meta: PageMeta;
  title: TitleParts;
  lead: string;
  intro: string;
  cases: HomeContent['cases'];
  companies: { title: string; items: CompanyCopy };
  cta: Pick<PageCta, 'title' | 'text'>;
};

export type ProcessStep = { id: string; label: string; text: string };
export type ProcessCopy = SectionCopy & { steps: readonly ProcessStep[] };

// `lead` is the page's one sentence; `intro` is the rest of its old lead, which
// opens the first section under the hero.
export type PageHero = { title: TitleParts; lead: string; intro: string };
export type PageFacts = { who: string; timeline: string; start: string };
export type PageCta = { title: string; text: string; button: string };
export type Card = { id: string; title: string; text: string };
// A task row of a ledger: the tools it touches are drawn beside it
export type LedgerItem = Card & {
  page?: PageId;
  tiles?: readonly FlowTile[];
};

export type ServicePageContent = {
  meta: Pick<PageMeta, 'metaTitle' | 'description'>;
  hero: PageHero;
  facts: PageFacts;
  cta: PageCta;
  useCases: SectionCopy & {
    items: readonly LedgerItem[];
  };
  flow?: FlowSectionCopy;
  approval?: ApprovalCopy & { caption: string };
  how: ProcessCopy & {
    steps: readonly [ProcessStep, ProcessStep, ProcessStep, ProcessStep];
  };
  case: SectionCopy & {
    text: string;
    points: readonly string[];
    page?: PageId;
    // The company the case runs at, named by its logo
    company?: PortfolioKey;
  };
  faq: SectionCopy & { items: readonly FaqItem[] };
  related: readonly ServicePageId[];
};

export type LandingMeta = Pick<PageMeta, 'metaTitle' | 'description'>;

export type SyncRow = {
  id: string;
  data: string;
  direction: string;
  // Where the data goes; `both` when it may also flow back
  to: 'holded' | 'shop';
  both?: true;
  when: string;
};

export type SyncColumns = { data: string; direction: string; when: string };

export type HoldedPairContent = {
  meta: LandingMeta;
  // The other side of the pair, as the mapping names and draws it
  shop: { name: string; tool: FlowTool };
  hero: PageHero;
  facts: PageFacts;
  cta: PageCta;
  sync: SectionCopy & {
    columns: SyncColumns;
    rows: readonly SyncRow[];
    note: string;
  };
  edgeCases: SectionCopy & { items: readonly LedgerItem[] };
  faq: SectionCopy & { items: readonly FaqItem[] };
  related: readonly PageId[];
};

export type VerifactuPageContent = {
  meta: LandingMeta;
  // The marks of the timeline, from `verifactu.ts`
  dates: { producersFrom: string; announcedTo: string };
  hero: PageHero;
  facts: PageFacts;
  cta: PageCta;
  deadlines: SectionCopy & {
    // Heads the timeline: the dates in force plus the announced postponement
    label: string;
    rows: readonly { id: 'companies' | 'others'; who: string; date: string }[];
    announced: string;
    producers: string;
    exclusionsTitle: string;
    exclusions: readonly string[];
    checked: string;
  };
  requirements: SectionCopy & { items: readonly LedgerItem[] };
  work: SectionCopy & { items: readonly LedgerItem[]; limits: string };
  disclaimer: string;
  faq: SectionCopy & { items: readonly FaqItem[] };
  related: readonly PageId[];
};

export type SectorPageContent = {
  meta: LandingMeta;
  hero: PageHero;
  facts: PageFacts;
  cta: PageCta;
  work: SectionCopy & {
    todayLabel: string;
    automatedLabel: string;
    items: readonly {
      id: string;
      title: string;
      today: string;
      automated: string;
    }[];
  };
  // The enquiry flow of the agency we run, drawn as the page's board
  flow: CaseFlow;
  platform: { title: string; text: string; link: string };
  case: SectionCopy & { text: string };
  faq: SectionCopy & { items: readonly FaqItem[] };
  related: readonly PageId[];
};

export type LandingContentMap = {
  holdedPrestashop: HoldedPairContent;
  holdedWoocommerce: HoldedPairContent;
  holdedHubspot: HoldedPairContent;
  verifactu: VerifactuPageContent;
  travelAgencies: SectorPageContent;
};

export type CaseFact = { id: string; label: string; value: string };
export type CaseStep = { id: string; label: string; text: string };

export type CasePageContent = {
  meta: LandingMeta;
  title: TitleParts;
  lead: string;
  intro: string;
  published: string;
  labels: { published: string; updated: string };
  facts: readonly CaseFact[];
  problem: SectionCopy & { paragraphs: readonly string[] };
  built: SectionCopy & { items: readonly LedgerItem[] };
  flow: FlowSectionCopy;
  operations: SectionCopy & {
    steps: readonly [CaseStep, CaseStep, CaseStep, CaseStep];
  };
  results: SectionCopy & { points: readonly string[] };
  cta: Pick<PageCta, 'title' | 'text'>;
  related: readonly PageId[];
};

export type ServicePageLabels = {
  breadcrumb: string;
  who: string;
  price: string;
  timeline: string;
  start: string;
  taxNote: string;
  included: string;
  pricing: string;
  mail: string;
  related: string;
  allServices: string;
  actors: Record<FlowActor, string>;
};

// The service pages the hub shows as cards (the diagnostic is its ticket and
// maintenance sits with the care plans).
export type HubCardPage = Exclude<ServicePageId, 'diagnostic' | 'maintenance'>;

export type ServicesHubContent = {
  labels: ServicePageLabels;
  meta: PageMeta;
  title: TitleParts;
  lead: string;
  intro: string;
  ladder: { build: string; run: string; credit: string; oneOff: string };
  cards: Record<HubCardPage, { name: string; summary: string }> &
    Record<'diagnostic' | 'maintenance', { name: string }>;
  landing: Partial<
    Record<LandingPageId | 'viatsyCase' | 'cases' | 'contact', string>
  >;
  startHere: string;
  book: string;
  start: { title: string; text: string; button: string };
  pricing: string;
};

export type LlmsCopy = {
  operator: string;
  markdown: string;
  fullNote: string;
  headings: Record<
    | 'services'
    | 'pages'
    | 'faq'
    | 'portfolio'
    | 'contact'
    | 'pricing'
    | 'problems'
    | 'process'
    | 'cases'
    | 'about'
    | 'servicePages'
    | 'holded',
    string
  >;
  labels: Record<'email' | 'form' | 'full' | 'index' | 'otherLanguage', string>;
};

export type SiteContent = {
  entity: LegalEntity;
  countryNames: Record<Country, string>;
  founder: Founder;
};

export type ConsentCopy = {
  title: string;
  text: string;
  textShort: string;
  more: string;
  less: string;
  policy: string;
  reject: string;
  accept: string;
  settings: string;
  dialog: {
    title: string;
    intro: string;
    necessary: string;
    necessaryText: string;
    alwaysOn: string;
    analytics: string;
    analyticsText: string;
    attribution: string;
    attributionText: string;
    save: string;
    close: string;
  };
};

export type Range = readonly [low: number, high: number];
export type ProjectComponent = Extract<
  ServiceId,
  'integration' | 'agent' | 'web'
>;

export type PricingRules = {
  version: string;
  shared: {
    volumePercent: Record<Volume, number>;
    urgency: Record<Urgency, { pricePercent: number; weeksPercent: number }>;
    addOnWeeksPercent: number;
    components: Record<
      ProjectComponent,
      {
        includedTools: number;
        weeks: Range;
        weeksPerTool: Range;
        weeksPerCustom: Range;
      }
    >;
    maintenance: { standardFromTools: number; standardFromVolume: Volume };
  };
  markets: Record<
    Currency,
    {
      step: number;
      components: Record<
        ProjectComponent,
        { spread: number; perTool: Range; perCustom: Range; cap?: number }
      >;
    }
  >;
};

export type CalculatorOption = { label: string; hint?: string };

export type CalculatorPageContent = {
  meta: PageMeta;
  breadcrumb: { label: string; pricing: string };
  title: TitleParts;
  lead: string;
  disclaimer: { title: string; text: string };
  taxNote: string;
  privacy: string;
  pricingLink: string;
  submit: string;
  questions: {
    type: { legend: string; options: Record<ProjectType, CalculatorOption> };
    tools: {
      legend: string;
      hint: string;
      options: Record<ToolId, CalculatorOption>;
    };
    volume: { legend: string; options: Record<Volume, CalculatorOption> };
    extras: {
      legend: string;
      hint: string;
      options: Record<'agent' | 'web', CalculatorOption>;
    };
    urgency: { legend: string; options: Record<Urgency, CalculatorOption> };
    maintenance: {
      legend: string;
      options: Record<'yes' | 'no', CalculatorOption>;
    };
  };
  result: {
    title: string;
    empty: string;
    short: string;
    labels: {
      total: string;
      timeline: string;
      maintenance: string;
      diagnostic: string;
      answers: string;
    };
    weeks: string;
    weeksSingle: string;
    breakdown: string;
    tools: { none: string; one: string; many: string };
    custom: string;
    addOn: string;
    capped: string;
    volume: string;
    urgency: string;
    noChange: string;
    percent: string;
    rounding: string;
    cappedNote: string;
    maintenanceWanted: string;
    maintenanceNotWanted: string;
    diagnosticText: string;
    share: string;
    change: string;
  };
  contact: {
    title: TitleParts;
    lead: string;
    intro: string;
    page: string;
    mail: string;
  };
};

// The panel shown once a request is held and its confirm link sent (the
// booking page, the chat card and the WebMCP dialog share it).
export type BookingPendingCopy = {
  title: string;
  text: string;
  spam: string;
  resend: string;
  resending: string;
  resent: string;
  cooldown: string;
  wrongAddress: string;
};

type TitledText = { title: string; text: string };

// The page behind the emailed link, one entry per state of the booking.
export type BookingConfirmCopy = {
  slot: string;
  for: string;
  button: string;
  notYou: string;
  pick: string;
  states: Record<
    | 'pending'
    | 'confirming'
    | 'confirmed'
    | 'taken'
    | 'expired'
    | 'failed'
    | 'unknown'
    | 'unavailable'
    | 'cancelled'
    | 'invalid',
    TitledText
  >;
};

export type BookPageContent = {
  lead: string;
  facts: readonly {
    id: 'duration' | 'where' | 'cost' | 'next';
    label: string;
    value: string;
  }[];
  zone: {
    label: string;
    show: string;
    legend: string;
    zones: Record<BookingZone, string>;
  };
  steps: { label: string; time: string; details: string };
  picker: {
    legend: string;
    days: string;
    times: { one: string; other: string };
    required: string;
    // The summary in each step: the chosen time, or none yet.
    chosen: string;
    none: string;
    next: string;
    change: string;
    weekdays: readonly [string, string, string, string, string, string, string];
    // Why a day cannot be picked, read with its date and shown as its tooltip.
    // `off` names the weekdays with calls: {days} is a range or a list.
    closed: Record<ClosedReason, string>;
    dayList: { range: string; and: string };
    regions: Record<HolidayRegion, string>;
    holidays: string;
  };
  form: {
    label: string;
    details: string;
    name: string;
    email: string;
    company: string;
    topic: string;
    consent: string;
    consentLink: string;
    honeypot: string;
    submit: string;
    sending: string;
    noscript: string;
  };
  pending: BookingPendingCopy;
  errors: {
    taken: string;
    dayFull: string;
    limit: string;
    disposable: string;
    send: string;
    captcha: string;
    rate: string;
  };
  unavailable: { title: string; text: string };
  empty: { title: string; text: string };
  contactMail: string;
  llms: string;
};

export type ChatCopy = {
  title: string;
  talk: string;
  badge: string;
  notice: string;
  // The one line shown at all times; `notice` opens under it.
  noticeShort: string;
  noticeToggle: string;
  privacyShort: string;
  privacyLink: string;
  welcome: string;
  welcomeBooking: string;
  suggestions: readonly [string, string];
  suggestionBooking: string;
  logLabel: string;
  you: string;
  assistant: string;
  inputLabel: string;
  placeholder: string;
  send: string;
  close: string;
  verifying: string;
  verifyTick: string;
  retry: string;
  writing: string;
  tools: Record<
    | 'get_faq'
    | 'get_pricing'
    | 'estimate_project'
    | 'check_availability'
    | 'book_meeting'
    | 'navigate'
    | 'search_site'
    | 'get_page'
    | 'open_contact_form',
    string
  >;
  open: string;
  // The card for a message the assistant drafted for the contact form.
  contactDraft: { title: string; open: string; onPage: string };
  remaining: string;
  newSession: string;
  errorRate: string;
  errorCaptcha: string;
  errorReply: string;
  fallback: {
    title: string;
    full: string;
    text: string;
    book: string;
    form: string;
  };
  pages: Record<NavigateTarget, string>;
  sections: Record<NavigateSection, string>;
  // The desk's booking copy and zone names, for the times drawn as chips.
  slots: DeskCopy['slots'];
  // What a chip's plain click sends as the visitor's message ({when}).
  slotPick: string;
  // The details shown back before a hold; {privacyLink} sits in `consent`.
  readBack: {
    title: string;
    when: string;
    name: string;
    email: string;
    company: string;
    consent: string;
    privacyLink: string;
    // The hold button, while it holds, and what a press can come to.
    confirm: string;
    holding: string;
    stale: string;
    retry: string;
    alreadyHeld: string;
    expired: string;
    bookingPage: string;
  };
  zones: Record<BookingZone, string>;
  // The hand-off to the person.
  person: { text: string; book: string; write: string };
  offline: string;
  booking: {
    title: string;
    when: string;
    format: string;
    name: string;
    email: string;
    company: string;
    topic: string;
    confirm: string;
    sending: string;
    cancel: string;
    close: string;
    done: string;
    pending: BookingPendingCopy;
    taken: string;
    limit: string;
    disposable: string;
    error: string;
    rate: string;
    captcha: string;
  };
};

export type WebMcpCopy = {
  titles: Record<WebMcpToolName, string>;
  notes: Partial<Record<WebMcpToolName, string>>;
  dialog: {
    title: string;
    intro: string;
    when: string;
    confirm: string;
    confirming: string;
    cancel: string;
    close: string;
    pending: BookingPendingCopy;
    errors: {
      captcha: string;
      rate: string;
      taken: string;
      limit: string;
      disposable: string;
      error: string;
    };
  };
};
