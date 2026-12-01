import { sanitizePredictionText } from './modelDisplay';

/**
 * Builds a factual, engineer-friendly explanation ("Why This Prediction?")
 * strictly from the observed forecast inputs and predicted output, without
 * inventing causal weights or unverified percentage impacts.
 */

function toFiniteNumber(value) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function formatKw(value) {
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function buildFuturePredictionExplanation(result) {
  if (!result || typeof result !== 'object') return null;

  if (
    result.explanation &&
    typeof result.explanation.summary === 'string' &&
    result.explanation.summary.trim() &&
    Array.isArray(result.explanation.factors) &&
    result.explanation.factors.length > 0
  ) {
    return {
      title: result.explanation.title || 'Why This Prediction?',
      summary: sanitizePredictionText(result.explanation.summary),
      factors: result.explanation.factors.map((factor) => ({
        ...factor,
        detail: sanitizePredictionText(factor.detail),
      })),
    };
  }

  const predictedKw = toFiniteNumber(result.predicted_power_kw);
  const installedKw = toFiniteNumber(result.installed_capacity_kw);
  if (predictedKw === null || installedKw === null || installedKw <= 0) {
    return null;
  }

  const predictedMw = predictedKw / 1000;
  const rawCapacityFactor = toFiniteNumber(result.capacity_factor);
  const capacityPct =
    installedKw > 0
      ? (predictedKw / installedKw) * 100
      : rawCapacityFactor !== null
        ? rawCapacityFactor * 100
        : 0;

  const irradiation = toFiniteNumber(result.irradiation_kw_m2);
  const ambientTemp = toFiniteNumber(result.ambient_temperature_c);
  const moduleTemp = toFiniteNumber(result.module_temperature_c);
  const humidity = toFiniteNumber(result.relative_humidity_percent);
  const exceedsCapacity = Boolean(result.prediction_exceeds_capacity);

  const factors = [];

  if (irradiation !== null) {
    let irradText;
    if (irradiation <= 0) {
      irradText = `Solar irradiation: ${irradiation.toFixed(3)} kW/m² (no sunlight at this hour), leaving no solar energy available for generation. Lower irradiation reduces expected generation.`;
    } else if (irradiation <= 0.05) {
      irradText = `Solar irradiation: ${irradiation.toFixed(3)} kW/m² (very low irradiance), which limits available solar energy. Lower irradiation generally reduces expected generation.`;
    } else if (irradiation < 0.35) {
      irradText = `Solar irradiation: ${irradiation.toFixed(3)} kW/m² (low to moderate irradiance), providing limited solar energy for generation. Lower irradiation generally reduces expected output compared with peak sun hours.`;
    } else if (irradiation < 0.7) {
      irradText = `Solar irradiation: ${irradiation.toFixed(3)} kW/m², providing reasonable solar energy for generation. Higher irradiation generally supports higher generation.`;
    } else {
      irradText = `Solar irradiation: ${irradiation.toFixed(3)} kW/m² (strong irradiance), providing abundant solar energy that supports higher expected generation.`;
    }

    factors.push({
      key: 'irradiation',
      label: 'Solar Irradiation',
      detail: irradText,
    });
  }

  if (ambientTemp !== null) {
    factors.push({
      key: 'ambient_temperature',
      label: 'Ambient Temperature',
      detail: `Ambient temperature: ${ambientTemp.toFixed(1)}°C.`,
    });
  }

  if (moduleTemp !== null) {
    let moduleNote;
    if (moduleTemp >= 45) {
      moduleNote = 'Elevated module temperatures generally reduce solar panel efficiency.';
    } else if (moduleTemp >= 30) {
      moduleNote = 'Higher module temperature can reduce solar panel efficiency.';
    } else {
      moduleNote =
        'Cooler module temperatures are generally favorable for panel efficiency, whereas higher module temperatures reduce efficiency.';
    }
    factors.push({
      key: 'module_temperature',
      label: 'Estimated Module Temperature',
      detail: `Estimated module temperature: ${moduleTemp.toFixed(1)}°C. ${moduleNote}`,
    });
  }

  if (humidity !== null) {
    const humidityNote =
      humidity >= 75
        ? 'reflecting humid forecast conditions at the plant site.'
        : 'reflecting the forecast atmospheric moisture conditions for this hour.';
    factors.push({
      key: 'humidity',
      label: 'Relative Humidity',
      detail: `Relative humidity: ${Math.round(humidity)}%, ${humidityNote}`,
    });
  }

  factors.push({
    key: 'installed_capacity',
    label: 'Installed Capacity',
    detail: `Installed capacity: ${Math.round(installedKw).toLocaleString()} kW (${(
      installedKw / 1000
    ).toFixed(2)} MW).`,
  });

  const cfDetail = exceedsCapacity
    ? `Capacity factor: ${capacityPct.toFixed(1)}% — ${formatKw(predictedKw)} kW from a ${Math.round(
        installedKw
      ).toLocaleString()} kW plant (the scaled prediction exceeded the rated limit and was capped at installed capacity).`
    : `Capacity factor: ${capacityPct.toFixed(1)}% — ${formatKw(predictedKw)} kW from a ${Math.round(
        installedKw
      ).toLocaleString()} kW plant represents approximately ${capacityPct.toFixed(
        1
      )}% of installed capacity.`;

  factors.push({
    key: 'capacity_factor',
    label: 'Capacity Factor',
    detail: cfDetail,
  });

  let weatherSummary = 'based on the forecast weather conditions';
  if (irradiation !== null && irradiation <= 0.05) {
    weatherSummary = `With minimal or zero solar irradiation (${irradiation.toFixed(
      3
    )} kW/m²) at this hour, very little or no solar generation is expected.`;
  } else if (irradiation !== null && moduleTemp !== null) {
    weatherSummary = `The available solar irradiation (${irradiation.toFixed(
      3
    )} kW/m²) supports generation, while module temperature (${moduleTemp.toFixed(
      1
    )}°C) may affect panel efficiency.`;
  } else if (irradiation !== null) {
    weatherSummary = `The available solar irradiation (${irradiation.toFixed(
      3
    )} kW/m²) is a primary driver of the expected generation.`;
  }

  const capSummary = exceedsCapacity
    ? ` The scaled output exceeded the plant's rated limit and was capped at ${Math.round(
        installedKw
      ).toLocaleString()} kW.`
    : '';

  const summary = `The model predicts approximately ${predictedMw.toFixed(2)} MW (${formatKw(
    predictedKw
  )} kW) based on the forecast weather conditions and patterns learned by the ML model. ${weatherSummary} The prediction represents approximately ${capacityPct.toFixed(
    1
  )}% of the plant's installed capacity.${capSummary}`;

  return {
    title: 'Why This Prediction?',
    summary,
    factors,
  };
}
