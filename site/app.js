(() => {
  const cfg = window.VN_BUS_CONFIG || {};
  const params = new URLSearchParams(location.search);
  const demo = params.has("demo");
  const $ = (id) => document.getElementById(id);

  let origins = [];
  let destinations = []; // [[name, path], ...] for the chosen origin
  let current = null;
  let currentPath = "";
  let map = null;
  let layers = null;
  let me = null;
  const mapOps = new Set();
  const nearestByOp = new Map(); // opId -> { km, label, addr } closest pickup point to `me`
  let nearestRun = 0;
  const geoPoints = []; // { lat, lon, kind, label, addr, op, approx }

  // ---------- helpers ----------
  const vnd = (n) => (n == null ? "" : n.toLocaleString("en-US") + "₫");
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Google resolves the address itself, so this is more accurate than our geocoded position.
  const gmapsUrl = (address) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${address}, Vietnam`)}`;
  const gmapsLink = (address) => `<a class="gmaps" href="${esc(gmapsUrl(address))}" target="_blank" rel="noopener">Google 地圖 ↗</a>`;

  const store = {
    get(k) {
      try {
        return JSON.parse(localStorage.getItem(k));
      } catch {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
      } catch {}
    },
  };

  function km(a, b) {
    const rad = (d) => (d * Math.PI) / 180;
    const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  }
  const fmtKm = (d) => (d < 1 ? `${Math.round(d * 1000)} 公尺` : `${d.toFixed(1)} 公里`);
  const toMin = (t) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  };
  const fmtMin = (m) => {
    const x = ((Math.round(m) % 1440) + 1440) % 1440;
    return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  };
  // Empty bounds mean "no limit"; from > to wraps past midnight (22:00 to 05:00).
  const inRange = (min, from, to) => {
    if (!from && !to) return true;
    if (from && !to) return min >= toMin(from);
    if (!from && to) return min <= toMin(to);
    const a = toMin(from);
    const b = toMin(to);
    return a <= b ? min >= a && min <= b : min >= a || min <= b;
  };
  // Trip length in minutes: the operator's sample trip if it has one, else the route average.
  function tripMinutes(op) {
    const s = op.sample;
    if (s?.date && s?.arriveAt) {
      const d = (Date.parse(s.arriveAt) - Date.parse(s.date)) / 60000;
      if (d > 0 && d < 48 * 60) return d;
    }
    return current?.durationHours ? current.durationHours * 60 : null;
  }
  const vietnamToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

  function setStatus(text, isError, link) {
    $("status").textContent = text;
    $("status").classList.toggle("error", !!isError);
    if (link) {
      const a = document.createElement("a");
      a.href = link.href;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = link.text;
      $("status").append(" ", a);
    }
  }

  // ---------- pickers ----------
  // Route slugs are "<district> <province>" (e.g. "Van Lam Hung Yen"). Show them like Vexere does: "Van Lam - Hung Yen".
  const PROVINCES = ("An Giang,Ba Ria Vung Tau,Bac Giang,Bac Kan,Bac Lieu,Bac Ninh,Ben Tre,Binh Dinh,Binh Duong,Binh Phuoc,Binh Thuan,Ca Mau,Can Tho,Cao Bang,Da Nang,Dak Lak,Dak Nong,Dien Bien,Dong Nai,Dong Thap,Gia Lai,Ha Giang,Ha Nam,Ha Noi,Ha Tinh,Hai Duong,Hai Phong,Hau Giang,Hoa Binh,Hung Yen,Khanh Hoa,Kien Giang,Kon Tum,Lai Chau,Lam Dong,Lang Son,Lao Cai,Long An,Nam Dinh,Nghe An,Ninh Binh,Ninh Thuan,Phu Tho,Phu Yen,Quang Binh,Quang Nam,Quang Ngai,Quang Ninh,Quang Tri,Soc Trang,Son La,Tay Ninh,Thai Binh,Thai Nguyen,Thanh Hoa,Thua Thien Hue,Tien Giang,Tra Vinh,Tuyen Quang,Vinh Long,Vinh Phuc,Yen Bai,Sai Gon").split(",");
  // 2025 merger: new province -> the old provinces it absorbed (names as in the route slugs; Sai Gon = old Ho Chi Minh).
  const MERGED = {
    "An Giang": ["An Giang", "Kien Giang"], "Bac Ninh": ["Bac Giang", "Bac Ninh"], "Ca Mau": ["Bac Lieu", "Ca Mau"],
    "Can Tho": ["Can Tho", "Hau Giang", "Soc Trang"], "Da Nang": ["Da Nang", "Quang Nam"], "Dak Lak": ["Dak Lak", "Phu Yen"],
    "Dong Nai": ["Binh Phuoc", "Dong Nai"], "Dong Thap": ["Dong Thap", "Tien Giang"], "Gia Lai": ["Binh Dinh", "Gia Lai"],
    "Hai Phong": ["Hai Duong", "Hai Phong"], "Sai Gon": ["Ba Ria Vung Tau", "Binh Duong", "Sai Gon"], "Hung Yen": ["Hung Yen", "Thai Binh"],
    "Khanh Hoa": ["Khanh Hoa", "Ninh Thuan"], "Lam Dong": ["Binh Thuan", "Dak Nong", "Lam Dong"], "Lao Cai": ["Lao Cai", "Yen Bai"],
    "Ninh Binh": ["Ha Nam", "Nam Dinh", "Ninh Binh"], "Phu Tho": ["Hoa Binh", "Phu Tho", "Vinh Phuc"], "Quang Ngai": ["Kon Tum", "Quang Ngai"],
    "Quang Tri": ["Quang Binh", "Quang Tri"], "Tay Ninh": ["Long An", "Tay Ninh"], "Thai Nguyen": ["Bac Kan", "Thai Nguyen"],
    "Tuyen Quang": ["Ha Giang", "Tuyen Quang"], "Vinh Long": ["Ben Tre", "Tra Vinh", "Vinh Long"],
  };
  const NEW_OF = {};
  for (const [nw, olds] of Object.entries(MERGED)) olds.forEach((o) => (NEW_OF[o] = nw));
  const provinceOf = (shown) => (PROVINCES.find((p) => shown === p || shown.endsWith(" - " + p)) || "");
  function mergeHint(shown) {
    const p = provinceOf(shown);
    const nw = NEW_OF[p];
    if (!nw) return "";
    const label = (n) => (n === "Sai Gon" ? "Ho Chi Minh" : n);
    if (nw === p) return `${label(p)} 是 2025 年合併後的新省（併入 ${MERGED[nw].filter((o) => o !== p).map(label).join("、")}）`;
    return `${label(p)} 已併入新省 ${label(nw)}（Vexere 標 OLD）`;
  }
  const prettyName = (n) => {
    const hit = PROVINCES.filter((p) => n.endsWith(" " + p)).sort((a, b) => b.length - a.length)[0];
    return hit ? `${n.slice(0, -hit.length - 1)} - ${hit}` : n;
  };

  async function loadDestinations(originName) {
    const o = origins.find((x) => x.name.toLowerCase() === originName.trim().toLowerCase());
    destinations = [];
    $("toList").innerHTML = "";
    if (!o) return;
    const res = await fetch(`routes/${o.file}.json`);
    destinations = (await res.json()).map(([n, path]) => [prettyName(n), path]);
    $("toList").innerHTML = destinations.map(([n]) => `<option value="${esc(n)}">`).join("");
  }

  function updateHints() {
    $("fromHint").textContent = mergeHint($("from").value.trim());
    $("toHint").textContent = mergeHint($("to").value.trim());
  }

  function selectedPath() {
    const to = $("to").value.trim().toLowerCase();
    const hit = destinations.find(([n]) => n.toLowerCase() === to);
    return hit ? hit[1] : null;
  }

  // ---------- data ----------
  async function loadRoute(path) {
    if (demo) return (await fetch("demo-route.json")).json();
    if (!cfg.workerUrl || cfg.workerUrl.includes("YOUR-SUBDOMAIN")) {
      throw new Error("還沒設定 Worker 網址（site/config.js）。可以先在網址後面加 ?demo=1 看範例。");
    }
    const res = await fetch(`${cfg.workerUrl}/route?path=${encodeURIComponent(path)}`);
    const body = await res.json().catch(() => ({}));
    if (body.error === "VEXERE_HTTP_403") throw new Error("Vexere 目前擋掉了 VN-BUS 的查詢，車行時刻表暫時無法顯示。");
    if (!res.ok) throw new Error(`查詢失敗（${body.error || res.status}），請稍後再試。`);
    return body;
  }

  async function search(e) {
    e?.preventDefault();
    const path = selectedPath();
    if (!path) return setStatus("請從建議清單選擇出發地和目的地（沒有的路線表示 Vexere 沒有這條）。", true);
    $("go").disabled = true;
    setStatus("查詢中…");
    try {
      current = await loadRoute(path);
      currentPath = path;
      mapOps.clear();
      nearestByOp.clear();
      $("nearestStatus").textContent = "";
      nearestRun++;
      geoPoints.length = 0;
      render();
      setStatus("");
      const q = new URLSearchParams({ from: $("from").value, to: $("to").value });
      if (demo) q.set("demo", "1");
      history.replaceState(null, "", `?${q}`);
    } catch (err) {
      // The route page itself still opens on Vexere, where the all-trips Shortcut can be run.
      // Keep a date in the link: without ?date= the address bar stays undated, and switching Safari to
      // the desktop layout then loses the day picked on the page.
      const [y, m, day] = ($("liveDate").value || vietnamToday()).split("-");
      setStatus(err.message, true, { href: `https://vexere.com/en-US/${path}?date=${day}-${m}-${y}`, text: "直接到 Vexere 看這條路線 ↗" });
    } finally {
      $("go").disabled = false;
    }
  }

  // ---------- operators ----------
  function render() {
    $("result").hidden = false;
    const f = current.from;
    const t = current.to;
    $("routeName").textContent = `${f?.name ?? $("from").value} → ${t?.name ?? $("to").value}`;
    const bits = [];
    if (f?.nameVi || t?.nameVi) bits.push(`${f?.nameVi ?? ""} → ${t?.nameVi ?? ""}`);
    if (current.distanceKm) bits.push(`${current.distanceKm} 公里`);
    if (current.durationHours) bits.push(`約 ${current.durationHours} 小時`);
    if (current.fareMin) bits.push(`${vnd(current.fareMin)} – ${vnd(current.fareMax)}`);
    bits.push(`${current.totalOperators} 家車行、約 ${current.totalTrips} 班`);
    $("routeMeta").textContent = bits.join(" · ");
    if (!$("liveDate").value) $("liveDate").value = vietnamToday();
    updateLiveLink();
    renderOperators();
    renderMap();
  }

  function updateLiveLink() {
    const d = $("liveDate").value || vietnamToday();
    const [y, m, day] = d.split("-");
    $("vexereLink").href = `https://vexere.com/en-US/${currentPath}?date=${day}-${m}-${y}`;
  }

  function addrList(points) {
    if (!points.length) return `<li class="muted">沒有資料</li>`;
    return points.map((p) => `<li>${esc(p.address || p.fullAddress)} ${gmapsLink(p.fullAddress)}<span class="vi">${esc(p.fullAddress)}</span></li>`).join("");
  }

  const fmtDur = (m) => {
    const t = Math.round(m / 5) * 5;
    const h = Math.floor(t / 60);
    const r = t % 60;
    return h ? (r ? `${h} 小時 ${r} 分` : `${h} 小時`) : `${r} 分`;
  };
  const hasOwnDuration = (op) => !!(op.sample?.date && op.sample?.arriveAt);
  function renderOperators() {
    const depFrom = $("depFrom").value;
    const depTo = $("depTo").value;
    const arrFrom = $("arrFrom").value;
    const arrTo = $("arrTo").value;
    const filtering = depFrom || depTo || arrFrom || arrTo;
    let ops = current.operators.map((o) => {
      const dur = tripMinutes(o);
      const shown = o.times
        .map((t) => ({ dep: t, arr: dur == null ? null : fmtMin(toMin(t) + dur) }))
        .filter(({ dep, arr }) => inRange(toMin(dep), depFrom, depTo) && ((!arrFrom && !arrTo) || (arr != null && inRange(toMin(arr), arrFrom, arrTo))));
      return { ...o, shown, dur, near: nearestByOp.get(o.id) };
    });
    if (filtering) ops = ops.filter((o) => o.shown.length);
    const sorters = {
      rating: (a, b) => (b.rating || 0) - (a.rating || 0) || b.ratingCount - a.ratingCount,
      fare: (a, b) => (a.fareMin ?? 1e12) - (b.fareMin ?? 1e12),
      first: (a, b) => (a.shown[0]?.dep || "99").localeCompare(b.shown[0]?.dep || "99"),
      count: (a, b) => b.shown.length - a.shown.length,
      duration: (a, b) => (a.dur ?? 1e9) - (b.dur ?? 1e9),
      nearest: (a, b) => (a.near?.km ?? 1e9) - (b.near?.km ?? 1e9),
    };
    ops.sort(sorters[$("sort").value]);

    if (!ops.length) {
      $("operators").innerHTML = `<li class="trip muted">沒有符合這個時間範圍的班次。可以放寬或清除時間。</li>`;
      return;
    }
    $("operators").innerHTML = ops
      .map((o) => {
        const fare =
          o.fareMin == null ? "" : o.fareMin === o.fareMax ? vnd(o.fareMin) : `${vnd(o.fareMin)} – ${vnd(o.fareMax)}`;
        const s = o.sample;
        const sample = s
          ? `<div class="sample"><b>範例班次</b>（${esc(String(s.date).slice(0, 10))}，不是今天）：${esc(s.vehicle || "")}，${s.price ? vnd(s.price) : ""}，當時剩 ${s.seatsLeft}/${s.seatsTotal} 位<br>
              上車：${esc(s.from?.name)}${s.from?.nameVi && s.from.nameVi !== s.from.name ? `<span class="op-vi"> (${esc(s.from.nameVi)})</span>` : ""}<br>
              下車：${esc(s.to?.name)}${s.to?.nameVi && s.to.nameVi !== s.to.name ? `<span class="op-vi"> (${esc(s.to.nameVi)})</span>` : ""}</div>`
          : "";
        return `
        <li class="trip">
          <div class="trip-top">
            <div><span class="op-name">${esc(o.name)}</span>${o.nameVi ? `<div class="op-vi">${esc(o.nameVi)}</div>` : ""}</div>
            <div class="fare">${fare}</div>
          </div>
          <div class="meta">${o.rating ? `★ ${o.rating}（${o.ratingCount}）` : "尚無評分"} · 每天 ${o.times.length} 班${o.dur ? ` · 路途約 ${fmtDur(o.dur)}${hasOwnDuration(o) ? "" : "（路線平均）"}` : ""}</div>
          ${o.near ? `<div class="meta nearline">離你最近的上車點：${esc(o.near.label)}（約 ${fmtKm(o.near.km)}）${gmapsLink(o.near.addr)}</div>` : ""}
          <div class="chips">${o.shown.map(({ dep, arr }) => `<span class="chip" title="抵達時間為推算">${esc(dep)}${arr ? ` <span class="arr">→ ~${esc(arr)}</span>` : ""}</span>`).join("")}</div>
          <details class="op-details">
            <summary>上下車點與範例班次</summary>
            <b>上車點</b><ul class="addr">${addrList(o.pickupPoints)}</ul>
            <b>下車點</b><ul class="addr">${addrList(o.dropoffPoints)}</ul>
            ${sample}
          </details>
          ${
            o.pickupPoints.length + o.dropoffPoints.length
              ? `<button type="button" class="map-btn" data-op="${o.id}">${mapOps.has(o.id) ? "✓ 已在地圖上" : "📍 顯示在地圖"}</button>`
              : `<div class="meta">Vexere 沒有提供這家的上下車點</div>`
          }
        </li>`;
      })
      .join("");
  }

  // ---------- geocoding (addresses only, so positions are approximate) ----------
  let geoQueue = Promise.resolve();
  function geocode(q) {
    const key = "geo:" + q;
    const cached = store.get(key);
    if (cached !== null) return Promise.resolve(cached.miss ? null : cached);
    const task = geoQueue.then(async () => {
      await sleep(1100); // Nominatim allows at most 1 request per second
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=vn&accept-language=vi&q=${encodeURIComponent(q)}`;
      try {
        const res = await fetch(url);
        const body = await res.json();
        const hit = body[0] ? { lat: Number(body[0].lat), lon: Number(body[0].lon) } : null;
        store.set(key, hit || { miss: true });
        return hit;
      } catch {
        return null;
      }
    });
    geoQueue = task.catch(() => {});
    return task;
  }

  async function locatePoint(p) {
    const full = await geocode(`${p.fullAddress}, Việt Nam`);
    if (full) return { ...full, approx: false };
    const tail = p.fullAddress.split(/\s+/).slice(-4).join(" ");
    const loose = await geocode(`${tail}, Việt Nam`);
    return loose ? { ...loose, approx: true } : null;
  }

  async function addOperatorToMap(op) {
    mapOps.add(op.id);
    const kinds = [
      ["pickup", op.pickupPoints],
      ["dropoff", op.dropoffPoints],
    ];
    let done = 0;
    const total = op.pickupPoints.length + op.dropoffPoints.length;
    for (const [kind, points] of kinds) {
      for (const p of points) {
        if (!mapOps.has(op.id)) return;
        $("mapStatus").textContent = `正在把 ${op.name} 的地址換成地圖位置… ${done}/${total}`;
        const pos = await locatePoint(p);
        done++;
        if (pos) geoPoints.push({ ...pos, kind, op: op.name, opId: op.id, label: p.address || p.fullAddress, addr: p.fullAddress });
        renderMap(true);
      }
    }
    $("mapStatus").textContent = "";
  }

  // Rank operators by how close their nearest pickup point is. Pickup points are per operator, not per trip,
  // and Vexere's public page does not list the stops a trip passes through.
  function getMe() {
    if (me) return Promise.resolve(me);
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error("這個瀏覽器不支援定位。"));
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve((me = { lat: pos.coords.latitude, lon: pos.coords.longitude })),
        (err) => reject(new Error(`無法取得位置：${err.message}`)),
        { enableHighAccuracy: true, timeout: 15000 },
      );
    });
  }

  async function rankByNearest() {
    const run = nearestRun;
    const btn = $("nearestBtn");
    btn.disabled = true;
    try {
      await getMe();
    } catch (err) {
      btn.disabled = false;
      return setStatus(err.message, true);
    }
    $("sort").value = "nearest";
    const ops = current.operators.filter((o) => o.pickupPoints.length);
    const total = ops.reduce((n, o) => n + o.pickupPoints.length, 0);
    let done = 0;
    for (const o of ops) {
      for (const pt of o.pickupPoints) {
        if (run !== nearestRun) return;
        $("nearestStatus").textContent = `正在把上車點地址換成位置… ${done}/${total}（第一次查比較慢，之後會記住）`;
        const pos = await locatePoint(pt);
        done++;
        if (!pos) continue;
        const d = km(me, pos);
        const best = nearestByOp.get(o.id);
        if (!best || d < best.km) nearestByOp.set(o.id, { km: d, label: pt.address || pt.fullAddress, addr: pt.fullAddress });
      }
      renderOperators();
    }
    $("nearestStatus").textContent = nearestByOp.size ? "" : "找不到可以換成位置的上車點。";
    btn.disabled = false;
  }

  // ---------- map ----------
  function ensureMap() {
    if (map) return;
    map = L.map("map");
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    layers = L.layerGroup().addTo(map);
  }

  async function drawRouteLine(from, to) {
    if (!from?.lat || !to?.lat) return;
    const line = (pts, dashed) =>
      L.polyline(pts, { color: "#0b6bcb", weight: dashed ? 3 : 4, opacity: 0.55, dashArray: dashed ? "6 8" : null }).addTo(layers);
    try {
      const url = `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=simplified&geometries=geojson`;
      const body = await (await fetch(url)).json();
      line(body.routes[0].geometry.coordinates.map(([lon, lat]) => [lat, lon]), false);
    } catch {
      line([[from.lat, from.lon], [to.lat, to.lon]], true);
    }
  }

  function renderMap(keepView) {
    ensureMap();
    layers.clearLayers();
    const bounds = [];
    for (const p of current.from?.lat ? [current.from, current.to] : []) {
      if (!p?.lat) continue;
      L.circleMarker([p.lat, p.lon], { radius: 5, color: "#555", weight: 1, fillColor: "#999", fillOpacity: 0.9 }).bindPopup(esc(p.name)).addTo(layers);
      bounds.push([p.lat, p.lon]);
    }
    geoPoints.forEach((p, i) => {
      const color = p.kind === "pickup" ? "#1a9b5a" : "#d64545";
      p.marker = L.circleMarker([p.lat, p.lon], { radius: 8, color: "#fff", weight: 2, fillColor: color, fillOpacity: 0.95 })
        .bindPopup(`<b>${esc(p.op)}</b><br>${p.kind === "pickup" ? "上車點" : "下車點"}：${esc(p.label)}<br><small>${esc(p.addr)}</small><br>${gmapsLink(p.addr)}${p.approx ? "<br><small>位置只到大約的區域</small>" : ""}`)
        .addTo(layers);
      bounds.push([p.lat, p.lon]);
    });
    if (me) {
      L.circleMarker([me.lat, me.lon], { radius: 8, color: "#fff", weight: 3, fillColor: "#0b6bcb", fillOpacity: 1 }).bindPopup("我的位置").addTo(layers);
    }
    drawRouteLine(current.from, current.to);
    if (!keepView && bounds.length) map.fitBounds(bounds, { padding: [20, 20] });
    setTimeout(() => map.invalidateSize(), 0);
    renderPointList();
  }

  function renderPointList() {
    const items = geoPoints.map((p, i) => ({ p, i, d: me ? km(me, p) : null }));
    if (me) items.sort((a, b) => a.d - b.d);
    $("pointList").innerHTML = items.length
      ? items
          .map(
            ({ p, i, d }) =>
              `<li data-i="${i}">${p.kind === "pickup" ? "上車" : "下車"}｜${esc(p.op)}｜${esc(p.label)}${p.approx ? ' <span class="approx">約略</span>' : ""}${d != null ? `<span class="dist">${fmtKm(d)}</span>` : ""} ${gmapsLink(p.addr)}</li>`,
          )
          .join("")
      : `<li class="muted" style="list-style:none">先到「車行與時刻」按車行的「顯示在地圖」，這裡才會有點。</li>`;
    if (me && items.length) {
      const near = (kind) => items.filter((x) => x.p.kind === kind)[0];
      const np = near("pickup");
      const nd = near("dropoff");
      $("nearest").textContent = [np && `最近的上車點：${np.p.label}（${np.p.op}，${fmtKm(np.d)}）`, nd && `最近的下車點：${nd.p.label}（${nd.p.op}，${fmtKm(nd.d)}）`]
        .filter(Boolean)
        .join("　");
    } else {
      $("nearest").textContent = "";
    }
  }

  function locate() {
    if (!navigator.geolocation) return setStatus("這個瀏覽器不支援定位。", true);
    $("locate").disabled = true;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        me = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        $("locate").disabled = false;
        renderMap(true);
        map.setView([me.lat, me.lon], 12);
      },
      (err) => {
        $("locate").disabled = false;
        setStatus(`無法取得位置：${err.message}`, true);
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  // ---------- time pickers (hour + quarter-hour selects; native pickers can't limit minutes) ----------
  const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));
  const QUARTERS = ["00", "15", "30", "45"];
  function buildTimePicker(el) {
    const opts = (list, blank) => (blank ? `<option value="">--</option>` : "") + list.map((v) => `<option>${v}</option>`).join("");
    el.innerHTML = `<select class="th" aria-label="${esc(el.dataset.label)}（時）">${opts(HOURS, true)}</select>:<select class="tm" aria-label="${esc(el.dataset.label)}（分）">${opts(QUARTERS)}</select>`;
    const h = el.querySelector(".th");
    const m = el.querySelector(".tm");
    // Behaves like <input type="time">: "HH:MM" or "" when no hour is chosen.
    Object.defineProperty(el, "value", {
      get: () => (h.value ? `${h.value}:${m.value}` : ""),
      set: (v) => {
        const [hh, mm] = v ? v.split(":") : ["", "00"];
        h.value = hh;
        m.value = QUARTERS.includes(mm) ? mm : "00";
      },
    });
  }
  document.querySelectorAll(".tsel").forEach(buildTimePicker);

  // ---------- open Vexere's own search results (desktop layout) for the Shortcut ----------
  // Vexere keeps the date and filters in the URL (date=DD-MM-YYYY, times=HH:MM-HH:MM[,..], sort=time:asc),
  // and its time slider moves in 30-minute steps, so the selects do too.
  const SLOTS = Array.from({ length: 49 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
  $("vxFrom").innerHTML = SLOTS.slice(0, 48).map((t) => `<option>${t}</option>`).join("");
  $("vxTo").innerHTML = SLOTS.slice(1).map((t) => `<option>${t}</option>`).join("");
  $("vxTo").value = "24:00";
  $("vxDate").value = vietnamToday();
  function vexereSearchURL(path, date, from, to) {
    const [y, m, d] = date.split("-");
    const ranges = from < to ? [`${from}-${to}`] : [`${from}-24:00`, `00:00-${to}`].filter((r) => !/^(\d\d:\d\d)-\1$/.test(r));
    const q = `date=${d}-${m}-${y}` + (ranges[0] === "00:00-24:00" ? "" : `&times=${encodeURIComponent(ranges.join(","))}&sort=${encodeURIComponent("time:asc")}`);
    return `https://vexere.com/en-US/${path}?${q}`;
  }
  $("vxSearch").addEventListener("submit", (e) => {
    e.preventDefault();
    const path = selectedPath();
    if (!path) return setStatus("請先在上面從建議清單選擇出發地和目的地。", true);
    setStatus("");
    location.href = vexereSearchURL(path, $("vxDate").value || vietnamToday(), $("vxFrom").value, $("vxTo").value);
  });

  // ---------- wiring ----------
  $("search").addEventListener("submit", search);
  $("from").addEventListener("input", updateHints);
  $("to").addEventListener("input", updateHints);
  $("from").addEventListener("change", () => {
    $("to").value = "";
    updateHints();
    loadDestinations($("from").value);
  });
  $("swap").addEventListener("click", async () => {
    const f = $("from").value;
    const t = $("to").value;
    if (!origins.some((o) => o.name.toLowerCase() === t.trim().toLowerCase())) return setStatus(`「${t}」不在出發地清單裡，沒辦法對調。`, true);
    $("from").value = t;
    await loadDestinations(t);
    $("to").value = f;
    updateHints();
    setStatus(destinations.some(([n]) => n.toLowerCase() === f.trim().toLowerCase()) ? "" : `Vexere 沒有 ${t} → ${f} 這條路線。`, !destinations.some(([n]) => n.toLowerCase() === f.trim().toLowerCase()));
  });
  ["depFrom", "depTo", "arrFrom", "arrTo", "sort"].forEach((id) => $(id).addEventListener("change", () => current && renderOperators()));
  $("clearTimes").addEventListener("click", () => {
    ["depFrom", "depTo", "arrFrom", "arrTo"].forEach((id) => ($(id).value = ""));
    if (current) renderOperators();
  });
  $("liveDate").addEventListener("change", updateLiveLink);
  $("locate").addEventListener("click", locate);
  $("nearestBtn").addEventListener("click", () => current && rankByNearest());
  $("operators").addEventListener("click", (e) => {
    const btn = e.target.closest(".map-btn");
    if (!btn) return;
    const op = current.operators.find((o) => String(o.id) === btn.dataset.op);
    if (mapOps.has(op.id)) {
      mapOps.delete(op.id);
      for (let i = geoPoints.length - 1; i >= 0; i--) if (geoPoints[i].opId === op.id) geoPoints.splice(i, 1);
      btn.textContent = "📍 顯示在地圖";
    } else {
      btn.textContent = "✓ 已在地圖上";
      addOperatorToMap(op);
      $("mapSection").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
  $("pointList").addEventListener("click", (e) => {
    if (e.target.closest("a")) return; // let the Google Maps link open without moving the map
    const li = e.target.closest("li[data-i]");
    const p = li && geoPoints[Number(li.dataset.i)];
    if (!p) return;
    map.setView([p.lat, p.lon], 15);
    p.marker?.openPopup();
  });

  fetch("routes/index.json")
    .then((r) => r.json())
    .then(async (list) => {
      origins = list.map((o) => ({ ...o, name: prettyName(o.name) }));
      $("fromList").innerHTML = origins.map((o) => `<option value="${esc(o.name)}">`).join("");
      if (params.get("from")) {
        $("from").value = prettyName(params.get("from"));
        updateHints();
        await loadDestinations($("from").value);
        if (params.get("to")) {
          $("to").value = prettyName(params.get("to"));
          updateHints();
          if (selectedPath()) search();
        }
      }
    })
    .catch(() => setStatus("讀取路線清單失敗。", true));
})();
