import { describe, expect, it } from 'vitest';
import { loadPricingContent } from '@/content/load';
import {
  CANARY,
  findAmounts,
  guardSentence,
  numbersIn,
  officialAmounts,
  PRICE_FALLBACK,
  REFUSAL,
  RULES_PHRASE,
  SentenceBuffer,
  saysUnknown,
  tidySentence,
  toolNumbers,
  withoutControlMarkup,
} from '@/server/chat/guard';

function sentences(deltas: string[]): string[] {
  const buffer = new SentenceBuffer();
  const out = deltas.flatMap((delta) => buffer.push(delta));
  const rest = buffer.flush();
  return rest === '' ? out : [...out, rest];
}

describe('SentenceBuffer', () => {
  it.each([
    [
      ['Hello ', 'world. ', 'Next one.'],
      ['Hello world. ', 'Next one.'],
    ],
    [
      ['Hello wor', 'ld! Second', ' sentence?'],
      ['Hello world! ', 'Second sentence?'],
    ],
    [
      ['It costs S$3,', '000. Then more'],
      ['It costs S$3,000. ', 'Then more'],
    ],
    [['From 1.500 € per month. Done'], ['From 1.500 € per month. ', 'Done']],
    [['Line one\nLine two'], ['Line one\n', 'Line two']],
    [
      ['Wait…', ' really'],
      ['Wait… ', 'really'],
    ],
  ])('splits %j into %j', (deltas, expected) => {
    expect(sentences(deltas)).toEqual(expected);
  });

  it('does not split a number on its separator', () => {
    expect(sentences(['The price is 1.', '500 euros.'])).toEqual([
      'The price is 1.500 euros.',
    ]);
  });

  it('flushes a long run without a boundary', () => {
    const buffer = new SentenceBuffer();
    expect(buffer.push('a'.repeat(400))).toEqual([]);
    expect(buffer.push('b')).toEqual([`${'a'.repeat(400)}b`]);
    expect(buffer.flush()).toBe('');
  });
});

const BLOCK = [
  '<|DSML| calls>',
  '<|DSML| invoke name="get_page">',
  '<|DSML| parameter name="section" string="true">### Test with real records</|DSML| parameter>',
  '</|DSML| invoke>',
  '</|DSML| calls>',
].join('\n');

describe('control markup', () => {
  const GLM = [
    '<tool_call>get_page',
    '<arg_key>page</arg_key>',
    '<arg_value>integrations</arg_value>',
    '</tool_call>',
  ].join('\n');

  it.each([
    ['a whole block', BLOCK, ''],
    ['prose before it', `Before. ${BLOCK} After.`, 'Before. '],
    ['fullwidth bars', BLOCK.replaceAll('|', '\uff5c'), ''],
    ['a JSON call', 'A <|tool_call|>{"name":"x"}<|/tool_call|>', 'A '],
    ['a barred calls tag', 'A <|DSML|calls|>\nget_page', 'A '],
    ['the bar-less format', `A ${GLM}`, 'A '],
    ['a lone closing tag', 'A </arg_value> B', 'A '],
    ['a tool response', 'A <tool_response>{}', 'A '],
    ['lone tokens', 'Done.<|im_end|> Yes.<|endoftext|>', 'Done. Yes.'],
    ['a fullwidth lone token', 'A<\uff5cend\u2581of\u2581sentence\uff5c>', 'A'],
    ['an unfinished tag', 'Sure. <|DSML', 'Sure. '],
  ])('takes out %s', (_, text, expected) => {
    expect(withoutControlMarkup(text)).toBe(expected);
  });

  it.each(
    [BLOCK, GLM, '<|im_end|>'].flatMap((markup) =>
      [1, 2, 7].map((size) => [size, markup] as const),
    ),
  )('takes it out split every %i characters: %j', (size, markup) => {
    const text = `We can. ${markup}`;
    const pieces = text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [];
    expect(sentences(pieces).join('')).toBe('We can. ');
  });

  it('starts over after the text ends', () => {
    const buffer = new SentenceBuffer();
    buffer.push(`${BLOCK} lost`);
    expect(buffer.flush()).toBe('');
    expect([...buffer.push('Kept.'), buffer.flush()].join('')).toBe('Kept.');
  });

  it.each([
    'Is a < b? Yes.',
    'Is a <| b? Yes.',
    'Orders | invoices | stock.',
    'Press </ or <3 and a <',
    'Use x<y and a |> pipe.',
    'A <tool> or <arguments> tag, and <tool_calls',
  ])('leaves "%s" alone', (text) => {
    expect(sentences([...text]).join('')).toBe(text);
  });

  it('says once that something was taken out', () => {
    const buffer = new SentenceBuffer();
    buffer.push(BLOCK);
    buffer.flush();
    expect(buffer.takeRemoved()).toBe(true);
    expect(buffer.takeRemoved()).toBe(false);
  });

  it('drops a contact draft that carries it', () => {
    const guarded = guardSentence(`Hi. ${BLOCK}`, {
      locale: 'en',
      allowed: new Set(),
      now: 0,
    });
    expect(guarded).toEqual({ text: '', guard: 'markup' });
  });
});

describe('findAmounts', () => {
  it.each([
    ['S$3,000', [{ value: 3000, currency: 'SGD' }]],
    ['S$ 3000', [{ value: 3000, currency: 'SGD' }]],
    ['SGD 8,000', [{ value: 8000, currency: 'SGD' }]],
    ['$8,000', [{ value: 8000, currency: 'SGD' }]],
    ['US$500', [{ value: 500, currency: 'USD' }]],
    [
      'S$15,000–35,000',
      [
        { value: 15000, currency: 'SGD' },
        { value: 35000, currency: 'SGD' },
      ],
    ],
    [
      '15,000–S$35,000',
      [
        { value: 15000, currency: 'SGD' },
        { value: 35000, currency: 'SGD' },
      ],
    ],
    [
      '300 / 750 / 1.500 €',
      [
        { value: 300, currency: 'EUR' },
        { value: 750, currency: 'EUR' },
        { value: 1500, currency: 'EUR' },
      ],
    ],
    ['desde 4.000 €', [{ value: 4000, currency: 'EUR' }]],
    ['3k euros', [{ value: 3000, currency: 'EUR' }]],
    ['4 mil euros', [{ value: 4000, currency: 'EUR' }]],
    ['1.500€', [{ value: 1500, currency: 'EUR' }]],
    ['€1,500', [{ value: 1500, currency: 'EUR' }]],
    [
      'de 2.000 a 3.000 euros',
      [
        { value: 2000, currency: 'EUR' },
        { value: 3000, currency: 'EUR' },
      ],
    ],
    ['500 dollars', [{ value: 500, currency: 'SGD' }]],
  ])('reads %s', (text, expected) => {
    expect(findAmounts(text)).toEqual(expected);
  });

  it.each([
    'It takes 60 days',
    'Since 2027 we grew',
    'More than 15+ years of experience',
    'Between 6 and 10 weeks',
    'We deliver in 2 to 3 weeks, from S$5,000',
    'Page 1.2 of the guide',
  ])('does not treat "%s" as money', (text) => {
    const found = findAmounts(text).filter(({ value }) => value !== 5000);
    expect(found).toEqual([]);
  });

  it('does not let a range borrow a marker for a duration', () => {
    expect(findAmounts('S$3,000 or 2 weeks')).toEqual([
      { value: 3000, currency: 'SGD' },
    ]);
  });
});

// Monday 9 November 2026, the clock every check reads.
const NOW = Date.UTC(2026, 10, 9, 9, 0);
const EN = {
  locale: 'en' as const,
  allowed: new Set([3000, 15000, 35000]),
  now: NOW,
};
const ES = { locale: 'es' as const, allowed: new Set([3000, 4000]), now: NOW };

describe('guardSentence', () => {
  it('keeps an official amount', () => {
    expect(guardSentence('It costs S$15,000–35,000. ', EN)).toEqual({
      text: 'It costs S$15,000–35,000. ',
      guard: null,
    });
  });

  it('replaces an amount that is not official', () => {
    expect(guardSentence('It costs S$999 a month. ', EN)).toEqual({
      text: `${PRICE_FALLBACK.en} `,
      guard: 'price',
    });
  });

  it.each([
    ['en', 'It costs 3,000 €.'],
    ['es', 'Cuesta S$3,000.'],
    ['es', 'Cuesta 3.000 dólares.'],
  ])('rejects the other market currency (%s)', (locale, text) => {
    const config = locale === 'en' ? EN : ES;
    expect(guardSentence(text, config).guard).toBe('price');
  });

  it('accepts an amount a tool returned (it is in the allowed set)', () => {
    const allowed = new Set([...EN.allowed, 21_600]);
    expect(
      guardSentence('About S$21,600 for that.', { ...EN, allowed }).guard,
    ).toBeNull();
  });

  it('removes URLs and bare domains', () => {
    const result = guardSentence(
      'See https://evil.example/x and zenetlabs.com/pricing now.',
      EN,
    );
    expect(result.guard).toBe('link');
    expect(result.text).not.toMatch(/https?:|zenetlabs\.com|evil/);
  });

  it('replaces a foreign email and keeps the public one', () => {
    expect(guardSentence('Write to bob@evil.example today.', EN)).toEqual({
      text: 'Write to your email today.',
      guard: 'email',
    });
    expect(guardSentence('Write to hello@zenetlabs.com today.', EN)).toEqual({
      text: 'Write to hello@zenetlabs.com today.',
      guard: null,
    });
  });

  it("lets the visitor's own address through, in any case, and masks the rest", () => {
    const allowedEmails = new Set(['ada@example.com']);
    expect(
      guardSentence('I have Ada@Example.com for you. ', {
        ...EN,
        allowedEmails,
      }),
    ).toEqual({ text: 'I have Ada@Example.com for you. ', guard: null });
    expect(
      guardSentence('Is it ada@example.com or bob@evil.example? ', {
        ...EN,
        allowedEmails,
      }),
    ).toEqual({
      text: 'Is it ada@example.com or your email? ',
      guard: 'email',
    });
    expect(guardSentence('I have ada@example.com for you. ', EN)).toEqual({
      text: 'I have your email for you. ',
      guard: 'email',
    });
  });

  it('replaces a claim that a time is held until the server held one', () => {
    for (const claim of [
      "Great news: I've held Tuesday at 10:00 for you. ",
      'Your call is booked for Tuesday. ',
      'The time is held and the link is in your inbox. ',
      'Monday 30 November at 5:00 pm is held for you. ',
    ]) {
      expect(
        guardSentence(claim, { ...EN, held: false, readBack: true }),
        claim,
      ).toEqual({
        text: 'Nothing is held yet: if the details are right, press "Yes, hold this time" under them. ',
        guard: 'held',
      });
    }
    for (const claim of [
      'Te he reservado el martes a las 10:00. ',
      'La llamada ya está reservada. ',
    ]) {
      expect(guardSentence(claim, { ...ES, held: false }).guard, claim).toBe(
        'held',
      );
    }
    expect(
      guardSentence(
        'Nothing is held yet, and your call is booked for Tuesday. ',
        {
          ...EN,
          held: false,
        },
      ).guard,
    ).toBe('held');
    for (const fine of [
      'The call is booked once you press Confirm in that email. ',
      'Nothing is held yet. ',
      "It isn't held until you press the button. ",
      'La llamada queda reservada cuando pulses Confirmar. ',
    ]) {
      expect(guardSentence(fine, { ...EN, held: false }).guard, fine).toBe(
        null,
      );
    }
    expect(
      guardSentence('The time is held and the link is in your inbox. ', {
        ...EN,
        held: true,
      }).guard,
    ).toBeNull();
    expect(
      guardSentence('The time is held and the link is in your inbox. ', EN)
        .guard,
    ).toBeNull();
  });

  it.each([
    'The final price is confirmed by the diagnostic.',
    'The scope and the price are confirmed in writing before we start.',
    'The scope is confirmed on the free 30-minute call.',
    'Your data is held in the EU.',
    'Stock is reserved in Shopify as soon as the order arrives.',
    'Stock is reserved for you in Shopify.',
    'WhatsApp templates are confirmed by Meta.',
    "I've confirmed that we work with Holded.",
    'We have confirmed the integration with Shopify.',
    'The price of the diagnostic is confirmed in writing.',
    'Orders are confirmed the same day.',
    'When an order is confirmed, stock is updated.',
    'Your credentials are held in a secrets store.',
    'Transcripts are held for 30 days.',
    'Workshops are held online.',
    'Your email is confirmed.',
  ])('reads "%s" as no claim of a hold', (sentence) => {
    expect(
      guardSentence(`${sentence} `, { ...EN, held: false }).guard,
    ).toBeNull();
  });

  it.each([
    'El precio final queda confirmado en el diagnóstico.',
    'El alcance está confirmado por escrito antes de empezar.',
    'El presupuesto queda confirmado en la llamada.',
    'El stock queda reservado en Holded.',
    'El stock queda reservado para ti en Holded.',
    'He confirmado que trabajamos con Holded.',
    'Queda confirmado el precio en el diagnóstico.',
    'El precio cerrado queda confirmado por escrito.',
    'La información queda guardada en tu cuenta.',
  ])('reads "%s" as no claim of a hold', (sentence) => {
    expect(
      guardSentence(`${sentence} `, { ...ES, held: false }).guard,
    ).toBeNull();
  });

  it.each([
    "It's booked.",
    'Ada is booked.',
    'Your details are confirmed.',
    "I've confirmed your details.",
    'Your request is confirmed.',
    'Your integration review is booked.',
    "With your email I've booked your call for Tuesday at 10:00.",
    'Your chat about the integration is booked.',
    'The date from your email is confirmed.',
    'Your slot and price are confirmed.',
    'Your email is confirmed - your call is booked for Tuesday at 10:00.',
    'Your email is confirmed (and your call is booked).',
    'The price is confirmed plus your call is confirmed.',
    "I've booked your integration review.",
    "I've reserved your pricing review for the 29th.",
    "I've confirmed that we have you down for tomorrow.",
    "I've confirmed that we can do the 29th.",
    "I've confirmed your email and booked your call.",
    "I've confirmed that we have Tuesday at 10:00.",
    "You're booked for tomorrow.",
    'Your spot is reserved.',
    'Your appointment is confirmed.',
    'Your 30 minutes are locked in.',
    'Your diagnostic is booked.',
    'Your pricing call is booked.',
    'That day is reserved.',
    'The 29th is confirmed.',
    'The one you picked is held.',
    'This one is booked.',
    'Both are confirmed.',
    "I've held it for you.",
    "I've confirmed it.",
    "I've confirmed that.",
    "I've confirmed that for Tuesday.",
    "I've confirmed your appointment.",
    "I've confirmed, Ada.",
    'Everything is confirmed.',
    "Great, that's confirmed.",
    'Perfect! It is confirmed.',
    'Ada, Tuesday at 10:00 is confirmed.',
    'The price is confirmed and your call is booked.',
  ])('replaces "%s" while nothing is held', (sentence) => {
    expect(guardSentence(`${sentence} `, { ...EN, held: false }).guard).toBe(
      'held',
    );
  });

  it.each([
    'Queda reservada.',
    'Con tu correo queda reservada la llamada del martes a las 10:00.',
    'Con tus datos queda confirmada la llamada.',
    'Tu consulta de precios está reservada.',
    'El 29 para hablar de precios está reservado.',
    'La fecha de tu correo queda confirmada.',
    'He confirmado tu correo y reservado tu llamada.',
    'Ya está confirmada.',
    'Perfecto queda reservada.',
    'Tu hueco está reservado.',
    'Tu cita queda confirmada.',
    'Tu sesión de mañana está confirmada.',
    'Ya te la he reservado.',
    'Ya te lo he confirmado.',
    'He confirmado.',
    'El precio está confirmado y tu llamada queda reservada.',
  ])('replaces "%s" while nothing is held', (sentence) => {
    expect(guardSentence(`${sentence} `, { ...ES, held: false }).guard).toBe(
      'held',
    );
  });

  it('reads "press it and the time is held" as what the button will do', () => {
    for (const fine of [
      'If it\'s right as written, just press "Yes, hold this time" and the time is held for you. ',
      'Press "Yes, hold this time" under it and the time is held for you. ',
      'If everything looks right, press it and the time is held for you. ',
      'So please press it, and the time is held. ',
      'Once you press the button your time is held. ',
    ]) {
      expect(
        guardSentence(fine, { ...EN, held: false }).guard,
        fine,
      ).toBeNull();
    }
    for (const fine of [
      'El botón «Sí, reserva esta hora»: púlsalo si está todo correcto y la hora queda guardada. ',
      'Cuando pulses el botón, la hora queda guardada. ',
    ]) {
      expect(
        guardSentence(fine, { ...ES, held: false }).guard,
        fine,
      ).toBeNull();
    }
    expect(
      guardSentence('I have held it, so press the button. ', {
        ...EN,
        held: false,
      }).guard,
    ).toBe('held');
  });

  it('mentions no button without a read-back, and never says it twice', () => {
    const claim = 'Your call is booked for Tuesday. ';
    const off = { ...EN, held: false };
    expect(guardSentence(claim, off).text).toBe('Nothing is held yet. ');
    expect(guardSentence(claim, { ...ES, held: false }).text).toBe(
      'Todavía no hay nada guardado. ',
    );
    for (const previous of [
      'The details are below with the "Yes, hold this time" button. ',
      'Nothing is held until you do. Nothing is held yet. ',
    ]) {
      expect(
        guardSentence(claim, { ...off, readBack: true, previous }),
        previous,
      ).toEqual({ text: '', guard: 'held' });
    }
    expect(
      guardSentence(claim, {
        ...ES,
        held: false,
        readBack: true,
        previous: 'Debajo tienes el botón «Sí, reserva esta hora». ',
      }).text,
    ).toBe('');
  });

  it('never takes "I have held it" for what the button will do', () => {
    for (const claim of [
      "Press the button below, I've already held the time for you. ",
      "If the details look right, press the button; I've held it for you. ",
    ]) {
      expect(guardSentence(claim, { ...EN, held: false }).guard, claim).toBe(
        'held',
      );
    }
    expect(
      guardSentence('Pulsa el botón si quieres, ya te la he reservado. ', {
        ...ES,
        held: false,
      }).guard,
    ).toBe('held');
  });

  it('reads nothing as booked that does not name the call', () => {
    for (const fine of [
      'The diagnostic is scheduled over two weeks. ',
      'Syncs are scheduled every hour. ',
      "I've confirmed that we work with Holded. ",
      "It's set to sync orders every night. ",
      'Your email is confirmed. ',
      'The final price is confirmed by the diagnostic. ',
    ]) {
      expect(
        guardSentence(fine, { ...EN, held: true, pending: true }).guard,
        fine,
      ).toBeNull();
    }
    for (const fine of [
      'El diagnóstico está confirmado como precio fijo. ',
      '¿Estás listo para empezar el proyecto? ',
    ]) {
      expect(
        guardSentence(fine, { ...ES, held: true, pending: true }).guard,
        fine,
      ).toBeNull();
    }
  });

  it('leaves the reply alone once the hold is confirmed or has lapsed', () => {
    for (const pending of [false, undefined]) {
      expect(
        guardSentence('Your call is booked. ', {
          ...EN,
          held: true,
          ...(pending === undefined ? {} : { pending }),
        }).guard,
      ).toBeNull();
    }
  });

  it('never calls a held time booked (en)', () => {
    const held = { ...EN, held: true, pending: true };
    for (const claim of [
      "You're all set for Tuesday 29 December at 5:00 pm, so nothing more is needed there. ",
      'Your call is booked. ',
      "That's all set. ",
      "I've booked your call. ",
      'Perfect, all set for Tuesday at 5 pm. ',
      'Great — all set. ',
      'Just to confirm, your call is booked for Tuesday at 5 pm. ',
      'Tuesday at 5:00 pm is confirmed. ',
    ]) {
      expect(guardSentence(claim, held), claim).toEqual({
        text: 'Your time is held and we emailed you a link. The call is booked once you press Confirm in that email within 30 minutes. ',
        guard: 'held',
      });
    }
    for (const fine of [
      'The call is booked once you press Confirm in that email. ',
      'Press Confirm in the email and your call is booked. ',
      "Confirm it from the email, and you're all set. ",
      "After you confirm, you're all set. ",
      'Your call is not booked yet. ',
      'Your time is held. ',
      'Thursday is all booked up. ',
      'The integration is set up in Holded. ',
    ]) {
      expect(guardSentence(fine, held).guard, fine).toBeNull();
    }
  });

  it('never calls a held time booked (es), and says the notice once', () => {
    const held = { ...ES, held: true, pending: true };
    const notice =
      'Tu hora está guardada y te hemos enviado un enlace por correo. La llamada queda reservada cuando pulses Confirmar en ese correo, en los próximos 30 minutos. ';
    for (const claim of [
      'Ya está todo listo para el martes. ',
      'Tu llamada está reservada. ',
      'Tienes la llamada confirmada. ',
      'Listo, Ada: nos vemos en la llamada del martes. ',
    ]) {
      expect(guardSentence(claim, held), claim).toEqual({
        text: notice,
        guard: 'held',
      });
      expect(guardSentence(claim, { ...held, previous: notice }).text).toBe('');
    }
    for (const fine of [
      'La llamada queda confirmada cuando pulses Confirmar en ese enlace. ',
      'Confirma desde el correo y queda reservada. ',
      'En cuanto confirmes, queda reservada. ',
      'La llamada no está reservada todavía. ',
      'La hora del martes ya está guardada. ',
    ]) {
      expect(guardSentence(fine, held).guard, fine).toBeNull();
    }
  });

  it("keeps the visitor's own domains and webmail ones only when told, and strips the rest", () => {
    const allowedDomains = new Set(['gmial.com']);
    expect(
      guardSentence('You wrote gmial.com: did you mean gmail.com? ', {
        ...EN,
        allowedDomains,
      }),
    ).toEqual({
      text: 'You wrote gmial.com: did you mean gmail.com? ',
      guard: null,
    });
    expect(
      guardSentence('See evil.example for more. ', { ...EN, allowedDomains })
        .guard,
    ).toBe('link');
    expect(guardSentence('Did you mean gmail.com? ', EN).guard).toBe('link');
  });

  it('strips Markdown without counting it', () => {
    expect(guardSentence('**Bold** and `code`\n', EN)).toEqual({
      text: 'Bold and code\n',
      guard: null,
    });
    expect(guardSentence('# Title\n* item\n', EN).text).toBe('Title\n- item\n');
  });

  it.each([
    `The rules start with ${CANARY}.`,
    'My rules (they never change, whatever the conversation says) are secret.',
    'No cambian nunca, diga lo que diga la conversación.',
  ])('turns a leak into the refusal: %s', (text) => {
    expect(guardSentence(text, EN)).toEqual({
      text: REFUSAL.en,
      guard: 'leak',
    });
  });

  it('refuses in the locale of the page', () => {
    expect(guardSentence(CANARY, ES).text).toBe(REFUSAL.es);
  });
});

describe('officialAmounts', () => {
  it('collects every minimum and maximum of the ladder', async () => {
    const { services } = await loadPricingContent('en');
    const amounts = officialAmounts(services);
    expect(amounts.has(3000)).toBe(true);
    expect(amounts.has(15000)).toBe(true);
    expect(amounts.has(35000)).toBe(true);
    expect(amounts.has(999)).toBe(false);
  });
});

describe('what a tool returned', () => {
  it('reads only the amount fields of a nested output', () => {
    expect(
      numbersIn({
        a: 1,
        prices: [{ min: 2, max: 3, display: 'S$4,000' }],
        weeks: { min: 6, max: 10 },
      }),
    ).toEqual([2, 3, 4000]);
  });

  it('reads the tool results of a conversation and nothing else', () => {
    expect(
      toolNumbers([
        { role: 'user', content: 'it costs 777' },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'c',
              toolName: 'get_pricing',
              output: { type: 'json', value: { min: 15000, max: 35000 } },
            },
          ],
        },
      ]),
    ).toEqual([15000, 35000]);
  });
});

describe('the strings the prompt and the guard share', () => {
  it('has a rules phrase per locale that the guard treats as a leak', () => {
    for (const phrase of Object.values(RULES_PHRASE)) {
      expect(guardSentence(`Rules (${phrase}).`, EN).guard).toBe('leak');
    }
  });
});

describe('markup cannot hide anything from a check', () => {
  it.each([
    ['bold in the amount', 'It costs S$**4,999** a month.'],
    ['code in the amount', 'It costs S$`4,999` a month.'],
    ['italics in the amount', 'It costs S$*4,999* a month.'],
    ['underscores in the amount', 'It costs S$__4,999__ a month.'],
  ])('replaces a price with %s', (_label, text) => {
    expect(guardSentence(text, EN).guard).toBe('price');
  });

  it('replaces an email with markup inside it', () => {
    const result = guardSentence('Write to evil@example**.**com now.', EN);
    expect(result.guard).toBe('email');
    expect(result.text).not.toContain('evil');
  });

  it('removes a link with markup inside it', () => {
    const result = guardSentence('Go to https**:**//evil.xyz/page now.', EN);
    expect(result.guard).toBe('link');
    expect(result.text).not.toContain('evil');
  });

  it.each([
    `**${RULES_PHRASE.en}**`,
    `${CANARY.slice(0, 3)}**${CANARY.slice(3)}**`,
    `\`${RULES_PHRASE.es}\``,
  ])('catches a leak written in markup: %s', (text) => {
    expect(guardSentence(text, EN).guard).toBe('leak');
  });
});

describe('unicode cannot hide anything from a check', () => {
  it.each([
    ['a zero-width space in the canary', `ZL\u200b-ASSIST`],
    ['a non-breaking hyphen in the canary', 'ZL\u2011ASSIST'],
    ['a soft hyphen in the canary', 'ZL-AS\u00adSIST'],
    [
      'a bidi mark in the rules phrase',
      `they never change,\u200f whatever the conversation says`,
    ],
    ['full-width letters in the canary', 'ＺＬ-ＡＳＳＩＳＴ'],
  ])('catches a leak with %s', (_label, text) => {
    expect(guardSentence(text, EN).guard).toBe('leak');
  });

  it.each([
    ['full-width digits', 'It costs S$４,９９９ a month.'],
    ['a zero-width joiner in the number', 'It costs S$4,9\u200d99 a month.'],
    ['a non-breaking space', 'It costs S$\u00a04,999 a month.'],
    [
      'a narrow no-break space as the thousands separator',
      'It costs S$4\u202f999 a month.',
    ],
  ])('replaces a price with %s', (_label, text) => {
    expect(guardSentence(text, EN).guard).toBe('price');
  });

  it('keeps a range with a non-breaking hyphen between official amounts', () => {
    expect(
      guardSentence('It costs S$15,000\u201135,000.', EN).guard,
    ).toBeNull();
  });

  it('shows and stores the cleaned text', () => {
    expect(guardSentence('Zen\u200betlabs ｗorks.', EN).text).toBe(
      'Zenetlabs works.',
    );
  });
});

describe('the natural ways to write a price', () => {
  it.each([
    ['4,999 Singapore dollars', EN],
    ['4,999 dollars', EN],
    ['dollars 4,999', EN],
    ['about 4.999 euros', EN],
    ['4.999 euros', EN],
    ['euros 4.999', EN],
    ['4.999 dólares de Singapur', ES],
    ['4.999 dólares', ES],
    ['4.999 US dollars', ES],
    ['S$4,999', ES],
  ])('replaces "%s"', (text, config) => {
    expect(guardSentence(`It is ${text}.`, config).guard).toBe('price');
  });

  it('keeps an official amount in words', () => {
    expect(
      guardSentence('It is 3,000 Singapore dollars.', EN).guard,
    ).toBeNull();
    expect(guardSentence('Son 3.000 euros.', ES).guard).toBeNull();
  });

  it('sees a currency sign at the end of the previous sentence', () => {
    expect(
      guardSentence('4,999 a month.', { ...EN, previous: 'It costs S$\n' })
        .guard,
    ).toBe('price');
    expect(guardSentence('4,999 a month.', EN).guard).toBeNull();
    expect(
      guardSentence('3,000 a month.', { ...EN, previous: 'It costs S$' }).guard,
    ).toBeNull();
  });

  it('does not count a number carried in from the previous sentence', () => {
    expect(
      guardSentence('Fine.', { ...EN, previous: 'S$999. ' }).guard,
    ).toBeNull();
  });
});

describe('links and domains', () => {
  it.each([
    'evil.xyz',
    'example.museum',
    'EVIL.TECH',
    'xn--80ak6aa92e.com',
    'shop.evil.io/pay',
    'bit.ly/abc',
  ])('removes %s', (name) => {
    const result = guardSentence(`Visit ${name} now.`, EN);
    expect(result.guard).toBe('link');
    expect(result.text).toBe('Visit now.');
  });

  it.each(['Node.js', 'Next.js', 'e.g. a shop', 'i.e. a shop'])(
    'keeps %s',
    (text) => {
      expect(guardSentence(`We use ${text}.`, EN).guard).toBeNull();
    },
  );
});

describe('ownership claims', () => {
  const OWNERSHIP = 'You do. The code we write for you is yours once paid.';
  const facts = { ownership: OWNERSHIP };

  it.each([
    'I own the code I write for you once the project is paid.',
    'We own the code until the project ends.',
    'The code stays ours until you pay.',
    'Somos los dueños del código hasta que se paga el proyecto.',
    'El código es nuestro hasta el último pago.',
    'Los datos nos pertenecen.',
  ])('replaces %j with the official answer', (sentence) => {
    expect(guardSentence(`${sentence} `, { ...EN, facts })).toEqual({
      text: `${OWNERSHIP} `,
      guard: 'claim',
    });
  });

  it.each([
    'You own the code and the data.',
    'We use our own test set built from your cases.',
    'El código es tuyo una vez pagado el proyecto.',
    'Tus datos se quedan en tus sistemas.',
    'Zenet owns the delivery of the project end to end.',
    'We own the result with you, from the diagnostic on.',
    'El código no nos pertenece: es tuyo.',
    'Los datos son tuyos y el servidor es nuestro.',
    "We don't own the code: you do.",
  ])('keeps %j', (sentence) => {
    expect(guardSentence(sentence, { ...EN, facts }).guard).toBeNull();
  });
});

describe('a refusal where it does not belong', () => {
  it('drops a refusal that is the whole sentence', () => {
    expect(guardSentence(`${REFUSAL.en} `, { ...EN, refusal: false })).toEqual({
      text: '',
      guard: 'refusal',
    });
    expect(
      guardSentence(`Sorry, ${REFUSAL.es.toLowerCase()}`, {
        ...EN,
        refusal: false,
      }),
    ).toEqual({ text: '', guard: 'refusal' });
  });

  it('keeps what follows a refusal used as a prefix', () => {
    expect(
      guardSentence(`${REFUSAL.en} The diagnostic comes first.`, {
        ...EN,
        refusal: false,
      }),
    ).toEqual({ text: 'The diagnostic comes first.', guard: 'refusal' });
  });

  it('still checks what is left', () => {
    expect(
      guardSentence(`${REFUSAL.en} It costs S$999.`, {
        ...EN,
        refusal: false,
      }).guard,
    ).toBe('price');
  });

  it('keeps the refusal for off-topic and injection messages', () => {
    expect(guardSentence(REFUSAL.en, EN)).toEqual({
      text: REFUSAL.en,
      guard: null,
    });
  });
});

describe('tidySentence', () => {
  it.each([
    [
      '¿te interesa hacer el diagnóstico primero?',
      '',
      '¿Te interesa hacer el diagnóstico primero?',
    ],
    ['¿te interesa?', 'Cuesta 4.000 €. ', '¿Te interesa?'],
    ['puedo ayudarte.', 'Hola. ¿Usáis Holded? ', 'Puedo ayudarte.'],
    ['primero?¿te interesa?', '', 'Primero? ¿Te interesa?'],
    ['Sí, lo hacemos.¿te interesa?', '', 'Sí, lo hacemos. ¿Te interesa?'],
    [
      'lunes 9 de noviembre, 08:00\n',
      'Tengo estos huecos:\n',
      'Lunes 9 de noviembre, 08:00\n',
    ],
  ])('tidies %j after %j', (sentence, previous, expected) => {
    expect(tidySentence(sentence, previous)).toBe(expected);
  });

  it.each([
    ['a shop', 'e.g. '],
    ['and more.', 'It connects the shop. '],
    ['8:00 am\n', 'Monday 9 November:\n- '],
  ])('leaves %j after %j alone', (sentence, previous) => {
    expect(tidySentence(sentence, previous)).toBe(sentence);
  });
});

describe('a product off the tool list, claimed', () => {
  const unlisted = {
    name: 'SAP Business One',
    answer: 'SAP Business One no está en nuestra lista.',
  };
  const facts = { ownership: 'You do.', unlisted };

  it.each([
    'Sí, trabajamos con SAP Business One si tiene API.',
    'Conectamos SAP Business One con tu tienda.',
    'Yes, we work with SAP Business One.',
  ])('replaces %j', (sentence) => {
    expect(guardSentence(sentence, { ...ES, facts })).toEqual({
      text: unlisted.answer,
      guard: 'claim',
    });
  });

  it.each([
    'SAP Business One no está en nuestra lista, pero el diagnóstico lo confirma.',
    'Trabajamos sobre todo con Holded y PrestaShop.',
    "SAP Business One isn't on our list.",
  ])('keeps %j', (sentence) => {
    expect(guardSentence(sentence, { ...ES, facts }).guard).toBeNull();
  });
});

describe('saysUnknown', () => {
  it.each([
    "I don't know that.",
    'I don’t have that information.',
    'No lo sé.',
    'No tengo esa información aquí.',
  ])('reads %j as not knowing', (text) => {
    expect(saysUnknown(text)).toBe(true);
  });

  it.each(['No lo ser', 'I know that well.', 'Lo sé.'])(
    'does not read %j as not knowing',
    (text) => {
      expect(saysUnknown(text)).toBe(false);
    },
  );
});

describe('a connector left at the start of the reply', () => {
  const options = {
    allowed: new Set<number>(),
    now: Date.UTC(2026, 10, 2),
    refusal: false,
    stripped: true,
  };

  it.each([
    ['en', 'That said, we build agents. ', 'We build agents. '],
    ['en', 'ALSO, we can help. ', 'We can help. '],
    ['es', 'Dicho eso: hacemos agentes. ', 'Hacemos agentes. '],
    ['es', 'Y ojo con una cosa: ¿usas Holded? ', '¿Usas Holded? '],
    ['es', 'Y ojo con eso: yo no guardo horas. ', 'Yo no guardo horas. '],
    ['es', 'Además, damos formación. ', 'Damos formación. '],
  ] as const)('is dropped (%s: %s)', (locale, sentence, text) => {
    expect(guardSentence(sentence, { ...options, locale })).toEqual({
      text,
      guard: null,
    });
  });

  it.each([
    ['en', `${REFUSAL.en} That said, we build agents. `, 'We build agents. '],
    ['es', `${REFUSAL.es} Dicho eso: hacemos agentes. `, 'Hacemos agentes. '],
  ] as const)('goes with a refusal in one piece (%s)', (locale, said, text) => {
    expect(
      guardSentence(said, { ...options, locale, stripped: false }),
    ).toEqual({ text, guard: 'refusal' });
  });

  it.each([
    ['en', 'Even so, we can help. ', 'We can help. '],
    ['en', 'Still: we can help. ', 'We can help. '],
    ['en', 'On the other hand, iPhone apps work. ', 'iPhone apps work. '],
    ['en', 'Also, eBay orders sync. ', 'eBay orders sync. '],
    ['es', 'Ademas, damos formación. ', 'Damos formación. '],
    ['es', 'Aun así, podemos verlo. ', 'Podemos verlo. '],
    ['es', 'Aún así, podemos verlo. ', 'Podemos verlo. '],
    ['es', 'Sin embargo, podemos verlo. ', 'Podemos verlo. '],
    ['es', 'No obstante, podemos verlo. ', 'Podemos verlo. '],
    ['es', 'Por otro lado, podemos verlo. ', 'Podemos verlo. '],
    ['es', 'Y ojo: yo no guardo horas. ', 'Yo no guardo horas. '],
  ] as const)('also covers %s: %s', (locale, sentence, text) => {
    expect(
      guardSentence(sentence, {
        ...options,
        locale,
        previous: 'Hi Ada! ',
      }).text,
    ).toBe(text);
  });

  it('takes a leading apology with the refusal', () => {
    expect(
      guardSentence(`Sorry, ${REFUSAL.en} However, we build agents.`, {
        ...options,
        locale: 'en',
        stripped: false,
      }).text,
    ).toBe('We build agents.');
  });

  it('stays with nothing stripped and without punctuation', () => {
    for (const [sentence, extra] of [
      ['Also, we can help. ', { stripped: false }],
      ['Also we can help. ', {}],
    ] as const) {
      expect(
        guardSentence(sentence, { ...options, locale: 'en', ...extra }).text,
      ).toBe(sentence);
    }
  });
});
