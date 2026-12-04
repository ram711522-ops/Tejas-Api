// @vitest-environment node
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setClientBaseUrl } from '../api/client';
import { predictFuturePower } from '../api/predictionsApi';
import { clearStoredAuthCredentials, setStoredAuthCredentials } from '../utils/auth';

describe('Stage 4 — Future Prediction API client integration', () => {
  let server;
  let baseUrl;
  let lastRequest = null;
  let nextStatus = 200;
  let nextBody = null;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      lastRequest = {
        method: req.method,
        pathname: url.pathname,
        date: url.searchParams.get('date'),
        hour: url.searchParams.get('hour'),
        authorization: req.headers.authorization || null,
      };

      res.setHeader('Content-Type', 'application/json');
      if (nextStatus === 401) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic' });
      } else {
        res.writeHead(nextStatus);
      }
      res.end(JSON.stringify(nextBody));
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    setClientBaseUrl(baseUrl);
  });

  afterAll(async () => {
    clearStoredAuthCredentials();
    await new Promise((resolve) => server.close(resolve));
  });

  it('calls GET /plants/{plant_id}/predict/future with date and hour params and Basic Auth header', async () => {
    setStoredAuthCredentials('tejas_admin', 'root');
    nextStatus = 200;
    nextBody = {
      plant_id: 'TEJAS002',
      plant_name: 'Kurnool East Array',
      target_date: '2026-12-01',
      target_hour: 13,
      plant_timezone: 'Asia/Kolkata',
      forecast_timestamp_local: '2026-12-01T13:00',
      forecast_timestamp_utc: '2026-12-01T07:30:00+00:00',
      ambient_temperature_c: 31.4,
      relative_humidity_percent: 44,
      shortwave_radiation_w_m2: 780,
      irradiation_kw_m2: 0.78,
      module_temperature_c: 52.22,
      hour_sin: -0.258819,
      hour_cos: -0.965926,
      raw_model_prediction_kw: 22605.6,
      predicted_power_kw: 4177.39,
      installed_capacity_kw: 5000,
      capacity_factor: 0.8355,
      prediction_exceeds_capacity: false,
      model_version: 'svr-pipeline-sklearn-1.8.0',
      prediction_source: 'ml_model',
      weather_source: 'open-meteo',
      warnings: [],
      scaling_note: 'Scaled to installed capacity.',
    };

    const res = await predictFuturePower('TEJAS002', '2026-12-01', 13);

    expect(lastRequest).toEqual({
      method: 'GET',
      pathname: '/plants/TEJAS002/predict/future',
      date: '2026-12-01',
      hour: '13',
      authorization: `Basic ${Buffer.from('tejas_admin:root').toString('base64')}`,
    });
    expect(res.predicted_power_kw).toBe(4177.39);
  });

  it('rejects invalid client parameters before issuing network request', async () => {
    lastRequest = null;
    await expect(predictFuturePower('', '2026-12-01', 13)).rejects.toThrow(/valid solar plant/i);
    await expect(predictFuturePower('TEJAS001', '2026-02-30', 13)).rejects.toThrow(/valid calendar date/i);
    await expect(predictFuturePower('TEJAS001', '2026-12-01', 24)).rejects.toThrow(/between 0 and 23/i);
    await expect(predictFuturePower('TEJAS001', '2026-12-01', true)).rejects.toThrow(/between 0 and 23/i);
    expect(lastRequest).toBeNull();
  });

  it('normalizes backend 401, 422, 502, and 504 errors cleanly', async () => {
    clearStoredAuthCredentials();

    nextStatus = 401;
    nextBody = { detail: 'Invalid credentials' };
    await expect(predictFuturePower('TEJAS001', '2026-12-01', 13)).rejects.toMatchObject({
      status: 401,
      isAuthError: true,
      message: 'Invalid credentials',
    });

    nextStatus = 422;
    nextBody = { detail: 'Target date and hour must be in the future in the plant\'s local timezone.' };
    await expect(predictFuturePower('TEJAS001', '2026-11-29', 9)).rejects.toMatchObject({
      status: 422,
      message: "Target date and hour must be in the future in the plant's local timezone.",
    });

    nextStatus = 502;
    nextBody = { detail: 'Weather service returned an error.' };
    await expect(predictFuturePower('TEJAS001', '2026-12-01', 13)).rejects.toMatchObject({
      status: 502,
      message: 'Weather service returned an error.',
    });

    nextStatus = 504;
    nextBody = { detail: 'Weather service timed out.' };
    await expect(predictFuturePower('TEJAS001', '2026-12-01', 13)).rejects.toMatchObject({
      status: 504,
      message: 'Weather service timed out.',
    });
  });
});
