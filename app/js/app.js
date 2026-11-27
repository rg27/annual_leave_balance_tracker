/* ---------------------------------------------------------------
   Annual Leave widget  (Zoho People)

   1. Finds the logged-in employee (Erecno).
   2. Reads the Annual Leave balance from the Leave "User Report" API.
   3. Reads the planned (approved + pending) annual leave from today until 31 Dec
      from the "Get Leave Record" API.
   4. Projects the balance to 31 Dec using the company rule:
        - 2 days are credited on the 1st of every month
        - at most 10 days carry over to the next year
   5. Shows: current balance, planned leave, estimated balance at 31 Dec,
      carry over, days that will expire, a month-by-month chart and the planned list.

   Needs a Zoho People Connection (see CONFIG.CONNECTION_NAME) with the scope
   ZOHOPEOPLE.leave.READ  (add ZOHOPEOPLE.forms.READ for the employee lookup fallback).
--------------------------------------------------------------- */
const CONFIG = {
    CONNECTION_NAME: "zohopeople_leave",   // name of the Connection created in Zoho People > Developer Space
    LEAVE_TYPE_RE: /annual/i,              // matches the leave type name, e.g. "Annual Leave"
    ACCRUAL_PER_MONTH: 2,                  // days credited on the 1st of each month
    CARRY_CAP: 10,                         // max days carried to next year
    // true  = the balance from Zoho People is already reduced by booked (approved + pending) future leave.
    // false = the balance does not include them, so planned leave is subtracted in the projection.
    BALANCE_ALREADY_DEDUCTS_PLANNED: true,
    EMPLOYEE_ERECNO_OVERRIDE: ""           // for testing only: force an employee record ID
};

const API_BASE = "https://people.zoho.com/people/api/v2/leavetracker";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const $ = (id) => document.getElementById(id);
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeParse = (t) => { try { return JSON.parse(String(t).trim()); } catch (e) { return null; } };
const fmt = (n) => (Math.round(n * 10) / 10).toString();
const pad = (n) => String(n).padStart(2, "0");
const toApiDate = (d) => `${pad(d.getDate())}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;
function parseApiDate(s) {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(s).trim());
    if (!m) return null;
    return new Date(Number(m[3]), MONTHS.findIndex(x => x.toLowerCase() === m[2].toLowerCase()), Number(m[1]));
}

const WARN_ICON = '<svg fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>';
const CHECK_ICON = '<svg fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>';

let isLoading = false;

/* ---------- Loader & toast ---------- */
function showLoader(text = "Loading...") {
    $("loader-text").textContent = text;
    const o = $("loader-overlay"); o.classList.remove("hidden"); o.setAttribute("aria-hidden", "false");
}
function hideLoader() {
    const o = $("loader-overlay"); o.classList.add("hidden"); o.setAttribute("aria-hidden", "true");
}
function showToast(message, type = "error", duration = 5000) {
    $("app-toast")?.remove();
    const toast = document.createElement("div");
    toast.id = "app-toast"; toast.className = `toast ${type}`;
    toast.innerHTML = `<div class="toast-progress" style="animation-duration:${duration}ms"></div><div class="toast-body"><div class="toast-icon-badge">${type === "success" ? CHECK_ICON : WARN_ICON}</div><div class="toast-content"><span class="toast-title">${type === "success" ? "Success" : "Action Required"}</span><span class="toast-text">${escapeHtml(message)}</span></div></div>`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), duration);
}

/* ---------- Reading API answers ---------- */
/* Answers can arrive as text or wrapped in other objects. Finds the first object that has the given key. */
function findWithKey(node, key, depth = 0) {
    if (!node || depth > 6) return null;
    if (typeof node === "string") { const p = safeParse(node); return p ? findWithKey(p, key, depth + 1) : null; }
    if (Array.isArray(node)) { for (const i of node) { const r = findWithKey(i, key, depth + 1); if (r) return r; } return null; }
    if (typeof node === "object") {
        if (key in node) return node;
        for (const v of Object.values(node)) { const r = findWithKey(v, key, depth + 1); if (r) return r; }
    }
    return null;
}
/* Finds the first value whose key matches the pattern */
function findByKey(node, re, depth = 0) {
    if (!node || typeof node !== "object" || depth > 5) return null;
    for (const [k, v] of Object.entries(node)) {
        if (re.test(k) && ["string", "number"].includes(typeof v) && String(v).trim()) return String(v).trim();
    }
    for (const v of Object.values(node)) { const r = findByKey(v, re, depth + 1); if (r) return r; }
    return null;
}

async function callPeople(path, apiParams) {
    const url = `${API_BASE}/${path}`;
    console.log("=== CALLING:", url, "===", apiParams);
    const res = await ZOHO.People.API.invokeUrl({
        url, connectiondetails: CONFIG.CONNECTION_NAME, method: "GET", apiParams
    });
    console.log("=== RESULT FOR:", path, "===", JSON.stringify(res, null, 2));
    return res;
}

/* ---------- Step 1: who is the employee ---------- */
async function resolveEmployee() {
    let user = null;
    try { user = await ZOHO.People.API.getCurrUserInfo(); console.log("Current user:", user); } catch (e) { console.warn("getCurrUserInfo failed:", e); }

    const name = user ? findByKey(user, /^(name|full.?name|display.?name|first.?name)$/i) : null;
    let erecno = CONFIG.EMPLOYEE_ERECNO_OVERRIDE || (user ? findByKey(user, /^(erecno|employee.?record.?id|zoho.?id|record.?id)$/i) : null);

    // Fallback: the record the widget is opened on (custom button / related list on the employee form)
    if (!erecno) {
        try { const r = await ZOHO.People.API.getRecord(); if (r) erecno = String(r); } catch (e) { /* not supported on dashboard widgets */ }
    }
    // Fallback: find the employee in the Employee form by email
    if (!erecno && user) {
        const email = findByKey(user, /^(email|email.?id|emailid|mail)$/i);
        if (email) {
            try {
                const list = await ZOHO.People.API.getBulkRecords({ formName: "employee", startIndex: 0, limit: 200 });
                const row = (Array.isArray(list) ? list : []).find(r => String(r.EmailID || r.Email || "").toLowerCase() === email.toLowerCase());
                if (row) erecno = String(row.Zoho_ID || row.recordId || "");
            } catch (e) { console.warn("Employee lookup failed:", e); }
        }
    }
    if (!erecno) throw new Error("Your employee record could not be identified. Ask the admin to check the widget settings.");
    return { erecno, name };
}

/* ---------- Step 2: balance ---------- */
async function loadBalance(erecno) {
    const res = await callPeople("reports/user", { employee: erecno });
    const data = findWithKey(res, "leavetypes");
    if (!data) throw new Error("The leave balance could not be read. Check the connection scope (ZOHOPEOPLE.leave.READ).");
    const type = data.leavetypes.find(t => CONFIG.LEAVE_TYPE_RE.test(t.leavetypeName || ""));
    if (!type) throw new Error("No annual leave type was found in your leave balance.");
    return { id: String(type.leavetypeID), name: type.leavetypeName, available: Number(type.available) || 0, taken: Math.abs(Number(type.taken) || 0) };
}

/* ---------- Step 3: planned leave (today until 31 Dec) ---------- */
async function loadPlanned(leaveTypeId, today, yearEnd) {
    const res = await callPeople("leaves/records", {
        from: toApiDate(today), to: toApiDate(yearEnd), dateFormat: "dd-MMM-yyyy", limit: 200, startIndex: 0,
        leavetype: JSON.stringify([leaveTypeId]),
        approvalStatus: JSON.stringify(["APPROVED", "PENDING"])
    });
    const body = findWithKey(res, "records");
    const records = body && body.records && typeof body.records === "object" ? Object.values(body.records) : [];
    const startDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());

    return records
        .filter(r => CONFIG.LEAVE_TYPE_RE.test(r.Leavetype || ""))
        .map(r => {
            const days = Object.entries(r.Days || {})
                .map(([d, v]) => ({ date: parseApiDate(d), count: Number(v.LeaveCount) || 0 }))
                .filter(x => x.date && x.date >= startDay && x.date <= yearEnd);
            return {
                from: parseApiDate(r.From), to: parseApiDate(r.To),
                status: /pending/i.test(r.ApprovalStatus || "") ? "pending" : "approved",
                days, total: days.reduce((n, x) => n + x.count, 0)
            };
        })
        .filter(r => r.total > 0 && r.from)
        .sort((a, b) => a.from - b.from);
}

/* ---------- Step 4: projection ---------- */
function project(balance, planned, today) {
    const plannedTotal = planned.reduce((n, p) => n + p.total, 0);
    const plannedByMonth = Array(12).fill(0);
    planned.forEach(p => p.days.forEach(d => { plannedByMonth[d.date.getMonth()] += d.count; }));

    // Balance before any planned leave is taken off
    let running = balance.available + (CONFIG.BALANCE_ALREADY_DEDUCTS_PLANNED ? plannedTotal : 0);
    const months = [];
    for (let m = today.getMonth(); m <= 11; m++) {
        const credit = m > today.getMonth() ? CONFIG.ACCRUAL_PER_MONTH : 0;   // credit arrives on the 1st
        running += credit - plannedByMonth[m];
        months.push({ month: m, balance: running, credit, planned: plannedByMonth[m] });
    }
    const creditsLeft = (11 - today.getMonth()) * CONFIG.ACCRUAL_PER_MONTH;
    const estimated = months[months.length - 1].balance;
    const carry = Math.max(0, Math.min(estimated, CONFIG.CARRY_CAP));
    const expiring = Math.max(0, estimated - CONFIG.CARRY_CAP);
    return {
        plannedTotal,
        approved: planned.filter(p => p.status === "approved").reduce((n, p) => n + p.total, 0),
        pending: planned.filter(p => p.status === "pending").reduce((n, p) => n + p.total, 0),
        creditsLeft, creditCount: 11 - today.getMonth(), months, estimated, carry, expiring
    };
}

/* ---------- Rendering ---------- */
function renderNotice(p, year) {
    const n = $("notice");
    n.classList.remove("hidden", "warn", "ok", "error");
    if (p.expiring > 0) {
        n.classList.add("warn");
        n.innerHTML = `${WARN_ICON}<span>${fmt(p.expiring)} ${p.expiring === 1 ? "day" : "days"} will expire on 31 Dec ${year}. Only ${CONFIG.CARRY_CAP} days carry over, so plan at least ${fmt(p.expiring)} more ${p.expiring === 1 ? "day" : "days"} before the year ends to keep them.</span>`;
    } else if (p.estimated < 0) {
        n.classList.add("error");
        n.innerHTML = `${WARN_ICON}<span>Your planned leave is more than your projected balance. You are short by ${fmt(-p.estimated)} ${-p.estimated === 1 ? "day" : "days"} on 31 Dec.</span>`;
    } else {
        n.classList.add("ok");
        n.innerHTML = `${CHECK_ICON}<span>All ${fmt(p.carry)} ${p.carry === 1 ? "day" : "days"} will carry over to ${year + 1}. You can still take up to ${fmt(Math.max(0, CONFIG.CARRY_CAP - p.estimated))} more days off than planned without losing any.</span>`;
    }
}

function renderStats(b, p, year) {
    const tile = (cls, label, value, sub) => `<div class="stat ${cls}"><p class="stat-label">${label}</p><p class="stat-value">${value}<small>days</small></p><p class="stat-sub">${sub}</p></div>`;
    $("stats").innerHTML =
        tile("", "Current balance", fmt(b.available), `Taken this year: ${fmt(b.taken)}`) +
        tile("", "Planned leave", fmt(p.plannedTotal), `${fmt(p.approved)} approved · ${fmt(p.pending)} pending`) +
        tile("", `Estimated on 31 Dec`, fmt(p.estimated), p.creditsLeft > 0 ? `Includes ${fmt(p.creditsLeft)} days still to be credited (${p.creditCount} × ${CONFIG.ACCRUAL_PER_MONTH})` : "No more credits this year") +
        tile("hero", `Carry over to ${year + 1}`, fmt(p.carry), `Maximum ${CONFIG.CARRY_CAP} days`);
}

function renderCarry(p) {
    const scale = Math.max(p.estimated, CONFIG.CARRY_CAP, 1);
    const capPct = (CONFIG.CARRY_CAP / scale) * 100;
    const carriedPct = (p.carry / scale) * 100;
    const lostPct = (p.expiring / scale) * 100;
    $("carry").innerHTML = `
        <div class="meter-wrap">
            <div class="cap-mark ${capPct > 80 ? "flip" : ""}" style="left:${capPct}%"><span>Limit ${CONFIG.CARRY_CAP}</span></div>
            <div class="meter" role="img" aria-label="${fmt(p.carry)} days carried, ${fmt(p.expiring)} days expiring">
                <div class="carried" style="width:${carriedPct}%"></div>
                <div class="lost" style="width:${lostPct}%"></div>
            </div>
        </div>
        <div class="legend">
            <span><i style="background:#10b981"></i>Carried over <b>${fmt(p.carry)}</b></span>
            <span><i style="background:#fcd34d"></i>Will expire <b>${fmt(p.expiring)}</b></span>
            <span>Estimated on 31 Dec <b>${fmt(p.estimated)}</b></span>
        </div>`;
}

function renderTimeline(p) {
    const max = Math.max(...p.months.map(m => m.balance), CONFIG.CARRY_CAP, 1) * 1.1;
    const capBottom = (CONFIG.CARRY_CAP / max) * 100;
    const last = p.months.length - 1;
    const cols = p.months.map((m, i) => {
        const h = Math.max(0, m.balance) / max * 100;
        return `<div class="col ${i === last ? "last" : ""} ${m.balance < 0 ? "neg" : ""}"><span class="col-val">${fmt(m.balance)}</span><div class="col-bar" style="height:${h}%"></div></div>`;
    }).join("");
    const axis = p.months.map((m, i) => {
        const bits = [];
        if (m.credit) bits.push(`<span class="plus">+${fmt(m.credit)}</span>`);
        if (m.planned) bits.push(`<span class="minus">−${fmt(m.planned)}</span>`);
        return `<div class="${i === last ? "last" : ""}"><span class="tag">${MONTHS[m.month]}</span>${bits.join(" ")}</div>`;
    }).join("");
    $("timeline").innerHTML = `
        <div class="chart"><div class="chart-cap" style="bottom:${capBottom}%"><span>Carry limit ${CONFIG.CARRY_CAP}</span></div>${cols}</div>
        <div class="axis">${axis}</div>
        <div class="legend"><span>Balance at the end of each month, after the 1st-of-month credit (<b>+</b>) and planned leave (<b>−</b>).</span></div>`;
}

function renderPlanned(planned, year) {
    const list = $("planned-list");
    if (!planned.length) {
        list.innerHTML = `<li class="empty">No annual leave planned for the rest of ${year}.</li>`;
        return;
    }
    list.innerHTML = planned.map(p => {
        const sameDay = p.from.getTime() === p.to.getTime();
        const range = sameDay ? `${p.from.getDate()} ${MONTHS[p.from.getMonth()]}` : `${p.from.getDate()} ${MONTHS[p.from.getMonth()]} to ${p.to.getDate()} ${MONTHS[p.to.getMonth()]}`;
        return `<li class="planned-item ${p.status}">
            <div class="date-badge"><b>${p.from.getDate()}</b><span>${MONTHS[p.from.getMonth()]}</span></div>
            <div class="planned-info"><p class="planned-name">${range}</p><p class="planned-meta">${fmt(p.total)} ${p.total === 1 ? "day" : "days"}</p></div>
            <span class="pill ${p.status}">${p.status === "pending" ? "Pending approval" : "Approved"}</span>
        </li>`;
    }).join("");
}

function renderRule() {
    $("rule-note").textContent =
        `Estimate based on ${CONFIG.ACCRUAL_PER_MONTH} days credited on the 1st of every month and a carry-over limit of ${CONFIG.CARRY_CAP} days. ` +
        `It updates when a leave request is approved, rejected or cancelled.`;
}

/* ---------- Load everything ---------- */
async function loadAll() {
    if (isLoading) return;
    isLoading = true; $("refresh-btn").disabled = true;
    showLoader("Loading your leave...");
    try {
        const today = new Date();
        const year = today.getFullYear();
        const yearEnd = new Date(year, 11, 31);

        const { erecno, name } = await resolveEmployee();
        if (name) { const g = $("user-greeting"); g.textContent = `Hello ${name}!`; g.classList.add("visible"); }

        const balance = await loadBalance(erecno);
        const planned = await loadPlanned(balance.id, today, yearEnd);
        const p = project(balance, planned, today);
        console.log("Projection:", { balance, planned, p });

        $("next-year").textContent = String(year + 1);
        renderNotice(p, year); renderStats(balance, p, year); renderCarry(p);
        renderTimeline(p); renderPlanned(planned, year); renderRule();
    } catch (err) {
        console.error("loadAll error:", err);
        showToast(err?.message || "The leave details could not be loaded. Check the console.", "error", 6000);
    } finally {
        hideLoader(); isLoading = false; $("refresh-btn").disabled = false;
    }
}

$("refresh-btn").addEventListener("click", loadAll);
ZOHO.embeddedApp.init().then(loadAll);