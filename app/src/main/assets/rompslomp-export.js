/* Rompslomp export calculations. No credentials or network access live in this file. */
(() => {
  "use strict";

  function dateKey(day) {
    if (day?.date) return String(day.date);
    if (!day?.start) return "";
    const date = new Date(day.start);
    const pad = n => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function localClock(value) {
    const date = new Date(value);
    return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  }

  function formatApiDateTime(value) {
    const date = new Date(value);
    const pad = n => String(n).padStart(2, "0");
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? "+" : "-";
    const abs = Math.abs(offset);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:00 ${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
  }

  function buildRows(history, mappings, exports, from, to) {
    const mappingByProject = new Map((mappings || []).map(item => [String(item.workClockProjectId), item]));
    const exportBySegment = new Map((exports || []).map(item => [String(item.segmentId), item]));
    const rows = [];

    for (const day of history || []) {
      if (day?.status !== "confirmed" || !day.start || !day.stop) continue;
      const date = dateKey(day);
      if (!date || (from && date < from) || (to && date > to)) continue;
      const dayMs = Math.max(1, new Date(day.stop).getTime() - new Date(day.start).getTime());
      const segments = Array.isArray(day.segments) ? day.segments : [];

      for (const segment of segments) {
        if (!segment?.id || !segment.start || !segment.stop) continue;
        const startMs = new Date(segment.start).getTime();
        const stopMs = new Date(segment.stop).getTime();
        if (!Number.isFinite(startMs) || !Number.isFinite(stopMs) || stopMs <= startMs) continue;
        const segmentMs = stopMs - startMs;
        const grossMinutes = Math.max(0, Math.floor(segmentMs / 60000));
        const pauseMinutes = Math.min(grossMinutes, Math.max(0, Math.round((Number(day.breakMin) || 0) * segmentMs / dayMs)));
        const netMinutes = Math.max(0, grossMinutes - pauseMinutes);
        if (!netMinutes) continue;

        const mapping = mappingByProject.get(String(segment.projectId || ""));
        const customerId = mapping?.customerId ? String(mapping.customerId) : "";
        const projectName = String(segment.projectName || "Unspecified project").trim();
        const fingerprint = JSON.stringify([
          String(day.id || ""), String(segment.id), date, segment.start, segment.stop,
          pauseMinutes, customerId, projectName
        ]);
        const previous = exportBySegment.get(String(segment.id)) || null;
        let status = "new";
        if (!customerId) status = "unmapped";
        else if (previous) {
          if (previous.status === "uncertain" || previous.status === "sending") status = "uncertain";
          else if (previous.hourId) status = previous.fingerprint === fingerprint ? "exported" : "update";
          else status = "new";
        }

        const netEnd = new Date(startMs + netMinutes * 60000);
        const startLabel = localClock(startMs);
        const stopLabel = localClock(stopMs);
        const description = pauseMinutes
          ? `${projectName} (${startLabel}–${stopLabel}; ${pauseMinutes} min break deducted)`
          : `${projectName} (${startLabel}–${stopLabel})`;

        rows.push({
          dayId: String(day.id || ""), segmentId: String(segment.id), date,
          projectId: String(segment.projectId || ""), projectName,
          customerId, customerName: String(mapping?.customerName || ""),
          start: segment.start, stop: segment.stop, netEnd: netEnd.toISOString(),
          grossMinutes, pauseMinutes, netMinutes, description, fingerprint,
          status, previous
        });
      }
    }

    rows.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.projectName.localeCompare(b.projectName));
    return rows;
  }

  function buildHourPayload(row) {
    return {
      hour: {
        client_id: Number(row.customerId),
        project_id: null,
        date: row.date,
        started_at: formatApiDateTime(row.start),
        ended_at: formatApiDateTime(row.netEnd),
        description: row.description
      }
    };
  }

  function buildHourPatchPayload(row) {
    const payload = buildHourPayload(row);
    // A user may have assigned a Rompslomp project after the original export.
    // Omitting project_id on PATCH preserves that assignment.
    delete payload.hour.project_id;
    return payload;
  }

  window.WorkClockRompslompExport = Object.freeze({ buildRows, buildHourPayload, buildHourPatchPayload, formatApiDateTime });
})();
