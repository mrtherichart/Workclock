/* Rompslomp customer mapping and WorkClock hours export. API credentials stay in the Android layer. */
(() => {
  "use strict";
  const $ = selector => document.querySelector(selector);
  const store = window.__WorkClockExportStore;
  const bridge = window.WorkClockAndroid;
  const t = (message, vars) => window.WorkClockI18n?.t(message, vars) || String(message).replace(/\{([\w-]+)\}/g, (_, key) => vars?.[key] ?? `{${key}}`);
  const requests = new Map();
  let requestSequence = 0;
  let companies = [];
  let customers = [];
  let selectedKeys = new Set();
  let knownKeys = new Set();
  let lastPeriodKey = "";
  let busy = false;
  let connected = false;
  let hasHoursScope = true;
  let hasContactsScope = true;

  function mondayOfWeek(date) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
  }
  function isoWeekData(date) {
    const monday = mondayOfWeek(date);
    const thursday = new Date(monday);
    thursday.setDate(thursday.getDate() + 3);
    const year = thursday.getFullYear();
    const jan4 = mondayOfWeek(new Date(year, 0, 4, 12));
    const week = 1 + Math.round((Date.UTC(thursday.getFullYear(), thursday.getMonth(), thursday.getDate()) - Date.UTC(jan4.getFullYear(), jan4.getMonth(), jan4.getDate())) / 604800000);
    return { year, week };
  }
  function weekValue(date) {
    const { year, week } = isoWeekData(date);
    return `${year}-W${String(week).padStart(2, "0")}`;
  }
  function weekStart(value) {
    const match = /^(\d{4})-W(\d{2})$/.exec(String(value || ""));
    if (!match) return null;
    const year = Number(match[1]), week = Number(match[2]);
    if (week < 1 || week > 53) return null;
    const monday = mondayOfWeek(new Date(year, 0, 4, 12));
    monday.setDate(monday.getDate() + (week - 1) * 7);
    return isoWeekData(monday).year === year && isoWeekData(monday).week === week ? monday : null;
  }
  function localDateKey(date) {
    const p = n => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  }
  function fmtTime(value) {
    const d = new Date(value);
    return d.toLocaleTimeString(window.WorkClockI18n?.locale || undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  }
  function fmtDate(value) {
    const d = new Date(`${value}T12:00:00`);
    return d.toLocaleDateString(window.WorkClockI18n?.locale || undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  function fmtDuration(minutes) {
    const m = Math.max(0, Math.round(Number(minutes) || 0));
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  }
  function roundDateToQuarter(value) {
    const date = new Date(value);
    return new Date(Math.round(date.getTime() / 900000) * 900000);
  }
  function calculateExportTiming(startValue, stopValue, breakMinutes, round) {
    const actualStart = new Date(startValue);
    const actualStop = new Date(stopValue);
    const apiStart = round ? roundDateToQuarter(actualStart) : actualStart;
    const apiEnd = round ? roundDateToQuarter(actualStop) : actualStop;
    const grossMinutes = Math.max(0, Math.round((apiEnd.getTime() - apiStart.getTime()) / 60000));
    const pauseMinutes = Math.max(0, Math.round(Number(breakMinutes) || 0));
    return {
      apiStart,
      apiEnd,
      grossMinutes,
      durationMinutes: Math.max(0, grossMinutes - pauseMinutes)
    };
  }
  function buildExportDescription(entry) {
    const timeRange = `${fmtTime(entry.apiStart || entry.actualStart)}–${fmtTime(entry.apiEnd || entry.actualStop)}`;
    const breakText = t("Break: {minutes} min", { minutes: entry.breakMinutes });
    const marker = Number(entry.breakMinutes) > 0 ? t("[ENTER BREAK IN ROMPSLOMP]") : "";
    const suffix = [timeRange, breakText, marker].filter(Boolean).join(" · ");
    const projectName = String(entry.projectName || "");
    const full = `${projectName} · ${suffix}`;
    if (full.length <= 255) return full;
    const availableNameLength = Math.max(0, 255 - suffix.length - 3);
    const shortenedName = availableNameLength > 1
      ? `${projectName.slice(0, availableNameLength - 1)}…`
      : projectName.slice(0, availableNameLength);
    return `${shortenedName} · ${suffix}`.slice(0, 255);
  }
  function segmentsWithDayExtra(day) {
    const source = (day?.segments || []).filter(segment => segment?.start && segment?.stop && new Date(segment.stop) > new Date(segment.start));
    const extraMinutes = Math.max(0, Math.round(Number(day?.extraMinutes) || 0));
    return source.map((segment, index) => ({
      ...segment,
      stop: extraMinutes && index === source.length - 1
        ? new Date(new Date(segment.stop).getTime() + extraMinutes * 60000).toISOString()
        : segment.stop
    }));
  }
  function allocateBreakMinutes(durations, breakMinutes) {
    const values = durations.map(value => Math.max(0, Math.round(Number(value) || 0)));
    const total = values.reduce((sum, value) => sum + value, 0);
    const pause = Math.min(total, Math.max(0, Math.round(Number(breakMinutes) || 0)));
    if (!total || !pause) return values.map(() => 0);
    const exact = values.map(value => pause * value / total);
    const allocated = exact.map(Math.floor);
    let remainder = pause - allocated.reduce((sum, value) => sum + value, 0);
    const order = exact.map((value, index) => ({ index, fraction: value - allocated[index] }))
      .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (let i = 0; i < remainder; i++) allocated[order[i].index]++;
    return allocated;
  }
  function parentState(checkedCount, totalCount) {
    if (!totalCount || !checkedCount) return "unchecked";
    return checkedCount === totalCount ? "checked" : "mixed";
  }
  function dateTimeForApi(value) {
    const d = new Date(value);
    const p = n => String(n).padStart(2, "0");
    const offset = -d.getTimezoneOffset();
    const sign = offset >= 0 ? "+" : "-";
    const absolute = Math.abs(offset);
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${sign}${p(Math.floor(absolute / 60))}${p(absolute % 60)}`;
  }
  function safeText(value) { return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])); }
  function snapshot() { return store?.snapshot?.() || { projects: [], days: [], rompslomp: {} }; }
  function integration() { return snapshot().rompslomp || {}; }
  function scopedKey(companyId, key) { return `${String(companyId || "")}::${String(key || "")}`; }
  function mappingFor(data, projectId) {
    const r = data.rompslomp || {};
    const companyId = String(r.companyId || "");
    const mappings = r.projectMappings || {};
    const scoped = mappings[scopedKey(companyId, projectId)];
    const legacy = mappings[String(projectId)];
    return scoped || (legacy && (!legacy.companyId || String(legacy.companyId) === companyId) ? legacy : null);
  }
  function exportedFor(data, key) {
    const r = data.rompslomp || {};
    const exported = r.exportedHours || {};
    return exported[scopedKey(r.companyId, key)] || exported[String(key)] || null;
  }
  function hasToken() {
    try { return !!bridge?.rompslompHasToken?.(); } catch (_) { return false; }
  }
  function showMessage(id, message, kind) {
    const el = $(id);
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("bad", kind === "bad");
    el.classList.toggle("good", kind === "good");
  }
  function setConnectionBadge(text, kind) {
    const el = $("#rompslompConnectionBadge");
    el.textContent = text;
    el.className = `exportStatus${kind ? ` ${kind}` : ""}`;
  }
  function apiRequest(method, path, body) {
    return new Promise((resolve, reject) => {
      if (!bridge?.rompslompRequest) return reject(new Error("Rompslomp API is available only in the Android app."));
      const id = `rs-${Date.now().toString(36)}-${(++requestSequence).toString(36)}`;
      requests.set(id, { resolve, reject });
      try { bridge.rompslompRequest(id, method, path, body ? JSON.stringify(body) : ""); }
      catch (error) { requests.delete(id); reject(error); }
    });
  }
  window.__WorkClockRompslompResult = (id, status, raw, nativeError) => {
    const pending = requests.get(String(id));
    if (!pending) return;
    requests.delete(String(id));
    let payload = {};
    try { payload = raw ? JSON.parse(raw) : {}; } catch (_) { payload = { raw: String(raw || "") }; }
    if (Number(status) >= 200 && Number(status) < 300) pending.resolve(payload);
    else {
      const error = new Error(payload?.error?.message || payload?.message || nativeError || `Rompslomp returned HTTP ${status || 0}.`);
      error.status = Number(status) || 0;
      pending.reject(error);
    }
  };

  function setDefaultWeekRange() {
    const current = weekValue(new Date());
    if (!( $("#rompslompWeekFrom").value )) $("#rompslompWeekFrom").value = current;
    if (!( $("#rompslompWeekTo").value )) $("#rompslompWeekTo").value = current;
  }
  function selectedPeriod() {
    const from = weekStart($("#rompslompWeekFrom").value);
    const to = weekStart($("#rompslompWeekTo").value);
    if (!from || !to) return { error: t("Choose a valid start and end week.") };
    if (from > to) return { error: t("The start week must be before or equal to the end week.") };
    const end = new Date(to);
    end.setDate(end.getDate() + 6);
    return { from: localDateKey(from), to: localDateKey(end), key: `${weekValue(from)}:${weekValue(to)}` };
  }
  function setWeekRange(from, to) {
    $("#rompslompWeekFrom").value = weekValue(from);
    $("#rompslompWeekTo").value = weekValue(to);
    lastPeriodKey = "";
    renderHours();
  }
  function shiftWeekRange(delta) {
    const from = weekStart($("#rompslompWeekFrom").value) || mondayOfWeek(new Date());
    const to = weekStart($("#rompslompWeekTo").value) || from;
    const weeks = Math.max(0, Math.round((to - from) / 604800000));
    const nextFrom = new Date(from), nextTo = new Date(from);
    nextFrom.setDate(nextFrom.getDate() + delta * 7);
    nextTo.setDate(nextTo.getDate() + (weeks + delta) * 7);
    setWeekRange(nextFrom, nextTo);
  }

  function getEntries() {
    const period = selectedPeriod();
    if (period.error) return { period, entries: [], groups: [] };
    const data = snapshot();
    const r = data.rompslomp || {};
    const exported = r.exportedHours || {};
    const round = $("#rompslompRoundQuarter").checked;
    const entries = [];
    for (const day of data.days || []) {
      const dayDate = day.date || (day.start ? localDateKey(new Date(day.start)) : "");
      if (!dayDate || dayDate < period.from || dayDate > period.to || day.status !== "confirmed" || !day.start || !day.stop) continue;
      const recordedSegments = (day.segments || []).filter(segment => segment?.start && segment?.stop && new Date(segment.stop) > new Date(segment.start));
      const segments = segmentsWithDayExtra(day);
      if (!segments.length) continue;
      // Allocate the recorded break over actual working sections only. Extra billable time is appended after the break allocation.
      const gross = recordedSegments.map(segment => Math.max(0, Math.round((new Date(segment.stop) - new Date(segment.start)) / 60000)));
      const breaks = allocateBreakMinutes(gross, day.breakMin);
      segments.forEach((segment, index) => {
        const key = `${day.id}::${segment.id}`;
        const duration = Math.max(0, gross[index] - breaks[index]);
        const exportedRecord = exportedFor(data, key);
        const mapping = mappingFor(data, segment.projectId || "");
        const customer = customers.find(item => String(item.id) === String(mapping?.customerId));
        const customerName = customer?.name || mapping?.customerName || "";
        const customerId = mapping?.customerId ? String(mapping.customerId) : "";
        // Round the clock times independently. Never shorten the end time to
        // subtract a break; Rompslomp's pause field is updated manually later.
        const timing = calculateExportTiming(segment.start, segment.stop, breaks[index], round);
        const exportDurationMinutes = timing.durationMinutes;
        if (exportDurationMinutes <= 0) return;
        const apiStart = timing.apiStart;
        const apiEnd = timing.apiEnd;
        const signature = [dayDate, segment.projectId || "", segment.projectName || "", segment.start, segment.stop, day.breakMin || 0, breaks[index], exportDurationMinutes, customerId, round ? 1 : 0, apiStart.toISOString(), apiEnd.toISOString()].join("|");
        // An existing remote ID is never silently duplicated. Changed local entries stay visible in history for manual review.
        if (exportedRecord) return;
        entries.push({
          key, dayId: day.id, segmentId: segment.id, date: dayDate,
          projectId: String(segment.projectId || ""), projectName: String(segment.projectName || "Unspecified project"),
          actualStart: segment.start, actualStop: segment.stop, breakMinutes: breaks[index], grossMinutes: timing.grossMinutes,
          durationMinutes: exportDurationMinutes, originalDurationMinutes: duration,
          customerId, customerName, mapped: !!customerId,
          apiStart: apiStart.toISOString(), apiEnd: apiEnd.toISOString(), signature,
          exportedRecord: null
        });
      });
    }
    const groupsMap = new Map();
    for (const entry of entries) {
      const groupKey = entry.mapped ? `customer:${entry.customerId}` : `unlinked:${entry.projectId || entry.projectName}`;
      if (!groupsMap.has(groupKey)) groupsMap.set(groupKey, { key: groupKey, name: entry.mapped ? entry.customerName : `${t("Unlinked")}: ${entry.projectName}`, mapped: entry.mapped, entries: [] });
      groupsMap.get(groupKey).entries.push(entry);
    }
    const groups = [...groupsMap.values()].sort((a, b) => Number(b.mapped) - Number(a.mapped) || a.name.localeCompare(b.name));
    return { period, entries, groups };
  }

  function renderConnection() {
    connected = hasToken();
    const data = integration();
    setConnectionBadge(connected ? (data.companyName || t("Token saved")) : t("Not connected"), connected ? "connected" : "");
    $("#rompslompDisconnect").disabled = !connected;
    $("#rompslompTestConnection").disabled = !connected;
    $("#rompslompCompanyWrap").classList.toggle("hidden", !connected || !companies.length);
  }
  function renderCompanySelect() {
    const select = $("#rompslompCompanySelect");
    const selected = String(integration().companyId || "");
    select.innerHTML = `<option value="">${safeText(t("Choose administration"))}</option>` + companies.map(company => `<option data-i18n-ignore value="${safeText(company.id)}">${safeText(company.name || `Administration ${company.id}`)}</option>`).join("");
    if (companies.some(company => String(company.id) === selected)) select.value = selected;
    else if (companies.length === 1) select.value = String(companies[0].id);
    $("#rompslompCompanyWrap").classList.toggle("hidden", !connected || !companies.length);
  }
  async function loadCompanies() {
    if (!hasToken()) throw new Error(t("Save an API token first."));
    setConnectionBadge(t("Connecting…"));
    showMessage("#rompslompConnectionMessage", t("Checking Rompslomp access…"));
    const result = await apiRequest("GET", "/api/v1/companies");
    companies = Array.isArray(result.companies) ? result.companies : [];
    if (!companies.length) throw new Error(t("No Rompslomp administrations were returned."));
    renderCompanySelect();
    const savedId = String(integration().companyId || "");
    let chosen = companies.find(company => String(company.id) === savedId);
    if (!chosen) store.saveRompslomp({ companyId: "", companyName: "" });
    if (!chosen && companies.length === 1) chosen = companies[0];
    if (chosen) {
      await selectCompany(chosen, false);
    } else {
      showMessage("#rompslompConnectionMessage", t("Connection successful. Choose the administration to use."), "good");
      setConnectionBadge(t("Connected"), "connected");
    }
    renderConnection();
  }
  async function selectCompany(company, persist = true) {
    if (!company) return;
    const id = String(company.id);
    if (persist) store.saveRompslomp({ companyId: id, companyName: company.name || "" });
    else if (String(integration().companyId || "") !== id) store.saveRompslomp({ companyId: id, companyName: company.name || "" });
    customers = [];
    renderCompanySelect();
    renderProjectEditor();
    const allowed = company.access_control?.allowed_scopes;
    hasHoursScope = !Array.isArray(allowed) || allowed.includes("manage:hours");
    hasContactsScope = !Array.isArray(allowed) || allowed.includes("manage:contacts");
    const missing = [!hasContactsScope ? "manage:contacts" : "", !hasHoursScope ? "manage:hours" : ""].filter(Boolean);
    if (hasContactsScope) await loadCustomers(id);
    else customers = [];
    if (missing.length) {
      showMessage("#rompslompConnectionMessage", t("This administration does not allow these token scopes: {scopes}", { scopes: missing.join(", ") }), "bad");
    } else {
      showMessage("#rompslompConnectionMessage", t("Connected to {name}. {count} customers loaded.", { name: company.name || id, count: customers.length }), "good");
    }
    setConnectionBadge(company.name || t("Connected"), "connected");
    renderAll();
  }
  async function loadCustomers(companyId) {
    // Prefer a dedicated Clients resource if this administration exposes it. The published
    // API currently documents the customer-filtered Contacts list, which remains the fallback.
    let resource = "clients";
    let firstPage;
    try {
      firstPage = await apiRequest("GET", `/api/v1/companies/${encodeURIComponent(companyId)}/clients?page=1&per_page=100`);
      if (!Array.isArray(firstPage.clients) && !Array.isArray(firstPage.customers))
        throw new Error(t("The Rompslomp clients endpoint returned an unexpected response."));
    } catch (error) {
      if (error.status !== 404) throw error;
      resource = "contacts";
      firstPage = await apiRequest("GET", `/api/v1/companies/${encodeURIComponent(companyId)}/contacts?selection=customers&page=1&per_page=100`);
    }
    const all = [];
    const firstBatch = resource === "clients" ? (firstPage.clients || firstPage.customers || []) : (firstPage.contacts || []);
    all.push(...firstBatch);
    for (let page = 2; page <= 20 && firstBatch.length === 100; page++) {
      const path = resource === "clients"
        ? `/api/v1/companies/${encodeURIComponent(companyId)}/clients?page=${page}&per_page=100`
        : `/api/v1/companies/${encodeURIComponent(companyId)}/contacts?selection=customers&page=${page}&per_page=100`;
      const result = await apiRequest("GET", path);
      const batch = resource === "clients" ? (result.clients || result.customers || []) : (result.contacts || []);
      all.push(...batch);
      if (batch.length < 100) break;
    }
    customers = all.map(customer => ({
      id: String(customer.id),
      name: String(customer.name || customer.company_name || customer.contact_person_name || customer.client_name || `Customer ${customer.id}`)
    })).filter(item => item.id && item.name);
    renderProjectEditor();
  }

  function renderProjectEditor() {
    const data = snapshot();
    const projects = (data.projects || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const projectSelect = $("#rompslompProjectSelect");
    const previous = projectSelect.value;
    projectSelect.innerHTML = `<option value="">${safeText(t("Choose project"))}</option>` + projects.map(project => `<option data-i18n-ignore value="${safeText(project.id)}">${safeText(project.name)}</option>`).join("");
    if (projects.some(project => String(project.id) === previous)) projectSelect.value = previous;
    const projectId = projectSelect.value;
    const mapping = projectId ? mappingFor(data, projectId) : null;
    const customerSelect = $("#rompslompCustomerSelect");
    customerSelect.innerHTML = `<option value="">${safeText(t("Choose customer"))}</option>` + customers.map(customer => `<option data-i18n-ignore value="${safeText(customer.id)}">${safeText(customer.name)}</option>`).join("");
    if (mapping?.customerId && !customers.some(customer => customer.id === String(mapping.customerId))) {
      customerSelect.insertAdjacentHTML("beforeend", `<option data-i18n-ignore value="${safeText(mapping.customerId)}">${safeText(mapping.customerName || `Customer ${mapping.customerId}`)} · ${safeText(t("not found in current customer list"))}</option>`);
    }
    customerSelect.value = mapping?.customerId || "";
    const canChooseCustomer = connected && hasContactsScope && !!integration().companyId && !!projectId && customers.length > 0;
    customerSelect.disabled = !canChooseCustomer;
    projectSelect.disabled = !projects.length;
    $("#rompslompSaveMapping").disabled = !projectId || !customerSelect.value || !connected || !hasContactsScope;
    $("#rompslompRemoveMapping").disabled = !mapping;
    const companyPrefix = `${String(data.rompslomp?.companyId || "")}::`;
    const mappedCount = Object.keys(data.rompslomp?.projectMappings || {}).filter(key => key.startsWith(companyPrefix) || (!key.includes("::") && !data.rompslomp.projectMappings[key]?.companyId)).length;
    $("#rompslompMappingCount").textContent = t("{count} linked", { count: mappedCount });
    const current = $("#rompslompCurrentMapping");
    if (mapping) {
      current.textContent = `${t("Currently linked to")}: ${mapping.customerName || customers.find(item => item.id === String(mapping.customerId))?.name || mapping.customerId}`;
      current.classList.remove("hidden");
    } else current.classList.add("hidden");
    if (!projects.length) showMessage("#rompslompMappingMessage", t("No WorkClock projects exist yet."));
    else if (!connected) showMessage("#rompslompMappingMessage", t("Connect Rompslomp and choose an administration first."));
    else if (!customers.length) showMessage("#rompslompMappingMessage", t("No customers were loaded for this administration."));
  }

  function syncSelection(entries, periodKey) {
    if (periodKey !== lastPeriodKey) {
      selectedKeys = new Set();
      knownKeys = new Set();
      lastPeriodKey = periodKey;
    }
    const active = new Set(entries.map(entry => entry.key));
    for (const key of [...selectedKeys]) if (!active.has(key)) selectedKeys.delete(key);
    for (const key of [...knownKeys]) if (!active.has(key)) knownKeys.delete(key);
    for (const entry of entries) {
      if (!knownKeys.has(entry.key)) {
        knownKeys.add(entry.key);
        if (entry.durationMinutes > 0) selectedKeys.add(entry.key);
      }
    }
  }
  function renderHours() {
    const result = getEntries();
    const list = $("#rompslompHoursList");
    if (result.period.error) {
      list.innerHTML = `<div class="exportEmpty">${safeText(result.period.error)}</div>`;
      $("#rompslompExportSelected").disabled = true;
      $("#rompslompPendingCount").textContent = "—";
      return;
    }
    syncSelection(result.entries, result.period.key);
    if (!connected || !integration().companyId) {
      list.innerHTML = `<div class="exportEmpty">${safeText(t("Connect Rompslomp and choose an administration first."))}</div>`;
    } else if (!result.entries.length) {
      list.innerHTML = `<div class="exportEmpty">${safeText(t("No unexported hours in this period."))}</div>`;
    } else {
      list.innerHTML = result.groups.map(group => {
        const checkedCount = group.entries.filter(entry => selectedKeys.has(entry.key)).length;
        const parent = parentState(checkedCount, group.entries.length);
        const header = `<div class="exportClientHead"><input class="exportClientCheck" type="checkbox" data-group="${safeText(group.key)}" ${parent === "checked" ? "checked" : ""} ${parent === "mixed" ? "data-mixed=\"true\"" : ""} aria-label="${safeText(t("Select all hours for {client}", { client: group.name }))}"><strong>${safeText(group.name)}</strong><span class="clientCount">${group.entries.length} ${safeText(t("hours"))}</span></div>`;
        const rows = group.entries.map(entry => {
          const checked = selectedKeys.has(entry.key);
          const label = `${fmtDate(entry.date)} · ${entry.projectName}`;
          const meta = `${fmtTime(entry.apiStart)}–${fmtTime(entry.apiEnd)} · ${t("break allocation")} ${entry.breakMinutes}m${entry.mapped ? "" : ` · ${t("Customer link missing")}`}`;
          return `<label class="exportHourRow ${entry.mapped ? "" : "unlinked"}" data-hour-key="${safeText(entry.key)}"><input type="checkbox" class="exportHourCheck" data-hour-key="${safeText(entry.key)}" ${checked ? "checked" : ""} ${entry.durationMinutes <= 0 ? "disabled" : ""}><span class="exportHourCopy"><span class="exportHourMain"><strong>${safeText(label)}</strong><span class="exportDuration">${fmtDuration(entry.durationMinutes)}</span></span><span class="exportHourMeta">${safeText(meta)}</span></span></label>`;
        }).join("");
        return `<section class="exportClientGroup" data-group-key="${safeText(group.key)}">${header}${rows}</section>`;
      }).join("");
      list.querySelectorAll("[data-mixed=\"true\"]").forEach(input => { input.indeterminate = true; });
    }
    const selected = result.entries.filter(entry => selectedKeys.has(entry.key));
    const total = selected.reduce((sum, entry) => sum + entry.durationMinutes, 0);
    const unlinked = selected.filter(entry => !entry.mapped);
    $("#rompslompExportTotals").innerHTML = `<span>${safeText(t("{count} selected hours", { count: selected.length }))}${unlinked.length ? ` · ${safeText(t("{count} need a customer link", { count: unlinked.length }))}` : ""}</span><strong>${fmtDuration(total)}</strong>`;
    $("#rompslompPendingCount").textContent = t("{count} pending", { count: result.entries.length });
    const canExport = connected && hasHoursScope && !!integration().companyId && selected.length > 0 && !unlinked.length && !busy && selected.every(entry => entry.durationMinutes > 0);
    $("#rompslompExportSelected").disabled = !canExport;
    if (!hasHoursScope && connected) showMessage("#rompslompHoursMessage", t("This administration does not allow the manage:hours token scope."), "bad");
    else if (unlinked.length) showMessage("#rompslompHoursMessage", t("Link the selected WorkClock projects to Rompslomp customers before exporting."), "bad");
    else if (!selected.length) showMessage("#rompslompHoursMessage", t("Select the hours you want to export."));
    else if (!busy) showMessage("#rompslompHoursMessage", t("Unexported hours are selected by default."));
  }

  function renderHistory() {
    const data = snapshot();
    const companyId = String(data.rompslomp?.companyId || "");
    const prefix = `${companyId}::`;
    const exported = Object.entries(data.rompslomp?.exportedHours || {}).filter(([key, item]) =>
      key.startsWith(prefix) || (!key.includes("::") && (!item.companyId || String(item.companyId) === companyId))
    ).map(([key, item]) => [item.workKey || (key.startsWith(prefix) ? key.slice(prefix.length) : key), item])
      .sort((a, b) => String(b[1].exportedAt || "").localeCompare(String(a[1].exportedAt || ""))).slice(0, 60);
    $("#rompslompHistoryCount").textContent = t("{count} records", { count: exported.length });
    if (!exported.length) {
      $("#rompslompHistoryList").innerHTML = `<div class="meta">${safeText(t("No exports yet."))}</div>`;
      return;
    }
    $("#rompslompHistoryList").innerHTML = exported.map(([key, item]) => {
      const changed = currentSignatureForKey(key, item) !== item.signature;
      return `<div class="exportHistoryItem"><div class="exportHistoryTop"><strong>${safeText(item.projectName || t("Work hours"))}</strong><strong>${fmtDuration(item.durationMinutes || 0)}</strong></div><div class="exportHistoryMeta">${safeText(item.date || "")} · ${safeText(item.customerName || "")} · ${safeText(t("Rompslomp hour ID"))}: ${safeText(item.remoteId || "—")}${changed ? ` · <strong>${safeText(t("Local entry changed after export"))}</strong>` : ""}</div></div>`;
    }).join("");
  }
  function currentSignatureForKey(key, record) {
    const data = snapshot();
    const [dayId, segmentId] = key.split("::");
    const day = (data.days || []).find(item => item.id === dayId);
    if (!day) return "missing";
    const recordedSegments = (day.segments || []).filter(item => item?.start && item?.stop && new Date(item.stop) > new Date(item.start));
    const segments = segmentsWithDayExtra(day);
    const index = recordedSegments.findIndex(item => item.id === segmentId);
    if (index < 0) return "missing";
    const segment = segments[index];
    const gross = recordedSegments.map(item => Math.max(0, Math.round((new Date(item.stop) - new Date(item.start)) / 60000)));
    const breaks = allocateBreakMinutes(gross, day.breakMin);
    const round = record.roundToQuarter !== false;
    const timing = calculateExportTiming(segment.start, segment.stop, breaks[index], round);
    const customerId = mappingFor(data, segment.projectId || "")?.customerId || "";
    const dayDate = day.date || (day.start ? localDateKey(new Date(day.start)) : "");
    return [dayDate, segment.projectId || "", segment.projectName || "", segment.start, segment.stop, day.breakMin || 0, breaks[index], timing.durationMinutes, customerId, round ? 1 : 0, timing.apiStart.toISOString(), timing.apiEnd.toISOString()].join("|");
  }

  function renderAll() {
    renderConnection();
    renderProjectEditor();
    renderHours();
    renderHistory();
  }

  const TOKEN_SAVE_MESSAGES = Object.freeze({
    "RSP-001": "Paste a personal API token first.",
    "RSP-002": "The pasted API token contains spaces or is too long. Check that you copied the whole token; it has not been cleared.",
    "RSP-101": "Android secure storage could not be opened. Restart WorkClock and try again. Your token is still in the field.",
    "RSP-102": "WorkClock could not create a secure key on this device. Unlock your phone, restart WorkClock and try again.",
    "RSP-103": "The phone's saved security key is no longer valid. Disconnect Rompslomp, then enter your token again to create a new key.",
    "RSP-104": "Your phone needs to be unlocked before this token can be saved. Unlock it and try again.",
    "RSP-105": "Android could not use the saved security key. Restart your phone and try again.",
    "RSP-106": "WorkClock could not prepare secure encryption on this device. Restart WorkClock and try again.",
    "RSP-107": "WorkClock could not encrypt the token. Nothing was saved; please try again.",
    "RSP-108": "Android could not save the encrypted token to app storage. Check that your phone has enough free space and try again.",
    "RSP-109": "The token was saved, but WorkClock could not verify it. Please try saving it again; it has not been accepted.",
    "RSP-110": "The saved token could not be opened because its security key is missing or damaged. Disconnect Rompslomp and save the token again.",
    "RSP-199": "Something went wrong while saving the token. It has not been cleared; please try again."
  });

  function tokenSaveMessage(code) {
    const key = TOKEN_SAVE_MESSAGES[code] || TOKEN_SAVE_MESSAGES["RSP-199"];
    return `[${code || "RSP-199"}] ${t(key)}`;
  }

  function persistTokenInput(input, nativeBridge) {
    const token = String(input?.value || "").trim();
    if (!token) return { saved: false, code: "RSP-001" };
    if (token.length > 4096 || /\s/.test(token)) return { saved: false, code: "RSP-002" };
    let resultCode = "RSP-199";
    try {
      resultCode = String(nativeBridge?.rompslompSaveToken?.(token) || "RSP-199");
    } catch (_) {
      resultCode = "RSP-199";
    }
    if (resultCode !== "OK") return { saved: false, code: resultCode };
    // Never clear the only copy of a newly pasted key until Android confirms
    // that it has been durably stored and can decrypt it again.
    input.value = "";
    return { saved: true };
  }

  async function saveToken() {
    const input = $("#rompslompTokenInput");
    const result = persistTokenInput(input, bridge);
    if (!result.saved) {
      showMessage("#rompslompConnectionMessage", tokenSaveMessage(result.code), "bad");
      return;
    }
    connected = true;
    store.saveRompslomp({ companyId: "", companyName: "" });
    await connectAndLoad();
  }
  async function connectAndLoad() {
    try {
      await loadCompanies();
    } catch (error) {
      setConnectionBadge(t("Connection failed"), "error");
      showMessage("#rompslompConnectionMessage", `${t("Connection failed")}: ${error.message || error}`, "bad");
      renderConnection();
    }
  }
  async function exportSelected() {
    if (busy) return;
    const result = getEntries();
    const chosen = result.entries.filter(entry => selectedKeys.has(entry.key));
    if (!chosen.length) return showMessage("#rompslompHoursMessage", t("Select at least one hour to export."), "bad");
    const unlinked = chosen.filter(entry => !entry.mapped);
    if (unlinked.length) return showMessage("#rompslompHoursMessage", t("Link the selected WorkClock projects to Rompslomp customers before exporting."), "bad");
    busy = true;
    $("#rompslompExportSelected").disabled = true;
    $("#rompslompExportSelected").textContent = t("Exporting…");
    let completed = 0;
    try {
      for (const entry of chosen) {
        const start = new Date(entry.apiStart);
        const end = new Date(entry.apiEnd);
        const description = buildExportDescription(entry);
        const payload = { hour: {
          client_id: /^\d+$/.test(entry.customerId) ? Number(entry.customerId) : entry.customerId,
          project_id: null,
          date: entry.date,
          started_at: dateTimeForApi(start),
          ended_at: dateTimeForApi(end),
          description: description.slice(0, 255)
        }};
        const response = await apiRequest("POST", `/api/v1/companies/${encodeURIComponent(integration().companyId)}/hours`, payload);
        const remote = response.hour || {};
        if (remote.id == null) throw new Error(t("Rompslomp did not return an hour ID."));
        store.markHourExported(entry.key, {
          remoteId: String(remote.id), customerId: entry.customerId, customerName: entry.customerName,
          projectId: entry.projectId, projectName: entry.projectName, date: entry.date,
          durationMinutes: entry.durationMinutes, signature: entry.signature,
          exportedAt: new Date().toISOString(), actualStart: entry.actualStart, actualStop: entry.actualStop,
          breakMinutes: entry.breakMinutes, roundToQuarter: $("#rompslompRoundQuarter").checked
        });
        selectedKeys.delete(entry.key);
        completed++;
      }
      showMessage("#rompslompHoursMessage", t("Exported {count} hour records to Rompslomp.", { count: completed }), "good");
    } catch (error) {
      showMessage("#rompslompHoursMessage", t("Export stopped after {count} successful records: {error}", { count: completed, error: error.message || error }), "bad");
    } finally {
      busy = false;
      $("#rompslompExportSelected").textContent = t("Export selected hours");
      renderHours();
      renderHistory();
    }
  }

  function init() {
    if (!store) return;
    setDefaultWeekRange();
    $("#rompslompRoundQuarter").checked = integration().roundToQuarter !== false;
    connected = hasToken();
    renderAll();
    $("#rompslompSaveToken").addEventListener("click", saveToken);
    $("#rompslompTestConnection").addEventListener("click", connectAndLoad);
    $("#rompslompDisconnect").addEventListener("click", () => {
      try { bridge?.rompslompClearToken?.(); } catch (_) {}
      companies = [];
      customers = [];
      hasHoursScope = true;
      hasContactsScope = true;
      store.saveRompslomp({ companyId: "", companyName: "" });
      connected = false;
      renderAll();
      showMessage("#rompslompConnectionMessage", t("Rompslomp disconnected. Your project links and export history were kept."), "good");
    });
    $("#rompslompCompanySelect").addEventListener("change", async event => {
      const company = companies.find(item => String(item.id) === event.target.value);
      if (!company) return;
      try { await selectCompany(company, true); }
      catch (error) { showMessage("#rompslompConnectionMessage", error.message || String(error), "bad"); }
    });
    $("#rompslompProjectSelect").addEventListener("change", renderProjectEditor);
    $("#rompslompCustomerSelect").addEventListener("change", () => {
      $("#rompslompSaveMapping").disabled = !$("#rompslompProjectSelect").value || !$("#rompslompCustomerSelect").value || !connected || !hasContactsScope;
    });
    $("#rompslompSaveMapping").addEventListener("click", () => {
      const projectId = $("#rompslompProjectSelect").value;
      const customerId = $("#rompslompCustomerSelect").value;
      const customer = customers.find(item => item.id === customerId);
      if (!projectId || !customerId || !customer) return showMessage("#rompslompMappingMessage", t("Select a project and customer."), "bad");
      store.setProjectMapping(projectId, customerId, customer.name);
      renderAll();
      $("#rompslompProjectSelect").value = projectId;
      renderProjectEditor();
      showMessage("#rompslompMappingMessage", t("Project link saved."), "good");
    });
    $("#rompslompRemoveMapping").addEventListener("click", () => {
      const projectId = $("#rompslompProjectSelect").value;
      if (!projectId) return;
      store.setProjectMapping(projectId, "", "");
      renderAll();
      $("#rompslompProjectSelect").value = projectId;
      renderProjectEditor();
      showMessage("#rompslompMappingMessage", t("Project link removed."), "good");
    });
    $("#rompslompWeekFrom").addEventListener("change", () => { lastPeriodKey = ""; renderHours(); });
    $("#rompslompWeekTo").addEventListener("change", () => { lastPeriodKey = ""; renderHours(); });
    $("#rompslompThisWeek").addEventListener("click", () => setWeekRange(mondayOfWeek(new Date()), mondayOfWeek(new Date())));
    $("#rompslompPreviousWeek").addEventListener("click", () => shiftWeekRange(-1));
    $("#rompslompNextWeek").addEventListener("click", () => shiftWeekRange(1));
    $("#rompslompRoundQuarter").addEventListener("change", event => {
      store.saveRompslomp({ roundToQuarter: event.target.checked });
      lastPeriodKey = "";
      renderHours();
    });
    $("#rompslompHoursList").addEventListener("change", event => {
      const target = event.target;
      if (target.matches(".exportHourCheck")) {
        const key = target.dataset.hourKey;
        if (target.checked) selectedKeys.add(key); else selectedKeys.delete(key);
        renderHours();
      } else if (target.matches(".exportClientCheck")) {
        const groupKey = target.dataset.group;
        const result = getEntries();
        const group = result.groups.find(item => item.key === groupKey);
        if (group) group.entries.forEach(entry => target.checked ? selectedKeys.add(entry.key) : selectedKeys.delete(entry.key));
        renderHours();
      }
    });
    $("#rompslompExportSelected").addEventListener("click", exportSelected);
    $("#rompslompProjectsSection").addEventListener("toggle", () => { if ($("#rompslompProjectsSection").open) renderProjectEditor(); });
    $("#rompslompHoursSection").addEventListener("toggle", () => { if ($("#rompslompHoursSection").open) renderHours(); });
    $("#rompslompHistorySection").addEventListener("toggle", () => { if ($("#rompslompHistorySection").open) renderHistory(); });
    window.addEventListener("workclock-language-change", renderAll);
    window.__WorkClockExportUI = { refresh: renderAll };
    if (connected) connectAndLoad();
  }

  window.WorkClockRompslompMath = Object.freeze({ mondayOfWeek, isoWeekData, weekValue, weekStart, roundDateToQuarter, calculateExportTiming, buildExportDescription, segmentsWithDayExtra, allocateBreakMinutes, parentState, persistTokenInput, tokenSaveMessage, TOKEN_SAVE_MESSAGES });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
