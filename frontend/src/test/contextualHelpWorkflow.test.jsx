import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as readingsApi from '../api/readingsApi';
import { EmptyState } from '../components/feedback/EmptyState';
import { ErrorState } from '../components/feedback/ErrorState';
import { ReadingFormModal } from '../components/forms/ReadingFormModal';
import {
  FieldHelp,
  HelpPanel,
  InfoTooltip,
  MetricExplanation,
  StatusExplanation,
  StepGuide,
} from '../components/help';

describe('Universal Contextual Help & Guided Reading UX', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    try {
      globalThis?.localStorage?.clear();
    } catch {
      // ignore storage errors
    }
  });

  it('toggles InfoTooltip by click/tap for touch accessibility and dismisses/reopens HelpPanel', () => {
    render(
      <div>
        <InfoTooltip
          label="What does this mean?"
          title="Capacity Utilization"
          summary="Shows how much of your plant's installed capacity is currently being used."
        />
        <HelpPanel
          storageKey="tejas.test.helpPanel"
          title="How This Overview Works"
          summary="Plain-English health check for a solar site."
          needs="A registered plant."
          firstAction="Select a plant."
          outcome="Live power and alerts."
        />
      </div>
    );

    const toggle = screen.getByRole('button', { name: /What does this mean\?/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('note')).toHaveTextContent(
      /Shows how much of your plant's installed capacity/i
    );

    // Dismiss HelpPanel and re-open it
    fireEvent.click(screen.getByRole('button', { name: /Hide How This Overview Works/i }));
    expect(screen.queryByText('Plain-English health check for a solar site.')).not.toBeInTheDocument();
    const reopen = screen.getByRole('button', { name: /How this page works/i });
    fireEvent.click(reopen);
    expect(screen.getByText('Plain-English health check for a solar site.')).toBeInTheDocument();
  });

  it('renders FieldHelp, MetricExplanation, StatusExplanation, StepGuide, EmptyState, and ErrorState guidance cleanly', () => {
    render(
      <div>
        <FieldHelp
          required
          unit="kW"
          description="Enter electricity produced right now."
          example="2190.4"
        />
        <MetricExplanation summary="Typical gap between expected and real generation." />
        <StatusExplanation
          title="Why This Matters"
          meaning="Output dropped below expected sunlight potential."
          nextStep="Inspect inverter telemetry."
        />
        <StepGuide
          currentStep={2}
          steps={[
            { title: '1. Select Plant' },
            { title: '2. Actual Power' },
            { title: '3. Weather Sensors' },
          ]}
        />
        <EmptyState
          title="No forecasts available"
          description="No estimate saved yet."
          whyItMatters="Forecasts help catch sudden drops."
          nextStep="Create a forecast above."
        />
        <ErrorState
          title="Could not load data"
          error={{ message: 'Connection timed out' }}
          onRetry={vi.fn()}
        />
      </div>
    );

    expect(screen.getByText('Required')).toBeInTheDocument();
    expect(screen.getByText('Unit: kW')).toBeInTheDocument();
    expect(screen.getByText('Example: 2190.4')).toBeInTheDocument();
    expect(screen.getByText('What to do next:')).toBeInTheDocument();
    expect(screen.getByText('Forecasts help catch sudden drops.')).toBeInTheDocument();
  });

  it('renders 5 guided steps without invented sensor defaults and warns when power exceeds rated capacity', async () => {
    const createSpy = vi
      .spyOn(readingsApi, 'createReading')
      .mockImplementation(async (payload) => ({ id: 501, ...payload }));
    const onSuccess = vi.fn();

    render(
      <ReadingFormModal
        open
        mode="create"
        plants={[
          {
            plant_id: 'TEJAS001',
            plant_name: 'Anantapur Solar Park',
            installed_capacity_mw: 10,
          },
        ]}
        defaultPlantId="TEJAS001"
        onClose={vi.fn()}
        onSuccess={onSuccess}
      />
    );

    const dialog = screen.getByRole('dialog');
    // Step guide rendered cleanly
    expect(within(dialog).getByLabelText('Actual reading steps')).toBeInTheDocument();

    // No invented default measurement values in create mode
    expect(within(dialog).getByLabelText(/Actual Power/i)).toHaveValue(null);
    expect(within(dialog).getByLabelText(/Irradiation/i)).toHaveValue(null);
    expect(within(dialog).getByLabelText(/Ambient Temp/i)).toHaveValue(null);
    expect(within(dialog).getByLabelText(/Module Temp/i)).toHaveValue(null);

    // Entering > rated capacity (10 MW = 10,000 kW) displays warning without blocking verified save
    fireEvent.change(within(dialog).getByLabelText(/Actual Power/i), { target: { value: '12000' } });
    fireEvent.change(within(dialog).getByLabelText(/Irradiation/i), { target: { value: '0.92' } });
    fireEvent.change(within(dialog).getByLabelText(/Ambient Temp/i), { target: { value: '31.5' } });
    fireEvent.change(within(dialog).getByLabelText(/Module Temp/i), { target: { value: '48.0' } });

    const warningBanner = within(dialog).getByLabelText('Measurement sanity warnings');
    expect(warningBanner).toHaveTextContent(/higher than Anantapur Solar Park's rated capacity \(10,000 kW\)/i);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Reading' }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});
