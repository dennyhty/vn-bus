// Runs on a dated Vexere search-results page, as an iOS Shortcuts "Run JavaScript on Web Page" action or as
// a bookmarklet. Desktop layout: for each trip it opens Details > Pick-up/Drop-off, the same as a person
// tapping it, and keeps the stop list the page itself receives. Phone layout (no Details): it loads every
// trip by scrolling, then reads each trip's booking page in turn (see mobileWorker). When done it offers a button that opens all trips in
// VN-BUS in a new tab, with the data in the link's # part.
(function () {
  var SITE = "https://dennyhty.github.io/vn-bus/trip.html";
  // A Shortcuts run must hand back a result; the work below goes on in the page.
  if (typeof completion === "function") completion("");
  if (window.__vnbusRunning) return;
  window.__vnbusRunning = true;

  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  // Check every 50 ms until test() gives something, instead of waiting a fixed time.
  var waitFor = async function (test, ms) {
    for (var end = Date.now() + ms; ; ) {
      var v = test();
      if (v || Date.now() > end) return v;
      await sleep(50);
    }
  };
  var hhmm = function (t) { var m = /(\d{1,2}):(\d{2})/.exec(String(t || "").replace(/^.*T/, "")); return m ? ("0" + m[1]).slice(-2) + ":" + m[2] : ""; };

  // ---------- panel ----------
  var box = document.createElement("div");
  box.style.cssText = "position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483647;background:#fff;color:#1c2430;border:1px solid #ccd;border-radius:12px;padding:12px;font:16px -apple-system,sans-serif;box-shadow:0 4px 20px rgba(0,0,0,.25)";
  var msg = document.createElement("div");
  var btn = document.createElement("button");
  btn.style.cssText = "display:none;margin-top:10px;width:100%;padding:12px;font-size:17px;background:#0b6bcb;color:#fff;border:0;border-radius:8px";
  btn.textContent = "在 VN-BUS 打開（新分頁）";
  var close = document.createElement("button");
  close.style.cssText = "margin-top:8px;width:100%;padding:8px;font-size:15px;background:#eef1f5;color:#1c2430;border:0;border-radius:8px";
  close.textContent = "關閉";
  close.onclick = function () { box.remove(); window.__vnbusRunning = false; };
  box.append(msg, btn, close);
  document.body.appendChild(box);
  var say = function (t) { msg.textContent = "VN-BUS：" + t; };

  // ---------- listen to the stop lists the page receives ----------
  var got = {};
  var keep = function (url, text) {
    var m = /\/trip\/([^/?]+)\/pickup_dropoff_points/.exec(url || "");
    if (m) { try { got[m[1]] = JSON.parse(text).data; } catch (e) {} return; }
    // A "See more" page of trips: keep the trips (they carry the id the pinned_trips link needs).
    var walk = function (v) {
      if (Array.isArray(v)) {
        // Vexere's route API: each trip has idIndex ("<id>_<YYYY-MM-DD>_<HH:MM>_<pickup>_<drop-off>", the
        // pinned_trips value), route.departure_time and company.name.
        if (v.length && v[0] && v[0].idIndex && v[0].route) v.forEach(function (x) {
          if (trips.some(function (y) { return y.idIndex === x.idIndex; })) return;
          var fare = 0;
          JSON.stringify(x.available_seat_info || x.route || {}).replace(/"fare":\[?(\d+)/, function (_, f) { fare = +f; });
          var sch = (x.route.schedules || [])[0] || {};
          trips.push({ tripCode: sch.trip_code || x.trip_code, idIndex: x.idIndex, id: x.route.id, fromTime: x.route.departure_time, busName: (x.company || {}).name, fareLarge: fare });
        });
        else v.forEach(walk);
      } else if (v && typeof v === "object") Object.keys(v).forEach(function (k) { walk(v[k]); });
    };
    try { walk(JSON.parse(text)); } catch (e) {}
  };
  // Shortcuts runs this code in its own copy of window, so hooking XMLHttpRequest here would not see the
  // page's requests. Put the hook in the page with a <script> tag; it hands each stop list back through a
  // hidden element, since the page and this code share the DOM.
  var hook = function () {
    if (window.__vnbusHook) return;
    window.__vnbusHook = true;
    var hand = function (url, text) {
      if (!/pickup_dropoff_points/.test(url || "") && !/"idIndex"/.test(text || "")) return;
      var el = document.createElement("script");
      el.type = "application/json";
      el.setAttribute("data-vnbus", url);
      el.textContent = text;
      document.documentElement.appendChild(el);
    };
    var xopen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.addEventListener("load", function () { hand(String(url), this.responseText); });
      return xopen.apply(this, arguments);
    };
    var xfetch = window.fetch;
    window.fetch = function (input) {
      return xfetch.apply(this, arguments).then(function (res) {
        var url = typeof input === "string" ? input : input && input.url;
        if (/json/.test(res.headers.get("content-type") || "")) res.clone().text().then(function (t) { hand(url, t); });
        return res;
      });
    };
    document.documentElement.setAttribute("data-vnbus-hook", "1");
  };
  var tag = document.createElement("script");
  tag.textContent = "(" + hook + ")();";
  document.documentElement.appendChild(tag);
  tag.remove();
  if (document.documentElement.getAttribute("data-vnbus-hook") !== "1") hook(); // page refused the tag: hook here instead
  setInterval(function () {
    document.querySelectorAll("script[data-vnbus]").forEach(function (el) {
      keep(el.getAttribute("data-vnbus"), el.textContent);
      el.remove();
    });
  }, 100);

  // Pack the trips into the VN-BUS link and offer the button (window.open needs the tap).
  var finish = async function (data, text) {
    var bytes = new TextEncoder().encode(JSON.stringify(data));
    var b64 = function (u8) {
      var s = "";
      for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
      return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    var url = SITE + "#d=" + b64(bytes);
    if (window.CompressionStream) {
      try {
        var buf = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer();
        url = SITE + "#z=" + b64(new Uint8Array(buf));
      } catch (e) {}
    }
    say(text);
    btn.style.display = "block";
    btn.onclick = function () { window.open(url, "_blank"); };
    window.__vnbusRunning = false;
  };

  // ---------- mobile layout ----------
  // The phone layout has no Details buttons: tapping a trip opens its booking page, and that page's HTML
  // (__NEXT_DATA__ bookingReducer.areaPoints) holds the trip's stops. So: scroll until the list stops growing,
  // then read each trip's booking page one at a time, with a pause between them. Runs in the page itself
  // (Shortcuts code can't see the page's redux store) and hands progress and the result back through the DOM.
  var mobileWorker = async function () {
    var root = document.documentElement;
    var tell = function (t) { root.setAttribute("data-vnbus-progress", t); };
    var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var hhmm = function (t) { var m = /(\d{1,2}):(\d{2})/.exec(String(t || "").replace(/^.*T/, "")); return m ? ("0" + m[1]).slice(-2) + ":" + m[2] : ""; };
    var nextData = function (html) {
      var m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
      return m ? JSON.parse(m[1]) : null;
    };
    var store = window.__NEXT_REDUX_STORE__;
    var state = function () { try { return store.getState(); } catch (e) { return null; } };
    var first = [];
    try { first = JSON.parse(document.getElementById("__NEXT_DATA__").textContent).props.initialState.routeReducer.trips || []; } catch (e) {}
    var list = function () { var s = state(); return (s && s.routeReducer && s.routeReducer.trips) || first; };

    // 1. Load every trip: the list grows when the page is scrolled to the bottom.
    // Loading can be slow: stop only after 3 rounds of 8 s each bring nothing new.
    for (var still = 0, round = 0; still < 3 && round < 40; round++) {
      var had = list().length;
      tell("載入全部班次…（目前 " + had + " 班）");
      window.scrollTo(0, document.documentElement.scrollHeight);
      var grew = false;
      for (var w = 0; w < 80 && !grew; w++) {
        await sleep(100);
        grew = list().length > had;
        if (w % 20 === 19) window.scrollTo(0, document.documentElement.scrollHeight); // nudge again
      }
      still = grew ? 0 : still + 1;
    }
    window.scrollTo(0, 0);
    var trips = list().slice();

    // 2. The booking page path is /<lang>/ticketbooking/<tripCode>/ONLINE/<fare>/1/<from area>/<to area>.
    var lang = (/^\/([a-z]{2}-[A-Z]{2})\//.exec(location.pathname) || [])[1] || "en-US";
    var rr = (state() || {}).routeReducer || {};
    var areas = [(rr.from || {}).id || ((rr.routeQuery || {}).filter || {}).from || 1, (rr.to || {}).id || ((rr.routeQuery || {}).filter || {}).to || 1];
    var pin = new URL(location.href);
    pin.searchParams.delete("pinned_trips");
    pin.hash = "";
    var out = [], failed = 0, calling = 0, stopped = "";
    var pts = function (list) {
      return (list || []).filter(function (p) { return !p.hidden; }).map(function (p) {
        var a = p.areaDetail || {};
        var r = function (x) { return x == null ? null : Math.round(x * 1e5) / 1e5; };
        return [p.english_name || a.english_name || p.name || "", p.address || p.postMergerAddress || "", hhmm(p.time || p.real_time),
          r(a.latitude), r(a.longitude), p.surcharge || 0, p.is_transfer || p.transfer ? 1 : 0];
      });
    };
    for (var i = 0; i < trips.length; i++) {
      var t = trips[i];
      // Phone-booking trips ("Call" instead of "Book") have no stop list on their booking page.
      if (t.bookingType === "CALLING") { calling++; continue; }
      tell("讀取第 " + (i + 1) + " / " + trips.length + " 班的上下車點…");
      var path = "/" + lang + "/ticketbooking/" + t.tripCode + "/ONLINE/" + (t.fareLarge || t.fare || 0) + "/1/" + areas.join("/") +
        "?config=ONLINE&available_seats=" + (t.numberSeatAvailable || 0);
      var ap = null;
      try {
        var res = await fetch(path, { credentials: "include" });
        if (res.status === 403 || res.status === 429) { stopped = "Vexere 回應 " + res.status + "，先停下來"; break; }
        var nd = nextData(await res.text());
        ap = nd && nd.props.initialState.bookingReducer.areaPoints;
      } catch (e) {}
      if (!ap || !(ap.pickupPoints || []).length) failed++;
      else out.push({
        op: t.busName || t.companyName || "",
        veh: t.vehicleTypeStr || "",
        dep: hhmm(t.fromTime),
        arr: hhmm(t.toTime || t.arrival_time),
        fare: t.fareLarge || t.originalFare || 0,
        seats: t.numberSeatAvailable,
        url: t.idIndex ? pin.href + (pin.search ? "&" : "?") + "pinned_trips=" + t.idIndex : "",
        p: pts(ap.pickupPoints),
        d: pts(ap.dropOffPoints),
      });
      if (i < trips.length - 1) await sleep(700);
    }
    var el = document.createElement("script");
    el.type = "application/json";
    el.id = "vnbus-mobile-result";
    el.textContent = JSON.stringify({ trips: out, total: trips.length, failed: failed, calling: calling, stopped: stopped });
    root.appendChild(el);
  };

  var runMobile = async function () {
    var start = Date.now();
    var tag = document.createElement("script");
    tag.textContent = "(" + mobileWorker + ")();";
    document.documentElement.appendChild(tag);
    tag.remove();
    if (!document.documentElement.getAttribute("data-vnbus-progress")) mobileWorker(); // page refused the tag
    var res = await waitFor(function () {
      if (!document.body.contains(box)) return {};
      say(document.documentElement.getAttribute("data-vnbus-progress") || "準備中…");
      return document.getElementById("vnbus-mobile-result");
    }, 15 * 60 * 1000);
    if (!res || !res.textContent) return;
    var r = JSON.parse(res.textContent);
    res.remove();
    document.documentElement.removeAttribute("data-vnbus-progress");
    r.trips.sort(function (a, b) { return a.dep < b.dep ? -1 : 1; });
    if (!r.trips.length) { say("沒有讀到任何班次的上下車點。" + (r.stopped || "請重新整理這一頁再試一次。")); window.__vnbusRunning = false; return; }
    await finish({ v: 2, url: location.href, date: new URLSearchParams(location.search).get("date") || "", trips: r.trips },
      "完成：讀到 " + r.trips.length + " / " + r.total + " 班的上下車點，共 " + Math.round((Date.now() - start) / 1000) + " 秒。" +
      (r.stopped ? " " + r.stopped + "。" : (r.calling ? " 有 " + r.calling + " 班是電話訂位，Vexere 沒有提供上下車點。" : "") + (r.failed ? " 有 " + r.failed + " 班讀不到。" : "")));
  };

  // ---------- phone layout: offer the desktop layout first ----------
  // The desktop layout reads every trip (phone-booking ones too) with English names in seconds, but
  // switching Safari to it can lose the date. So put the date the page shows into the address bar and
  // remember it; the undated-page branch below brings it back.
  var KEY = "vnbus-dated";
  var routeId = function (path) { var m = /-(\d+t\d+)\.html/.exec(path || ""); return m ? m[1] : ""; };
  var datedURL = function () {
    // The live store knows the date the page shows now; the URL and __NEXT_DATA__ can lag behind.
    var tag = document.createElement("script");
    tag.textContent = "(function(){try{var r=window.__NEXT_REDUX_STORE__.getState().routeReducer,f=(r.routeQuery||{}).filter||{};" +
      "document.documentElement.setAttribute('data-vnbus-info',JSON.stringify({date:f.date||((r.trips||[])[0]||{}).departure_date||'',from:(r.from||{}).id||f.from||'',to:(r.to||{}).id||f.to||''}))}catch(e){}})();";
    document.documentElement.appendChild(tag);
    tag.remove();
    var v = {};
    try { v = JSON.parse(document.documentElement.getAttribute("data-vnbus-info") || "{}"); } catch (e) {}
    document.documentElement.removeAttribute("data-vnbus-info");
    if (!v.date) try { v.date = JSON.parse(document.getElementById("__NEXT_DATA__").textContent).props.initialState.routeReducer.routeQuery.filter.date; } catch (e) {}
    var u = new URL(location.href);
    var d = String(v.date || ""), m;
    if ((m = /(\d{4})-(\d{2})-(\d{2})/.exec(d))) u.searchParams.set("date", m[3] + "-" + m[2] + "-" + m[1]);
    else if ((m = /(\d{2})-(\d{2})-(\d{4})/.exec(d))) u.searchParams.set("date", m[0]);
    if (v.from && v.to && routeId(u.pathname) && routeId(u.pathname) !== v.from + "t" + v.to)
      u.pathname = u.pathname.replace(/-\d+t\d+\.html/, "-" + v.from + "t" + v.to + ".html");
    return u.href;
  };
  var phone = function () {
    var url = datedURL();
    if (new URL(url).searchParams.get("date")) {
      if (url !== location.href) try { history.replaceState(history.state, "", url); } catch (e) {}
      try { localStorage.setItem(KEY, JSON.stringify({ url: url, t: Date.now() })); } catch (e) {}
    }
    say("建議改用電腦版，比較快，也讀得到全部班次：點網址列左邊的「大小」按鈕 →「要求桌面版網站」，頁面重新載入後再跑一次這個捷徑。" +
      "也可以按下面的按鈕直接用手機版讀（約 1 分鐘，電話訂位的班次讀不到）。");
    btn.textContent = "用手機版直接讀";
    btn.style.display = "block";
    btn.onclick = function () {
      btn.style.display = "none";
      btn.textContent = "在 VN-BUS 打開（新分頁）";
      runMobile();
    };
  };

  var trips = [];
  try { trips = JSON.parse(document.getElementById("__NEXT_DATA__").textContent).props.initialState.routeReducer.trips || []; } catch (e) {}
  var buttons = Array.prototype.slice.call(document.querySelectorAll("button.btn-detail"));
  if (!buttons.length) {
    if (trips.length && trips[0].tripCode) { phone(); return; } // phone layout
    // Undated route page, e.g. where Safari's "Request Desktop Website" lands: go back to the date the
    // phone page was showing, if this Shortcut saved one a little earlier for the same route.
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) {}
    if (saved && Date.now() - saved.t < 30 * 60 * 1000 && routeId(saved.url) === routeId(location.pathname) &&
        saved.url !== location.href && !new URLSearchParams(location.search).get("date")) {
      say("正在打開 " + new URL(saved.url).searchParams.get("date") + " 的班次，頁面載入後請再跑一次這個捷徑。");
      window.__vnbusRunning = false;
      location.replace(saved.url);
      return;
    }
    say("找不到班次。請確認這是有日期的 Vexere 搜尋結果頁。");
    window.__vnbusRunning = false;
    return;
  }

  // A trip's card is the largest box around its Details button that holds no other trip.
  var cardOf = function (b) {
    var n = b;
    while (n.parentElement && n.parentElement !== document.body && n.parentElement.querySelectorAll("button.btn-detail").length === 1) n = n.parentElement;
    return n;
  };
  var isTab = function (n) { return /Pick-up\/Drop-off|Điểm đón/i.test(n.textContent); };
  var tabsIn = function (card) { return Array.prototype.slice.call(card.querySelectorAll(".ant-tabs-tab")).filter(function (n) { return n.offsetParent; }); };
  // What the card shows: "Phương Trang ★4.9 (5302)", "Limousine sleeping bus", "17:20 • Bến xe Bình Minh",
  // "20:40 • Bến xe Ga", "220,000 VND", "33 seats left". Read with Details closed.
  // "17:00 • Văn phòng Chợ Lá..." may come as one line or as "17:00", "•", "Văn phòng…" lines.
  var timedLines = function (lines) {
    var out = [];
    lines.forEach(function (l, i) {
      var m = /^(\d{1,2}:\d{2})\s*[•·]?\s*(.*)$/.exec(l);
      if (!m || /\d{2}-\d{2}-\d{4}/.test(l)) return;
      var name = m[2];
      for (var j = i + 1; !name && j < lines.length && j <= i + 3; j++) if (!/^[•·]$|^\d|shuttle|đưa đón|trung chuyển/i.test(lines[j])) name = lines[j];
      out.push([hhmm(m[1]), (name || "").replace(/\s*(\.\.\.|…)$/, "")]);
    });
    return out;
  };
  var cardInfo = function (card) {
    var lines = (card.innerText || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
    var stops = [], fare = 0, seats = null, words = [];
    lines.forEach(function (l) {
      var m;
      if (/^(\d{1,2}:\d{2})/.test(l) || /^[•·]$/.test(l)) return;
      if (!fare && (m = /^([\d.,]+)\s*(VND|đ|₫)/i.exec(l))) fare = +m[1].replace(/[.,]/g, "");
      else if ((m = /^(\d+)\s*(seats? left|chỗ trống)/i.exec(l))) seats = +m[1];
      else if (!/^\d|^★|details|book|call|^\*|belongs|thuộc|instant|free|shuttle|live|no prepayment|\d+h\d*m?$/i.test(l)) words.push(l.replace(/\s*★.*$/, ""));
    });
    stops = timedLines(lines);
    words = words.filter(function (w) { return !stops.some(function (st) { return st[1] && w.indexOf(st[1]) === 0; }); });
    return { stops: stops, op: words[0] || "", veh: words[1] || "", dep: (stops[0] || [])[0] || "", arr: (stops[1] || [])[0] || "", fare: fare, seats: seats };
  };

  // The panel shows each stop as "16:40 • Tan Dien Roundabout"; read those times from what is on screen.
  var shownTimes = function (root) {
    var out = {};
    (root || document).querySelectorAll(".ant-tabs-tabpane-active").forEach(function (pane) {
      timedLines((pane.innerText || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean)).forEach(function (st) {
        if (st[1]) out[st[1]] = st[0];
      });
    });
    return out;
  };

  // Vexere's own share link opens the results page with this trip pinned (and the app, on a phone):
  // ?pinned_trips=<trip id>_<YYYY-MM-DD>_<HH:MM>_<pickup id>_<drop-off id>.
  var pinUrl = function (t, d, dep) {
    var id = t.id || t.tripId || t.trip_id;
    var u = new URL(location.href);
    u.searchParams.delete("pinned_trips");
    u.hash = "";
    var pin = function (v) { return u.href + (u.search ? "&" : "?") + "pinned_trips=" + v; };
    if (t.idIndex) return pin(t.idIndex);
    // The page's ?date= is DD-MM-YYYY; the trip's departure_date is ISO ("2026-10-28T00:00:00+07:00").
    var dm = /(\d{2})-(\d{2})-(\d{4})/.exec(new URLSearchParams(location.search).get("date") || "");
    var iso = /(\d{4})-(\d{2})-(\d{2})/.exec(t.departure_date || "");
    if (!dm && iso) dm = [iso[0], iso[3], iso[2], iso[1]];
    var pid = function (list, last) {
      var l = (list || []).filter(function (p) { return !p.hidden; });
      var p = last ? l[l.length - 1] : l[0];
      return p && (p.id || p.point_id);
    };
    var pick = pid(d.pickup_points), drop = pid(d.drop_off_points, true);
    if (!id || !dm || !dep) return "";
    return pin([id, dm[3] + "-" + dm[2] + "-" + dm[1], dep, pick || "", drop || ""].join("_"));
  };

  var points = function (list, transfer, times, base) {
    return (list || []).filter(function (p) { return !p.hidden; }).map(function (p) {
      var a = p.areaDetail || {};
      var name = p.english_name || p.name || "";
      var t = times[name] || times[p.name] || "";
      if (!t && base != null && p.duration != null) {
        var mins = (base + p.duration + 1440) % 1440;
        t = ("0" + Math.floor(mins / 60) % 24).slice(-2) + ":" + ("0" + (mins % 60)).slice(-2);
      }
      var r = function (x) { return x == null ? null : Math.round(x * 1e5) / 1e5; };
      return [name, p.address || p.english_address || "", t, r(a.latitude), r(a.longitude), p.surcharge || 0, transfer ? 1 : 0];
    });
  };

  (async function () {
    // Press "See more" until every trip is on the page (it disappears, or stops adding trips).
    var count = function () { return document.querySelectorAll("button.btn-detail").length; };
    for (var more = 0; more < 30; more++) {
      var seeMore = Array.prototype.slice.call(document.querySelectorAll("button, a, div[role=button]")).filter(function (n) {
        return /^\s*(See more|Xem thêm)\s*$/i.test(n.textContent) && n.offsetParent && !n.disabled;
      })[0];
      if (!seeMore) break;
      var had = count();
      say("載入更多班次…（目前 " + had + " 班）");
      seeMore.click();
      if (!(await waitFor(function () { return count() > had; }, 10000))) break;
    }
    buttons = Array.prototype.slice.call(document.querySelectorAll("button.btn-detail"));
    // Close any Details left open, so each click below opens its trip.
    buttons.forEach(function (b) { if (tabsIn(cardOf(b)).length) b.click(); });

    var timesByCode = {};
    var infoByCode = {};
    var spent = [0, 0, 0]; // ms waiting for: the tab, the stop list, the shown times
    var start = Date.now();
    for (var i = 0; i < buttons.length; i++) {
      if (!document.body.contains(box)) return;
      say("讀取第 " + (i + 1) + " / " + buttons.length + " 班的上下車點…");
      var before = Object.keys(got);
      var b = buttons[i];
      var card = cardOf(b);
      var info = cardInfo(card);
      b.click();
      var t0 = Date.now();
      var tab = await waitFor(function () { return tabsIn(card).filter(isTab)[0]; }, 3000);
      var t1 = Date.now();
      if (tab && /active/.test(tab.className)) {
        // Already on Pick-up/Drop-off: step to another tab and back so the page loads it again.
        var other = tabsIn(card).filter(function (n) { return n !== tab; })[0];
        if (other) { other.click(); await sleep(100); }
      }
      if (tab) tab.click();
      await waitFor(function () { return Object.keys(got).length > before.length; }, 6000);
      var t2 = Date.now();
      // Read only this trip's panel, so an earlier trip's panel can't answer for it.
      var root = (tab && tab.closest(".ant-tabs")) || card;
      var times = await waitFor(function () { var t = shownTimes(root); return Object.keys(t).length ? t : null; }, 800) || {};
      var t3 = Date.now();
      Object.keys(got).forEach(function (code) { if (before.indexOf(code) < 0) { timesByCode[code] = times; infoByCode[code] = info; } });
      b.click(); // close Details again
      await sleep(150);
      spent[0] += t1 - t0; spent[1] += t2 - t1; spent[2] += t3 - t2;
    }

    // Match each received stop list to its trip by trip code.
    var data = { v: 2, url: location.href, date: "", trips: [] };
    Object.keys(got).forEach(function (code) {
      var c = infoByCode[code] || {};
      // The stop-list URL's code is the trip's tripCode (first page: __NEXT_DATA__; See more: the route API's
      // route.schedules[0].trip_code). Only that match is trusted for the link.
      var t = trips.filter(function (x) { return x.tripCode === code; })[0] || {};
      var d = got[code] || {};
      var shown = timesByCode[code] || {};
      // Derive the clock time of "duration 0" from any stop whose time is on screen, so the others get times too.
      var base = null;
      (d.pickup_points || []).concat(d.drop_off_points || []).some(function (p) {
        var s = shown[p.english_name] || shown[p.name];
        if (s && p.duration != null) { var hm = s.split(":"); base = (+hm[0] * 60 + +hm[1] - p.duration + 1440) % 1440; return true; }
      });
      // Else use the card's departure/arrival stop (its name may be cut short).
      if (base == null) (c.stops || []).some(function (st) {
        var p = (d.pickup_points || []).concat(d.drop_off_points || []).filter(function (p) {
          return st[1] && p.duration != null && [p.english_name, p.name].some(function (n) { return n && n.indexOf(st[1]) === 0; });
        })[0];
        if (p) { var hm = st[0].split(":"); base = (+hm[0] * 60 + +hm[1] - p.duration + 1440) % 1440; return true; }
      });
      data.date = data.date || t.departure_date || "";
      data.trips.push({
        op: c.op || t.busName || t.companyName || "",
        veh: c.veh || t.vehicleTypeStr || "",
        dep: c.dep || hhmm(t.fromTime) || "",
        arr: c.arr || hhmm(t.toTime || t.arrival_time) || "",
        fare: c.fare || t.fareLarge || t.originalFare || 0,
        seats: c.seats != null ? c.seats : t.numberSeatAvailable,
        url: pinUrl(t, d, c.dep || hhmm(t.fromTime)),
        p: points(d.pickup_points, 0, shown, base).concat(points(d.transfer_points, 1, shown, base)),
        d: points(d.drop_off_points, 0, shown, base).concat(points(d.drop_off_transfer_points, 1, shown, base)),
      });
    });
    data.trips.sort(function (a, b) { return a.dep < b.dep ? -1 : 1; });
    if (!data.trips.length) { say("沒有收到任何班次的上下車點。請重新整理這一頁再試一次。"); return; }

    var linked = data.trips.filter(function (x) { return x.url; }).length;
    var sec = function (ms) { return (ms / 1000 / buttons.length).toFixed(1); };
    await finish(data, "完成：讀到 " + data.trips.length + " / " + buttons.length + " 班的上下車點，共 " + Math.round((Date.now() - start) / 1000) + " 秒（每班平均：等分頁 " + sec(spent[0]) + "、等資料 " + sec(spent[1]) + "、等時間 " + sec(spent[2]) + " 秒）。" +
      (!linked ? " 每班都找不到直接連結（欄位：" + Object.keys(trips[0] || {}).slice(0, 40).join(",") + "）" :
        linked < data.trips.length ? " 有 " + (data.trips.length - linked) + " 班沒有直接連結，會回搜尋結果頁。" : ""));
  })();
})();
