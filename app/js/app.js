/* ---------------------------------------------------------------
   Annual Leave widget (Zoho People)
--------------------------------------------------------------- */
const CONFIG = {
    CONNECTION_NAME: "peoplecf_2",
    LEAVE_TYPE_RE: /annual/i,
    CARRY_CAP: 10,
    REPORT_DATE_FORMATS: ["dd/MM/yyyy", "dd-MMM-yyyy", "yyyy-MM-dd"],
    V3_DATE_FORMATS: ["dd-MMM-yyyy", "dd/MM/yyyy", "yyyy-MM-dd"],
    ADMIN_ROLE_RE: /admin/i,
    MAX_EMPLOYEES: 1000,
    CACHE_MINUTES: 5,
    EMPLOYEE_ERECNO_OVERRIDE: ""
};

const WIDGET_VERSION = "v1.0.0";
const BUILD = "build 10";
const API_BASE = "https://people.zoho.com/people/api/v2/leavetracker";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const $ = id => document.getElementById(id);
const escapeHtml = s => String(s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
);

function quoteBigNumbers(text) {
    let out = "", i = 0, inString = false;

    while (i < text.length) {
        const c = text[i];

        if (inString) {
            out += c;
            if (c === "\\") {
                out += text[i + 1] || "";
                i += 2;
                continue;
            }
            if (c === '"') inString = false;
            i += 1;
            continue;
        }

        if (c === '"') {
            inString = true;
            out += c;
            i += 1;
            continue;
        }

        if (c === "-" || (c >= "0" && c <= "9")) {
            let j = i + 1;
            while (j < text.length && /[0-9eE+\-.]/.test(text[j])) j += 1;
            const token = text.slice(i, j);
            out += /^\d{16,}$/.test(token) ? `"${token}"` : token;
            i = j;
            continue;
        }

        out += c;
        i += 1;
    }

    return out;
}

const safeParse = text => {
    const value = String(text).trim();
    try {
        return JSON.parse(quoteBigNumbers(value));
    } catch (e) {
        try {
            return JSON.parse(value);
        } catch (e2) {
            return null;
        }
    }
};

const fmt = n => (Math.round(n * 10) / 10).toString();
const pad = n => String(n).padStart(2, "0");
const toApiDate = d => `${pad(d.getDate())}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;

function formatDate(d, pattern) {
    return pattern
        .replace("yyyy", String(d.getFullYear()))
        .replace("MMM", MONTHS[d.getMonth()])
        .replace("MM", pad(d.getMonth() + 1))
        .replace("dd", pad(d.getDate()));
}

const dateKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function parseApiDate(value) {
    if (value == null) return null;

    let text = String(value).trim();
    text = text.replace(/[T\s].*$/, "");

    let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
    if (m) {
        const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
        const date = new Date(y, mo - 1, d);
        return date.getFullYear() === y &&
               date.getMonth() === mo - 1 &&
               date.getDate() === d ? date : null;
    }

    m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(text);
    if (m) {
        const d = Number(m[1]);
        const mo = MONTHS.findIndex(x => x.toLowerCase() === m[2].toLowerCase());
        const y = Number(m[3]);
        if (mo < 0) return null;

        const date = new Date(y, mo, d);
        return date.getFullYear() === y &&
               date.getMonth() === mo &&
               date.getDate() === d ? date : null;
    }

    m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
    if (m) {
        const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
        const date = new Date(y, mo - 1, d);
        return date.getFullYear() === y &&
               date.getMonth() === mo - 1 &&
               date.getDate() === d ? date : null;
    }

    return null;
}

const WARN_ICON = '<svg fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>';
const CHECK_ICON = '<svg fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>';

let isLoading = false;
let v3Format = null;
let reportFormat = null;
const diag = {};

function showLoader(text = "Loading...") {
    $("loader-text").textContent = text;
    const overlay = $("loader-overlay");
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden", "false");
}

function hideLoader() {
    const overlay = $("loader-overlay");
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
}

function showToast(message, type = "error", duration = 6000) {
    $("app-toast")?.remove();

    const toast = document.createElement("div");
    toast.id = "app-toast";
    toast.className = `toast ${type}`;
    toast.innerHTML =
        `<div class="toast-progress" style="animation-duration:${duration}ms"></div>` +
        `<div class="toast-body">` +
            `<div class="toast-icon-badge">${type === "success" ? CHECK_ICON : WARN_ICON}</div>` +
            `<div class="toast-content">` +
                `<span class="toast-title">${type === "success" ? "Success" : "Action Required"}</span>` +
                `<span class="toast-text">${escapeHtml(message)}</span>` +
            `</div>` +
        `</div>`;

    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), duration);
}

function findWithKey(node, key, depth = 0) {
    if (!node || depth > 6) return null;

    if (typeof node === "string") {
        const parsed = safeParse(node);
        return parsed ? findWithKey(parsed, key, depth + 1) : null;
    }

    if (Array.isArray(node)) {
        for (const item of node) {
            const result = findWithKey(item, key, depth + 1);
            if (result) return result;
        }
        return null;
    }

    if (typeof node === "object") {
        if (key in node) return node;
        for (const value of Object.values(node)) {
            const result = findWithKey(value, key, depth + 1);
            if (result) return result;
        }
    }

    return null;
}

function findValueByKey(node, re, depth = 0) {
    if (!node || depth > 6) return null;

    if (typeof node === "string") {
        const parsed = safeParse(node);
        return parsed ? findValueByKey(parsed, re, depth + 1) : null;
    }

    if (Array.isArray(node)) {
        for (const item of node) {
            const result = findValueByKey(item, re, depth + 1);
            if (result) return result;
        }
        return null;
    }

    if (typeof node === "object") {
        for (const [key, value] of Object.entries(node)) {
            if (re.test(key) && value) return value;
        }
        for (const value of Object.values(node)) {
            const result = findValueByKey(value, re, depth + 1);
            if (result) return result;
        }
    }

    return null;
}

function findByKey(node, re, depth = 0) {
    if (!node || typeof node !== "object" || depth > 5) return null;

    for (const [key, value] of Object.entries(node)) {
        if (re.test(key) && ["string", "number"].includes(typeof value) && String(value).trim()) {
            return String(value).trim();
        }
    }

    for (const value of Object.values(node)) {
        const result = findByKey(value, re, depth + 1);
        if (result) return result;
    }

    return null;
}

const snippet = x => {
    try {
        const text = typeof x === "string" ? x : JSON.stringify(x);

        if (/<title>|<html/i.test(text)) {
            const plain = text
                .replace(/<style[\s\S]*?<\/style>/gi, " ")
                .replace(/<[^>]+>/g, " ")
                .replace(/\s+/g, " ")
                .trim();
            return `HTML error page: ${plain}`.slice(0, 300);
        }

        return text.slice(0, 300);
    } catch (e) {
        return String(x).slice(0, 300);
    }
};

function normalize(value, depth = 0) {
    if (depth > 4) return value;

    if (typeof value === "string") {
        const parsed = safeParse(value);
        return parsed !== null && typeof parsed === "object"
            ? normalize(parsed, depth + 1)
            : value;
    }

    if (Array.isArray(value)) {
        return value.length ? normalize(value[0], depth + 1) : null;
    }

    return value;
}

const callTimes = [];

async function throttle() {
    for (;;) {
        const now = Date.now();

        while (callTimes.length && now - callTimes[0] > 60000) {
            callTimes.shift();
        }

        if (callTimes.length < 26) break;

        const wait = 60000 - (now - callTimes[0]) + 50;
        showLoader(`Waiting for the Zoho API limit (${Math.ceil(wait / 1000)}s)...`);
        await new Promise(resolve => setTimeout(resolve, Math.min(wait, 1000)));
    }

    callTimes.push(Date.now());
}

async function callPeople(path, apiParams) {
    await throttle();

    const url = /^https?:/.test(path) ? path : `${API_BASE}/${path}`;
    let response;

    try {
        const request = {
            url,
            connectiondetails: CONFIG.CONNECTION_NAME,
            method: "GET"
        };

        if (apiParams && Object.keys(apiParams).length) {
            request.apiParams = Object.fromEntries(
                Object.entries(apiParams).map(([key, value]) => [key, String(value)])
            );
        }

        response = await ZOHO.People.API.invokeUrl(request);
    } catch (e) {
        const what = String(url).replace(/^https?:\/\/[^/]+\/(people\/)?api\//, "");
        console.error(`invokeUrl rejected for ${what}:`, e, apiParams ? Object.keys(apiParams) : "");
        throw new Error(`The request to Zoho People (${what}) failed: ${snippet(e?.message || e)}`);
    }

    return response;
}

async function callReport(path, makeParams, isGood) {
    const formats = reportFormat ? [reportFormat] : CONFIG.REPORT_DATE_FORMATS;
    let response = null;

    for (const format of formats) {
        response = await callPeople(path, makeParams(format));

        if (isGood(response)) {
            reportFormat = format;
            return response;
        }

        console.warn(`${path}: no usable answer with date format ${format}.`);
    }

    return response;
}

async function resolveEmployee() {
    let user = null;

    try {
        user = normalize(await ZOHO.People.API.getCurrUserInfo());
    } catch (e) {
        console.warn("getCurrUserInfo failed:", e);
    }

    const name = user
        ? findByKey(user, /^(name|full.?name|display.?name|first.?name)$/i)
        : null;

    let erecno =
        CONFIG.EMPLOYEE_ERECNO_OVERRIDE ||
        (user
            ? (
                findByKey(user, /^(usererec|erecno|employee.?record.?id|zoho.?id|record.?id)$/i) ||
                findByKey(user, /erec/i)
            )
            : null);

    if (!erecno) {
        try {
            const record = await ZOHO.People.API.getRecord();
            if (record) erecno = String(record);
        } catch (e) {
            // Not supported on web tabs.
        }
    }

    if (!erecno && user) {
        const email = findByKey(
            user,
            /^(email|email.?id|emailid|mail|email.?address|email.?alias)$/i
        );

        if (email) {
            try {
                const response = await callPeople(
                    "https://people.zoho.com/people/api/forms/employee/getRecords",
                    {
                        searchColumn: "EMPLOYEEMAILALIAS",
                        searchValue: email
                    }
                );
                erecno = findByKey(response, /^(zoho.?id|erecno)$/i);
            } catch (e) {
                console.warn("Employee lookup by email failed:", e);
            }
        }
    }

    if (!erecno) {
        const keys = user && typeof user === "object"
            ? Object.keys(user).slice(0, 12).join(", ")
            : "none";
        throw new Error(
            `Your employee record could not be identified (${WIDGET_VERSION}; user info: ${typeof user}; keys: ${keys}).`
        );
    }

    return {
        erecno: String(erecno),
        name: name || "",
        empId: user ? (findByKey(user, /^emp.?id$/i) || "") : "",
        roleName: user ? (findByKey(user, /^role.?name$/i) || "") : "",
        locId: user ? (findByKey(user, /^loc.?id$/i) || "") : ""
    };
}

async function loadBalanceAt(erecno, date) {
    const isGood = response =>
        Array.isArray(findValueByKey(response, /^leave.?types$/i));

    const response = await callReport(
        "reports/user",
        format => ({
            employee: erecno,
            to: formatDate(date, format)
        }),
        isGood
    );

    const list = findValueByKey(response, /^leave.?types$/i);

    if (!Array.isArray(list)) {
        throw new Error(`The leave balance could not be read. Zoho answered: ${snippet(response)}`);
    }

    const type = list.find(item =>
        CONFIG.LEAVE_TYPE_RE.test(item.leavetypeName || "")
    );

    if (!type) {
        throw new Error(
            `No annual leave type was found. Your leave types are: ${list.map(item => item.leavetypeName).join(", ")}`
        );
    }

    return {
        name: type.leavetypeName,
        available: Number(type.available) || 0,
        taken: Math.abs(Number(type.taken) || 0)
    };
}

const V3 = "https://people.zoho.com/people/api/v3/leave-tracker/";
let v3Brackets = null;
let employeeFilterRefused = false;
let allRowsCache = null;

async function callV3(path, makeParams, styles = ["plain"]) {
    const order = [
        ...new Set([
            styles.includes(v3Brackets) ? v3Brackets : null,
            ...styles
        ].filter(Boolean))
    ];

    const formats = [...new Set([v3Format, ...CONFIG.V3_DATE_FORMATS].filter(Boolean))];
    diag.attempts = diag.attempts || [];

    let response = null;

    for (const style of order) {
        for (const format of formats) {
            const params = makeParams(format);
            const sent = style === "encoded"
                ? Object.fromEntries(
                    Object.entries(params).map(([key, value]) => [key, encodeURIComponent(value)])
                )
                : params;

            response = await callPeople(V3 + path, sent);

            const body = findWithKey(response, "data");
            const ok = !!(body && Array.isArray(body.data));

            diag.attempts.push(
                `${path} | ${style} | ${format} -> ${
                    ok ? `ok, ${body.data.length} rows` : snippet(response)
                }`
            );

            if (ok) {
                v3Format = format;
                if (styles.length > 1) v3Brackets = style;
                return body.data;
            }

            if (
                /<title>|<html|REQUIRED_FIELD_MISSING/i.test(
                    typeof response === "string" ? response : JSON.stringify(response)
                )
            ) {
                break;
            }
        }
    }

    throw new Error(`Zoho answered: ${snippet(response)}`);
}

async function allPages(makeParams, styles) {
    const all = [];
    const seen = new Set();
    let offset = 1;

    for (let guard = 0; guard < 60; guard += 1) {
        const page = await callV3(
            "leaves",
            format => ({ ...makeParams(format), offset, limit: 100 }),
            styles
        );

        const fresh = page.filter(row => {
            const key = row.leave_id !== undefined
                ? String(row.leave_id)
                : JSON.stringify([
                    row.employee,
                    row.from_date,
                    row.to_date,
                    row.leave_type
                ]);

            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });

        all.push(...fresh);
        if (!page.length || !fresh.length) break;
        offset += page.length;
    }

    return all;
}

async function v2Rows(dataSelect, yearStart, yearEnd) {
    const out = [];

    for (let start = 0; start < 2000; start += 200) {
        const response = await callPeople("leaves/records", {
            from: toApiDate(yearStart),
            to: toApiDate(yearEnd),
            dateFormat: "dd-MMM-yyyy",
            startIndex: start,
            limit: 200,
            ...(dataSelect ? { dataSelect } : {})
        });

        const body = findWithKey(response, "records");

        if (!body || !body.records || typeof body.records !== "object") {
            diag.attempts.push(`v2 leaves/records -> ${snippet(response)}`);
            if (!out.length) throw new Error(`Zoho answered: ${snippet(response)}`);
            break;
        }

        const page = Object.values(body.records);

        diag.attempts.push(
            `v2 leaves/records (start ${start}${dataSelect ? `, ${dataSelect}` : ", own leave"}) -> ok, ${page.length} rows`
        );

        page.forEach(row => {
            out.push({
                from_date: row.From,
                to_date: row.To,
                leave_type: { name: row.Leavetype },
                approval_status: row.ApprovalStatus,
                days: Object.fromEntries(
                    Object.entries(row.Days || {}).map(([date, value]) => [
                        date,
                        { leave_count: value.LeaveCount }
                    ])
                ),
                employee: {
                    zoho_id: String(row["Employee.ID"] === undefined ? "" : row["Employee.ID"]),
                    name: row.Employee
                }
            });
        });

        if (page.length < 200) break;
    }

    return out;
}

/* ---------------------------------------------------------------
   Leave requests of ONE employee.

   Why every route is filtered by employee ID:
   the Connection decides whose permissions Zoho uses. If it runs on an
   admin's credentials, "MINE" means the ADMIN's leave, not the leave of
   the person who opened the widget. So the widget asks for everything the
   Connection may see and keeps only the rows that carry this employee's ID.
   It never shows rows of somebody else.
--------------------------------------------------------------- */
async function fetchLeaveRows(erecno, yearStart, yearEnd) {
    const base = format => ({
        from_date: formatDate(yearStart, format),
        to_date: formatDate(yearEnd, format),
        approval_status: "ALL"
    });

    const isOwn = !!me && String(erecno) === String(me.erecno);
    const admin = CONFIG.ADMIN_ROLE_RE.test((me && me.roleName) || "");

    /* Keeps only this employee's rows: by exact ID, then by name.
       trustIfUnknown: a route that is already limited to one person (MINE, own leave) is accepted
       when the rows carry no employee information at all. */
    const only = (rows, trustIfUnknown = false) => {
        const hasWho = rows.some(row =>
            row.employee && (row.employee.zoho_id || row.employee.name)
        );

        if (!hasWho && rows.length) {
            diag.attempts.push(
                `${rows.length} leave requests loaded without employee information` +
                (trustIfUnknown ? ", accepted" : ", ignored")
            );
            return trustIfUnknown ? rows : [];
        }

        const byId = rows.filter(row =>
            row.employee && String(row.employee.zoho_id) === String(erecno)
        );

        if (byId.length || !rows.length) {
            diag.attempts.push(
                `${rows.length} leave requests loaded, ${byId.length} belong to this employee (matched by ID)`
            );
            return byId;
        }

        const targetName = nameOf(erecno).trim().toLowerCase();
        const byName = rows.filter(row =>
            row.employee &&
            String(row.employee.name || "").trim().toLowerCase() === targetName
        );

        diag.attempts.push(
            `${rows.length} leave requests loaded, none matched by ID, ${byName.length} matched by name "${nameOf(erecno)}"`
        );
        return byName;
    };

    /* Everything the Connection may see for a data_select scope, cached for a few minutes. */
    const visibleRows = async scope => {
        const fresh =
            allRowsCache &&
            allRowsCache.scope === scope &&
            allRowsCache.year === yearStart.getFullYear() &&
            Date.now() - allRowsCache.t < CONFIG.CACHE_MINUTES * 60000;

        if (fresh) return allRowsCache.rows;

        const rows = await allPages(format => ({ ...base(format), data_select: scope }));
        allRowsCache = {
            t: Date.now(),
            year: yearStart.getFullYear(),
            scope,
            rows
        };
        return rows;
    };

    /* ---------- Own leave (admins and normal employees) ---------- */
    if (isOwn) {
        let answered = false;       // true once one route has really answered, even with no leave for this employee

        // 1) ALL = "all applicable data" for the account the Connection uses. Keep only my rows.
        try {
            const mine = only(await visibleRows("ALL"));
            answered = true;
            if (mine.length) return mine;
            diag.attempts.push("ALL returned no leave for this employee; trying MINE.");
        } catch (error) {
            console.warn("ALL request failed for own leave; trying MINE:", error);
        }

        // 2) MINE. Rows of somebody else are dropped (that happens when the Connection runs as another user).
        try {
            const rows = await allPages(format => ({ ...base(format), data_select: "MINE" }));
            const mine = only(rows, true);
            answered = true;
            if (mine.length || !rows.length) return mine;
            diag.attempts.push("MINE returned leave of somebody else (the Connection may run as another user); trying the older API.");
        } catch (error) {
            console.warn("MINE request failed; trying the older leave records API:", error);
        }

        // 3) The older leave records API, again keeping only my rows.
        try {
            return only(await v2Rows(null, yearStart, yearEnd), true);
        } catch (error) {
            if (answered) return [];        // an earlier route answered: there is simply no leave to show
            throw error;
        }
    }

    /* ---------- Another employee (admin or manager picked someone in the list) ---------- */
    if (!employeeFilterRefused) {
        try {
            const rows = await allPages(
                format => ({
                    ...base(format),
                    employee_zoho_ids: `[${erecno}]`
                }),
                ["encoded", "plain"]
            );
            return only(rows);
        } catch (error) {
            employeeFilterRefused = true;
            console.warn("Employee filter was refused; loading the permitted employee list:", error);
        }
    }

    const scopes = admin ? ["ALL"] : ["ALL", "SUBORDINATES"];

    for (const scope of scopes) {
        try {
            const mine = only(await visibleRows(scope));
            if (mine.length || scope === scopes[scopes.length - 1]) return mine;
        } catch (error) {
            console.warn(`v3 ${scope} list failed:`, error);
        }
    }

    console.warn("v3 lists failed; trying the older leave records API.");
    return only(await v2Rows(admin ? "ALL" : "SUB", yearStart, yearEnd));
}

async function loadHolidays(locId, yearStart, yearEnd) {
    const rows = await callV3(
        "holidays",
        format => ({
            from_date: formatDate(yearStart, format),
            to_date: formatDate(yearEnd, format),
            offset: 1,
            limit: 100
        })
    );

    const map = new Map();

    rows.forEach(holiday => {
        if (Number(holiday.is_restricted_holiday)) return;

        const locations =
            (holiday.applicability && holiday.applicability.locations) || [];

        if (
            locId &&
            locations.length &&
            !locations.some(location => String(location.id) === String(locId))
        ) {
            return;
        }

        Object.entries(holiday.days || {}).forEach(([date, value]) => {
            const dt = parseApiDate(date);
            if (dt) {
                map.set(
                    dateKey(dt),
                    Math.max(
                        map.get(dateKey(dt)) || 0,
                        Number(value.holiday_count) || 0
                    )
                );
            }
        });
    });

    diag.holidays =
        `${rows.length} received, ${map.size} holiday days apply ` +
        `(location ${locId || "unknown, all holidays used"})`;

    return map;
}

async function loadPlanned(erecno, locId, today, yearEnd) {
    const yearStart = new Date(today.getFullYear(), 0, 1);
    const startDay = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate()
    );

    let rows;

    try {
        rows = await fetchLeaveRows(erecno, yearStart, yearEnd);
    } catch (error) {
        diag.records = `failed. ${error.message}`;

        if (meIsAdmin) {
            try {
                const components = await ZOHO.People.API.getFormComponents({
                    formName: "leave"
                });

                diag.leaveForm =
                    `fields of the leave form: ${
                        Array.isArray(components)
                            ? components.map(component => component.labelname).join(", ")
                            : snippet(components)
                    }`;
            } catch (formError) {
                diag.leaveForm =
                    `could not be read: ${snippet((formError && formError.message) || formError)}`;
            }
        }

        throw error;
    }

    const getTypeName = row => {
        const value =
            row.leave_type ??
            row.leaveType ??
            row.leave_type_name ??
            row.Leavetype;

        if (typeof value === "object" && value !== null) {
            return String(value.name ?? value.label ?? value.value ?? "");
        }

        return String(value || "");
    };

    const getStatus = row => {
        const value =
            row.approval_status ??
            row.approvalStatus ??
            row.status ??
            row.ApprovalStatus;

        if (typeof value === "object" && value !== null) {
            return String(value.name ?? value.label ?? value.value ?? "");
        }

        return String(value || "");
    };

    const getDate = (row, keys) => {
        for (const key of keys) {
            if (row[key] !== undefined && row[key] !== null) {
                const date = parseApiDate(row[key]);
                if (date) return date;
            }
        }
        return null;
    };

    const annual = rows.filter(row =>
        CONFIG.LEAVE_TYPE_RE.test(getTypeName(row))
    );

    const active = annual.filter(row => {
        const status = getStatus(row);
        return /approved|pending/i.test(status) &&
               !/cancel|reject/i.test(status);
    });

    diag.records =
        `${rows.length} received, ${annual.length} annual leave, ` +
        `${active.length} approved or pending`;

    const needHolidays = active.some(row => {
        const to = getDate(row, ["to_date", "toDate", "end_date", "endDate", "To"]);
        return !!to && to >= startDay;
    });

    let holidays = new Map();

    if (needHolidays) {
        try {
            holidays = await loadHolidays(locId, yearStart, yearEnd);
        } catch (error) {
            console.warn("Holidays could not be loaded:", error);
            diag.holidays =
                `failed, so no holidays were taken off. ${error.message}`;
        }
    }

    const list = active
        .map(row => {
            const from = getDate(row, [
                "from_date", "fromDate", "start_date", "startDate", "From"
            ]);
            const to = getDate(row, [
                "to_date", "toDate", "end_date", "endDate", "To"
            ]);

            let left = 0, total = 0, skipped = 0;

            const rawDays =
                row.days ??
                row.leave_days ??
                row.leaveDays ??
                row.Days;

            if (rawDays && typeof rawDays === "object") {
                for (const [dateText, value] of Object.entries(rawDays)) {
                    const date = parseApiDate(dateText);

                    if (!date || date < yearStart || date > yearEnd) continue;

                    const count =
                        Number(
                            value?.leave_count ??
                            value?.LeaveCount ??
                            value?.count ??
                            value
                        ) || 0;

                    const holiday = holidays.get(dateKey(date)) || 0;
                    const effective = Math.max(0, count - holiday);

                    total += effective;

                    if (date >= startDay) {
                        left += effective;
                        if (count > 0 && holiday > 0) skipped += 1;
                    }
                }
            }

            const status = /pending/i.test(getStatus(row))
                ? "pending"
                : "approved";

            return {
                from,
                to,
                left,
                total,
                skipped,
                status,
                started: !!from && from < startDay
            };
        })
        .filter(request =>
            request.from &&
            request.to &&
            request.to >= startDay &&
            request.from <= yearEnd
        )
        .sort((a, b) => a.from - b.from);

    diag.records += `, ${list.length} current or upcoming this year`;
    return list;
}

function project(months, planned) {
    const estimated = months[months.length - 1].balance;

    const totalForStatus = status =>
        planned
            .filter(item => item.status === status)
            .reduce((total, item) => total + item.left, 0);

    return {
        plannedTotal: planned.reduce(
            (total, item) => total + item.left,
            0
        ),
        approvedTotal: totalForStatus("approved"),
        pendingTotal: totalForStatus("pending"),
        plannedNote: "Days still ahead this year, holidays excluded",
        months,
        estimated,
        carry: Math.min(estimated, CONFIG.CARRY_CAP),      // a negative balance carries over as it is
        expiring: Math.max(0, estimated - CONFIG.CARRY_CAP)
    };
}

function renderNotice(p, year, who = "Your") {
    const notice = $("notice");
    notice.classList.remove("hidden", "warn", "ok", "error");

    if (p.expiring > 0) {
        notice.classList.add("warn");
        notice.innerHTML =
            `${WARN_ICON}<span>${fmt(p.expiring)} ${p.expiring === 1 ? "day" : "days"} ` +
            `will expire on 31 Dec ${year}. Only ${CONFIG.CARRY_CAP} days carry over, ` +
            `so plan at least ${fmt(p.expiring)} more ${p.expiring === 1 ? "day" : "days"} ` +
            `before the year ends to keep them.</span>`;
    } else if (p.estimated < 0) {
        notice.classList.add("error");
        notice.innerHTML =
            `${WARN_ICON}<span>${who} projected balance on 31 Dec is ${fmt(p.estimated)} days. ` +
            `This negative balance will carry over to ${year + 1}.</span>`;
    } else {
        notice.classList.add("ok");
        notice.innerHTML =
            `${CHECK_ICON}<span>All ${fmt(p.carry)} ${p.carry === 1 ? "day" : "days"} ` +
            `will carry over to ${year + 1}.</span>`;
    }
}

function renderStats(b, p, year) {
    const tile = (cls, label, value, sub) =>
        `<div class="stat ${cls}"><p class="stat-label">${label}</p>` +
        `<p class="stat-value">${value}<small>days</small></p>` +
        `<p class="stat-sub">${sub}</p></div>`;

    $("stats").innerHTML =
        tile("", "Current balance", fmt(b.available), "As of today") +
        tile(
            "",
            "Planned leave",
            fmt(p.plannedTotal),
            `${fmt(p.approvedTotal)} approved · ${fmt(p.pendingTotal)} pending`
        ) +
        tile("", "Estimated on 31 Dec", fmt(p.estimated), "") +
        tile(
            p.carry < 0 ? "hero negative" : "hero",
            `Carry over to ${year + 1}`,
            fmt(p.carry),
            p.carry < 0 ? "Negative balance carries over" : `Maximum ${CONFIG.CARRY_CAP} days`
        );
}
function renderCarry(p) {
    const scale = Math.max(p.estimated, CONFIG.CARRY_CAP, 1);
    const capPct = (CONFIG.CARRY_CAP / scale) * 100;

    $("carry").innerHTML = `
        <div class="meter-wrap">
            <div class="cap-mark ${capPct > 80 ? "flip" : ""}" style="left:${capPct}%">
                <span>Limit ${CONFIG.CARRY_CAP}</span>
            </div>
            <div class="meter" role="img" aria-label="${fmt(p.carry)} days carried, ${fmt(p.expiring)} days expiring">
                <div class="carried" style="width:${(Math.max(0, p.carry) / scale) * 100}%"></div>
                <div class="lost" style="width:${(p.expiring / scale) * 100}%"></div>
            </div>
        </div>
        <div class="legend">
            <span><i style="background:${p.carry < 0 ? "#f43f5e" : "#10b981"}"></i>Carried over <b${p.carry < 0 ? ' style="color:#be123c"' : ""}>${fmt(p.carry)}</b></span>
            <span><i style="background:#fcd34d"></i>Will expire <b>${fmt(p.expiring)}</b></span>
            <span>Estimated on 31 Dec <b>${fmt(p.estimated)}</b></span>
            ${p.carry < 0 ? "<span>A negative balance carries over to next year.</span>" : ""}
        </div>`;
}

function renderTimeline(p) {
    const max =
        Math.max(
            ...p.months.map(m => m.balance),
            CONFIG.CARRY_CAP,
            1
        ) * 1.1;

    const last = p.months.length - 1;

    const cols = p.months.map((m, i) => {
        const h = Math.max(0, m.balance) / max * 100;

        return `<div class="col ${i === last ? "last" : ""} ${m.balance < 0 ? "neg" : ""}"
                    ${i === last ? 'aria-label="December year-end balance"' : ""}>
            <span class="col-val">${fmt(m.balance)}</span>
            <div class="col-bar" style="height:${h}%"></div>
        </div>`;
    }).join("");

    const axis = p.months.map((m, i) =>
        `<div class="${i === last ? "last" : ""}">
            <span class="tag">${i === last ? "31 Dec" : MONTHS[m.month]}</span>
        </div>`
    ).join("");

    const now = new Date();
    const nextCredit = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const nextCreditLabel = nextCredit.toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric"
    });


    $("timeline").innerHTML = `
        <div class="chart">
            <div class="chart-cap" style="bottom:${(CONFIG.CARRY_CAP / max) * 100}%">
                <span>Carry limit ${CONFIG.CARRY_CAP}</span>
            </div>
            ${cols}
        </div>
        <div class="axis">${axis}</div>
        <div class="legend">
            <span>Balance at the end of each month.</span>
        </div>
        <div class="accrual-note">
            <span class="accrual-plus">+2</span>
            <span>Monthly credit. Next credit: ${nextCreditLabel}.</span>
        </div>`;
}

function renderPlanned(planned, year, leaveError = "") {
    const list = $("planned-list");

    if (leaveError) {
        const who = me && viewing !== me.erecno
            ? `Leave requests for ${nameOf(viewing)}`
            : "Your leave requests";

        list.innerHTML =
            `<li class="empty error">${escapeHtml(
                `${who} could not be loaded. ${
                    meIsAdmin ? leaveError : "Please refresh, or ask your admin."
                }`
            )}</li>`;
        return;
    }

    if (!planned.length) {
        list.innerHTML = `<li class="empty">No current or upcoming annual leave in ${year}.</li>`;
        return;
    }

    const day = d => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    const plural = (n, word) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;

    list.innerHTML = planned.map(request => {
        const same = request.from.getTime() === request.to.getTime();

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const startDate = new Date(request.from);
        startDate.setHours(0, 0, 0, 0);

        const daysUntilStart = Math.max(
            0,
            Math.ceil((startDate - today) / 86400000)
        );

        const meta =
            (request.started
                ? `In progress · ${plural(request.left, "day")} left`
                : `Upcoming · starts in ${plural(daysUntilStart, "day")} · ${plural(request.total, "day")}`) +
            (request.skipped
                ? ` · ${plural(request.skipped, "holiday")} not counted`
                : "");

        return `
            <li class="planned-item ${request.status}">
                <div class="date-badge">
                    <b>${request.from.getDate()}</b>
                    <span>${MONTHS[request.from.getMonth()]}</span>
                </div>
                <div class="planned-info">
                    <p class="planned-name">${
                        same
                            ? day(request.from)
                            : `${day(request.from)} to ${day(request.to)}`
                    }</p>
                    <p class="planned-meta">${meta}</p>
                </div>
                <span class="pill ${request.status}">
                    ${request.status === "pending" ? "Pending approval" : "Approved"}
                </span>
            </li>`;
    }).join("");
}

function renderRule() {
    $("rule-note").textContent =
        `Balances come from Zoho People and update when a leave request is approved, ` +
        `rejected or cancelled. Up to ${CONFIG.CARRY_CAP} days carry over to the next year. ` +
        `(${WIDGET_VERSION}, ${BUILD})`;
}

/* ---------- Employee picker and access ---------- */
const EMPLOYEE_FORM_URL =
    "https://people.zoho.com/people/api/forms/employee/getRecords";

let me = null;
let people = [];
let accessLevel = "employee";
let viewing = null;
let meIsAdmin = false;
let peopleProblem = "";
let lastEmpRes = null;
let diagPeople = "";

const INACTIVE_RE =
    /terminat|resign|inactive|absconded|deceased|exited|retired|ex.?employee/i;

const cache = new Map();

const pick = (record, re) => {
    for (const [key, value] of Object.entries(record)) {
        if (
            re.test(key) &&
            ["string", "number"].includes(typeof value) &&
            String(value).trim()
        ) {
            return String(value).trim();
        }
    }
    return "";
};

function collectEmployees(node, out = [], depth = 0) {
    if (!node || depth > 7) return out;

    if (typeof node === "string") {
        const parsed = safeParse(node);
        if (parsed) collectEmployees(parsed, out, depth + 1);
        return out;
    }

    if (Array.isArray(node)) {
        node.forEach(item => collectEmployees(item, out, depth + 1));
        return out;
    }

    if (typeof node === "object") {
        let wrapped = false;

        for (const [key, value] of Object.entries(node)) {
            if (/^\d{12,}$/.test(key) && Array.isArray(value)) {
                value.forEach(record => {
                    if (record && typeof record === "object") {
                        out.push({ ...record, __id: key });
                    }
                });
                wrapped = true;
            }
        }

        if (wrapped) return out;

        const keys = Object.keys(node);
        if (
            keys.some(key => /^(zoho.?id|record.?id|erecno)$/i.test(key)) &&
            keys.some(key => /(first.?name|email|employee.?id)/i.test(key))
        ) {
            out.push(node);
            return out;
        }

        Object.values(node).forEach(value =>
            collectEmployees(value, out, depth + 1)
        );
    }

    return out;
}

const personOf = record => ({
    erecno: record.__id || pick(record, /^(zoho.?id|record.?id|erecno)$/i),
    name:
        [
            pick(record, /^first.?name$/i),
            pick(record, /^last.?name$/i)
        ].filter(Boolean).join(" ").trim() ||
        pick(record, /email/i) ||
        "Unknown",
    empId: pick(record, /^employee.?id$/i),
    status: pick(record, /^employee.?status$/i),
    locId: pick(record, /^location[._ ]?id$/i),
    managerId: pick(record, /^reporting.?to[._ ]?id$/i),
    managerName: pick(record, /^reporting.?to$/i),
    reportRefs: Object.entries(record)
        .filter(([key, value]) => /report/i.test(key) && value !== null && value !== undefined && typeof value !== "object" && String(value).trim())
        .map(([, value]) => String(value).trim())
});

/* Names are compared as a set of words, so "Jane Doe", "Doe Jane" and "Doe, Jane" are the same person. */
const nameKey = text => String(text || "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .sort()
    .join(" ");

const reportsToMe = person => {
    const myName = nameKey(me.name);

    return !!(
        (person.managerId && person.managerId === me.erecno) ||
        (person.reportRefs || []).some(ref =>
            ref === me.erecno ||
            (me.empId && ref.includes(me.empId)) ||
            (myName && nameKey(ref) === myName)
        )
    );
};

async function callEmployees(params) {
    lastEmpRes = await callPeople(EMPLOYEE_FORM_URL, params);

    return lastEmpRes;
}

async function loadPeople() {
    const isAdmin = CONFIG.ADMIN_ROLE_RE.test(me.roleName || "");
    meIsAdmin = isAdmin;
    peopleProblem = "";

    let list = [];

    try {
        if (isAdmin) {
            for (let start = 1; start <= CONFIG.MAX_EMPLOYEES; start += 200) {
                const batch = collectEmployees(
                    await callEmployees({ sIndex: start, limit: 200 })
                ).map(personOf);

                list.push(...batch);
                if (batch.length < 200) break;
            }
        } else {
            // A manager is anyone that other employees report to. Read the list the Connection may see
            // and keep only the people whose "Reporting To" is this user.
            const everyone = [];

            for (let start = 1; start <= CONFIG.MAX_EMPLOYEES; start += 200) {
                const batch = collectEmployees(
                    await callEmployees({ sIndex: start, limit: 200 })
                ).map(personOf);

                everyone.push(...batch);
                if (batch.length < 200) break;
            }

            list = everyone.filter(reportsToMe);

            console.info("Manager check:", {
                me: { name: me.name, erecno: me.erecno, empId: me.empId },
                employeesReceived: everyone.length,
                withAReportingField: everyone.filter(person => person.reportRefs.length).length,
                reportingToMe: list.length,
                sampleReportingValues: everyone
                    .filter(person => person.reportRefs.length)
                    .slice(0, 3)
                    .map(person => person.reportRefs)
            });
        }
    } catch (e) {
        console.warn("The employee list could not be loaded:", e);
        peopleProblem = e?.message || String(e);
        list = [];
    }

    if (isAdmin && !list.length && !peopleProblem) {
        peopleProblem = `Zoho answered: ${snippet(lastEmpRes)}`;
    }

    const seen = new Set([me.erecno]);
    const counts = {};

    list.forEach(person => {
        const key = person.status || "(no status)";
        counts[key] = (counts[key] || 0) + 1;
    });

    const received = list.length;

    list = list
        .filter(person =>
            person.erecno &&
            !seen.has(person.erecno) &&
            !INACTIVE_RE.test(person.status) &&
            seen.add(person.erecno)
        )
        .sort((a, b) => a.name.localeCompare(b.name));

    accessLevel = list.length
        ? (isAdmin ? "admin" : "manager")
        : "employee";

    diagPeople =
        `${received} received, ${list.length} shown. Statuses: ${JSON.stringify(counts)}`;

    return list;
}

const nameOf = erecno =>
    erecno === me.erecno
        ? me.name
        : (people.find(person => person.erecno === erecno) || {}).name ||
          "this employee";

function renderPicker() {
    const box = $("employee-picker");

    if (!people.length) {
        if (meIsAdmin && peopleProblem) {
            box.classList.remove("hidden");
            $("picker-label").textContent = "All employees";
            $("employee-select").innerHTML =
                `<option>${escapeHtml(me.name)} (list not available)</option>`;
            $("employee-select").disabled = true;
            $("picker-note").style.color = "#be123c";
            $("picker-note").textContent =
                `The employee list could not be loaded. ${peopleProblem}`;
        } else {
            box.classList.add("hidden");
        }
        return;
    }

    $("picker-note").style.color = "";
    box.classList.remove("hidden");
    $("picker-label").textContent =
        accessLevel === "admin" ? "All employees" : "My team";

    const options = [
        { erecno: me.erecno, name: `Myself (${me.name})` },
        ...people
    ];

    if (!options.some(option => option.erecno === viewing)) {
        options.splice(1, 0, {
            erecno: viewing,
            name: nameOf(viewing)
        });
    }

    $("employee-select").innerHTML = options.map(option =>
        `<option value="${escapeHtml(option.erecno)}" ${
            option.erecno === viewing ? "selected" : ""
        }>${escapeHtml(option.name)}</option>`
    ).join("");

    $("picker-note").textContent =
        viewing === me.erecno
            ? `${people.length} ${accessLevel === "admin" ? "employees" : "team members"} available`
            : `Showing leave for ${nameOf(viewing)}`;
}

/* ---------- Load everything ---------- */
async function fetchLeaveData(erecno, locId, today, yearEnd) {
    Object.keys(diag).forEach(key => delete diag[key]);
    diag.attempts = [];

    const year = today.getFullYear();
    const current = await loadBalanceAt(erecno, today);

    const monthEnds = [];
    for (let month = today.getMonth(); month <= 11; month++) {
        monthEnds.push({
            month,
            date: new Date(year, month + 1, 0)
        });
    }

    const [months, planned] = await Promise.all([
        Promise.all(monthEnds.map(async month => ({
            month: month.month,
            balance: (await loadBalanceAt(erecno, month.date)).available
        }))),
        loadPlanned(erecno, locId, today, yearEnd).catch(error => {
            console.warn("Leave requests failed:", error);
            diag.leaveError = (error && error.message) || "unknown error";
            return [];
        })
    ]);

    const p = project(months, planned);
    return {
        current,
        planned,
        p,
        diag: { ...diag, format: reportFormat }
    };
}

async function loadAll(force = false) {
    if (isLoading) return;

    isLoading = true;
    $("refresh-btn").disabled = true;
    $("employee-select").disabled = true;
    showLoader("Loading leave...");

    const today = new Date();
    const year = today.getFullYear();

    try {
        const yearEnd = new Date(year, 11, 31);

        if (!me) {
            me = await resolveEmployee();

            if (me.name) {
                const greeting = $("user-greeting");
                greeting.textContent = `Hello ${me.name}!`;
                greeting.classList.add("visible");
            }

            viewing = me.erecno;
            people = await loadPeople();
        }

        renderPicker();

        const key = `${viewing}|${today.toDateString()}`;
        const hit = cache.get(key);
        let data;
        let updatedAt;

        if (
            !force &&
            hit &&
            Date.now() - hit.t < CONFIG.CACHE_MINUTES * 60000
        ) {
            data = hit.data;
            updatedAt = hit.t;
        } else {
            const locId = viewing === me.erecno
                ? me.locId
                : ((people.find(person => person.erecno === viewing) || {}).locId || "");

            data = await fetchLeaveData(viewing, locId, today, yearEnd);
            updatedAt = Date.now();
            cache.set(key, { t: updatedAt, data });
        }

        const own = viewing === me.erecno;
        const who = own
            ? "Your"
            : `${nameOf(viewing).split(" ")[0]}'s`;

        $("next-year").textContent = String(year + 1);

        renderNotice(data.p, year, who);
        renderStats(data.current, data.p, year);
        renderCarry(data.p);
        renderTimeline(data.p);
        renderPlanned(data.planned, year, data.diag.leaveError);
        // renderRule();
        renderRefreshStatus(updatedAt);
    } catch (error) {
        console.error("loadAll error:", error);

        const failedFor =
            me && viewing !== me.erecno
                ? nameOf(viewing)
                : null;

        showToast(
            (failedFor ? `Leave for ${failedFor} could not be loaded: ` : "") +
            (error?.message || "The leave details could not be loaded."),
            "error",
            8000
        );

        if (failedFor) viewing = me.erecno;
    } finally {
        hideLoader();
        isLoading = false;
        $("refresh-btn").disabled = false;
        $("employee-select").disabled = false;

        if (me) renderPicker();
    }
}
function renderRefreshStatus(timestamp) {
    const element = $("refresh-status");
    if (!element || !timestamp) return;

    const formatted = new Date(timestamp).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short"
    });

    element.textContent = `Data last fetched: ${formatted}`;
}

$("refresh-btn").addEventListener("click", () => loadAll(true));

$("employee-select").addEventListener("change", event => {
    viewing = event.target.value;
    loadAll();
});

ZOHO.embeddedApp.init().then(() => loadAll());