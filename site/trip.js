// Shows one Vexere trip's pickup and drop-off stops, handed over in the URL by tools/trip-shortcut.js.
(async () => {
  const $ = (id) => document.getElementById(id);
  const vnd = (n) => (n ? Number(n).toLocaleString("en-US") + "₫" : "");
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const gmapsUrl = (p) =>
    p.lat
      ? `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${p.name}, ${p.addr}, Vietnam`)}`;
  const gmapsLink = (p) => `<a class="gmaps" href="${esc(gmapsUrl(p))}" target="_blank" rel="noopener">Google 地圖 ↗</a>`;
  const km = (a, b) => {
    const r = (x) => (x * Math.PI) / 180;
    const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  };
  const fmtKm = (d) => (d < 1 ? `${Math.round(d * 1000)} 公尺` : `${d.toFixed(1)} 公里`);
  const setStatus = (msg, error) => {
    $("status").textContent = msg;
    $("status").classList.toggle("error", !!error);
  };

  // "?z=" is deflate-compressed, "?d=" plain; "#d=" comes from links made before Shortcuts was found
  // to drop the hash.
  async function decode() {
    const m = /[?&#]([dz])=([^&]+)/.exec(location.search + location.hash);
    if (!m) return null;
    let bytes = Uint8Array.from(atob(m[2].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    if (m[1] === "z") bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  let data;
  try {
    data = await decode();
  } catch {
    data = null;
  }
  if (!data) {
    setStatus("沒有收到班次資料。請在 Vexere 某一班車的訂票頁，按「分享」→ 執行 VN-BUS 捷徑。", true);
    return;
  }

  // One trip (v1, from tools/trip-shortcut.js) or a whole results page (v2, tools/results-shortcut.js).
  const trips = (data.trips || [data]).map(prepTrip);
  let cur = trips[0];
  let me = null; // where to get on: GPS position or a searched place
  let dest = null; // where to get off: a searched place
  // Trip list order: "time" (departure), "near" (pickup closest to me), "drop" (drop-off closest to
  // dest) or "both" (the two distances added up).
  let sortMode = "time";

  // Vexere gives ISO timestamps ("2026-10-28T13:30:00+07:00"); show just the clock time.
  function hhmm(t) {
    return /T(\d{2}:\d{2})/.exec(t || "")?.[1] || t;
  }

  function prepTrip(t) {
    const toPoint = (kind) => ([name, addr, time, lat, lon, surcharge, transfer]) => ({ kind, name, addr, time, lat, lon, surcharge, transfer });
    const picks = t.p.map(toPoint("pickup"));
    const drops = t.d.map(toPoint("dropoff"));
    // Transfer points are served by a shuttle. The bus itself departs from the non-transfer pickup at
    // the trip's departure time and arrives at the non-transfer drop-off at its arrival time; without a
    // time match, fall back to the first non-transfer pickup and the last non-transfer drop-off (the bus
    // may let people off at roadside stops before its final station).
    const own = (points) => points.filter((p) => !p.transfer);
    const at = (points, time) => own(points).find((p) => p.time && p.time === hhmm(time));
    return {
      ...t,
      picks,
      drops,
      all: [...picks, ...drops],
      depart: at(picks, t.dep) || own(picks)[0],
      arrive: at(drops, t.arr) || own(drops).at(-1),
    };
  }

  const COLORS = { pickup: ["#1a9b5a", "#8fd19e"], dropoff: ["#d64545", "#f4a259"] };
  const color = (p) => COLORS[p.kind][p.transfer ? 1 : 0];
  const tag = (p) => (p === cur.depart ? "發車點" : p === cur.arrive ? "到站點" : p.transfer ? "接駁" : "");
  const nearest = (points, ref = me) => (ref ? points.filter((p) => p.lat).sort((a, b) => km(ref, a) - km(ref, b))[0] : null);
  const backUrl = (t) => (/^https:\/\/([a-z0-9-]+\.)?vexere\.com\//.test(t.url || data.url || "") ? t.url || data.url : "");

  // ---------- trip summary ----------
  function showSummary() {
    $("trip").hidden = false;
    $("tripTimes").textContent = [hhmm(cur.dep), hhmm(cur.arr)].filter(Boolean).join(" → ");
    $("tripFare").textContent = vnd(cur.fare);
    $("tripOp").textContent = cur.op;
    $("tripMeta").textContent = [cur.date || data.date, cur.veh, cur.seats != null && `剩 ${cur.seats} 位`].filter(Boolean).join("｜");
    $("back").hidden = !backUrl(cur);
    $("back").href = backUrl(cur) || "#";
    $("back").textContent = trips.length > 1 && !cur.url ? "回 Vexere 搜尋結果" : "回 Vexere 訂這班車";
    document.title = `${cur.op} ${hhmm(cur.dep)}｜班次停靠點`;
  }

  // ---------- trip list (results page) ----------
  function renderTripList() {
    if (trips.length < 2) return;
    $("tripsCard").hidden = false;
    const rows = trips.map((t, i) => {
      const np = nearest(t.picks, me);
      const nd = nearest(t.drops, dest);
      const dp = np ? km(me, np) : 1e9;
      const dd = nd ? km(dest, nd) : 1e9;
      return { t, i, np, nd, dist: { near: dp, drop: dd, both: dp + dd } };
    });
    const mode = (sortMode === "near" && me) || (sortMode === "drop" && dest) || (sortMode === "both" && me && dest) ? sortMode : "time";
    if (mode !== "time") rows.sort((a, b) => a.dist[mode] - b.dist[mode] || a.i - b.i);
    else rows.sort((a, b) => (hhmm(a.t.dep) || "99").localeCompare(hhmm(b.t.dep) || "99") || a.i - b.i);
    [["sortTime", "time"], ["sortNear", "near"], ["sortDrop", "drop"], ["sortBoth", "both"]].forEach(([id, m]) => $(id).classList.toggle("on", mode === m));
    $("sortBoth").hidden = !(me && dest);
    const how = { time: "依出發時間排序。", near: "依離上車地點最近的上車點排序。", drop: "依離下車地點最近的下車點排序。", both: "依上車和下車的距離合計排序。" };
    $("tripsNote").textContent = `共 ${trips.length} 班，` + how[mode];
    $("tripList").innerHTML = rows
      .map(
        ({ t, i, np, nd }) =>
          `<li data-t="${i}" class="${t === cur ? "sel" : ""}"><b>${esc(hhmm(t.dep))} → ${esc(hhmm(t.arr))}</b> ${esc(t.op)} <span class="fare">${vnd(t.fare)}</span>` +
          `<span class="meta">${[t.veh, t.seats != null && `剩 ${t.seats} 位`, `${t.p.length} 個上車點`].filter(Boolean).map(esc).join("｜")}</span>` +
          (np ? `<span class="meta">最近上車：${esc(np.time)} ${esc(np.name)}（${fmtKm(km(me, np))}）</span>` : "") +
          (nd ? `<span class="meta">最近下車：${esc(nd.time)} ${esc(nd.name)}（${fmtKm(km(dest, nd))}）</span>` : "") +
          `</li>`,
      )
      .join("");
  }

  // ---------- map ----------
  $("mapCard").hidden = false;
  $("placesCard").hidden = false;
  // The stop lists still work if the map library fails to load.
  const map = window.L ? L.map("map") : null;
  if (map)
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
  else $("map").hidden = true;
  const layers = map && L.layerGroup().addTo(map);

  const label = (p) =>
    `${p.time ? `<b>${esc(p.time)}</b> ` : ""}${esc(p.name)}${p.surcharge ? ` <span class="approx">+${vnd(p.surcharge)}</span>` : ""}${tag(p) ? ` <span class="chip${p.transfer ? "" : " main"}">${tag(p)}</span>` : ""}`;

  function drawMap(keepView) {
    if (!map) return;
    layers.clearLayers();
    const bounds = [];
    cur.all.forEach((p) => {
      if (!p.lat) return;
      p.marker = L.circleMarker([p.lat, p.lon], {
        radius: p === cur.depart || p === cur.arrive ? 11 : p.transfer ? 7 : 8,
        color: "#fff",
        weight: 2,
        fillColor: color(p),
        fillOpacity: 0.95,
      })
        .bindPopup(`${p.kind === "pickup" ? "上車點" : "下車點"}：${label(p)}<br><small>${esc(p.addr)}</small><br>${gmapsLink(p)}`)
        .addTo(layers);
      bounds.push([p.lat, p.lon]);
    });
    if (me) L.circleMarker([me.lat, me.lon], { radius: 8, color: "#fff", weight: 3, fillColor: "#0b6bcb", fillOpacity: 1 }).bindPopup(`上車地點：${esc(me.label || "我的位置")}`).addTo(layers);
    if (dest) L.circleMarker([dest.lat, dest.lon], { radius: 8, color: "#fff", weight: 3, fillColor: "#7b3fd6", fillOpacity: 1 }).bindPopup(`下車地點：${esc(dest.label)}`).addTo(layers);
    if (!keepView && bounds.length) map.fitBounds(bounds, { padding: [20, 20] });
    else if (!bounds.length) map.setView([10.8, 106.7], 7);
  }

  function render(keepView) {
    drawMap(keepView);

    const list = (points) =>
      points
        .map((p) => {
          const ref = p.kind === "pickup" ? me : dest;
          return { p, d: ref && p.lat ? km(ref, p) : null };
        })
        .map(
          ({ p, d }) =>
            `<li data-i="${cur.all.indexOf(p)}">${label(p)}${d != null ? `<span class="dist">${fmtKm(d)}</span>` : ""} ${gmapsLink(p)}<span class="vi">${esc(p.addr)}</span></li>`,
        )
        .join("");
    $("pickList").innerHTML = list(cur.picks);
    $("dropList").innerHTML = list(cur.drops);
    renderTripList();

    // Without a drop-off place, the drop-off nearest the pickup place is shown, as before.
    const dref = dest || me;
    const np = nearest(cur.picks, me);
    const nd = nearest(cur.drops, dref);
    $("nearest").textContent = [np && `最近的上車點：${np.time} ${np.name}（${fmtKm(km(me, np))}）`, nd && `最近的下車點：${nd.time} ${nd.name}（${fmtKm(km(dref, nd))}）`]
      .filter(Boolean)
      .join("　");
  }

  document.querySelector(".points").addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const li = e.target.closest("li[data-i]");
    const p = li && cur.all[li.dataset.i];
    if (!p?.marker) return;
    map.setView(p.marker.getLatLng(), 15);
    p.marker.openPopup();
    $("map").scrollIntoView({ behavior: "smooth", block: "center" });
  });

  function locate() {
    if (!navigator.geolocation) return setStatus("這個瀏覽器不支援定位。", true);
    $("locate").disabled = $("locate2").disabled = true;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        me = { lat: pos.coords.latitude, lon: pos.coords.longitude, label: "我的位置" };
        $("pickQ").value = "";
        $("pickHits").textContent = "用我現在的位置。";
        sortMode = "near";
        $("locate").disabled = $("locate2").disabled = false;
        render(true);
        map?.setView([me.lat, me.lon], 12);
      },
      (err) => {
        $("locate").disabled = $("locate2").disabled = false;
        setStatus(`無法取得位置：${err.message}`, true);
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }
  $("locate").addEventListener("click", locate);
  $("locate2").addEventListener("click", locate);

  // ---------- place search (OpenStreetMap Nominatim, only when the person presses Search) ----------
  // ---------- Plus Codes (Open Location Code), decoded locally, no Google API ----------
  const OLC = "23456789CFGHJMPQRVWX";
  const PLUS_RE = /^([0-9A-Z]{2,8}0*\+[0-9A-Z]{0,})(?:\s+(.+))?$/i;
  // Returns the centre of a full Plus Code, or null when the text is not a valid full code.
  function olcDecode(code) {
    code = code.toUpperCase();
    const [head, tail = ""] = code.split("+");
    if (head.length % 2 || head.length < 2 || head.length > 8 || code.split("+").length !== 2) return null;
    const digits = head.replace(/0+$/, "") + tail;
    if (digits.length < 2 || [...digits].some((c) => !OLC.includes(c)) || /0/.test(head.replace(/0+$/, ""))) return null;
    let lat = 0, lng = 0, res = 20;
    const pairs = Math.min(digits.length, 10);
    for (let i = 0; i < pairs; i += 2) {
      lat += OLC.indexOf(digits[i]) * res;
      lng += OLC.indexOf(digits[i + 1] ?? "2") * res;
      if (i + 2 < pairs) res /= 20;
    }
    let latSize = res, lngSize = res;
    if (digits.length > 10) {
      let rows = 5, cols = 4, lh = res / 5, lw = res / 4;
      for (let i = 10; i < Math.min(digits.length, 15); i++) {
        const v = OLC.indexOf(digits[i]);
        lat += Math.floor(v / 4) * lh;
        lng += (v % 4) * lw;
        latSize = lh; lngSize = lw;
        lh /= rows; lw /= cols;
      }
    }
    // digits were built from the pair grid with lat/lng offsets by -90/-180 still to apply
    return { lat: lat - 90 + latSize / 2, lon: lng - 180 + lngSize / 2 };
  }
  // A short code ("QMGC+4M", 4 to 6 digits before the +) borrows its missing leading digits from a nearby reference point.
  function olcRecover(code, ref) {
    code = code.toUpperCase();
    const [head] = code.split("+");
    const missing = 8 - head.length;
    if (missing <= 0) return olcDecode(code);
    const prefixFor = (lat, lng) => {
      let latv = Math.floor((lat + 90) * 400), lngv = Math.floor((lng + 180) * 400);
      const chars = [];
      for (let i = 0; i < 4; i++) {
        chars.unshift(OLC[latv % 20], OLC[lngv % 20]);
        latv = Math.floor(latv / 20);
        lngv = Math.floor(lngv / 20);
      }
      return chars.slice(0, missing).join("");
    };
    const cand = olcDecode(prefixFor(ref.lat, ref.lon) + code);
    if (!cand) return null;
    // Shift by one cell of the replaced block when the nearest match is in a neighbouring block.
    const block = missing === 2 ? 20 : missing === 4 ? 1 : 0.05;
    let { lat, lon } = cand;
    if (lat - ref.lat > block / 2) lat -= block;
    else if (ref.lat - lat > block / 2) lat += block;
    if (lon - ref.lon > block / 2) lon -= block;
    else if (ref.lon - lon > block / 2) lon += block;
    return { lat, lon };
  }
  function parseLatLng(q) {
    const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
    if (!m) return null;
    const lat = Number(m[1]), lon = Number(m[2]);
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
  }
  const centroid = (pts) => (pts.length ? { lat: pts.reduce((a, p) => a + p.lat, 0) / pts.length, lon: pts.reduce((a, p) => a + p.lon, 0) / pts.length } : null);
  const nominatim = async (q, limit) => {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${limit}&countrycodes=vn&accept-language=vi,en&q=${encodeURIComponent(q)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()).map((h) => ({ lat: Number(h.lat), lon: Number(h.lon), label: h.display_name }));
  };
  // mode "near" = the pickup box, "drop" = the drop-off box: a short Plus Code is placed near that box's stops.
  async function searchPlace(q, mode) {
    const ll = parseLatLng(q);
    if (ll) return [{ ...ll, label: `座標 ${ll.lat}, ${ll.lon}` }];
    const m = PLUS_RE.exec(q.trim());
    if (m) {
      const code = m[1].toUpperCase();
      const short = code.split("+")[0].length < 8;
      let ref = null;
      if (short && m[2]) ref = (await nominatim(m[2], 1))[0] || null;
      if (short && !ref) ref = centroid(trips.flatMap((t) => (mode === "drop" ? t.drops : t.picks)));
      if (short && !ref && me) ref = me;
      const p = short ? (ref ? olcRecover(code, ref) : null) : olcDecode(code);
      if (p) return [{ ...p, label: `Plus Code ${code}` }];
      if (/\+/.test(q) && !m[2]) throw new Error("Plus Code 格式不正確");
    }
    return nominatim(q, 5);
  }
  function placeForm(formId, inputId, hitsId, set, mode) {
    const box = $(hitsId);
    let found = [];
    const choose = (i) => {
      set(found[i]);
      box.querySelectorAll("button").forEach((b, j) => b.classList.toggle("on", i === j));
      sortMode = mode === "drop" && me ? "both" : mode === "near" && dest ? "both" : mode;
      setStatus("");
      render(true);
      map?.setView([found[i].lat, found[i].lon], 13);
    };
    $(formId).addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = $(inputId).value.trim();
      if (!q) {
        set(null);
        box.textContent = "";
        return render(true);
      }
      box.textContent = "搜尋中…";
      try {
        found = await searchPlace(q, mode);
      } catch (err) {
        box.textContent = `搜尋失敗（${err.message}），請稍後再試。`;
        return;
      }
      if (!found.length) {
        box.textContent = "找不到這個地點，換個寫法試試（越南文、英文，或加上區、省名）。";
        return;
      }
      box.innerHTML =
        found.map((h, i) => `<button type="button" data-i="${i}">${esc(h.label.split(",").slice(0, 3).join(","))}</button>`).join("") +
        (found.length > 1 ? "<br>如果不是第一個，請點正確的地點。" : "");
      choose(0);
    });
    box.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-i]");
      if (b) choose(Number(b.dataset.i));
    });
  }
  placeForm("pickForm", "pickQ", "pickHits", (p) => (me = p), "near");
  placeForm("dropForm", "dropQ", "dropHits", (p) => (dest = p), "drop");

  $("sortTime").addEventListener("click", () => {
    sortMode = "time";
    renderTripList();
  });
  $("sortNear").addEventListener("click", () => {
    if (!me) return $("pickQ").focus(), setStatus("先在「上車地點」搜尋一個地點，或按「📍 我的位置」。");
    sortMode = "near";
    renderTripList();
  });
  $("sortDrop").addEventListener("click", () => {
    if (!dest) return $("dropQ").focus(), setStatus("先在「下車地點」搜尋一個地點。");
    sortMode = "drop";
    renderTripList();
  });
  $("sortBoth").addEventListener("click", () => {
    sortMode = "both";
    renderTripList();
  });

  $("tripList").addEventListener("click", (e) => {
    const li = e.target.closest("li[data-t]");
    if (!li) return;
    cur = trips[li.dataset.t];
    showSummary();
    render(false);
    $("trip").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  showSummary();
  render(false);
})();
