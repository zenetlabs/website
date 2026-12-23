import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VerifactuPage } from '@/components/verifactu-page';
import { verifactuDates, verifactuDeadlineNote } from '@/content/es/verifactu';
import { formatMoney } from '@/lib/money';
import { DESK_CLOSE, INCLUDES } from '../../test/inner-content';
import { HUB_ES, SPANISH } from '../../test/landing';
import { SERVICES } from '../../test/page-content';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouteContext: ({
    select,
  }: {
    select: (context: { locale: string }) => unknown;
  }) => select({ locale: 'es' }),
}));

const copy = SPANISH.verifactu;

function view() {
  return render(
    <VerifactuPage
      locale="es"
      copy={copy}
      hub={HUB_ES}
      services={SERVICES.es}
      includes={INCLUDES.es.integration}
      close={DESK_CLOSE.es}
    />,
  );
}

describe('VerifactuPage', () => {
  it('has no visible breadcrumb', () => {
    view();
    expect(
      screen.queryByRole('navigation', {
        name: HUB_ES.labels.breadcrumb,
      }),
    ).toBeNull();
  });

  it('opens the deadlines with the intro, which holds the note, and sets the ticket and includes', () => {
    const { container } = view();
    const intro = container.querySelector('#deadlines');
    expect(intro?.textContent).toContain(copy.hero.intro);
    expect(copy.hero.intro).toContain(verifactuDeadlineNote);
    expect(container.querySelector('.price-ticket')).not.toBeNull();
    expect(container.querySelector('.inner-hero-aside')).toHaveTextContent(
      INCLUDES.es.integration[0] ?? '',
    );
    expect(container.querySelector('[data-flow-board]')).toBeNull();
  });

  it('lists who is affected, the producers sentence and the Tax Agency link', () => {
    const { container } = view();
    const [rows] = container.querySelectorAll('#deadlines ul');
    expect(
      [...(rows?.querySelectorAll('li') ?? [])].map((li) => li.textContent),
    ).toEqual(copy.deadlines.affected);
    expect(
      screen.getByRole('heading', { name: copy.deadlines.affectedTitle }),
    ).toBeInTheDocument();
    expect(screen.getByText(copy.deadlines.producers)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: copy.deadlines.source.label }),
    ).toHaveAttribute('href', copy.deadlines.source.href);
  });

  it('shows the check date, the exclusions and the disclaimer', () => {
    const { container } = view();
    expect(
      screen.getByText(`Información revisada el ${verifactuDates.checkedOn}.`),
    ).toBeInTheDocument();
    expect(screen.getByText(copy.disclaimer)).toBeInTheDocument();
    expect(
      container.querySelectorAll('#deadlines .deadlines-after li'),
    ).toHaveLength(copy.deadlines.exclusions.length);
  });

  it('lists six requirements and four things we do, with the sanction in euros', () => {
    const { container } = view();
    expect(container.querySelectorAll('#requirements h3')).toHaveLength(6);
    expect(container.querySelectorAll('#what-we-do h3')).toHaveLength(4);
    expect(container.textContent).toContain(formatMoney('es', 50000));
  });

  it('never calls an adapted program certified or writes the starred name', () => {
    const { container } = view();
    expect(container.textContent).not.toMatch(/certificad/i);
    expect(container.textContent).not.toContain('*');
  });

  it('renders the five questions collapsed with their anchors', () => {
    const { container } = view();
    const details = [...container.querySelectorAll('details')];
    expect(details.map((item) => item.id)).toEqual(
      copy.faq.items.map((item) => `faq-${item.id}`),
    );
    expect(details).toHaveLength(5);
    expect(container.querySelectorAll('script, img')).toHaveLength(0);
  });
});
