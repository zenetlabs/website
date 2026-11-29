// Days with no calls: Spanish national holidays (ES, the ones the BOE lists as
// national, Epiphany included), what the Comunidad de Madrid (MD), the city of
// Madrid (MAD), Catalonia (CT) and the city of Barcelona (BCN) add to them, and
// Singapore's public holidays (SG), with the Monday a Sunday holiday moves to.
// Each one is a full day in its own zone. Refresh yearly (docs/RUNBOOK.md
// section 14).
export const HOLIDAY_REGIONS = ['ES', 'MD', 'MAD', 'CT', 'BCN', 'SG'] as const;
export type HolidayRegion = (typeof HOLIDAY_REGIONS)[number];

export type BookingHoliday = {
  date: `${number}-${number}-${number}`;
  region: HolidayRegion;
  name: { en: string; es: string };
};

export const HOLIDAY_ZONES = {
  ES: 'Europe/Madrid',
  MD: 'Europe/Madrid',
  MAD: 'Europe/Madrid',
  CT: 'Europe/Madrid',
  BCN: 'Europe/Madrid',
  SG: 'Asia/Singapore',
} as const satisfies Record<HolidayRegion, string>;

export const HOLIDAYS_CHECKED_ON = '2026-11-29';

export const HOLIDAY_SOURCES = {
  ES: [
    'https://www.boe.es/diario_boe/txt.php?id=BOE-A-2025-21667',
    'https://www.boe.es/diario_boe/txt.php?id=BOE-A-2026-21254',
  ],
  MD: [
    'https://www.bocm.es/boletin/CM_Orden_BOCM/2025/09/25/BOCM-20250925-16.PDF',
    'https://www.bocm.es/boletin/CM_Orden_BOCM/2026/10/01/BOCM-20261001-19.PDF',
  ],
  MAD: [
    'https://www.bocm.es/boletin/CM_Orden_BOCM/2025/12/12/BOCM-20251212-34.PDF',
    'https://transparencia.madrid.es/UnidadesDescentralizadas/UDCPleno/Actividad/Pleno/2026/2026-09-29/AC_PO_29_09_26.pdf',
  ],
  CT: [
    'https://dogc.gencat.cat/ca/document-del-dogc/?documentId=1013204',
    'https://dogc.gencat.cat/ca/document-del-dogc/?documentId=1040896',
  ],
  BCN: [
    'https://dogc.gencat.cat/ca/document-del-dogc/?documentId=1032232',
    'https://ajuntament.barcelona.cat/calendarifestius/en',
  ],
  SG: [
    'https://www.mom.gov.sg/employment-practices/public-holidays',
    'https://www.mom.gov.sg/newsroom/press-releases/2026/0618-public-holidays-for-2027',
  ],
} as const satisfies Record<HolidayRegion, readonly string[]>;

function holiday(
  region: HolidayRegion,
  date: BookingHoliday['date'],
  en: string,
  es: string,
): BookingHoliday {
  return { date, region, name: { en, es } };
}

export const BOOKING_HOLIDAYS: readonly BookingHoliday[] = [
  // Spain 2026: BOE-A-2025-21667 (Resolución de 17 de octubre de 2025).
  holiday('ES', '2026-01-01', "New Year's Day", 'Año Nuevo'),
  holiday('ES', '2026-01-06', 'Epiphany', 'Reyes'),
  holiday('ES', '2026-04-03', 'Good Friday', 'Viernes Santo'),
  holiday('ES', '2026-05-01', 'Labour Day', 'Fiesta del Trabajo'),
  holiday('ES', '2026-08-15', 'Assumption Day', 'Asunción de la Virgen'),
  holiday(
    'ES',
    '2026-10-12',
    'Spanish National Day',
    'Fiesta Nacional de España',
  ),
  holiday('ES', '2026-12-08', 'Immaculate Conception', 'Inmaculada Concepción'),
  holiday('ES', '2026-12-25', 'Christmas Day', 'Navidad'),
  // Comunidad de Madrid 2026: Decreto 75/2025 (BOCM 25 September 2025).
  holiday('MD', '2026-04-02', 'Holy Thursday', 'Jueves Santo'),
  holiday(
    'MD',
    '2026-05-02',
    'Madrid Region Day',
    'Fiesta de la Comunidad de Madrid',
  ),
  holiday(
    'MD',
    '2026-11-02',
    "Monday after All Saints' Day",
    'Lunes siguiente a Todos los Santos',
  ),
  holiday(
    'MD',
    '2026-12-07',
    'Monday after Constitution Day',
    'Lunes siguiente al Día de la Constitución',
  ),
  // City of Madrid 2026: Resolución of 2 December 2025 (BOCM 12 December 2025).
  holiday('MAD', '2026-05-15', 'San Isidro', 'San Isidro'),
  holiday('MAD', '2026-11-09', 'La Almudena', 'La Almudena'),
  // Catalonia 2026: Ordre EMT/66/2025 (DOGC 9406, 6 May 2025).
  holiday('CT', '2026-04-06', 'Easter Monday', 'Lunes de Pascua'),
  holiday('CT', '2026-06-24', "St John's Day", 'San Juan'),
  holiday('CT', '2026-09-11', 'National Day of Catalonia', 'Diada de Cataluña'),
  holiday('CT', '2026-12-26', "St Stephen's Day", 'San Esteban'),
  // City of Barcelona 2026: Ordre EMT/208/2025 (DOGC 9565, 17 December 2025).
  holiday('BCN', '2026-05-25', 'Whit Monday', 'Lunes de Pascua Granada'),
  holiday('BCN', '2026-09-24', 'La Mercè', 'La Mercè'),
  // Singapore 2026: MOM, with the Monday after a Sunday holiday.
  holiday('SG', '2026-01-01', "New Year's Day", 'Año Nuevo'),
  holiday('SG', '2026-02-17', 'Chinese New Year', 'Año Nuevo chino'),
  holiday('SG', '2026-02-18', 'Chinese New Year', 'Año Nuevo chino'),
  holiday('SG', '2026-03-21', 'Hari Raya Puasa', 'Hari Raya Puasa'),
  holiday('SG', '2026-04-03', 'Good Friday', 'Viernes Santo'),
  holiday('SG', '2026-05-01', 'Labour Day', 'Día del Trabajo'),
  holiday('SG', '2026-05-27', 'Hari Raya Haji', 'Hari Raya Haji'),
  holiday('SG', '2026-05-31', 'Vesak Day', 'Vesak'),
  holiday('SG', '2026-06-01', 'Vesak Day (observed)', 'Vesak (trasladado)'),
  holiday('SG', '2026-08-09', 'National Day', 'Día Nacional'),
  holiday(
    'SG',
    '2026-08-10',
    'National Day (observed)',
    'Día Nacional (trasladado)',
  ),
  holiday('SG', '2026-11-08', 'Deepavali', 'Deepavali'),
  holiday('SG', '2026-11-09', 'Deepavali (observed)', 'Deepavali (trasladado)'),
  holiday('SG', '2026-12-25', 'Christmas Day', 'Navidad'),
  // Spain 2027: BOE-A-2026-21254 (Resolución de 8 de octubre de 2026).
  holiday('ES', '2027-01-01', "New Year's Day", 'Año Nuevo'),
  holiday('ES', '2027-01-06', 'Epiphany', 'Reyes'),
  holiday('ES', '2027-03-26', 'Good Friday', 'Viernes Santo'),
  holiday('ES', '2027-05-01', 'Labour Day', 'Fiesta del Trabajo'),
  holiday(
    'ES',
    '2027-10-12',
    'Spanish National Day',
    'Fiesta Nacional de España',
  ),
  holiday('ES', '2027-11-01', "All Saints' Day", 'Todos los Santos'),
  holiday('ES', '2027-12-06', 'Constitution Day', 'Día de la Constitución'),
  holiday('ES', '2027-12-08', 'Immaculate Conception', 'Inmaculada Concepción'),
  holiday('ES', '2027-12-25', 'Christmas Day', 'Navidad'),
  // Comunidad de Madrid 2027: Decreto 82/2026 (BOCM 1 October 2026).
  holiday('MD', '2027-03-19', "St Joseph's Day", 'San José'),
  holiday('MD', '2027-03-25', 'Holy Thursday', 'Jueves Santo'),
  holiday(
    'MD',
    '2027-08-16',
    'Monday after Assumption Day',
    'Lunes siguiente a la Asunción',
  ),
  // City of Madrid 2027: Pleno of 29 September 2026 (the BOCM resolution follows in December).
  holiday('MAD', '2027-05-15', 'San Isidro', 'San Isidro'),
  holiday('MAD', '2027-11-09', 'La Almudena', 'La Almudena'),
  // Catalonia 2027: Ordre EMT/52/2026 (DOGC 9637, 1 April 2026).
  holiday('CT', '2027-03-29', 'Easter Monday', 'Lunes de Pascua'),
  holiday('CT', '2027-06-24', "St John's Day", 'San Juan'),
  holiday('CT', '2027-09-11', 'National Day of Catalonia', 'Diada de Cataluña'),
  // City of Barcelona 2027: Ajuntament de Barcelona calendar (the DOGC order follows in December).
  holiday('BCN', '2027-05-17', 'Whit Monday', 'Lunes de Pascua Granada'),
  holiday('BCN', '2027-09-24', 'La Mercè', 'La Mercè'),
  // Singapore 2027: MOM press release of 18 June 2026.
  holiday('SG', '2027-01-01', "New Year's Day", 'Año Nuevo'),
  holiday('SG', '2027-02-06', 'Chinese New Year', 'Año Nuevo chino'),
  holiday('SG', '2027-02-07', 'Chinese New Year', 'Año Nuevo chino'),
  holiday(
    'SG',
    '2027-02-08',
    'Chinese New Year (observed)',
    'Año Nuevo chino (trasladado)',
  ),
  holiday('SG', '2027-03-10', 'Hari Raya Puasa', 'Hari Raya Puasa'),
  holiday('SG', '2027-03-26', 'Good Friday', 'Viernes Santo'),
  holiday('SG', '2027-05-01', 'Labour Day', 'Día del Trabajo'),
  holiday('SG', '2027-05-17', 'Hari Raya Haji', 'Hari Raya Haji'),
  holiday('SG', '2027-05-20', 'Vesak Day', 'Vesak'),
  holiday('SG', '2027-08-09', 'National Day', 'Día Nacional'),
  holiday('SG', '2027-10-28', 'Deepavali', 'Deepavali'),
  holiday('SG', '2027-12-25', 'Christmas Day', 'Navidad'),
];

// The last day every place's list covers: 31 December of the earliest of
// their last years. Past it a day may hide an unlisted holiday.
export function holidaysCoverUntil(
  holidays: readonly BookingHoliday[],
): string {
  const years = HOLIDAY_REGIONS.map((region) =>
    holidays
      .reduce(
        (last, holiday) =>
          holiday.region === region && holiday.date > last
            ? holiday.date
            : last,
        '0000',
      )
      .slice(0, 4),
  );
  return `${years.sort()[0]}-12-31`;
}
