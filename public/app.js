// Frontend for relocation-hub. Plain ES module, no build step.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const httpsUrl = (u) => (typeof u === "string" && /^https?:\/\//.test(u) ? u : null);
const today = () => new Date().toLocaleDateString("sv-SE");
const fmtD = (s) => {
  if (!/^\d{4}-\d\d-\d\d$/.test(s || "")) return "";
  const [y, m, d] = s.split("-").map(Number);
  const o = { day: "numeric", month: "short" };
  if (y !== new Date().getFullYear()) o.year = "numeric";
  return new Date(y, m - 1, d).toLocaleDateString("tr-TR", o);
};
const fmtTs = (sec) => (sec ? new Date(sec * 1000).toLocaleDateString("tr-TR", { day: "numeric", month: "short", year: "numeric" }) : "");
const lower = (s) => String(s ?? "").toLocaleLowerCase("tr");
const byName = (a, b) => a.name.localeCompare(b.name, "tr");

const ST = ["Bulundu", "Başvurulacak", "Başvuruldu", "Cevap geldi", "Görüşme", "Teklif", "Red"];
const DONE = ["Başvuruldu", "Cevap geldi", "Görüşme", "Teklif", "Red"];
const FITS = ["Yüksek", "Orta", "Düşük", "Diğer"];
const FITO = { Yüksek: 0, Orta: 1, Düşük: 2 };
const PF = ["name", "title", "loc", "birth", "exp", "edu", "lang", "tech", "links", "goal", "notes"];
const VIEWS = ["ulkeler", "basvurular", "profil", "ayarlar"];
// Regions in this order; any other region comes after them, countries without one last.
const REGIONS = ["Avrupa", "Kuzey Amerika", "Orta Doğu", "Asya", "Okyanusya", "Kafkasya"];
const regionRank = (r) => (REGIONS.includes(r) ? REGIONS.indexOf(r) : r ? 50 : 99);
const regionOrder = (a, b) => regionRank(a) - regionRank(b) || a.localeCompare(b, "tr");

const S = { me: null, overview: null, catalogue: [], detail: null, jobs: [], profile: null, signupOpen: false, mode: "login", editing: null };
let dirty = false;

// ---------- API ----------

async function api(path, { method = "GET", json, form } = {}) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (json !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(json);
  }
  if (form) init.body = form;
  const r = await fetch("/api" + path, init);
  const data = (r.headers.get("content-type") || "").includes("json") ? await r.json() : null;
  if (r.status === 401 && !path.startsWith("/auth/")) {
    showLogin();
    throw new Error("Giriş gerekli");
  }
  if (!r.ok) throw new Error(data?.error || r.statusText);
  return data;
}

const msg = (t) => {
  $("msg").textContent = t || "";
  $("msg").hidden = !t;
};
const guard =
  (fn) =>
  async (...a) => {
    try {
      msg("");
      await fn(...a);
    } catch (e) {
      if (e.message !== "Giriş gerekli") msg(e.message);
    }
  };

// Bars get their width from data-w, since the CSP blocks inline styles.
function paintBars(root) {
  for (const b of root.querySelectorAll("[data-w]")) b.style.width = Math.max(0, Math.min(100, Number(b.dataset.w) || 0)) + "%";
}

// A destructive button asks once more instead of opening a browser dialog.
function confirmClick(btn, label = "Emin misin? Tekrar tıkla") {
  if (btn.dataset.armed) return true;
  const original = btn.textContent;
  btn.dataset.armed = "1";
  btn.textContent = label;
  setTimeout(() => {
    delete btn.dataset.armed;
    btn.textContent = original;
  }, 4000);
  return false;
}

const countryName = (id) => S.catalogue.find((c) => c.id === id)?.name ?? id;
const tagChips = (tags) => (tags || []).map((t) => `<span class="chip tag">${esc(t)}</span>`).join("");

async function loadCatalogue() {
  S.catalogue = await api("/countries");
}

// ---------- Auth ----------

async function showLogin() {
  $("shell").hidden = true;
  $("login").hidden = false;
  try {
    const st = await api("/auth/status");
    S.signupOpen = st.signupOpen;
    if (st.firstUser) S.mode = "register";
  } catch {}
  setMode(S.mode);
  $("toggle-mode").hidden = !S.signupOpen;
}

function setMode(mode) {
  S.mode = mode;
  const reg = mode === "register";
  $("l-name").hidden = !reg;
  $("login-btn").textContent = reg ? "Hesap oluştur" : "Giriş yap";
  $("toggle-mode").textContent = reg ? "Zaten hesabım var" : "Hesap oluştur";
  $("login-sub").textContent = reg ? "Yeni hesap oluştur. İlk hesap yönetici olur." : "Hesabınla giriş yap.";
  $("li-pass").autocomplete = reg ? "new-password" : "current-password";
}

$("toggle-mode").addEventListener("click", () => setMode(S.mode === "login" ? "register" : "login"));
$("f-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-err").hidden = true;
  try {
    const json = { email: $("li-email").value, password: $("li-pass").value };
    if (S.mode === "register") json.name = $("li-name").value;
    await api(S.mode === "register" ? "/auth/register" : "/auth/login", { method: "POST", json });
    $("li-pass").value = "";
    await boot();
  } catch (err) {
    $("login-err").textContent = err.message;
    $("login-err").hidden = false;
  }
});

// ---------- Rendering ----------

function stats() {
  const s = S.overview?.stats;
  if (!s) return;
  $("st-jobs").textContent = s.jobs;
  $("st-applied").textContent = s.applied;
  $("st-active").textContent = s.active;
  $("st-next").textContent = s.next ? fmtD(s.next.deadline) : "–";
  $("st-next-l").textContent = s.next ? "son başvuru: " + s.next.company : "en yakın son başvuru";
}

function card(c) {
  const f = c.bestFit;
  const researched = !!c.researchedAt;
  return `<a class="cc" href="#ulke/${esc(c.id)}"><div class="row"><h3>${esc(c.name)}</h3><span class="tags">${tagChips(c.tags)}</span></div>
    <div class="big">${f == null ? "–" : "%" + f}</div><div class="bar"><i data-w="${f ?? 0}"></i></div>
    <p class="sm">${c.bestRoute ? "En iyi yol: " + esc(c.bestRoute) : "Vize yolları henüz taranmadı"}</p>
    <p class="sm foot"><span class="chip ${researched ? "ok" : ""}">${researched ? "Tarandı " + esc(fmtTs(c.researchedAt)) : "Taranmadı"}</span><span>${c.jobCount} ilan · ${c.appliedCount} başvuru</span></p></a>`;
}

function grid() {
  const cs = [...(S.overview?.countries ?? [])];
  if (!cs.length) {
    $("grid").innerHTML = `<div class="empty"><h3>Panelinde henüz ülke yok</h3><p class="sm">İlgilendiğin ülkeleri ekle. Schengen gibi bölgeler tek tek ülke olarak listelenir.</p><button type="button" data-open-country>Ülke ekle</button></div>`;
    return;
  }
  const sort = $("g-sort").value;
  if (sort === "region") {
    const groups = new Map();
    for (const c of cs) groups.set(c.region || "", [...(groups.get(c.region || "") ?? []), c]);
    $("grid").innerHTML = [...groups.keys()]
      .sort(regionOrder)
      .map((r) => `<section class="rg"><h3>${esc(r || "Diğer")} <span class="sm">${groups.get(r).length}</span></h3><div class="grid">${groups.get(r).sort(byName).map(card).join("")}</div></section>`)
      .join("");
  } else {
    cs.sort(sort === "fit" ? (a, b) => (b.bestFit ?? -1) - (a.bestFit ?? -1) || byName(a, b) : byName);
    $("grid").innerHTML = `<div class="grid">${cs.map(card).join("")}</div>`;
  }
  paintBars($("grid"));
}

function routeCard(r) {
  const f = r.fit;
  const li = (a, c) => (a || []).map((x) => `<li class="${c}">${esc(x)}</li>`).join("");
  const hm = (r.have || []).length || (r.missing || []).length;
  const meta = [r.time && "Süre: " + r.time, r.cost && "Maliyet: " + r.cost].filter(Boolean).join(" · ");
  const src = (r.sources || [])
    .filter((s) => httpsUrl(s.u))
    .map((s) => `<a href="${esc(s.u)}" target="_blank" rel="noopener">${esc(s.t || "Kaynak")}</a>`)
    .join(" · ");
  return `<article class="rt"><div class="rh"><div><h4>${esc(r.name)}</h4><p class="sm">${esc([r.sub, r.kind].filter(Boolean).join(" · "))}</p></div>
    <div class="rf"><b class="big">${f == null ? "–" : "%" + f}</b><span class="sm">${f == null ? "taranmadı" : "uyum"}</span></div></div>
    ${f == null ? "" : `<div class="bar"><i data-w="${f}"></i></div>`}
    ${r.description ? `<p>${esc(r.description)}</p>` : ""}
    ${hm ? `<div class="hm"><div><p class="lab">Karşıladıkların</p><ul>${li(r.have, "")}</ul></div><div><p class="lab">Eksikler</p><ul>${li(r.missing, "n")}</ul></div></div>` : ""}
    ${meta ? `<p class="sm">${esc(meta)}</p>` : ""}
    ${r.verdict ? `<p class="verdict">${esc(r.verdict)}</p>` : ""}
    ${src ? `<p class="sm">${src}</p>` : ""}</article>`;
}

function jobsTable(el, list, withCountry) {
  const t = today();
  list = [...list].sort((a, b) => (FITO[a.fit] ?? 3) - (FITO[b.fit] ?? 3) || String(a.deadline || "9").localeCompare(String(b.deadline || "9")));
  const rows = list
    .map((j) => {
      const late = j.deadline && j.deadline < t && !DONE.includes(j.status);
      const opts = ST.includes(j.status) ? ST : [...ST, j.status];
      return `<tr><td><span class="chip f${FITO[j.fit] ?? 3}">${esc(j.fit || "-")}</span></td>${withCountry ? `<td>${esc(countryName(j.countryId))}</td>` : ""}
      <td>${esc(j.company)}</td><td>${esc(j.title)}${j.note ? `<span class="sm note">${esc(j.note)}</span>` : ""}</td><td>${esc(j.city)}</td>
      <td class="${late ? "late" : ""}">${esc(fmtD(j.deadline)) || "-"}${late ? " (geçti)" : ""}</td>
      <td><select data-job="${j.id}" aria-label="Başvuru durumu">${opts.map((s) => `<option${s === j.status ? " selected" : ""}>${esc(s)}</option>`).join("")}</select></td>
      <td class="acts">${httpsUrl(j.url) ? `<a href="${esc(j.url)}" target="_blank" rel="noopener">Aç</a>` : ""}<button type="button" class="ghost small" data-editjob="${j.id}">Düzenle</button></td></tr>`;
    })
    .join("");
  $(el).innerHTML = `<thead><tr><th>Uyum</th>${withCountry ? "<th>Ülke</th>" : ""}<th>Şirket</th><th>Pozisyon</th><th>Şehir</th><th>Son başvuru</th><th>Durum</th><th>İlan</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="${withCountry ? 8 : 7}" class="sm">Henüz ilan yok.</td></tr>`}</tbody>`;
  labelCells($(el));
}

// Mobile tables stack: label each cell with its column name.
function labelCells(table) {
  const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent);
  for (const tr of table.querySelectorAll("tbody tr")) [...tr.children].forEach((td, i) => (td.dataset.l = heads[i] || ""));
}

function country() {
  const { country: c, routes, tasks, jobs } = S.detail;
  $("c-name").textContent = c.name;
  $("c-tags").innerHTML = [c.region && `<span class="chip">${esc(c.region)}</span>`, tagChips(c.tags)].filter(Boolean).join("");
  $("c-sum").textContent = c.summary || "";
  $("c-note").textContent = c.note || "";
  $("c-meta").textContent = c.researchedAt ? "Son tarama: " + fmtTs(c.researchedAt) : `Henüz taranmadı. Claude'a "${c.name} için vize yollarını tara" yaz.`;
  $("c-links").innerHTML = (c.links || [])
    .filter((l) => httpsUrl(l.u))
    .map((l) => `<a href="${esc(l.u)}" target="_blank" rel="noopener">${esc(l.t || "Link")}</a>`)
    .join(" · ");
  const best = routes.filter((r) => r.fit != null).sort((a, b) => b.fit - a.fit)[0];
  $("c-fit").textContent = best ? "%" + best.fit : "–";
  $("c-actions").innerHTML =
    (c.tracked ? `<button type="button" class="ghost" data-track="0">Panelden kaldır</button>` : `<button type="button" data-track="1">Panele ekle</button>`) +
    (S.me?.role === "admin" ? `<button type="button" class="ghost danger" id="c-delete">Ülkeyi katalogdan sil</button>` : "");
  const rs = [...routes].sort((a, b) => (b.fit ?? -1) - (a.fit ?? -1) || a.sort - b.sort);
  $("c-routes").innerHTML = rs.length ? rs.map(routeCard).join("") : '<p class="sm">Bu ülke için henüz vize yolu yok.</p>';
  paintBars($("c-routes"));
  $("c-tasks").innerHTML =
    tasks
      .map(
        (t) =>
          `<li class="${t.done ? "done" : ""}"><label><input type="checkbox" data-task="${t.id}"${t.done ? " checked" : ""}><span>${esc(t.text)}</span></label><button type="button" class="ghost" data-deltask="${t.id}">Sil</button></li>`,
      )
      .join("") || '<li class="sm">Henüz görev yok.</li>';
  jobsTable("c-jobs", jobs, false);
}

// The jobs page filters on the client, so typing in the search box needs no request.
function filteredJobs() {
  const q = lower($("f-q").value.trim());
  const c = $("f-c").value;
  const st = $("f-st").value;
  return S.jobs.filter(
    (j) => (!c || j.countryId === c) && (!st || j.status === st) && (!q || [j.company, j.title, j.city, j.note, countryName(j.countryId)].some((v) => lower(v).includes(q))),
  );
}

function jobsPage() {
  const list = filteredJobs();
  $("a-count").textContent = list.length === S.jobs.length ? `${S.jobs.length} ilan` : `${list.length} / ${S.jobs.length} ilan`;
  jobsTable("a-jobs", list, true);
}

function fillCountryFilter() {
  const used = new Set(S.jobs.map((j) => j.countryId));
  const cur = $("f-c").value;
  $("f-c").innerHTML =
    '<option value="">Hepsi</option>' +
    [...used]
      .map((id) => ({ id, name: countryName(id) }))
      .sort(byName)
      .map((c) => `<option value="${esc(c.id)}"${c.id === cur ? " selected" : ""}>${esc(c.name)}</option>`)
      .join("");
}

function fillProfile() {
  const p = S.profile ?? { data: {} };
  if (!dirty) for (const k of PF) $("p-" + k).value = p.data[k] ?? "";
  const cv = $("cv-cur");
  cv.textContent = "";
  if (p.cv) {
    const a = document.createElement("a");
    a.href = "/api/profile/cv";
    a.target = "_blank";
    a.textContent = p.cv.name || "CV";
    cv.append("Yüklü CV: ", a, " (" + fmtTs(p.cv.at) + ")");
  } else cv.textContent = "Henüz CV yüklenmedi.";
}

async function tokens() {
  const list = await api("/tokens");
  $("tok-list").innerHTML =
    list
      .map(
        (t) =>
          `<div class="tok"><div><b>${esc(t.name)}</b> <span class="sm">${esc(t.prefix)}… · ${t.lastUsedAt ? "son kullanım " + esc(fmtTs(t.lastUsedAt)) : "hiç kullanılmadı"}</span></div><button type="button" class="ghost" data-deltok="${t.id}">Sil</button></div>`,
      )
      .join("") || '<p class="sm">Henüz anahtar yok.</p>';
}

// ---------- Country picker ----------

function picker() {
  const q = lower($("dc-q").value.trim());
  const match = (c) => !q || [c.name, c.region, ...(c.tags || [])].some((v) => lower(v).includes(q));
  const list = S.catalogue.filter(match);
  const groups = new Map();
  for (const c of list) groups.set(c.region || "", [...(groups.get(c.region || "") ?? []), c]);
  $("dc-list").innerHTML = list.length
    ? [...groups.keys()]
        .sort(regionOrder)
        .map(
          (r) =>
            `<section><h4>${esc(r || "Diğer")}</h4><div class="picks">${groups
              .get(r)
              .sort(byName)
              .map(
                (c) =>
                  `<button type="button" class="pick" data-pick="${esc(c.id)}" aria-pressed="${c.tracked}"><b>${esc(c.name)}</b><span class="sm">${esc([...(c.tags || []), c.routeCount ? c.routeCount + " vize yolu" : ""].filter(Boolean).join(" · "))}</span></button>`,
              )
              .join("")}</div></section>`,
        )
        .join("")
    : `<p class="sm">"${esc($("dc-q").value)}" katalogda yok. Aşağıdan yeni ülke olarak ekleyebilirsin.</p>`;
  if (!list.length) {
    $("dc-new").open = true;
    $("nc-name").value = $("dc-q").value.trim();
  }
  $("regions").innerHTML = [...new Set(S.catalogue.map((c) => c.region).filter(Boolean))]
    .sort(regionOrder)
    .map((r) => `<option value="${esc(r)}">`)
    .join("");
}

let pickerChanged = false;
async function openPicker() {
  await loadCatalogue();
  pickerChanged = false;
  $("dc-q").value = "";
  $("dc-new").open = false;
  picker();
  $("dlg-country").showModal();
  $("dc-q").focus();
}

$("dlg-country").addEventListener("close", () => {
  if (pickerChanged) go();
});
$("dc-q").addEventListener("input", picker);
$("f-country").addEventListener(
  "submit",
  guard(async (e) => {
    e.preventDefault();
    const r = await api("/countries", { method: "POST", json: { name: $("nc-name").value, region: $("nc-region").value } });
    e.target.reset();
    $("dlg-country").close();
    await loadCatalogue();
    location.hash = "#ulke/" + r.country.id;
  }),
);

// ---------- Job editor ----------

function openJob(id) {
  const list = location.hash.startsWith("#ulke/") ? (S.detail?.jobs ?? []) : S.jobs;
  const j = list.find((x) => String(x.id) === String(id));
  if (!j) return;
  S.editing = j;
  $("je-countryId").innerHTML = [...S.catalogue]
    .sort(byName)
    .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)
    .join("");
  $("je-fit").innerHTML = '<option value="">-</option>' + FITS.map((f) => `<option>${f}</option>`).join("");
  $("je-status").innerHTML = (ST.includes(j.status) ? ST : [...ST, j.status]).map((s) => `<option>${esc(s)}</option>`).join("");
  for (const k of ["company", "title", "countryId", "city", "url", "salary", "deadline", "fit", "status", "appliedAt", "note"]) $("je-" + k).value = j[k] ?? "";
  $("je-meta").textContent = [j.source && "Kaynak: " + j.source, j.externalId && "Kimlik: " + j.externalId, j.statusAt && "Durum tarihi: " + fmtD(j.statusAt)].filter(Boolean).join(" · ");
  $("dlg-job").showModal();
}

$("f-jobedit").addEventListener(
  "submit",
  guard(async (e) => {
    e.preventDefault();
    const json = {};
    for (const k of ["company", "title", "countryId", "city", "url", "salary", "deadline", "fit", "status", "appliedAt", "note"]) json[k] = $("je-" + k).value.trim();
    await api("/jobs/" + S.editing.id, { method: "PATCH", json });
    $("dlg-job").close();
    await render();
  }),
);

$("je-del").addEventListener(
  "click",
  guard(async (e) => {
    if (!confirmClick(e.currentTarget)) return;
    await api("/jobs/" + S.editing.id, { method: "DELETE" });
    $("dlg-job").close();
    await render();
  }),
);

// ---------- Router ----------

async function render() {
  const h = location.hash.slice(1) || "ulkeler";
  // Old links were "#kanada"; country pages now live under "#ulke/".
  if (!VIEWS.includes(h) && !h.startsWith("ulke/") && /^[a-z0-9-]{1,64}$/.test(h)) return location.replace("#ulke/" + h);
  for (const v of document.querySelectorAll(".view")) v.hidden = true;
  const section = h.startsWith("ulke/") ? "ulkeler" : h;
  for (const a of document.querySelectorAll("nav a")) {
    if (a.dataset.nav === section) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }

  S.overview = await api("/overview");
  stats();
  if (h === "profil") {
    S.profile = await api("/profile");
    fillProfile();
    $("v-profil").hidden = false;
  } else if (h === "basvurular") {
    S.jobs = await api("/jobs");
    fillCountryFilter();
    jobsPage();
    $("v-basvurular").hidden = false;
  } else if (h === "ayarlar") {
    $("acct").textContent = `${S.me.email} · ${S.me.role === "admin" ? "yönetici" : "kullanıcı"}`;
    await tokens();
    $("v-ayarlar").hidden = false;
  } else if (h.startsWith("ulke/") && /^[a-z0-9-]{1,64}$/.test(h.slice(5))) {
    try {
      S.detail = await api("/countries/" + h.slice(5));
    } catch (e) {
      location.replace("#ulkeler");
      throw e;
    }
    country();
    $("v-ulke").hidden = false;
  } else {
    grid();
    $("v-ulkeler").hidden = false;
  }
}

const go = guard(render);
addEventListener("hashchange", () => {
  go();
  scrollTo(0, 0);
});

// ---------- Actions ----------

document.addEventListener(
  "change",
  guard(async (e) => {
    const t = e.target;
    if (t.dataset.job) {
      await api("/jobs/" + t.dataset.job, { method: "PATCH", json: { status: t.value } });
      for (const j of [...(S.detail?.jobs ?? []), ...S.jobs]) if (String(j.id) === t.dataset.job) j.status = t.value;
      S.overview = await api("/overview");
      stats();
    } else if (t.dataset.task) {
      await api("/tasks/" + t.dataset.task, { method: "PATCH", json: { done: t.checked } });
      t.closest("li").classList.toggle("done", t.checked);
    } else if (t.id === "f-st" || t.id === "f-c") jobsPage();
    else if (t.id === "g-sort") {
      localStorage.setItem("fp-sort", t.value);
      grid();
    }
  }),
);
$("f-q").addEventListener("input", jobsPage);

document.addEventListener(
  "click",
  guard(async (e) => {
    const t = e.target.closest("button, [data-close]");
    if (!t) return;
    if (t.matches("[data-close]")) t.closest("dialog").close();
    else if (t.id === "open-country" || t.matches("[data-open-country]")) await openPicker();
    else if (t.dataset.pick) {
      const c = S.catalogue.find((x) => x.id === t.dataset.pick);
      await api(`/countries/${c.id}/track`, { method: "PUT", json: { tracked: !c.tracked } });
      c.tracked = !c.tracked;
      t.setAttribute("aria-pressed", String(c.tracked));
      pickerChanged = true;
    } else if (t.dataset.track && S.detail) {
      const tracked = t.dataset.track === "1";
      await api(`/countries/${S.detail.country.id}/track`, { method: "PUT", json: { tracked } });
      if (tracked) await render();
      else location.hash = "#ulkeler";
    } else if (t.id === "c-delete" && S.detail) {
      if (!confirmClick(t)) return;
      await api("/countries/" + S.detail.country.id, { method: "DELETE" });
      await loadCatalogue();
      location.hash = "#ulkeler";
    } else if (t.dataset.editjob) openJob(t.dataset.editjob);
    else if (t.dataset.deltask) {
      await api("/tasks/" + t.dataset.deltask, { method: "DELETE" });
      await render();
    } else if (t.dataset.deltok) {
      await api("/tokens/" + t.dataset.deltok, { method: "DELETE" });
      await tokens();
    }
  }),
);

$("f-task").addEventListener(
  "submit",
  guard(async (e) => {
    e.preventDefault();
    const text = $("t-new").value.trim();
    if (!text || !S.detail) return;
    await api("/tasks", { method: "POST", json: { countryId: S.detail.country.id, text } });
    $("t-new").value = "";
    await render();
  }),
);

$("f-job").addEventListener(
  "submit",
  guard(async (e) => {
    e.preventDefault();
    if (!S.detail) return;
    const v = (id) => $(id).value.trim();
    await api("/jobs", {
      method: "POST",
      json: { countryId: S.detail.country.id, company: v("j-company"), title: v("j-title"), city: v("j-city"), url: v("j-url"), deadline: v("j-deadline"), source: "Elle eklendi" },
    });
    e.target.reset();
    await render();
  }),
);

// The filtered jobs as a spreadsheet file.
$("csv").addEventListener("click", () => {
  const cols = [
    ["Ülke", (j) => countryName(j.countryId)],
    ["Şirket", (j) => j.company],
    ["Pozisyon", (j) => j.title],
    ["Şehir", (j) => j.city],
    ["Uyum", (j) => j.fit],
    ["Durum", (j) => j.status],
    ["Son başvuru", (j) => j.deadline],
    ["Başvuru tarihi", (j) => j.appliedAt],
    ["Maaş", (j) => j.salary],
    ["Link", (j) => j.url],
    ["Not", (j) => j.note],
  ];
  const cell = (v) => {
    const s = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; // keep spreadsheet apps from running formulas
    return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [cols.map((c) => c[0]), ...filteredJobs().map((j) => cols.map((c) => c[1](j)))].map((r) => r.map(cell).join(";"));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  a.download = `ilanlar-${today()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$("pf").addEventListener("input", (e) => {
  if (e.target.id === "p-cv") return;
  dirty = true;
  $("pf-state").textContent = "Kaydedilmemiş değişiklik var";
});
$("pf").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const json = Object.fromEntries(PF.map((k) => [k, $("p-" + k).value]));
    S.profile = await api("/profile", { method: "PUT", json });
    dirty = false;
    $("pf-state").textContent = "Kaydedildi";
  } catch (err) {
    $("pf-state").textContent = "Kaydedilemedi: " + err.message;
  }
});
$("p-cv").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  $("pf-state").textContent = "CV yükleniyor…";
  try {
    const form = new FormData();
    form.append("file", f);
    S.profile = await api("/profile/cv", { method: "POST", form });
    fillProfile();
    $("pf-state").textContent = "CV yüklendi";
  } catch (err) {
    $("pf-state").textContent = "CV yüklenemedi: " + err.message;
  }
  e.target.value = "";
});

$("f-token").addEventListener(
  "submit",
  guard(async (e) => {
    e.preventDefault();
    const { token } = await api("/tokens", { method: "POST", json: { name: $("tok-name").value } });
    const mcp = `${location.origin}/mcp?key=${token}`;
    const box = $("tok-new");
    box.innerHTML = `<p><b>Yeni anahtar</b> (bir daha gösterilmeyecek)</p><code id="tok-val"></code><p class="sm">MCP adresi:</p><code id="tok-mcp"></code><div class="row-btns"><button type="button" id="copy-mcp">MCP adresini kopyala</button></div>`;
    $("tok-val").textContent = token;
    $("tok-mcp").textContent = mcp;
    $("copy-mcp").addEventListener("click", () =>
      navigator.clipboard
        ?.writeText(mcp)
        .then(() => ($("copy-mcp").textContent = "Kopyalandı"))
        .catch(() => {}),
    );
    box.hidden = false;
    $("tok-name").value = "";
    await tokens();
  }),
);

$("imp").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const n = await api("/import", { method: "POST", json: JSON.parse(await f.text()) });
    const parts = [`${n.jobs} yeni ilan`, `${n.tasks} yeni görev`, `${n.assessments} uyum puanı`, `${n.notes} ülke notu`];
    if (n.countries || n.routes) parts.unshift(`${n.countries} ülke, ${n.routes} vize yolu`);
    if (n.existing) parts.push(`${n.existing} kayıt zaten vardı`);
    if (n.skipped) parts.push(`${n.skipped} kayıt atlandı`);
    $("imp-state").textContent = "Yüklendi: " + parts.join(", ") + ".";
    await loadCatalogue();
  } catch (err) {
    $("imp-state").textContent = "Yüklenemedi: " + err.message;
  }
  e.target.value = "";
});

$("f-pw").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/me/password", { method: "PUT", json: { current: $("pw-cur").value, next: $("pw-new").value } });
    e.target.reset();
    $("pw-state").textContent = "Şifre değişti";
  } catch (err) {
    $("pw-state").textContent = err.message;
  }
});

$("logout").addEventListener(
  "click",
  guard(async () => {
    await api("/auth/logout", { method: "POST" });
    S.me = null;
    location.hash = "";
    showLogin();
  }),
);

// ---------- Start ----------

$("f-st").insertAdjacentHTML("beforeend", ST.map((s) => `<option>${s}</option>`).join(""));
$("g-sort").value = localStorage.getItem("fp-sort") || "region";

async function boot() {
  try {
    S.me = (await api("/me")).user;
  } catch {
    return;
  }
  $("login").hidden = true;
  $("shell").hidden = false;
  try {
    await loadCatalogue();
  } catch {}
  await go();
}
boot();
