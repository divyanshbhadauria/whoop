const state = {
  samples: [],
  metrics: {},
  device: {},
  live: false,
  lastBeatAt: 0, // wall clock of the newest live sample
};

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, k) => a + (b - a) * k;
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

/* ------------------------------------------------------------------ data */

function zoneFor(hr) {
  if (!hr) return "zone --";
  if (hr < 90) return "zone rest";
  if (hr < 120) return "zone warm";
  if (hr < 150) return "zone work";
  return "zone peak";
}

function setValue(id, value, format, blank) {
  const empty = value == null || value === 0;
  $(id).textContent = empty ? blank : format(value);
  $(id).classList.toggle("is-empty", empty);
}

function setLink(kind, text, note) {
  const pill = $("linkState");
  pill.textContent = text;
  pill.className = `pill ${kind}`;
  document.body.dataset.link = kind.split(" ")[0];
  if (note) $("stageNote").textContent = note;
  invalidate();
}

function formatCaptured(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "--";
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
}

function fillStrip(el, count, levelAt) {
  while (el.children.length < count) el.appendChild(document.createElement("i"));
  [...el.children].forEach((bar, i) => {
    const level = levelAt(i);
    bar.style.height = level ? `${level.h}%` : "";
    bar.classList.toggle("on", Boolean(level && level.on));
  });
}

function renderGauges(device, metrics) {
  // R-R strip: the newest intervals as they arrived, never padded with invented ones.
  const rr = state.samples.slice(-40).flatMap((s) => s.rr_ms || []).slice(-28);
  // Bars show distance from the average interval, because the variation is the point of HRV.
  const mean = rr.reduce((a, b) => a + b, 0) / (rr.length || 1);
  fillStrip($("rrStrip"), 28, (i) => {
    const v = rr[i - (28 - rr.length)];
    return v ? { h: clamp(50 + (v - mean) * 0.6, 14, 100), on: true } : null;
  });
  // RSSI: -100 dBm is the floor, -40 dBm is touching the antenna.
  const lit = device.rssi != null ? clamp((device.rssi + 100) / 60, 0, 1) * 28 : 0;
  fillStrip($("rssiBars"), 28, (i) => ({ h: 22 + (i / 27) * 78, on: i < Math.round(lit) }));
  // Session range on a 40-200 BPM track.
  const fill = $("rangeFill");
  fill.style.opacity = metrics.hr_min != null ? 1 : 0;
  if (metrics.hr_min != null) {
    const at = (hr) => clamp((hr - 40) / 160, 0, 1) * 100;
    fill.style.left = `${at(metrics.hr_min)}%`;
    fill.style.width = `${at(metrics.hr_max) - at(metrics.hr_min)}%`;
  }
}

function render(payload) {
  const device = payload.device || {};
  const metrics = payload.metrics || {};
  const samples = payload.samples || [];
  state.device = device;
  state.metrics = metrics;
  if (!state.live) state.samples = samples;

  $("devName").textContent = device.name || "--";
  $("devModel").textContent = device.model || "--";
  $("devSerial").textContent = device.serial || "--";
  $("devFw").textContent = device.firmware || "--";
  $("devHw").textContent = device.hardware || "--";
  $("devAddr").textContent = device.address || "--";
  renderBattery();
  setValue("rssi", device.rssi, (v) => `${v} dBm`, "-- dBm");
  $("capturedAt").textContent = `captured ${formatCaptured(payload.captured_at)}`;

  const hr = metrics.hr ?? (state.samples.at(-1) || {}).hr;
  setValue("bpm", hr, String, "--");
  $("bpm").classList.toggle("is-wide", hr > 99);
  $("bpm").toggleAttribute("data-none", !hr);
  setValue("hrv", metrics.hrv_rmssd, (v) => `${v} ms`, "-- ms");
  setValue("range", metrics.hr_min, (v) => `${v}–${metrics.hr_max}`, "--");
  $("avg").textContent = metrics.hr_avg != null ? `avg ${metrics.hr_avg}` : "avg --";
  $("zone").textContent = zoneFor(hr);
  $("sampleCount").textContent = `${state.samples.length} ${state.samples.length === 1 ? "sample" : "samples"}`;
  renderGauges(device, metrics);

  const hasTrace = state.samples.some((s) => s.hr);
  $("chartEmpty").hidden = hasTrace;
  $("chart").setAttribute(
    "aria-label",
    hasTrace
      ? `Heart rate over time. Latest ${hr} BPM, range ${metrics.hr_min} to ${metrics.hr_max}.`
      : "Heart rate over time. No samples yet.",
  );
  $("stageNote").textContent = hr
    ? "Waveform drawn from beat timing, not an ECG"
    : "Strap reached, no heartbeat in this capture";

  const notes = $("notes");
  notes.textContent = "";
  const linkNotes = (payload.link && payload.link.notes) || [];
  const extras = [
    payload.link?.paired ? "Paired with this computer." : "Not bonded. Standard GATT still works.",
    ...linkNotes,
  ];
  extras.forEach((text) => {
    const li = document.createElement("li");
    li.textContent = text;
    notes.appendChild(li);
  });

  renderGatt(payload);
  setBeat(hr);
}

function renderBattery() {
  const level = state.device.battery;
  $("battery").textContent = level != null ? `${level}%` : "--%";
  $("battery").classList.toggle("is-empty", level == null);
  $("batteryFill").style.width = `${level || 0}%`;
}

function renderGatt(payload) {
  const services = payload.services || [];
  const gatt = $("gatt");
  // Rebuilding on every sample would restart the bus animation, so only do it on change.
  const key = JSON.stringify([services, payload.link?.paired]);
  if (gatt.dataset.key === key) return;
  gatt.dataset.key = key;
  gatt.textContent = "";
  services.forEach((svc, i) => {
    const standard = /^0000/.test(svc.uuid);
    const node = document.createElement("div");
    node.className = "node";
    node.style.setProperty("--n", i);
    const name = document.createElement("b");
    name.textContent = /^fd4b/i.test(svc.uuid) ? "WHOOP 5 vendor" : svc.name;
    const uuid = document.createElement("code");
    uuid.textContent = standard ? `0x${svc.uuid.slice(4, 8)}` : svc.uuid.slice(0, 8);
    node.append(name, uuid);
    if (!standard && !payload.link?.paired) {
      node.classList.add("locked");
      const lock = document.createElement("em");
      lock.textContent = "needs a bond";
      node.append(lock);
    }
    gatt.appendChild(node);
  });
}

function metricsFrom(samples) {
  const hrs = samples.map((s) => s.hr).filter(Boolean);
  const rr = samples.flatMap((s) => s.rr_ms || []);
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
    battery: state.device.battery ?? null,
  };
}

async function loadSnapshot() {
  const urls = ["./data/live.json", "./data/snapshot.json"];
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok) {
        const payload = await res.json();
        if (state.live) state.device = { ...payload.device, ...state.device };
        else render(payload);
        return;
      }
    } catch (_err) {
      /* GitHub Pages has snapshot.json; live.json is local-only */
    }
  }
  if (!state.live) render(JSON.parse($("snapshotFallback").textContent));
}

/* ------------------------------------------------------------- bluetooth */

function parseHr(view) {
  if (!view || view.byteLength < 2) return { t: Date.now() / 1000, hr: 0, rr_ms: [] };
  const flags = view.getUint8(0);
  let i = 1;
  let hr;
  if (flags & 0x01) {
    hr = view.getUint16(i, true);
    i += 2;
  } else {
    hr = view.getUint8(i);
    i += 1;
  }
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
    setLink("err", "no web bluetooth", "This browser has no Web Bluetooth. Use Chrome or Edge on a computer or Android.");
    return;
  }
  button.disabled = true;
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: "WHOOP" }, { services: ["heart_rate"] }],
      optionalServices: ["battery_service", "device_information"],
    });
    setLink("idle busy", "connecting", "Opening the link");
    const server = await device.gatt.connect();
    const hrSvc = await server.getPrimaryService("heart_rate");
    const hrChar = await hrSvc.getCharacteristic("heart_rate_measurement");
    await hrChar.startNotifications();
    state.live = true;
    state.samples = [];
    state.lastBeatAt = Date.now();
    setBeat(null);
    setLink("live", "live ble", "Linked. Waiting for the first beat");
    device.addEventListener("gattserverdisconnected", () => {
      state.live = false;
      button.disabled = false;
      setBeat(null);
      $("bpm").classList.add("is-empty");
      setLink("err", "link lost", "The strap dropped the link. Bring it close and connect again.");
    }, { once: true });

    try {
      const battSvc = await server.getPrimaryService("battery_service");
      const battChar = await battSvc.getCharacteristic("battery_level");
      const batt = await battChar.readValue();
      state.device.battery = batt.getUint8(0);
      renderBattery();
    } catch (_err) {
      /* battery optional */
    }

    state.device.name = device.name || state.device.name;
    hrChar.addEventListener("characteristicvaluechanged", (event) => {
      const sample = parseHr(event.target.value);
      if (!sample.hr) return;
      state.samples.push(sample);
      if (state.samples.length > 600) state.samples.shift();
      state.lastBeatAt = Date.now();
      beat.queue.push(...sample.rr_ms);
      render({
        captured_at: new Date().toISOString(),
        device: state.device,
        metrics: metricsFrom(state.samples),
        samples: state.samples,
        services: [
          { name: "Heart Rate", uuid: "0000180d" },
          { name: "Battery", uuid: "0000180f" },
        ],
        link: { paired: false, notes: ["Streaming Heart Rate Measurement over Web Bluetooth."] },
      });
    });
  } catch (err) {
    button.disabled = false;
    setLink("err", "ble failed", "Could not open the strap. Wear it, keep it close, then try again.");
    console.error(err);
  }
}

/* ------------------------------------------------------------ beat clock
   One clock drives the orb, the rings, the trace and the aurora, so every
   layer lands on the same beat. Real R-R intervals set the spacing when the
   strap sends them; otherwise 60 / BPM does. With no heart rate there are no
   beats at all, only a slow standby breath.                              */

const beat = { hr: null, since: 0, interval: 1, before: 1, queue: [], pulse: 0, ring: false };
const rings = []; // { age, strength }

function setBeat(hr) {
  const next = hr && hr > 30 ? hr : null;
  if (next && !beat.hr) {
    beat.interval = 60 / next;
    beat.since = beat.interval; // first beat fires on the next frame
  }
  if (!next) beat.queue.length = 0;
  beat.hr = next;
  beat.ring = Boolean(next); // each BPM update earns one ring, released on the next beat
  invalidate();
}

function spawnRing(strength) {
  if (rings.length >= 4) rings.shift();
  rings.push({ age: 0, strength });
}

function tickBeat(dt) {
  if (state.live && beat.hr && Date.now() - state.lastBeatAt > 8000) {
    setBeat(null);
    $("bpm").classList.add("is-empty");
    $("stageNote").textContent = "Linked, but no beat for a few seconds. Check the fit";
  }
  beat.since += dt;
  if (beat.hr) {
    if (beat.since >= beat.interval) {
      beat.since = Math.min(beat.since - beat.interval, 0.05);
      if (beat.queue.length > 4) beat.queue.splice(0, beat.queue.length - 4);
      const rr = beat.queue.shift();
      beat.before = beat.interval;
      beat.interval = clamp(rr ? rr / 1000 : 60 / beat.hr, 0.28, 2);
      if (beat.ring) spawnRing(1);
      beat.ring = false;
    }
    const bump = (t) => (t > 0 ? Math.exp(-t * 8) * (1 - Math.exp(-t * 55)) * 1.45 : 0);
    beat.pulse = bump(beat.since) + 0.5 * bump(beat.since - 0.26 * Math.sqrt(beat.interval));
  } else {
    if (beat.since >= 6) {
      beat.since = 0;
      spawnRing(0.4);
    }
    beat.pulse = lerp(beat.pulse, 0.16 - 0.16 * Math.cos((beat.since / 6) * Math.PI * 2), Math.min(1, dt * 6));
  }
  for (let i = rings.length - 1; i >= 0; i -= 1) {
    rings[i].age += dt;
    if (rings[i].age > 3.2) rings.splice(i, 1);
  }
}

/* --------------------------------------------------------------- lighting */

const MODES = {
  idle: { high: [150, 26, 38], low: [232, 172, 92], trace: [240, 198, 124], orb: [196, 74, 46] },
  live: { high: [255, 44, 66], low: [96, 236, 160], trace: [255, 84, 88], orb: [232, 34, 58] },
  err: { high: [150, 14, 30], low: [120, 24, 34], trace: [214, 80, 88], orb: [140, 20, 34] },
};
const light = structuredClone(MODES.idle);

function targetLight() {
  const link = document.body.dataset.link;
  // A snapshot that does contain heart rate still gets a red, beating heart.
  if (link === "idle" && beat.hr) return { ...MODES.live, low: MODES.idle.low };
  return MODES[link] || MODES.idle;
}

function tickLight(k) {
  const target = targetLight();
  for (const key of Object.keys(light)) {
    for (let i = 0; i < 3; i += 1) light[key][i] = lerp(light[key][i], target[key][i], k);
  }
}

/* ------------------------------------------------- field: aurora and dust */

const FIELD_FRAG = `
precision highp float;
uniform vec2 R; uniform vec2 H; uniform float S, T, B, Y;
uniform vec3 hi, lo; uniform vec2 K[4];
float hash(vec2 p){ p=fract(p*vec2(123.34,345.45)); p+=dot(p,p+34.345); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ return .55*noise(p)+.28*noise(p*2.1+7.3)+.17*noise(p*4.3+3.1); }
vec3 curtain(vec2 u,float seed,float base,float t){
  float w=fbm(vec2(u.x*1.2+seed,t*.05+seed));
  float x=u.x+w*.8;
  float h=base+.15*sin(x*2.1+t*.08+seed)+.3*(w-.5)-u.y;
  float rays=(.3+.7*noise(vec2(x*15.+seed,t*.16)))*(.55+.45*noise(vec2(x*44.,t*.25+seed)));
  float body=smoothstep(-.04,.03,h)*exp(-max(h,0.)*3.1)*rays;
  return mix(lo,hi,smoothstep(.0,.2,h))*body;
}
float dust(vec2 p,float cell,float size,float edge,float drift){
  p+=vec2(T*drift,T*drift*-.45); vec2 g=floor(p/cell); float a=hash(g),b=hash(g+17.7);
  vec2 o=.3+.4*vec2(a,b)+.08*vec2(sin(T*.31+a*40.),cos(T*.27+b*40.));
  float d=length(fract(p/cell)-o)*cell, r=size*(.45+a*.9);
  return smoothstep(r,r*edge,d)*(.45+.55*sin(T*(.5+b)+a*40.))*step(.25,b);
}
void main(){
  vec2 p=gl_FragCoord.xy/S; p.y=R.y-p.y;
  vec2 u=p/R.y;
  vec3 c=mix(vec3(.066,.021,.029),vec3(.032,.012,.018),u.y);
  c+=curtain(u+vec2(0,Y*.00008),1.7,.42,T)*.30;
  c+=curtain(u*1.25+vec2(.4,Y*.00016),8.2,.98,T*1.3)*.34;
  float d=length(p-H);
  c+=hi*exp(-d/260.)*(.10+.30*B);
  vec3 ring=vec3(0);
  for(int i=0;i<4;i++){ float r=K[i].x,a=K[i].y,w=3.+r*.013;
    ring+=a*exp(-abs(vec3(d-r-w*.55,d-r,d-r+w*.55))/w); }
  c+=ring*mix(hi,vec3(1.,.8,.65),.45)*.42;
  float lit=1.+2.5*ring.g;
  vec2 q=p+vec2(0,Y*.06);
  c+=mix(hi,vec3(1.,.86,.72),.55)*dust(q,54.,1.1,.2,2.)*.40*lit;
  c+=lo*dust(q+vec2(31.,Y*.1),128.,2.1,.2,-5.)*.60*lit;
  c+=hi*dust(q+vec2(7.,Y*.24),330.,17.,.0,9.)*.16*lit;
  c+=(hash(gl_FragCoord.xy+fract(T))-.5)/200.;
  gl_FragColor=vec4(c,1);
}`;

function makeField() {
  const canvas = $("field");
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, powerPreference: "low-power" });
  // Without WebGL the CSS gradient on <body> stands in for the aurora.
  const off = () => { canvas.style.display = "none"; return { resize() {}, draw() {} }; };
  if (!gl) return off();
  const program = gl.createProgram();
  const add = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  };
  add(gl.VERTEX_SHADER, "attribute vec2 a; void main(){ gl_Position=vec4(a,0,1); }");
  add(gl.FRAGMENT_SHADER, FIELD_FRAG);
  gl.bindAttribLocation(program, 0, "a");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return off();
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const at = Object.fromEntries(["R", "H", "S", "T", "B", "Y", "hi", "lo", "K"].map((n) => [n, gl.getUniformLocation(program, n)]));
  canvas.addEventListener("webglcontextlost", () => { canvas.style.display = "none"; });

  let w = 1;
  let h = 1;
  let scale = 1;
  let quality = 1;
  let slow = 0;
  const k = new Float32Array(8);
  function resize() {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    // Soft light needs no retina pixels: cap the fill cost at about 1.6 MP.
    scale = Math.min(1.25, devicePixelRatio, Math.sqrt(1.6e6 / (w * h))) * quality;
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  function draw(t, dt) {
    // Step the resolution down on machines that cannot hold the frame rate.
    slow = lerp(slow, dt > 0.028 ? 1 : 0, 0.02);
    if (slow > 0.6 && quality > 0.45) {
      quality *= 0.75;
      slow = 0;
      resize();
    }
    const box = $("heart").getBoundingClientRect();
    const radius = box.width * 0.45;
    k.fill(0);
    rings.forEach((ring, i) => {
      const p = ring.age / 3.2;
      k[i * 2] = radius + (1 - (1 - p) ** 2) * Math.max(520, w * 0.55);
      k[i * 2 + 1] = ring.strength * (1 - p) ** 2 * Math.min(1, ring.age * 8);
    });
    gl.uniform2f(at.R, w, h);
    gl.uniform2f(at.H, box.left + box.width / 2, box.top + box.height / 2);
    gl.uniform1f(at.S, scale);
    gl.uniform1f(at.T, t);
    gl.uniform1f(at.B, beat.pulse);
    gl.uniform1f(at.Y, scrollY);
    gl.uniform3fv(at.hi, light.high.map((v) => v / 255));
    gl.uniform3fv(at.lo, light.low.map((v) => v / 255));
    gl.uniform2fv(at.K, k);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  return { resize, draw };
}

/* --------------------------------------------------------------- 2D helper */

function surface(canvas, maxDpr = 2) {
  const s = { canvas, ctx: canvas.getContext("2d"), w: 0, h: 0, visible: true };
  s.resize = () => {
    const dpr = Math.min(maxDpr, devicePixelRatio || 1);
    s.w = canvas.clientWidth;
    s.h = canvas.clientHeight;
    canvas.width = Math.round(s.w * dpr);
    canvas.height = Math.round(s.h * dpr);
    s.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  new IntersectionObserver(([entry]) => { s.visible = entry.isIntersecting; }).observe(canvas);
  return s;
}

/* --------------------------------------------------- orb: glass and liquid */

function makeOrb() {
  const s = surface($("orb"));
  const { ctx } = s;
  const bloom = document.querySelector(".bloom");
  const digits = document.querySelector(".bpm-wrap");
  let level = 0.1;
  let needle = 0; // eased position on the bezel

  function membrane(cx, cy, r, t, wobble) {
    ctx.beginPath();
    for (let i = 0; i <= 90; i += 1) {
      const a = (i / 90) * Math.PI * 2;
      const k = 1 + wobble * (0.008 * Math.sin(3 * a + t * 0.9) + 0.006 * Math.sin(5 * a - t * 1.4) + 0.005 * Math.sin(2 * a - t * 0.6));
      ctx.lineTo(cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k);
    }
    ctx.closePath();
  }

  function draw(t, dt, still) {
    const { w, h } = s;
    const c = light.orb;
    const p = beat.pulse;
    const cx = w / 2;
    const cy = h / 2;
    const unit = w / 1.4; // the orb's own CSS width
    const r = unit * (0.425 + 0.034 * p);
    const wobble = 1 + p * 1.2;
    ctx.clearRect(0, 0, w, h);

    // Bezel: 40 to 200 BPM over 270 degrees, lit up to the current rate.
    const want = beat.hr ? clamp((beat.hr - 40) / 160, 0, 1) : 0;
    needle = still ? want : lerp(needle, want, Math.min(1, dt * 3));
    const ticks = 97;
    const seek = (t * 0.16) % 1.25;
    for (let i = 0; i < ticks; i += 1) {
      const f = i / (ticks - 1);
      const a = Math.PI * (0.75 + 1.5 * f);
      const major = i % 24 === 0;
      const on = beat.hr && f <= needle + 0.001;
      const sweep = beat.hr || still ? 0 : Math.max(0, 1 - Math.abs(f - seek) * 9);
      ctx.strokeStyle = on ? rgba([255, 122, 89], 0.95) : rgba([246, 214, 180], (major ? 0.5 : 0.2) + sweep * 0.7);
      ctx.lineWidth = major ? 2 : 1.25;
      const r0 = unit * 0.53;
      const r1 = r0 + unit * (major ? 0.04 : 0.022) + sweep * unit * 0.012;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.stroke();
      if (major) {
        ctx.fillStyle = "rgba(214,192,174,0.95)";
        ctx.font = "12px 'IBM Plex Mono', monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(40 + f * 160), cx + Math.cos(a) * unit * 0.625, cy + Math.sin(a) * unit * 0.625);
      }
    }

    // Glass body
    membrane(cx, cy, r, t, wobble);
    const body = ctx.createRadialGradient(cx, cy - r * 0.2, r * 0.1, cx, cy, r);
    body.addColorStop(0, rgba([c[0] * 0.24, c[1] * 0.2, c[2] * 0.24], 0.9));
    body.addColorStop(1, "rgba(16,5,8,0.95)");
    ctx.fillStyle = body;
    ctx.fill();
    ctx.save();
    ctx.clip();

    // Liquid: depth follows heart rate; with none it rests as a shallow pool.
    level = still ? want * 0.6 + (beat.hr ? 0.28 : 0.2) : lerp(level, want * 0.6 + (beat.hr ? 0.28 : 0.2), Math.min(1, dt * 1.4));
    const top = cy + r - 2 * r * level - p * r * 0.05;
    for (const [front, amp, len, speed] of [[0, 0.045, 1.5, -1.1], [1, 0.036, 1.15, 1.5]]) {
      ctx.beginPath();
      ctx.moveTo(cx - r * 1.1, cy + r * 1.1);
      for (let x = -1.1; x <= 1.1; x += 0.05) {
        const y = Math.sin(x * Math.PI * len + t * speed) + 0.45 * Math.sin(x * Math.PI * len * 2.3 - t * speed * 1.6);
        ctx.lineTo(cx + x * r, top + y * r * amp * (1 + p * 1.6));
      }
      ctx.lineTo(cx + r * 1.1, cy + r * 1.1);
      const g = ctx.createLinearGradient(0, top - r * 0.05, 0, cy + r);
      g.addColorStop(0, rgba(front ? c : [c[0] * 0.6, c[1] * 0.55, c[2] * 0.6], front ? 0.92 : 0.75));
      g.addColorStop(1, rgba([c[0] * 0.3, c[1] * 0.2, c[2] * 0.3], 0.95));
      ctx.fillStyle = g;
      ctx.fill();
      if (front) {
        ctx.strokeStyle = rgba([255, 214, 180], 0.55);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
    for (let i = 0; i < 9; i += 1) {
      const life = (t * (0.07 + (i % 4) * 0.022) + i * 0.37) % 1;
      const y = lerp(cy + r, top + r * 0.04, life);
      const x = cx + Math.sin(i * 2.4) * r * 0.6 + Math.sin(t * 0.9 + i * 2) * 4;
      ctx.fillStyle = rgba([255, 214, 180], 0.4 * Math.sin(life * Math.PI));
      ctx.beginPath();
      ctx.arc(x, y, 1.3 + (i % 3), 0, 7);
      ctx.fill();
    }

    // Light gathering at the wall of the glass
    const rim = ctx.createRadialGradient(cx, cy, r * 0.68, cx, cy, r * 1.02);
    rim.addColorStop(0, rgba(c, 0));
    rim.addColorStop(1, rgba(c, 0.5 + 0.4 * p));
    ctx.fillStyle = rim;
    ctx.fillRect(0, 0, w, h);
    ctx.translate(cx - r * 0.38, cy - r * 0.62);
    ctx.rotate(-0.55);
    ctx.scale(1, 0.36);
    const spec = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 0.42);
    spec.addColorStop(0, "rgba(255,240,226,0.34)");
    spec.addColorStop(1, "rgba(255,240,226,0)");
    ctx.fillStyle = spec;
    ctx.fillRect(-r, -r, r * 2, r * 2);
    ctx.restore();

    // Chromatic edge: three offset strokes that add up to near white where they meet
    ctx.globalCompositeOperation = "lighter";
    const split = 1.1 + p * 3.2;
    ctx.lineWidth = 1.7;
    for (const [rgb, dx] of [[[255, 60, 70], -split], [[70, 190, 110], 0], [[80, 100, 235], split]]) {
      membrane(cx + dx, cy + dx * 0.35, r, t, wobble);
      ctx.strokeStyle = rgba(rgb, 0.62);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";

    bloom.style.setProperty("--glow", c.map((v) => Math.min(255, Math.round(v * 1.1))).join(" "));
    bloom.style.opacity = (0.42 + 0.58 * Math.min(1, p)).toFixed(3);
    bloom.style.transform = `scale(${(0.88 + 0.16 * p).toFixed(4)})`;
    digits.style.transform = `scale(${(1 + 0.045 * p).toFixed(4)})`;
  }
  return Object.assign(s, { draw });
}

/* --------------------------------------------------------- scrolling trace */

function wave(since, interval) {
  // P, Q, R, S and T bumps placed around the beat. Timing is real, the shape is drawn.
  const q = Math.sqrt(interval);
  const g = (at, width, height) => height * Math.exp(-(((since - at) / width) ** 2));
  return g(0.012, 0.012, -0.12) + g(0.036, 0.013, 1) + g(0.064, 0.014, -0.3)
    + g(0.27 * q + 0.03, 0.05 * q, 0.22) + g(interval - 0.13 * q, 0.03 * q, 0.1);
}

function makeEcg() {
  const s = surface($("ecg"));
  const { ctx } = s;
  let points = []; // { d: distance along the paper, y }
  let paper = 0;
  const sparks = [];
  const speed = () => (beat.hr ? 90 + beat.hr * 1.5 : 62);
  const headX = () => s.w * (s.w < 600 ? 0.93 : 0.86);
  const standby = (d) => 0.045 * Math.sin(d * 0.021) * Math.sin(d * 0.0047 + 1) + 0.012 * Math.sin(d * 0.09);

  function push(dist, y) {
    paper += dist;
    points.push({ d: paper, y });
  }

  function advance(dt) {
    const travel = speed() * dt;
    const steps = Math.max(1, Math.ceil(travel / 1.5));
    for (let i = 1; i <= steps; i += 1) {
      const since = beat.since - dt * (1 - i / steps);
      push(travel / steps, beat.hr ? (since < 0 ? wave(since + beat.before, beat.before) : wave(since, beat.interval)) : standby(paper));
    }
    const cut = paper - headX() - 20;
    let n = 0;
    while (n < points.length && points[n].d < cut) n += 1;
    if (n > 60) points.splice(0, n);
  }

  // Lay down a full strip at once: the opening frame, and the only frame under reduced motion.
  function prime() {
    points = [];
    const end = paper + headX();
    while (paper < end) {
      // Count back from the present so the strip joins the running beat without a step.
      const ago = (end - paper) / speed();
      const since = (((beat.since - ago) % beat.interval) + beat.interval) % beat.interval;
      push(1.5, beat.hr ? wave(since, beat.interval) : standby(paper));
    }
  }

  function draw(t, dt, still) {
    const { w, h } = s;
    if (still) prime();
    else advance(dt);
    const x1 = headX();
    const mid = h * 0.5;
    const amp = h * 0.4;
    const c = light.trace;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = rgba([246, 214, 180], 0.16);
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 7]);
    ctx.beginPath();
    ctx.moveTo(x1, mid);
    ctx.lineTo(w, mid);
    ctx.stroke();
    ctx.setLineDash([]);
    if (points.length < 2) return;

    ctx.beginPath();
    for (const p of points) ctx.lineTo(x1 - (paper - p.d), mid - p.y * amp);
    ctx.lineJoin = "round";
    const fade = (peak, tip) => {
      const g = ctx.createLinearGradient(0, 0, x1, 0);
      g.addColorStop(0, rgba(c, 0));
      g.addColorStop(0.55, rgba(c, peak * 0.42));
      g.addColorStop(0.9, rgba(c, peak));
      g.addColorStop(1, tip);
      return g;
    };
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = fade(0.1, rgba(c, 0.22));
    ctx.lineWidth = 14;
    ctx.stroke();
    ctx.strokeStyle = fade(0.22, rgba(c, 0.4));
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = fade(1, "rgba(255,246,236,1)");
    ctx.lineWidth = 2;
    ctx.stroke();

    // Leading spark, throwing embers on each spike
    const y1 = mid - points.at(-1).y * amp;
    const heat = Math.min(1, Math.abs(points.at(-1).y) * 1.3 + beat.pulse * 0.5);
    const glow = 20 + heat * 30;
    const g = ctx.createRadialGradient(x1, y1, 0, x1, y1, glow);
    g.addColorStop(0, "rgba(255,248,238,0.95)");
    g.addColorStop(0.14, rgba(c, 0.8));
    g.addColorStop(0.45, rgba(c, 0.18));
    g.addColorStop(1, rgba(c, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x1 - glow, y1 - glow, glow * 2, glow * 2);
    if (!still && beat.hr && points.at(-1).y > 0.35 && sparks.length < 40) {
      for (let i = 0; i < 2; i += 1) {
        sparks.push({ x: x1, y: y1, vx: 20 + Math.random() * 130, vy: (Math.random() - 0.6) * 150, life: 1 });
      }
    }
    for (let i = sparks.length - 1; i >= 0; i -= 1) {
      const e = sparks[i];
      e.life -= dt * 1.7;
      if (e.life <= 0) { sparks.splice(i, 1); continue; }
      e.vy += 190 * dt;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      ctx.fillStyle = rgba([255, 200, 150], e.life);
      ctx.fillRect(e.x, e.y, 2, 2);
    }
    ctx.globalCompositeOperation = "source-over";
  }
  return Object.assign(s, { draw, prime });
}

/* ------------------------------------------------------------ heart-rate chart */

function makeChart() {
  const s = surface($("chart"));
  const { ctx } = s;
  const tip = $("chartTip");
  const view = { t0: 0, t1: 1, lo: 50, hi: 100, set: false };
  const GAP = 10; // seconds without a sample breaks the line
  let reveal = 0;
  let hoverX = null;

  const fmt = (sec) => (sec < 120 ? `${Math.round(sec)} s` : `${Math.round((sec / 60) * 10) / 10} min`);
  const pick = (span, options, max) => options.find((o) => span / o <= max) || options.at(-1);

  $("chart").addEventListener("pointermove", (e) => { hoverX = e.offsetX; invalidate(); });
  $("chart").addEventListener("pointerdown", (e) => { hoverX = e.offsetX; invalidate(); });
  $("chart").addEventListener("pointerleave", () => { hoverX = null; tip.hidden = true; invalidate(); });

  function draw(t, dt, still) {
    const { w, h } = s;
    const box = { l: 40, r: w - 46, t: 14, b: h - 30 };
    ctx.clearRect(0, 0, w, h);
    ctx.font = "12px 'IBM Plex Mono', monospace";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 1;
    const data = state.samples.filter((p) => p.hr);

    if (!data.length) {
      reveal = 0;
      view.set = false;
      for (let i = 0; i <= 4; i += 1) {
        const y = lerp(box.t, box.b, i / 4);
        ctx.fillStyle = "rgba(246,226,208,0.1)";
        ctx.fillRect(0, y, w, 1);
      }
      if (!still) {
        const x = ((t * 0.11) % 1.3) * w;
        const g = ctx.createLinearGradient(x - w * 0.3, 0, x, 0);
        g.addColorStop(0, rgba(light.trace, 0));
        g.addColorStop(1, rgba(light.trace, 0.11));
        ctx.fillStyle = g;
        ctx.fillRect(x - w * 0.3, box.t, w * 0.3, box.b - box.t);
        ctx.fillStyle = rgba(light.trace, 0.55);
        ctx.fillRect(x, box.t, 1.5, box.b - box.t);
      }
      return;
    }

    // Domain: at least a minute wide, eased so a new sample glides in instead of jumping.
    const hrs = data.map((p) => p.hr);
    const last = data.at(-1);
    const want = {
      t1: last.t,
      t0: Math.min(data[0].t, last.t - 60),
      lo: Math.floor((Math.min(...hrs) - 5) / 10) * 10,
      hi: Math.ceil((Math.max(...hrs) + 5) / 10) * 10,
    };
    const k = still || !view.set ? 1 : Math.min(1, dt * 5);
    for (const key of ["t0", "t1", "lo", "hi"]) view[key] = lerp(view[key], want[key], k);
    view.set = true;
    reveal = still ? 1 : Math.min(1, reveal + dt / 1.6);
    const X = (time) => lerp(box.l, box.r, (time - view.t0) / (view.t1 - view.t0));
    const Y = (hr) => lerp(box.b, box.t, (hr - view.lo) / (view.hi - view.lo));

    const stepY = pick(want.hi - want.lo, [5, 10, 20, 25, 50], 6);
    ctx.textAlign = "right";
    for (let v = Math.ceil(view.lo / stepY) * stepY; v <= view.hi + 0.01; v += stepY) {
      const y = Y(v);
      ctx.fillStyle = "rgba(246,226,208,0.1)";
      ctx.fillRect(box.l, y, box.r - box.l, 1);
      ctx.fillStyle = "#b3a295";
      ctx.fillText(String(v), box.l - 9, y);
    }
    const span = want.t1 - want.t0;
    const stepX = pick(span, [15, 30, 60, 120, 300, 900, 3600], w < 500 ? 3 : 6);
    ctx.textAlign = "center";
    for (let ago = 0; ago <= span + 0.01; ago += stepX) {
      ctx.fillStyle = "#b3a295";
      ctx.fillText(ago ? `−${fmt(ago)}` : "latest", clamp(X(view.t1 - ago), box.l + 14, box.r), h - 10);
    }

    // Split on dropouts rather than drawing a line through time nobody measured.
    const runs = [];
    data.forEach((p, i) => {
      if (!i || p.t - data[i - 1].t > GAP) runs.push([]);
      runs.at(-1).push([X(p.t), Y(p.hr)]);
    });
    const eased = 1 - (1 - reveal) ** 3;
    const from = X(data[0].t);
    const edge = lerp(from, Math.min(X(last.t), box.r), eased);
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.l, 0, Math.max(0, edge - box.l + (eased === 1 ? 2 : 0)), h);
    ctx.clip();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const under = ctx.createLinearGradient(0, box.t, 0, box.b);
    under.addColorStop(0, "rgba(255,72,78,0.42)");
    under.addColorStop(1, "rgba(255,72,78,0)");
    for (const run of runs) {
      ctx.beginPath();
      run.forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.strokeStyle = "rgba(255,90,80,0.2)";
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.strokeStyle = "#ff7a59";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.lineTo(run.at(-1)[0], box.b);
      ctx.lineTo(run[0][0], box.b);
      ctx.fillStyle = under;
      ctx.fill();
    }
    ctx.restore();

    // Marker rides the drawing edge, then sits on the newest sample and pings.
    const flat = runs.flat();
    let i = flat.findIndex(([x]) => x >= edge);
    if (i < 0) i = flat.length - 1;
    const [bx, by] = flat[i];
    const [ax, ay] = flat[Math.max(0, i - 1)];
    const my = bx > ax ? lerp(ay, by, clamp((edge - ax) / (bx - ax), 0, 1)) : by;
    if (!still && (state.live || reveal < 1 || beat.hr)) {
      const ping = (t * 0.8) % 1;
      ctx.strokeStyle = rgba([255, 150, 110], (1 - ping) ** 2);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(edge, my, 5 + ping * 20, 0, 7);
      ctx.stroke();
    }
    ctx.fillStyle = "#1d0c10";
    ctx.beginPath();
    ctx.arc(edge, my, 7, 0, 7);
    ctx.fill();
    ctx.fillStyle = "#ffe9da";
    ctx.beginPath();
    ctx.arc(edge, my, 4.5, 0, 7);
    ctx.fill();
    if (eased > 0.99) {
      ctx.textAlign = "left";
      ctx.fillStyle = "#f6eee4";
      ctx.font = "500 14px 'IBM Plex Mono', monospace";
      ctx.fillText(String(last.hr), edge + 13, my);
    }

    if (hoverX != null) {
      const near = data.reduce((a, b) => (Math.abs(X(b.t) - hoverX) < Math.abs(X(a.t) - hoverX) ? b : a));
      const x = X(near.t);
      const y = Y(near.hr);
      ctx.fillStyle = "rgba(246,226,208,0.4)";
      ctx.fillRect(x, box.t, 1, box.b - box.t);
      ctx.fillStyle = "#ffe9da";
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, 7);
      ctx.fill();
      const value = document.createElement("b");
      value.textContent = `${near.hr} BPM`;
      const ago = Math.round(last.t - near.t);
      tip.replaceChildren(value, ago ? `  ${fmt(ago)} before latest` : "  latest");
      tip.hidden = false;
      const tw = tip.offsetWidth;
      tip.style.transform = `translate(${x + 14 + tw > w ? Math.max(0, x - 14 - tw) : x + 14}px, ${clamp(y - 44, 0, h - 40)}px)`;
    }
  }
  return Object.assign(s, { draw });
}

/* -------------------------------------------------------------- frame loop */

const motion = matchMedia("(prefers-reduced-motion: reduce)");
let layers = null;
let frameId = 0;
let lastFrame = 0;

function frame(now) {
  frameId = 0;
  const still = motion.matches;
  const dt = still ? 0 : clamp((now - lastFrame) / 1000, 0, 0.05);
  lastFrame = now;
  if (still) {
    // Reduced motion: one settled picture per data change, no beats, no rings.
    beat.pulse = 0.25;
    rings.length = 0;
    tickLight(1);
  } else {
    tickBeat(dt);
    tickLight(Math.min(1, dt * 2.5));
  }
  const t = still ? 12 : now / 1000 + 12;
  layers.field.draw(t, dt);
  for (const layer of [layers.orb, layers.ecg, layers.chart]) {
    if (layer.visible || still) layer.draw(t, dt, still);
  }
  if (!still) frameId = requestAnimationFrame(frame);
}

function invalidate() {
  if (layers && !frameId) frameId = requestAnimationFrame(frame);
}

function resizeAll() {
  Object.values(layers).forEach((layer) => layer.resize());
  layers.ecg.prime();
  invalidate();
}

function setupPlates() {
  const plates = [...document.querySelectorAll(".reveal")];
  const seen = new IntersectionObserver((entries) => {
    entries.filter((e) => e.isIntersecting).forEach((entry, i) => {
      entry.target.style.setProperty("--delay", `${0.08 + i * 0.09}s`);
      entry.target.classList.add("in");
      seen.unobserve(entry.target);
      // Drop the stagger afterwards so it never delays a later transition.
      setTimeout(() => entry.target.classList.remove("reveal", "in"), 1500 + i * 90);
    });
  });
  plates.forEach((plate) => seen.observe(plate));
  document.addEventListener("pointermove", (e) => {
    const plate = e.target.closest?.(".plate");
    if (!plate) return;
    const box = plate.getBoundingClientRect();
    plate.style.setProperty("--mx", `${e.clientX - box.left}px`);
    plate.style.setProperty("--my", `${e.clientY - box.top}px`);
  }, { passive: true });
}

$("liveBtn").addEventListener("click", connectLive);
layers = { field: makeField(), orb: makeOrb(), ecg: makeEcg(), chart: makeChart() };
resizeAll();
window.addEventListener("resize", resizeAll);
window.addEventListener("scroll", () => { if (motion.matches) invalidate(); }, { passive: true });
motion.addEventListener("change", invalidate);
document.fonts?.ready.then(invalidate);
setupPlates();
loadSnapshot();
