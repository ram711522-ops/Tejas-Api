import { describe, expect, it } from 'vitest';
import { buildFuturePredictionExplanation } from './predictionExplanation';

describe('buildFuturePredictionExplanation', () => {
  it('builds a clear explanation from forecast values without inventing impacts', () => {
    const explanation = buildFuturePredictionExplanation({
      predicted_power_kw: 3339.63,
      installed_capacity_kw: 5000,
      capacity_factor: 0.6679,
      irradiation_kw_m2: 0.573,
      ambient_temperature_c: 26.1,
      module_temperature_c: 40.9,
      relative_humidity_percent: 48,
      prediction_exceeds_capacity: false,
    });

    expect(explanation).not.toBeNull();
    expect(explanation.title).toBe('Why This Prediction?');

    const details = explanation.factors.map((f) => f.detail).join(' ');
    expect(details).toContain('0.573 kW/m²');
    expect(details).toContain('26.1°C');
    expect(details).toContain('40.9°C');
    expect(details).toContain('48%');
    expect(details).toContain('5,000 kW');
    expect(details).toContain('66.8%');

    expect(explanation.summary).toContain('3.34 MW');
    expect(explanation.summary).toContain('66.8%');
    expect(explanation.summary).toContain('0.573 kW/m²');
    expect(explanation.summary).toContain('40.9°C');
  });

  it('handles zero nighttime irradiation and null humidity cleanly', () => {
    const explanation = buildFuturePredictionExplanation({
      predicted_power_kw: 0,
      installed_capacity_kw: 5000,
      capacity_factor: 0,
      irradiation_kw_m2: 0,
      ambient_temperature_c: 19.2,
      module_temperature_c: 17.6,
      relative_humidity_percent: null,
      prediction_exceeds_capacity: false,
    });

    expect(explanation.factors.some((f) => f.key === 'humidity')).toBe(false);
    const irrad = explanation.factors.find((f) => f.key === 'irradiation');
    expect(irrad.detail).toContain('0.000 kW/m²');
    expect(explanation.summary).toContain('0.00 MW');
  });

  it('prefers valid backend-provided explanation when present', () => {
    const backendExplanation = {
      title: 'Why This Prediction?',
      summary: 'Backend summary text.',
      factors: [{ key: 'irradiation', label: 'Irradiation', detail: '0.500 kW/m²' }],
    };
    const explanation = buildFuturePredictionExplanation({
      predicted_power_kw: 2500,
      installed_capacity_kw: 5000,
      explanation: backendExplanation,
    });

    expect(explanation).toEqual(backendExplanation);
  });
});
