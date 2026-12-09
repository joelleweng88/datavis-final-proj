/* global d3 */

const ODDS_URLS = [
  "../data/senate_odds_history.json",
  "../data/house_odds_history.json",
];
const HEADLINE_URLS = [
  "../data/headlines.json",
];

const PARTY_COLOR = {
  D: "var(--dem)",
  R: "var(--rep)",
  I: "var(--ind)",
};

const parseTime = d3.isoParse;
const ET = "America/New_York";

/** YYYY-MM-DD in Eastern Time (matches the odds timestamps). */
function dayKeyET(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ET,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function etHour(date) {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: ET,
      hour: "numeric",
      hourCycle: "h23",
    }).format(date),
  );
}

/** UTC instant for 00:00 America/New_York on YYYY-MM-DD. */
function etMidnight(dayKey) {
  for (const off of ["-04:00", "-05:00"]) {
    const dt = new Date(`${dayKey}T00:00:00${off}`);
    if (Number.isNaN(dt.getTime())) continue;
    if (dayKeyET(dt) === dayKey && etHour(dt) === 0) return dt;
  }
  // Fallback: iterate offset so wall-clock midnight round-trips
  const [y, m, d] = dayKey.split("-").map(Number);
  let t = Date.UTC(y, m - 1, d, 5, 0, 0);
  for (let i = 0; i < 5; i += 1) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: ET,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(new Date(t))
        .filter((p) => p.type !== "literal")
        .map((p) => [p.type, p.value]),
    );
    const asUTC = Date.UTC(
      +parts.year,
      +parts.month - 1,
      +parts.day,
      +parts.hour,
      +parts.minute,
      +parts.second,
    );
    t = Date.UTC(y, m - 1, d, 0, 0, 0) - (asUTC - t);
  }
  return new Date(t);
}

function nextDayKey(dayKey) {
  const noonUtc = new Date(`${dayKey}T12:00:00Z`);
  noonUtc.setUTCDate(noonUtc.getUTCDate() + 1);
  return noonUtc.toISOString().slice(0, 10);
}

function dayBoundsET(dateOrKey) {
  const key = typeof dateOrKey === "string" ? dateOrKey : dayKeyET(dateOrKey);
  const start = etMidnight(key);
  const end = etMidnight(nextDayKey(key));
  return {
    key,
    start,
    end,
    mid: new Date((start.getTime() + end.getTime()) / 2),
  };
}

function dayLabelFormat(date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: ET,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function axisDayFormat(date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: ET,
    month: "short",
    day: "numeric",
  }).format(date);
}

const els = {
  raceSelect: document.querySelector("#race-select"),
  workspace: document.querySelector("#workspace"),
  chart: document.querySelector("#chart"),
  legend: document.querySelector("#legend"),
  windowLabel: document.querySelector("#window-label"),
  status: document.querySelector("#status"),
  tooltip: document.querySelector("#tooltip"),
  headlinesPanel: document.querySelector("#headlines-panel"),
  headlinesTitle: document.querySelector("#headlines-title"),
  headlinesQuery: document.querySelector("#headlines-query"),
  headlinesList: document.querySelector("#headlines-list"),
  headlinesEmpty: document.querySelector("#headlines-empty"),
  headlinesClose: document.querySelector("#headlines-close"),
};

const state = {
  points: [],
  races: [],
  silver: [],
  selected: null,
  selectedDay: null, // Date at local noon proxy; compared via day key
  headlines: null, // full payload races map
};

function partyColor(party) {
  return PARTY_COLOR[party] || "var(--other)";
}

function raceVolume(points) {
  return d3.max(points, (d) => d.market_volume || 0) || 0;
}

function buildRaceIndex(points) {
  const byState = d3.group(points, (d) => d.state);
  const races = [];

  for (const [name, rows] of byState) {
    if (!name) continue;
    const chamber = rows[0]?.race === "house" ? "house" : "senate";
    races.push({
      key: name,
      chamber,
      label: chamber === "house" ? `${name} House` : `${name} Senate`,
      volume: raceVolume(rows),
    });
  }

  races.sort((a, b) => {
    if (a.chamber !== b.chamber) return a.chamber === "senate" ? -1 : 1;
    return b.volume - a.volume || a.label.localeCompare(b.label);
  });
  return races;
}

function formatOdds(v) {
  return `${(v * 100).toFixed(1)}%`;
}

function formatWhen(date) {
  return d3.timeFormat("%a %b %-d, %-I:%M %p")(date);
}

function toDayKey(date) {
  return dayKeyET(date);
}

/** Snap any instant to that ET calendar day's midpoint. */
function calendarDay(date) {
  return dayBoundsET(date).mid;
}

function dayAnchor(day) {
  return dayBoundsET(day).mid;
}

function oddsForDay(series, day) {
  const { key, mid } = dayBoundsET(day);
  const anchor = mid.getTime();

  return series
    .map((s) => {
      const onDay = s.values.filter((pt) => toDayKey(pt.date) === key);
      let pt = null;
      if (onDay.length) {
        pt = onDay.reduce((best, cur) =>
          Math.abs(cur.date - anchor) < Math.abs(best.date - anchor) ? cur : best,
        );
      } else if (s.values.length) {
        // fall back to nearest overall point if that day has a gap
        pt = s.values.reduce((best, cur) =>
          Math.abs(cur.date - anchor) < Math.abs(best.date - anchor) ? cur : best,
        );
      }
      if (!pt) return null;
      return {
        politician: s.politician,
        party: s.party,
        odds: pt.odds,
        date: pt.date,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.odds - a.odds);
}

function setStatus(message, isError = false) {
  els.status.textContent = message || "";
  els.status.classList.toggle("error", Boolean(isError));
}

function populateDropdown(races, preferred = "Iowa") {
  els.raceSelect.innerHTML = "";
  for (const chamber of ["senate", "house"]) {
    const groupRaces = races.filter((r) => r.chamber === chamber);
    if (!groupRaces.length) continue;
    const group = document.createElement("optgroup");
    group.label = chamber === "house" ? "House" : "Senate";
    for (const race of groupRaces) {
      const opt = document.createElement("option");
      opt.value = race.key;
      opt.textContent = race.label;
      group.appendChild(opt);
    }
    els.raceSelect.appendChild(group);
  }
  const initial =
    races.find((r) => r.key === preferred && r.chamber === "senate") || races[0];
  if (initial) {
    els.raceSelect.value = initial.key;
    state.selected = initial.key;
  }
}

function renderLegend(series, { showSilver = false } = {}) {
  els.legend.innerHTML = "";
  for (const s of series) {
    const item = document.createElement("span");
    item.className = "legend-item";
    item.style.color = partyColor(s.party);
    item.innerHTML = `<span class="swatch"></span>Polymarket, ${s.politician}${
      s.party ? ` (${s.party})` : ""
    }`;
    els.legend.appendChild(item);
  }
  if (showSilver) {
    const item = document.createElement("span");
    item.className = "legend-item";
    item.style.color = "#6affad";
    item.innerHTML = `<span class="swatch"></span>Silver Bulletin (D)`;
    els.legend.appendChild(item);
  }
}

function seriesForRace(raceKey) {
  const rows = state.points.filter((d) => d.state === raceKey);
  const byCandidate = d3.group(rows, (d) => d.politician);

  return Array.from(byCandidate, ([politician, values]) => {
    const sorted = values
      .map((d) => ({
        ...d,
        date: parseTime(d.timestamp),
      }))
      .filter((d) => d.date && d.odds != null)
      .sort((a, b) => a.date - b.date);

    return {
      politician,
      party: sorted[0]?.party || null,
      values: sorted,
    };
  }).sort((a, b) => {
    const aLast = a.values.at(-1)?.odds ?? -1;
    const bLast = b.values.at(-1)?.odds ?? -1;
    return bLast - aLast;
  });
}

function hasHeadlines(raceKey) {
  return state.races.find((race) => race.key === raceKey)?.chamber === "senate";
}

function setHeadlinesOpen(open) {
  els.workspace.classList.toggle("is-open", open);
  els.headlinesPanel.setAttribute("aria-hidden", open ? "false" : "true");
}

function afterLayout(fn) {
  // Wait for CSS grid/slide transition so chart width is final
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      setTimeout(fn, 300);
    });
  });
}

function closeHeadlines() {
  state.selectedDay = null;
  setHeadlinesOpen(false);
  afterLayout(() => {
    if (state.selected) renderChart(state.selected);
  });
}

function showHeadlinesForDay(dayDate) {
  const raceKey = state.selected;
  if (!hasHeadlines(raceKey)) return;

  state.selectedDay = dayDate;
  const key = toDayKey(dayDate);
  const cell = state.headlines?.[raceKey]?.[key];
  const wasOpen = els.workspace.classList.contains("is-open");

  setHeadlinesOpen(true);
  const raceMeta = state.races.find((r) => r.key === raceKey);
  els.headlinesTitle.textContent = `${raceMeta?.label || raceKey} — ${dayLabelFormat(dayDate)}`;
  els.headlinesList.innerHTML = "";

  if (!cell || !(cell.headlines || []).length) {
    if (cell?.query) {
      els.headlinesQuery.textContent = `Search: ${cell.query}`;
      els.headlinesQuery.appendChild(document.createElement("br"));
    } else {
      els.headlinesQuery.textContent = "No pre-collected headlines for this day yet.";
    }
    els.headlinesEmpty.hidden = false;
    els.headlinesEmpty.textContent = state.headlines
      ? "No headlines found for this race/day (or still under the 4-item target)."
      : "Headlines data not loaded. Run: python collect_headlines.py";
  } else {
    els.headlinesEmpty.hidden = true;
    const chamberWord = raceMeta?.chamber === "house" ? "House" : "Senate";
    els.headlinesQuery.textContent = `\nSearch:\n\u00a0\u00a0\u00a0"${cell.query || `${chamberWord} ${raceKey}`}"`;
    els.headlinesQuery.appendChild(document.createElement("br"));

    for (const h of cell.headlines.slice(0, 5)) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = h.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = h.title;
      const src = document.createElement("span");
      src.className = "source";
      src.textContent = h.source || "News";
      li.appendChild(a);
      li.appendChild(src);
      els.headlinesList.appendChild(li);
    }
  }

  const redraw = () => renderChart(raceKey);
  if (wasOpen) redraw();
  else afterLayout(redraw);
}

function renderChart(raceKey, silver = state.silver) {
  const series = seriesForRace(raceKey);
  // will use last name of Dem politician as key to find
  // corresponding probability in silver_bulletin.csv
  const dem = series.find((s) => s.party === "D") || series[0];
  const d_lastname = (dem?.politician || "").split(" ").at(-1) || "";
  const silver_race = silver.filter((d) => d.d_name.includes(d_lastname));
  renderLegend(series, { showSilver: silver_race.length > 0 });

  els.chart.innerHTML = "";
  if (!series.length) {
    setStatus("No odds points for this race.");
    return;
  }
  setStatus("");

  const allPoints = series.flatMap((s) => s.values);
  const width = Math.max(280, els.chart.clientWidth || 640);
  const height = Math.max(200, els.chart.clientHeight || Math.round(width * 0.42));
  const margin = { top: 10, right: 14, bottom: 32, left: 40 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;

  // scaleTime + ET day bounds so the hover band matches axis calendar days
  const x = d3
    .scaleTime()
    .domain(d3.extent(allPoints, (d) => d.date))
    .range([0, innerWidth]);

  const y = d3.scaleLinear().domain([0, 1]).nice().range([innerHeight, 0]);

  const svg = d3
    .select(els.chart)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("role", "img")
    .attr(
      "aria-label",
      `Polymarket US odds over time for ${raceKey}`,
    );

  const g = svg
    .append("g")
    .attr("transform", `translate(${margin.left},${margin.top})`);

  g.append("g")
    .attr("class", "grid")
    .call(
      d3
        .axisLeft(y)
        .ticks(5)
        .tickSize(-innerWidth)
        .tickFormat(() => ""),
    );

  g.append("g")
    .attr("class", "axis")
    .attr("transform", `translate(0,${innerHeight})`)
    .call(
      d3
        .axisBottom(x)
        .ticks(width < 640 ? 4 : 7)
        .tickFormat(axisDayFormat),
    );

  g.append("g")
    .attr("class", "axis")
    .call(
      d3
        .axisLeft(y)
        .ticks(5)
        .tickFormat((d) => `${Math.round(d * 100)}%`),
    );

  const line = d3
    .line()
    .defined((d) => d.odds != null)
    .x((d) => x(d.date))
    .y((d) => y(d.odds))
    .curve(d3.curveMonotoneX);

  const s_dline = d3.line()
    .defined((d) => d.d_prob != null)
    .x((d) => x(d.date))
    .y((d) => y(d.d_prob))
    .curve(d3.curveMonotoneX);

  const s_rline = d3.line()
    .defined((d) => d.r_prob != null)
    .x((d) => x(d.date))
    .y((d) => y(d.r_prob))
    .curve(d3.curveMonotoneX);

  g.append("path")
    .datum(silver_race)
    .attr("class", "candidate-line")
    .attr("stroke", "#6adfff")
    .attr("d", s_dline);

   g.append("path")
    .datum(silver_race)
    .attr("class", "candidate-line")
    .attr("stroke", "#ff8a6a")
    .attr("d", s_rline);


  const lines = g.append("g").attr("class", "lines");

  lines
    .selectAll("path.candidate-line")
    .data(series)
    .join("path")
    .attr("class", "candidate-line")
    .attr("stroke", (d) => partyColor(d.party))
    .attr("d", (d) => line(d.values));

   

  lines
    .selectAll("g.dots")
    .data(series)
    .join("g")
    .attr("class", "dots")
    .attr("fill", (d) => partyColor(d.party))
    .selectAll("circle")
    .data((d) =>
      d.values.length
        ? [d.values[0], d.values[d.values.length - 1]].map((pt) => ({
            ...pt,
            politician: d.politician,
            party: d.party,
          }))
        : [],
    )
    .join("circle")
    .attr("class", "candidate-dot")
    .attr("r", 3.5)
    .attr("cx", (d) => x(d.date))
    .attr("cy", (d) => y(d.odds));

  const dayBand = g
    .append("rect")
    .attr("class", "day-band")
    .attr("y", 0)
    .attr("height", innerHeight)
    .style("opacity", 0);

  const guide = g
    .append("line")
    .attr("class", "guide-rule")
    .attr("y1", 0)
    .attr("y2", innerHeight)
    .style("opacity", 0);

  function placeGuide(day, { pinned = false } = {}) {
    const { start, end, mid } = dayBoundsET(day);
    const xPos = x(mid);
    const x0 = Math.max(0, x(start));
    const x1 = Math.min(innerWidth, x(end));

    if (x1 <= 0 || x0 >= innerWidth) {
      guide.style("opacity", 0);
      dayBand.style("opacity", 0);
      return null;
    }

    guide
      .attr("x1", Math.min(innerWidth, Math.max(0, xPos)))
      .attr("x2", Math.min(innerWidth, Math.max(0, xPos)))
      .classed("is-pinned", pinned)
      .style("opacity", 1);

    if (x1 > x0) {
      dayBand.attr("x", x0).attr("width", x1 - x0).style("opacity", 1);
    } else {
      dayBand.style("opacity", 0);
    }
    return xPos;
  }

  // Keep pinned day visible after redraws (e.g. race change / resize)
  if (state.selectedDay) {
    placeGuide(state.selectedDay, { pinned: true });
  }

  function showTooltip(event, day) {
    const rows = oddsForDay(series, day);
    if (!rows.length) return;
    const headlineCta = hasHeadlines(raceKey)
      ? '<div class="cta">Click to view news headlines</div>'
      : "";

    placeGuide(day, {
      pinned:
        state.selectedDay &&
        toDayKey(state.selectedDay) === toDayKey(day),
    });

    const partyOrder = { D: 0, R: 1, I: 2 };
    const polyRows = rows
      .slice()
      .sort(
        (a, b) =>
          (partyOrder[a.party] ?? 9) - (partyOrder[b.party] ?? 9),
      )
      .map((r) => {
        const label = r.party ? `Polymarket (${r.party})` : "Polymarket";
        return `
        <div class="row">
          <span class="name" style="color:${partyColor(r.party)}">
            <span class="dot"></span>${label}
          </span>
          <strong>${formatOdds(r.odds)}</strong>
        </div>`;
      })
      .join("");

    const dayKey = toDayKey(day);
    const silverOnDay = silver_race.filter((d) => toDayKey(d.date) === dayKey);
    let silverPt = null;
    if (silverOnDay.length) {
      const anchor = dayBoundsET(day).mid.getTime();
      silverPt = silverOnDay.reduce((best, cur) =>
        Math.abs(cur.date - anchor) < Math.abs(best.date - anchor) ? cur : best,
      );
    } else if (silver_race.length) {
      const anchor = dayBoundsET(day).mid.getTime();
      silverPt = silver_race.reduce((best, cur) =>
        Math.abs(cur.date - anchor) < Math.abs(best.date - anchor) ? cur : best,
      );
    }

    const silverRows = silverPt
      ? [
          silverPt.d_prob != null
            ? `
        <div class="row">
          <span class="name" style="color:#6affad">
            <span class="dot"></span>Silver Bulletin (D)
          </span>
          <strong>${formatOdds(silverPt.d_prob)}</strong>
        </div>`
            : "",
          silverPt.r_prob != null
            ? `
        <div class="row">
          <span class="name" style="color:#b388ff">
            <span class="dot"></span>Silver Bulletin (R)
          </span>
          <strong>${formatOdds(silverPt.r_prob)}</strong>
        </div>`
            : "",
        ].join("")
      : "";

    els.tooltip.innerHTML = `
      <div class="when">${dayLabelFormat(day)}</div>
      ${headlineCta}
      ${polyRows}
      ${silverRows}
    `;
    els.tooltip.classList.add("visible");

    const pad = 14;
    const tw = els.tooltip.offsetWidth || 200;
    const th = els.tooltip.offsetHeight || 80;
    let left = event.clientX + pad;
    let top = event.clientY - th - pad;
    if (left + tw > window.innerWidth - 8) left = event.clientX - tw - pad;
    if (top < 8) top = event.clientY + pad;
    els.tooltip.style.left = `${left}px`;
    els.tooltip.style.top = `${top}px`;
  }

  function hideTooltip() {
    els.tooltip.classList.remove("visible");
    if (state.selectedDay) {
      placeGuide(state.selectedDay, { pinned: true });
    } else {
      guide.style("opacity", 0);
      dayBand.style("opacity", 0);
    }
  }

  g.append("rect")
    .attr("class", "overlay")
    .attr("width", innerWidth)
    .attr("height", innerHeight)
    .on("mousemove", (event) => {
      const [mx] = d3.pointer(event);
      const day = calendarDay(x.invert(mx));
      showTooltip(event, day);
    })
    .on("mouseleave", hideTooltip)
    .on("click", (event) => {
      const [mx] = d3.pointer(event);
      const day = calendarDay(x.invert(mx));
      // pin using the same day/anchor as the hover guide
      placeGuide(day, { pinned: true });
      if (hasHeadlines(raceKey)) showHeadlinesForDay(day);
    });
}

function onResize() {
  if (state.selected) renderChart(state.selected);
}


async function main() {
  setStatus("Loading Polymarket US Senate odds…");
  try {
    const [oddsPayloads, headlinePayloads] = await Promise.all([
      Promise.all(ODDS_URLS.map((url) => d3.json(url).catch(() => null))),
      Promise.all(HEADLINE_URLS.map((url) => d3.json(url).catch(() => null))),
    ]);

    const oddsLoaded = oddsPayloads.filter(Boolean);
    if (!oddsLoaded.length) {
      throw new Error("No odds files loaded");
    }

    state.silver = await d3.csv("../data/silver_bulletin.csv", d=> ({
      date: parseTime(d.date),
      id: d.id,
      chamber: d.group,
      d_name: d.cand_D,
      r_name: d.cand_R,
      d_prob: +Math.round(10 * d.avg_D) / 1000,
      r_prob: +Math.round(10 * d.avg_R) / 1000,
    }));
    
  
  
    state.points = oddsLoaded.flatMap((payload) => payload.points || []);
    state.races = buildRaceIndex(state.points);
    state.headlines = {};
    for (const payload of headlinePayloads) {
      Object.assign(state.headlines, payload?.races || {});
    }
    if (!Object.keys(state.headlines).length) state.headlines = null;

    const payload = oddsLoaded[0];
    const start = payload.window?.start
      ? formatWhen(parseTime(payload.window.start))
      : "";
    const end = payload.window?.end
      ? formatWhen(parseTime(payload.window.end))
      : "";
    els.windowLabel.textContent = start && end ? `${start} → ${end}` : "";

    populateDropdown(state.races, "Iowa");
    // Defer first paint until flex layout gives #chart a real height
    requestAnimationFrame(() => renderChart(state.selected));

    if (!state.headlines) {
      setStatus(
        "Odds loaded. Headlines not found yet — run python collect_headlines.py",
      );
    }

    els.raceSelect.addEventListener("change", () => {
      state.selected = els.raceSelect.value;
      if (state.selectedDay) {
        if (hasHeadlines(state.selected)) {
          showHeadlinesForDay(state.selectedDay);
        } else {
          closeHeadlines();
        }
      } else {
        renderChart(state.selected);
      }
    });

    els.headlinesClose.addEventListener("click", closeHeadlines);
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeHeadlines();
    });

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(onResize, 150);
    });
  } catch (err) {
    console.error(err);
    setStatus(
      "Could not load data. Serve the repo over HTTP from the project root, then open /viz/.",
      true,
    );
  }
}

main();
