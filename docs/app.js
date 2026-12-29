const state = {
  samples: [],
  metrics: {},
  device: {},
  live: false,
  lastBeatAt: 0,
};

const $ = (id) => document.getElementById(id);

function zoneFor(hr) {
  if (!hr) return "--";
  if (hr < 90) return "Rest";
  if (hr < 120) return "Warm";
  if (hr < 150) return "Work";
  return "Peak";
}

function formatCaptured(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "--";
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function setMode(mode, text) {
  document.body.dataset.mode = mode;
  $("linkState").textContent = text;
}

function metricsFrom(samples) {
  const hrs = samples.map((s) => s.hr).filter(Boolean);
  const rr = samples.flatMap((s) => s.rr_ms || []).filter((v) => v >= 300 && v <= 1500);
  let hrv = null;
  if (rr.length >= 2) {
    let sum = 0;
    for (let i = 1; i < rr.length; i += 1) sum += (rr[i] - rr[i - 1]) ** 2;
    hrv = Math.round(Math.sqrt(sum / (rr.length - 1)) * 10) / 10;
  }
  const zones = { Rest: 0, Warm: 0, Work: 0, Peak: 0 };
  hrs.forEach((hr) => { zones[zoneFor(hr)] += 1; });
  return {
    hr: hrs.at(-1) || null,
    hr_min: hrs.length ? Math.min(...hrs) : null,
    hr_max: hrs.length ? Math.max(...hrs) : null,
    hr_avg: hrs.length ? Math.round((hrs.reduce((a, b) => a + b, 0) / hrs.length) * 10) / 10 : null,
    hrv_rmssd: hrv,
    rhr_estimate: hrs.length ? Math.min(...hrs) : null,
    zones,
    battery: state.device.battery ?? null,
  };
}

function drawChart() {
  const canvas = $("chart");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const width = Math.max(canvas.clientWidth || 640, 280);
  canvas.width = width * devicePixelRatio;
  canvas.height = 240 * devicePixelRatio;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, width, 240);
  const samples = state.samples.filter((s) => s.hr);
  $("chartEmpty").hidden = samples.length > 0;
  ctx.strokeStyle = "#2a323a";
  ctx.fillStyle = "#93a0ab";
  ctx.font = "12px IBM Plex Mono, monospace";
  const left = 36;
  const right = width - 10;
  const top = 16;
  const bottom = 214;
  for (let i = 0; i < 4; i += 1) {
    const y = top + ((bottom - top) / 3) * i;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  if (!samples.length) return;
  const hrs = samples.map((s) => s.hr);
  const min = Math.min(...hrs) - 3;
  const max = Math.max(...hrs) + 3;
  ctx.fillText(String(max), 4, top + 4);
  ctx.fillText(String(min), 4, bottom);
  ctx.beginPath();
  samples.forEach((sample, i) => {
    const x = left + (samples.length === 1 ? 0 : (i / (samples.length - 1)) * (right - left));
    const y = bottom - ((sample.hr - min) / (max - min || 1)) * (bottom - top);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = state.live ? "#8fb8a8" : "#d7dde3";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function render(payload) {
  const device = payload.device || {};
  if (!state.live) state.samples = payload.samples || [];
  const metrics = payload.metrics && !state.live ? payload.metrics : metricsFrom(state.samples);
  state.device = { ...state.device, ...device };
  state.metrics = metrics;

  $("devName").textContent = device.name || state.device.name || "--";
  $("devModel").textContent = device.model || state.device.model || "--";
  $("devFw").textContent = device.firmware || state.device.firmware || "--";
  $("battery").textContent = state.device.battery != null ? `${state.device.battery}%` : "--%";
  $("devBatt").textContent = $("battery").textContent;
  $("capturedAt").textContent = formatCaptured(payload.captured_at);

  const hr = metrics.hr;
  $("bpm").textContent = hr || "--";
  $("rhr").textContent = metrics.rhr_estimate || metrics.hr_min || "--";
  $("hrv").textContent = metrics.hrv_rmssd != null ? `${metrics.hrv_rmssd} ms` : "--";
  $("avg").textContent = metrics.hr_avg != null ? `${metrics.hr_avg}` : "--";
  $("range").textContent = metrics.hr_min != null ? `Range ${metrics.hr_min}–${metrics.hr_max}` : "Range --";
  $("zone").textContent = zoneFor(hr);
  const zones = metrics.zones || metricsFrom(state.samples).zones;
  $("zoneShare").textContent = zones
    ? `Rest ${zones.Rest} · Warm ${zones.Warm} · Work ${zones.Work} · Peak ${zones.Peak}`
    : "Rest / warm / work / peak";
  $("sampleCount").textContent = `${state.samples.length} samples`;

  const rr = state.samples.flatMap((s) => s.rr_ms || []);
  $("rrList").textContent = rr.length ? rr.map((v) => `${v} ms`).join("  ·  ") : "No R-R intervals in this session.";

  if (state.live) {
    $("hrLabel").textContent = "Live heart rate";
    $("wearState").textContent = hr ? "Streaming" : "Connected, no beat";
    $("stageNote").textContent = hr
      ? "Live reading from the strap."
      : "Connected, but no heart-rate packets. Wear the strap snugly.";
    setMode(hr ? "live" : "off", hr ? "Live" : "No signal");
  } else {
    $("hrLabel").textContent = "Last session heart rate";
    $("wearState").textContent = "Not live";
    $("stageNote").textContent = "Last worn capture. Not a live reading.";
    setMode("session", "Last session");
  }
  drawChart();
}

async function loadSnapshot() {
  for (const url of ["./data/snapshot.json"]) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok) {
        render(await res.json());
        requestAnimationFrame(drawChart);
        return;
      }
    } catch (_err) {
      /* file:// fallback below */
    }
  }
  render(JSON.parse($("snapshotFallback").textContent));
  requestAnimationFrame(drawChart);
}

function parseHr(view) {
  if (!view || view.byteLength < 2) return { hr: 0, rr_ms: [] };
  const flags = view.getUint8(0);
  let i = 1;
  const hr = flags & 0x01 ? view.getUint16(i, true) : view.getUint8(i);
  i += flags & 0x01 ? 2 : 1;
  if (flags & 0x08) i += 2;
  const rr_ms = [];
  if (flags & 0x10) {
    while (i + 1 < view.byteLength) {
      rr_ms.push(Math.round((view.getUint16(i, true) * 1000) / 1024));
      i += 2;
    }
  }
  return { t: Date.now() / 1000, hr, rr_ms };
}

async function connectLive() {
  const button = $("liveBtn");
  if (!navigator.bluetooth) {
    setMode("err", "No Web Bluetooth");
    $("stageNote").textContent = "Use Chrome or Edge to connect live.";
    return;
  }
  button.disabled = true;
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: "WHOOP" }, { services: ["heart_rate"] }],
      optionalServices: ["battery_service", "device_information"],
    });
    const server = await device.gatt.connect();
    try {
      const info = await server.getPrimaryService("device_information");
      const read = async (uuid) => new TextDecoder().decode(await (await info.getCharacteristic(uuid)).readValue());
      state.device.model = await read("model_number_string").catch(() => state.device.model);
      state.device.firmware = await read("firmware_revision_string").catch(() => state.device.firmware);
    } catch (_err) {
      /* optional */
    }
    try {
      const batt = await (await (await server.getPrimaryService("battery_service")).getCharacteristic("battery_level")).readValue();
      state.device.battery = batt.getUint8(0);
    } catch (_err) {
      /* optional */
    }
    const hrChar = await (await server.getPrimaryService("heart_rate")).getCharacteristic("heart_rate_measurement");
    await hrChar.startNotifications();
    state.live = true;
    state.samples = [];
    state.lastBeatAt = 0;
    state.device.name = device.name || state.device.name;
    render({
      captured_at: new Date().toISOString(),
      device: state.device,
      samples: [],
    });
    device.addEventListener("gattserverdisconnected", () => {
      state.live = false;
      button.disabled = false;
      setMode("err", "Link lost");
      $("bpm").textContent = "--";
      $("wearState").textContent = "Disconnected";
      $("stageNote").textContent = "The strap dropped the link.";
    }, { once: true });
    hrChar.addEventListener("characteristicvaluechanged", (event) => {
      const sample = parseHr(event.target.value);
      if (!sample.hr) return;
      state.samples.push(sample);
      state.lastBeatAt = Date.now();
      render({
        captured_at: new Date().toISOString(),
        device: state.device,
        samples: state.samples,
      });
    });
  } catch (err) {
    button.disabled = false;
    state.live = false;
    setMode("err", "Connect failed");
    $("stageNote").textContent = "Could not open the strap. Keep it close and try again.";
    console.error(err);
  }
}

setInterval(() => {
  if (state.live && state.lastBeatAt && Date.now() - state.lastBeatAt > 8000) {
    $("bpm").textContent = "--";
    $("wearState").textContent = "No recent beat";
    $("stageNote").textContent = "No heart-rate packet for 8 seconds. The strap may be off-wrist.";
    setMode("off", "No signal");
    $("liveBtn").disabled = false;
  }
}, 1000);

$("liveBtn").addEventListener("click", connectLive);
window.addEventListener("resize", drawChart);
loadSnapshot();
