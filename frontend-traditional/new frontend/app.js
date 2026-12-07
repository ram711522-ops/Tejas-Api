// TEJAS frontend: plant management, daily power prediction and site suitability.
// The browser calls the FastAPI backend with fetch().

const API = window.location.origin;
let plants = [];
let plantMap = null;
let plantMarker = null;
let siteMap = null;
let siteLayers = null;
let lastPrediction = null;

// Send a request to FastAPI and show a readable error if it fails.
async function apiRequest(path, method = "GET", body = null) {
    const options = { method, headers: {} };
    if (body !== null) {
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(body);
    }

    const response = await fetch(API + path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const detail = data.detail;
        const message = Array.isArray(detail)
            ? detail.map(item => item.msg || JSON.stringify(item)).join(", ")
            : (typeof detail === "string" ? detail : `Request failed (${response.status})`);
        throw new Error(message);
    }
    return data;
}

function showMessage(id, message, success = false) {
    const element = document.querySelector(`#${id}`);
    element.textContent = message;
    element.className = success ? "message success" : "message";
}

function showPage(pageName) {
    document.querySelectorAll(".page").forEach(page => page.classList.remove("active"));
    document.querySelectorAll(".tab").forEach(tab => tab.classList.remove("active"));
    document.querySelector(`#${pageName}`).classList.add("active");
    document.querySelector(`[data-page="${pageName}"]`).classList.add("active");

    if (pageName === "plants") setTimeout(initPlantMap, 100);
    if (pageName === "suitability" && siteMap) setTimeout(() => siteMap.invalidateSize(), 100);
    if (pageName === "saved") loadSavedPredictions();
}

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
}

// Convert backend hour values (0-23) into a user-friendly 12-hour time.
function formatHour(hour, short = false) {
    const value = Number(hour);
    const suffix = value < 12 ? "AM" : "PM";
    const hour12 = value % 12 || 12;
    return short ? `${hour12} ${suffix}` : `${hour12}:00 ${suffix}`;
}

function fillTimeOptions() {
    const select = document.querySelector("#prediction-hour");
    select.innerHTML = "";
    for (let hour = 0; hour < 24; hour++) {
        const option = document.createElement("option");
        option.value = hour;             // Backend expects 0-23.
        option.textContent = formatHour(hour); // User sees 12-hour time.
        select.appendChild(option);
    }
    select.value = "13"; // Default: 1:00 PM.
}

// -----------------------------------------------------------------------------
// 1. PLANT LOCATION MAP
// -----------------------------------------------------------------------------
function initPlantMap() {
    if (!window.L) {
        document.querySelector("#plant-map").textContent = "Map could not load. Check your internet connection.";
        return;
    }
    if (plantMap) {
        plantMap.invalidateSize();
        return;
    }

    plantMap = L.map("plant-map").setView([17.385, 78.4867], 8);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors"
    }).addTo(plantMap);

    plantMap.on("click", event => {
        setPlantLocation(event.latlng.lat, event.latlng.lng, "Location selected from map.");
    });

    document.querySelectorAll('[name="latitude"], [name="longitude"]').forEach(input => {
        input.addEventListener("change", updatePlantMarker);
    });
}

// Put the marker on the map and copy its coordinates into the plant form.
function setPlantLocation(latitude, longitude, message) {
    const point = [latitude, longitude];
    document.querySelector('[name="latitude"]').value = latitude.toFixed(6);
    document.querySelector('[name="longitude"]').value = longitude.toFixed(6);

    if (plantMarker) plantMarker.setLatLng(point);
    else plantMarker = L.marker(point).addTo(plantMap);

    plantMap.setView(point, 13);
    const status = document.querySelector("#plant-location-message");
    if (status) status.textContent = message;
}

// Search a place name with Nominatim (OpenStreetMap) and mark the result.
async function searchPlantLocation() {
    const input = document.querySelector("#plant-location-query");
    const button = document.querySelector("#plant-location-search");
    const status = document.querySelector("#plant-location-message");
    const place = input.value.trim();

    if (!place) {
        status.textContent = "Enter a place name first.";
        return;
    }

    button.disabled = true;
    button.textContent = "Searching...";
    status.textContent = "Searching OpenStreetMap for this location...";

    try {
        const params = new URLSearchParams({
            q: place,
            format: "jsonv2",
            limit: "1",
            countrycodes: "in",
            viewbox: "77.0,20.0,81.0,15.5",
            bounded: "1"
        });
        const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
            headers: { "Accept-Language": "en" }
        });
        if (!response.ok) throw new Error(`Location search failed (${response.status}).`);

        const results = await response.json();
        if (!results.length) {
            status.textContent = "No matching place found in Telangana. Try a nearby town, village or landmark.";
            return;
        }

        const match = results[0];
        const latitude = Number(match.lat);
        const longitude = Number(match.lon);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
            throw new Error("The location service returned invalid coordinates.");
        }

        if (!plantMap) initPlantMap();
        setPlantLocation(latitude, longitude, `Found: ${match.display_name}`);
    } catch (error) {
        status.textContent = error.message || "Could not search for this place. Check your internet connection.";
    } finally {
        button.disabled = false;
        button.textContent = "Find on map";
    }
}

document.querySelector("#plant-location-search").addEventListener("click", searchPlantLocation);
document.querySelector("#plant-location-query").addEventListener("keydown", event => {
    if (event.key === "Enter") {
        event.preventDefault();
        searchPlantLocation();
    }
});

function updatePlantMarker() {
    if (!plantMap) return;
    const lat = Number(document.querySelector('[name="latitude"]').value);
    const lon = Number(document.querySelector('[name="longitude"]').value);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return;
    if (plantMarker) plantMarker.setLatLng([lat, lon]);
    else plantMarker = L.marker([lat, lon]).addTo(plantMap);
    plantMap.setView([lat, lon], 11);
}

// -----------------------------------------------------------------------------
// 2. BACKEND HEALTH
// -----------------------------------------------------------------------------
async function checkBackend() {
    const status = document.querySelector("#connection-status");
    try {
        const health = await apiRequest("/health");
        const dbOk = Boolean(health.database && health.database.connected);
        status.textContent = `Backend online · Model ${health.model_loaded ? "loaded" : "unavailable"} · MySQL ${dbOk ? "connected" : "offline"}`;
        status.className = dbOk && health.model_loaded ? "connection-status online" : "connection-status offline";
        document.querySelector("#model-status").textContent = health.model_loaded ? "Loaded" : "Offline";
        document.querySelector("#database-status").textContent = dbOk ? "Connected" : "Offline";
    } catch (error) {
        status.textContent = "Backend offline · " + error.message;
        status.className = "connection-status offline";
        document.querySelector("#model-status").textContent = "Offline";
        document.querySelector("#database-status").textContent = "Offline";
    }
}

function getArray(data) {
    if (Array.isArray(data)) return data;
    return data.items || data.results || data.data || [];
}

// -----------------------------------------------------------------------------
// 3. PLANT MANAGEMENT
// -----------------------------------------------------------------------------
async function loadPlants() {
    const table = document.querySelector("#plants-table");
    table.innerHTML = "<tr><td colspan='5'>Loading plants...</td></tr>";
    try {
        plants = getArray(await apiRequest("/plants"));
        table.innerHTML = "";
        if (plants.length === 0) table.innerHTML = "<tr><td colspan='5'>No plants registered yet.</td></tr>";

        plants.forEach(plant => {
            const row = document.createElement("tr");
            [plant.plant_id, plant.plant_name, plant.plant_type, plant.installed_capacity_mw].forEach(value => {
                const cell = document.createElement("td");
                cell.textContent = value ?? "—";
                row.appendChild(cell);
            });

            const actionCell = document.createElement("td");
            const deleteButton = document.createElement("button");
            deleteButton.type = "button";
            deleteButton.className = "btn btn-danger btn-small";
            deleteButton.textContent = "Delete";
            deleteButton.dataset.deletePlant = plant.plant_id;
            deleteButton.setAttribute("aria-label", `Delete ${plant.plant_name}`);
            actionCell.appendChild(deleteButton);
            row.appendChild(actionCell);
            table.appendChild(row);
        });

        document.querySelector("#plant-count").textContent = plants.length;
        fillPlantOptions();
    } catch (error) {
        table.innerHTML = "<tr><td colspan='5'>Could not load plants.</td></tr>";
        document.querySelector("#plant-count").textContent = "—";
        showMessage("plant-message", error.message);
    }
}

function fillPlantOptions() {
    const select = document.querySelector("#prediction-plant");
    const oldValue = select.value;
    select.innerHTML = '<option value="">Select a plant</option>';
    plants.forEach(plant => {
        const option = document.createElement("option");
        option.value = plant.plant_id;
        option.textContent = `${plant.plant_name} (${plant.plant_id})`;
        select.appendChild(option);
    });
    if ([...select.options].some(option => option.value === oldValue)) select.value = oldValue;
}

document.querySelector("#plant-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.target);
    const plant = {
        plant_name: form.get("plant_name").trim(),
        plant_type: form.get("plant_type"),
        installed_capacity_mw: Number(form.get("installed_capacity_mw")),
        latitude: Number(form.get("latitude")),
        longitude: Number(form.get("longitude")),
        tilt: form.get("tilt") ? Number(form.get("tilt")) : null,
        azimuth: form.get("azimuth") ? Number(form.get("azimuth")) : null
    };

    try {
        const saved = await apiRequest("/plants", "POST", plant);
        showMessage("plant-message", `Plant registered successfully. ID: ${saved.plant_id}`, true);
        event.target.reset();
        if (plantMarker && plantMap) plantMap.removeLayer(plantMarker);
        plantMarker = null;
        await loadPlants();
    } catch (error) {
        showMessage("plant-message", error.message);
    }
});

// Delete a plant after asking the user to confirm.
document.querySelector("#plants-table").addEventListener("click", async event => {
    const button = event.target.closest("[data-delete-plant]");
    if (!button) return;

    const plantId = button.dataset.deletePlant;
    const plant = plants.find(item => item.plant_id === plantId);
    const plantName = plant ? plant.plant_name : plantId;

    if (!window.confirm(`Delete ${plantName} (${plantId})?\n\nSaved forecasts linked to this plant will also be deleted.`)) return;

    button.disabled = true;
    button.textContent = "Deleting...";

    try {
        await apiRequest(`/plants/${encodeURIComponent(plantId)}`, "DELETE");
        showMessage("plant-message", `${plantName} was deleted.`, true);
        await loadPlants();
    } catch (error) {
        showMessage("plant-message", error.message);
        button.disabled = false;
        button.textContent = "Delete";
    }
});

// -----------------------------------------------------------------------------
// 4. FUTURE PREDICTION AND THE FULL-DAY GRAPH
// -----------------------------------------------------------------------------
document.querySelector("#prediction-form").addEventListener("submit", async event => {
    event.preventDefault();
    const plantId = document.querySelector("#prediction-plant").value;
    const date = document.querySelector("#prediction-date").value;
    const hour = Number(document.querySelector("#prediction-hour").value);

    if (!plantId) {
        showMessage("prediction-message", "Please register and select a plant first.");
        return;
    }

    lastPrediction = null;
    document.querySelector("#save-forecast-button").disabled = true;
    document.querySelector("#save-forecast-message").textContent = "Generate a prediction before saving it.";
    document.querySelector("#prediction-result").hidden = false;
    document.querySelector("#prediction-plant-name").textContent = "Generating prediction...";
    document.querySelector("#hourly-chart").innerHTML = '<div class="empty-chart">Loading hourly predictions...</div>';
    document.querySelector("#hourly-table").innerHTML = '<tr><td colspan="5">Loading hourly details...</td></tr>';
    document.querySelector("#prediction-explanation").hidden = true;
    document.querySelector("#hourly-warning").textContent = "";
    showMessage("prediction-message", "Fetching weather data and running the SVR model...", true);

    try {
        // This endpoint predicts power for the exact selected date and hour.
        const prediction = await apiRequest(
            `/plants/${encodeURIComponent(plantId)}/predict/future?date=${encodeURIComponent(date)}&hour=${hour}`
        );
        displayPrediction(prediction, plantId, date, hour);

        // This endpoint returns all 24 hourly predictions and the day's peak.
        try {
            const daily = await apiRequest(
                `/plants/${encodeURIComponent(plantId)}/predict/hourly?date=${encodeURIComponent(date)}`
            );
            displayDailyProfile(daily, hour);
            showMessage("prediction-message", "Prediction completed. The selected-hour result and full-day profile are ready.", true);
        } catch (dailyError) {
            document.querySelector("#hourly-chart").innerHTML = `<div class="empty-chart">Selected-time prediction succeeded, but the daily profile is unavailable: ${escapeHTML(dailyError.message)}</div>`;
            document.querySelector("#hourly-table").innerHTML = `<tr><td colspan="5">Daily profile unavailable: ${escapeHTML(dailyError.message)}</td></tr>`;
            showMessage("prediction-message", "Selected-time prediction completed. Daily profile could not be loaded: " + dailyError.message, true);
        }
    } catch (error) {
        document.querySelector("#prediction-result").hidden = true;
        document.querySelector("#hourly-chart").innerHTML = '<div class="empty-chart">Generate a valid prediction to view the 24-hour graph.</div>';
        showMessage("prediction-message", error.message);
    }
});

function displayPrediction(data, plantId, date, hour) {
    lastPrediction = { data, plantId, date, hour };
    document.querySelector("#save-forecast-button").disabled = false;
    document.querySelector("#save-forecast-message").textContent = "This selected-time prediction is ready to save in MySQL.";
    document.querySelector("#prediction-result").hidden = false;
    document.querySelector("#prediction-plant-name").textContent = data.plant_name || plantId;
    document.querySelector("#predicted-power").textContent = (Number(data.predicted_power_kw) / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    document.querySelector("#capacity-factor").textContent = data.capacity_factor == null ? "—" : `${(Number(data.capacity_factor) * 100).toFixed(1)}%`;
    document.querySelector("#module-temperature").textContent = data.module_temperature_c == null ? "—" : `${Number(data.module_temperature_c).toFixed(1)} °C`;
    document.querySelector("#solar-irradiation").textContent = data.irradiation_kw_m2 == null ? "—" : `${Number(data.irradiation_kw_m2).toFixed(3)} kW/m²`;
    document.querySelector("#ambient-temperature").textContent = data.ambient_temperature_c == null ? "—" : `${Number(data.ambient_temperature_c).toFixed(1)} °C`;
    document.querySelector("#prediction-time").textContent = `Selected time: ${date} · ${formatHour(hour)}`;
    document.querySelector("#prediction-capacity").textContent = `Installed capacity: ${(Number(data.installed_capacity_kw) / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} MW`;

    const explanation = data.explanation || {};
    document.querySelector("#explanation-summary").textContent = explanation.summary || "The backend did not return an explanation for this prediction.";

    const factorsBox = document.querySelector("#explanation-factors");
    factorsBox.innerHTML = "";
    (explanation.factors || []).forEach(factor => {
        const card = document.createElement("div");
        card.className = "factor-card";
        const title = document.createElement("strong");
        title.textContent = factor.label || factor.key || "Prediction factor";
        const detail = document.createElement("p");
        detail.textContent = factor.detail || "No additional details.";
        card.append(title, detail);
        factorsBox.appendChild(card);
    });

    const warnings = document.querySelector("#prediction-warnings");
    warnings.innerHTML = "";
    (data.warnings || []).forEach(warning => {
        const item = document.createElement("li");
        item.textContent = warning;
        warnings.appendChild(item);
    });
    document.querySelector("#prediction-explanation").hidden = false;
}

function displayDailyProfile(data, selectedHour) {
    const hours = data.hourly_predictions || [];
    const valid = hours.filter(item => item.prediction_available && Number.isFinite(Number(item.predicted_power_kw)));
    const validCount = Number(data.valid_hours_count ?? valid.length);
    const coverage = Math.round((validCount / 24) * 100);

    document.querySelector("#daily-peak").textContent = data.peak_power_kw == null
        ? "Unavailable"
        : `${(Number(data.peak_power_kw) / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MW`;
    document.querySelector("#daily-peak-time").textContent = data.peak_hour == null
        ? "Peak time: unavailable"
        : `Peak time: ${formatHour(data.peak_hour)}`;

    // Each hourly value is kW for an hour. Their sum is an approximate daily kWh.
    const dailyEnergyMWh = valid.reduce((total, item) => total + Number(item.predicted_power_kw), 0) / 1000;
    document.querySelector("#daily-energy").textContent = valid.length
        ? `${dailyEnergyMWh.toLocaleString(undefined, { maximumFractionDigits: 2 })} MWh`
        : "Unavailable";
    document.querySelector("#weather-coverage").textContent = `${coverage}%`;
    document.querySelector("#weather-coverage-detail").textContent = `${validCount} of 24 hourly inputs available`;
    document.querySelector("#model-confidence").textContent = "Not calculated";

    document.querySelector("#hourly-warning").textContent = data.warning || "";
    drawHourlyChart(hours, selectedHour);
    displayHourlyTable(hours, selectedHour);
}

// Show all 24 time slots. If one hour was skipped, explain why in its row.
function displayHourlyTable(hours, selectedHour) {
    const table = document.querySelector("#hourly-table");
    table.innerHTML = "";

    if (!hours.length) {
        table.innerHTML = '<tr><td colspan="5">No hourly results were returned.</td></tr>';
        return;
    }

    hours.slice().sort((a, b) => Number(a.hour) - Number(b.hour)).forEach(item => {
        const valid = item.prediction_available && Number.isFinite(Number(item.predicted_power_kw));
        const row = document.createElement("tr");
        if (Number(item.hour) === Number(selectedHour)) row.classList.add("selected-hour-row");

        const values = [
            formatHour(item.hour),
            valid ? `${(Number(item.predicted_power_kw) / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MW` : "—",
            item.ambient_temperature_c == null ? "—" : `${Number(item.ambient_temperature_c).toFixed(1)} °C`,
            item.irradiation_kw_m2 == null ? "—" : `${Number(item.irradiation_kw_m2).toFixed(3)} kW/m²`,
            valid ? "Predicted" : (item.detail || item.status || "Unavailable")
        ];

        values.forEach((value, index) => {
            const cell = document.createElement("td");
            cell.textContent = value;
            if (index === 4) cell.className = valid ? "hour-status-ok" : "hour-status-missing";
            row.appendChild(cell);
        });
        table.appendChild(row);
    });
}

// Draw a simple SVG line graph. No chart library is needed.
function drawHourlyChart(hours, selectedHour) {
    const valid = hours.filter(item => item.prediction_available && Number.isFinite(Number(item.predicted_power_kw)));
    if (valid.length === 0) {
        document.querySelector("#hourly-chart").innerHTML = '<div class="empty-chart">No valid hourly predictions are available to draw the graph. See the table below for details.</div>';
        return;
    }

    const width = 940, height = 310, left = 74, right = 28, top = 28, bottom = 52;
    const chartWidth = width - left - right;
    const chartHeight = height - top - bottom;
    const maxPowerMW = Math.max(0.001, ...valid.map(item => Number(item.predicted_power_kw) / 1000)) * 1.12;
    const point = item => ({
        x: left + (Number(item.hour) / 23) * chartWidth,
        y: top + chartHeight - ((Number(item.predicted_power_kw) / 1000) / maxPowerMW) * chartHeight
    });
    const points = valid.map(item => ({
        ...point(item),
        hour: Number(item.hour),
        power: Number(item.predicted_power_kw) / 1000
    }));
    const line = points.map(point => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");

    let grid = "";
    for (let i = 0; i <= 4; i++) {
        const y = top + (chartHeight / 4) * i;
        const value = maxPowerMW * (1 - i / 4);
        grid += `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="#dbe4ed" stroke-dasharray="4 5" />`;
        grid += `<text x="${left - 12}" y="${y + 4}" text-anchor="end" fill="#697b8e" font-size="12">${value.toFixed(1)}</text>`;
    }

    let labels = "";
    [0, 6, 12, 18, 23].forEach(hour => {
        const x = left + (hour / 23) * chartWidth;
        labels += `<text x="${x}" y="${height - 16}" text-anchor="middle" fill="#52677c" font-size="12">${formatHour(hour, true)}</text>`;
    });

    const dots = points.map(point => {
        const isSelected = point.hour === selectedHour;
        const radius = isSelected ? 7 : 4;
        const fill = isSelected ? "#e99a22" : "#247da5";
        return `<circle cx="${point.x}" cy="${point.y}" r="${radius}" fill="${fill}" stroke="#ffffff" stroke-width="2"><title>${formatHour(point.hour)} — ${point.power.toFixed(2)} MW</title></circle>`;
    }).join("");

    document.querySelector("#hourly-chart").innerHTML = `
        <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Hourly solar power prediction chart">
            ${grid}
            ${points.length > 1 ? `<polyline points="${line}" fill="none" stroke="#247da5" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" />` : ""}
            ${dots}
            ${labels}
        </svg>`;
}

// -----------------------------------------------------------------------------
// 5. SAVE AND VIEW PREDICTIONS (MySQL through FastAPI)
// -----------------------------------------------------------------------------
async function saveCurrentForecast() {
    if (!lastPrediction) return;

    const { data, plantId } = lastPrediction;
    const timestamp = data.forecast_timestamp_utc || data.forecast_timestamp_local;
    if (!timestamp) {
        showMessage("save-forecast-message", "The backend did not return a forecast timestamp.");
        return;
    }

    const button = document.querySelector("#save-forecast-button");
    button.disabled = true;
    button.textContent = "Saving...";

    const record = {
        plant_id: plantId,
        forecast_timestamp: timestamp,
        predicted_power_kw: Number(data.predicted_power_kw),
        source: "ml_model",
        model_version: data.model_version || null
    };

    try {
        const saved = await apiRequest("/forecasts", "POST", record);
        document.querySelector("#save-forecast-message").textContent = `Saved successfully. Record ID: ${saved.id}`;
        document.querySelector("#save-forecast-message").className = "small-note save-success";
        button.textContent = "Saved";
        await loadSavedPredictions(false);
    } catch (error) {
        document.querySelector("#save-forecast-message").textContent = error.message;
        document.querySelector("#save-forecast-message").className = "small-note save-error";
        button.disabled = false;
        button.textContent = "Save Forecast";
    }
}

function formatSavedDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat("en-IN", {
        day: "2-digit", month: "short", year: "numeric",
        hour: "numeric", minute: "2-digit", hour12: true
    }).format(date);
}

async function loadSavedPredictions(showStatus = true) {
    const table = document.querySelector("#saved-predictions-table");
    if (!table) return;
    table.innerHTML = '<tr><td colspan="6">Loading saved predictions...</td></tr>';
    try {
        const records = getArray(await apiRequest("/forecasts?skip=0&limit=100"));
        table.innerHTML = "";
        if (records.length === 0) {
            table.innerHTML = '<tr><td colspan="6">No saved predictions yet. Generate a prediction and click Save Forecast.</td></tr>';
        }

        records.forEach(record => {
            const row = document.createElement("tr");
            const values = [
                record.id ?? "—",
                record.plant_id ?? "—",
                formatSavedDate(record.forecast_timestamp),
                record.predicted_power_kw == null ? "—" : `${(Number(record.predicted_power_kw) / 1000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MW`,
                String(record.source || "—").replaceAll("_", " "),
                record.model_version || "—"
            ];
            values.forEach(value => {
                const cell = document.createElement("td");
                cell.textContent = value;
                row.appendChild(cell);
            });
            table.appendChild(row);
        });
        if (showStatus) showMessage("saved-predictions-message", `${records.length} saved prediction record(s) loaded from MySQL.`, true);
    } catch (error) {
        table.innerHTML = `<tr><td colspan="6">Could not load saved predictions: ${escapeHTML(error.message)}</td></tr>`;
        if (showStatus) showMessage("saved-predictions-message", error.message);
    }
}

document.querySelector("#save-forecast-button").addEventListener("click", saveCurrentForecast);
document.querySelector("#refresh-saved-predictions").addEventListener("click", () => loadSavedPredictions());

// -----------------------------------------------------------------------------
// 6. SITE SUITABILITY MAP AND RESULTS
// -----------------------------------------------------------------------------
function initSiteMap() {
    if (!window.L) {
        document.querySelector("#site-map").textContent = "Map could not load. Check your internet connection.";
        return;
    }
    if (siteMap) {
        siteMap.invalidateSize();
        return;
    }

    siteMap = L.map("site-map").setView([17.8, 79.0], 7);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors"
    }).addTo(siteMap);
    siteLayers = L.layerGroup().addTo(siteMap);
}

function displaySiteResults(result) {
    const candidates = result.candidates || [];
    const reliability = String(result.ranking_reliability || "unknown").replaceAll("_", " ");
    document.querySelector("#site-summary").hidden = false;
    document.querySelector("#site-summary").innerHTML = `
        <strong>${escapeHTML(result.district)}, Telangana</strong> · Ranking confidence: <strong>${escapeHTML(reliability)}</strong><br>
        Data completeness: ${Number(result.overall_data_completeness_percent || 0).toFixed(1)}%<br>
        ${escapeHTML(result.preliminary_screening_disclaimer || "")}`;

    const table = document.querySelector("#sites-table");
    table.innerHTML = "";
    if (candidates.length === 0) table.innerHTML = "<tr><td colspan='6'>No candidate locations were returned.</td></tr>";

    candidates.forEach(site => {
        const row = document.createElement("tr");
        const values = [
            site.rank ?? "—",
            site.name,
            site.overall_score == null ? "—" : Number(site.overall_score).toFixed(1),
            site.solar_potential?.pvout_kwh_kwp_year == null ? "—" : `${Number(site.solar_potential.pvout_kwh_kwp_year).toFixed(0)} kWh/kWp/year`,
            site.solar_potential?.ghi_kwh_m2_day == null ? "—" : `${Number(site.solar_potential.ghi_kwh_m2_day).toFixed(2)} kWh/m²/day`,
            String(site.ranking_confidence || "—").replaceAll("_", " ")
        ];
        values.forEach(value => {
            const cell = document.createElement("td");
            cell.textContent = value ?? "—";
            row.appendChild(cell);
        });
        table.appendChild(row);
    });
    drawSiteMap(result);
}

function drawSiteMap(result) {
    initSiteMap();
    if (!siteMap) return;
    siteLayers.clearLayers();
    const bounds = [];

    if (result.boundary_geojson) {
        const boundary = L.geoJSON(result.boundary_geojson, {
            style: { color: "#d98d19", weight: 2, fillColor: "#f5bd56", fillOpacity: 0.12 }
        }).addTo(siteLayers);
        try { bounds.push(boundary.getBounds()); } catch (error) { /* Candidate markers are still shown. */ }
    }

    (result.candidates || []).forEach(site => {
        const lat = Number(site.latitude);
        const lon = Number(site.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const marker = L.circleMarker([lat, lon], {
            radius: 8,
            color: "#ffffff",
            weight: 2,
            fillColor: site.rank === 1 ? "#e99520" : "#267ba5",
            fillOpacity: 0.95
        }).addTo(siteLayers);
        const popup = `<div class="map-popup"><strong>${escapeHTML(site.name)}</strong><br>Rank: ${site.rank ?? "—"}<br>Suitability score: ${site.overall_score == null ? "—" : Number(site.overall_score).toFixed(1)}<br>Solar GHI: ${site.solar_potential?.ghi_kwh_m2_day ?? "—"} kWh/m²/day</div>`;
        marker.bindPopup(popup);
        bounds.push(L.latLngBounds([lat, lon], [lat, lon]));
    });

    if (bounds.length) {
        const combined = bounds.reduce((all, item) => all.extend(item), bounds[0]);
        siteMap.fitBounds(combined, { padding: [22, 22], maxZoom: 10 });
    } else if (result.district_center) {
        siteMap.setView([result.district_center.latitude, result.district_center.longitude], 9);
    }
    setTimeout(() => siteMap.invalidateSize(), 150);
}

async function loadDistricts() {
    const select = document.querySelector("#district-select");
    try {
        const data = await apiRequest("/site-suitability/regions");
        const districts = data.districts_by_state?.Telangana || [];
        select.innerHTML = "";
        districts.forEach(district => {
            const option = document.createElement("option");
            option.value = district;
            option.textContent = district;
            select.appendChild(option);
        });
        if (districts.includes("Hyderabad")) select.value = "Hyderabad";
    } catch (error) {
        select.innerHTML = '<option value="">Could not load districts</option>';
        showMessage("suitability-message", error.message);
    }
}

document.querySelector("#suitability-form").addEventListener("submit", async event => {
    event.preventDefault();
    const district = document.querySelector("#district-select").value;
    const capacity = document.querySelector("#site-capacity").value;
    const payload = { state: "Telangana", district };
    if (capacity) payload.desired_capacity_mw = Number(capacity);

    document.querySelector("#sites-table").innerHTML = '<tr><td colspan="6">Analysing district and finding candidate locations...</td></tr>';
    showMessage("suitability-message", "Checking solar, climate, terrain and infrastructure data...", true);
    try {
        const result = await apiRequest("/site-suitability/analyze", "POST", payload);
        displaySiteResults(result);
        showMessage("suitability-message", "Site suitability analysis completed. Candidate zones are shown on the map.", true);
    } catch (error) {
        document.querySelector("#sites-table").innerHTML = '<tr><td colspan="6">Analysis failed.</td></tr>';
        showMessage("suitability-message", error.message);
    }
});

// -----------------------------------------------------------------------------
// 7. NAVIGATION AND STARTUP
// -----------------------------------------------------------------------------
document.querySelectorAll("[data-page]").forEach(button => {
    button.addEventListener("click", () => showPage(button.dataset.page));
});
document.querySelectorAll("[data-open]").forEach(button => {
    button.addEventListener("click", () => showPage(button.dataset.open));
});

fillTimeOptions();

const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate() + 1);
document.querySelector("#prediction-date").value = [
    tomorrow.getFullYear(),
    String(tomorrow.getMonth() + 1).padStart(2, "0"),
    String(tomorrow.getDate()).padStart(2, "0")
].join("-");

const today = new Date();
document.querySelector("#prediction-date").min = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0")
].join("-");

checkBackend();
loadPlants();
loadDistricts();
