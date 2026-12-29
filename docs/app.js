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
  return {
    hr: hrs.at(-1) || null,
    hr_min: hrs.length ? Math.min(...hrs) : null,
    hr_max: hrs.length ? Math.max(...hrs) : null,
    hr_avg: hrs.length ? Math.round((hrs.reduce((a, b) => a + b, 0) / hrs.length) * 10) / 10 : null,
    hrv_rmssd: hrv,
    rhr_estimate: hrs.length ? Math.min(...hrs) : null,
    battery: state.device.battery ?? null,
  };
}

function drawChart() {
  const canvas = $("chart");
  const ctx = canvas.getContext("2d");
  const width = canvas.clientWidth || 640;
  canvas.width = width * devicePixelRatio;
  canvas.height = 220 * devicePixelRatio;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, width, 220);
  ctx.strokeStyle = "#2a3036";
  for (let i = 1; i < 4; i += 1) {
    const y = (220 / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  const samples = state.samples.filter((s) => s.hr);
  $("chartEmpty").hidden = samples.length > 0;
  if (samples.length < 2) return;
  const hrs = samples.map((s) => s.hr);
  const min = Math.min(...hrs) - 3;
  const max = Math.max(...hrs) + 3;
  ctx.beginPath();
  samples.forEach((sample, i) => {
    const x = (i / (samples.length - 1)) * width;
    const y = 220 - ((sample.hr - min) / (max - min || 1)) * 220;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = state.live ? "#8fb8a8" : "#d7dde3";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function render(payload) {
  const device = payload.device || {};
  const metrics = payload.metrics || metricsFrom(payload.samples || []);
  if (!state.live) state.samples = payload.samples || [];
  state.device = device;
  state.metrics = metrics;

  $("devName").textContent = device.name || "--";
  $("devModel").textContent = device.model || "--";
  $("devSerial").textContent = device.serial || "--";
  $("devFw").textContent = device.firmware || "--";
  $("devHw").textContent = device.hardware || "--";
  $("devAddr").textContent = device.address || "--";
  $("rssi").textContent = device.rssi != null ? `${device.rssi} dBm` : "--";
  $("battery").textContent = device.battery != null ? `${device.battery}%` : "--%";
  $("capturedAt").textContent = formatCaptured(payload.captured_at);

  const hr = state.live ? metrics.hr : metrics.hr;
  $("bpm").textContent = hr || "--";
  $("rhr").textContent = metrics.rhr_estimate || metrics.hr_min || "--";
  $("hrv").textContent = metrics.hrv_rmssd != null ? `${metrics.hrv_rmssd} ms` : "--";
  $("avg").textContent = metrics.hr_avg != null ? `${metrics.hr_avg}` : "--";
  $("range").textContent = metrics.hr_min != null ? `Range ${metrics.hr_min}–${metrics.hr_max}` : "Range --";
  $("zone").textContent = zoneFor(hr);
  $("sampleCount").textContent = `${state.samples.length} samples`;

  if (state.live) {
    $("hrLabel").textContent = "Live heart rate";
    $("wearState").textContent = hr ? "Worn / streaming" : "Connected, no beat";
    $("stageNote").textContent = hr
      ? "Live reading from the strap while it is connected."
      : "Connected, but no heart-rate packets. Wear the strap snugly.";
    setMode(hr ? "live" : "off", hr ? "Live" : "No signal");
  } else {
    $("hrLabel").textContent = "Last session heart rate";
    $("wearState").textContent = "Not live";
    $("stageNote").textContent = "These numbers are from the last worn capture, not a live reading.";
    setMode("session", "Last session");
  }

  const notes = $("notes");
  notes.innerHTML = "";
  ((payload.link && payload.link.notes) || []).forEach((text) => {
    const li = document.createElement("li");
    li.textContent = text;
    notes.appendChild(li);
  });
  drawChart();
}

async function loadSnapshot() {
  for (const url of ["./data/live.json", "./data/snapshot.json"]) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok) {
        render(await res.json());
        return;
      }
    } catch (_err) {
      /* hosted site uses snapshot.json */
    }
  }
  render(JSON.parse($("snapshotFallback").textContent));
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
      optionalServices: ["battery_service"],
    });
    const server = await device.gatt.connect();
    const hrChar = await (await server.getPrimaryService("heart_rate")).getCharacteristic("heart_rate_measurement");
    await hrChar.startNotifications();
    state.live = true;
    state.samples = [];
    state.lastBeatAt = 0;
    state.device.name = device.name || state.device.name;
    try {
      const batt = await (await (await server.getPrimaryService("battery_service")).getCharacteristic("battery_level")).readValue();
      state.device.battery = batt.getUint8(0);
    } catch (_err) {
      /* battery optional */
    }
    render({
      captured_at: new Date().toISOString(),
      device: state.device,
      metrics: metricsFrom([]),
      samples: [],
      link: { notes: ["Live connection open. Waiting for heart-rate packets."] },
    });
    device.addEventListener("gattserverdisconnected", () => {
      state.live = false;
      button.disabled = false;
      setMode("err", "Link lost");
      $("bpm").textContent = "--";
      $("wearState").textContent = "Disconnected";
      $("stageNote").textContent = "The strap dropped the link. Last live BPM was cleared.";
    }, { once: true });
    hrChar.addEventListener("characteristicvaluechanged", (event) => {
      const sample = parseHr(event.target.value);
      if (!sample.hr) return;
      state.samples.push(sample);
      state.lastBeatAt = Date.now();
      render({
        captured_at: new Date().toISOString(),
        device: state.device,
        metrics: metricsFrom(state.samples),
        samples: state.samples,
        link: { notes: ["Streaming live heart rate over Web Bluetooth."] },
      });
    });
  } catch (err) {
    button.disabled = false;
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
  }
}, 1000);

$("liveBtn").addEventListener("click", connectLive);
window.addEventListener("resize", drawChart);
loadSnapshot();
