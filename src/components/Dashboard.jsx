import { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { isSettingOutOfSpec } from "../utils/specCheck";

const TOTAL_COLS = 20;
const SETTING_ORDINALS = ["1st", "2nd", "3rd", "4th", "5th"];

const STOPPAGE_LABELS = {
  "1": "1. Tooling change",
  "2": "2. New setting",
  "3": "3. Loading wire on machine",
  "4": "4. Any other problem",
};

const FORUM_4M_LABELS = {
  "1": "1. Man",
  "2": "2. Machine",
  "3": "3. Material",
  "4": "4. Method",
};

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "records", label: "All Records" },
  { id: "settings", label: "Setting History" },
  { id: "inspections", label: "Daily Inspections" },
  { id: "tracking", label: "Tracking" },
  { id: "analytics", label: "Analytics" },
];

const isPendingDocId = (idStr) =>
  String(idStr ?? "").trim().toUpperCase().startsWith("PENDING__");

const parseIrNumber = (irStr) => {
  const m = String(irStr ?? "").trim().toUpperCase().match(/^YQA-IR-(\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
};

const isLotBasedIrId = (idStr) => /^[A-Z0-9]+-\d{2,}$/i.test(String(idStr ?? "").trim());

const isInspectionDoc = (docId, data) =>
  parseIrNumber(docId) > 0 ||
  isLotBasedIrId(docId) ||
  String(data?.reportType ?? "").toUpperCase() === "DAILY_INSPECTION";

const restoreRowsArray = (rawRows) => {
  if (!Array.isArray(rawRows)) return [];
  return rawRows.map((r) => {
    if (Array.isArray(r)) return r;
    const arr = Array(TOTAL_COLS).fill("");
    for (let i = 0; i < TOTAL_COLS; i++) {
      arr[i] = r?.[`c${i}`] ?? "";
    }
    return arr;
  });
};

const parseNum = (val) => {
  const n = parseFloat(String(val ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};

const getTodayIso = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const formatDateShort = (val) => {
  if (!val) return "—";
  const m = String(val).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(val);
};

const formatIsoDateTime = (isoVal) => {
  if (!isoVal) return "—";
  const d = new Date(isoVal);
  if (Number.isNaN(d.getTime())) return String(isoVal);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${dd}-${mm}-${yyyy} ${hh}:${min}:${ss}`;
};

const getSettingStatusSummary = (history) => {
  if (!Array.isArray(history) || history.length === 0) return "PENDING";
  if (history.some((h) => h?.status === "OK")) return "SETTING OK";
  if (history.some((h) => h?.status === "Not OK")) return "NOT OK";
  return "PENDING";
};

const getLatestSettingTimestamp = (history) => {
  if (!Array.isArray(history)) return "";
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i]?.timestamp) return history[i].timestamp;
  }
  return "";
};

// Parse "DD-MM-YYYY HH:MM:SS" into a Date object for dynamic duration calculation
const parseDisplayTimestamp = (ts) => {
  const m = String(ts ?? "").match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const d = new Date(
    Number(m[3]),
    Number(m[2]) - 1,
    Number(m[1]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] ?? 0)
  );
  return Number.isNaN(d.getTime()) ? null : d;
};

const formatDuration = (startTs, endTs) => {
  const s = parseDisplayTimestamp(startTs);
  const e = parseDisplayTimestamp(endTs);
  if (!s || !e || e < s) return "";
  const totalSec = Math.floor((e - s) / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
};

const SettingTimeline = ({ history = [], lotNumber = "" }) => {
  const attempts = (Array.isArray(history) ? history : [])
    .map((h, i) => ({ ...h, idx: i }))
    .filter((h) => h.status);

  if (attempts.length === 0) {
    return <span className="text-[10px] text-slate-400">No setting attempts yet</span>;
  }

  const okAttempt = attempts.find((a) => a.status === "OK");
  const rejectedCount = attempts.filter((a) => a.status === "Not OK").length;
  const duration =
    okAttempt && attempts.length > 1 && attempts[0]?.timestamp && okAttempt.timestamp
      ? formatDuration(attempts[0].timestamp, okAttempt.timestamp)
      : "";

  return (
    <div className="flex flex-col gap-1.5 min-w-[260px]">
      {/* Dynamic summary headline */}
      <div className="flex flex-wrap items-center gap-1.5">
        {okAttempt ? (
          <span className="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-600 text-white whitespace-nowrap">
            &#10003; Approved on {SETTING_ORDINALS[okAttempt.idx]} Attempt
            {lotNumber ? ` \u2192 ${lotNumber}` : ""}
          </span>
        ) : (
          <span className="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-rose-600 text-white whitespace-nowrap">
            Pending Approval ({rejectedCount} Rejected)
          </span>
        )}
        {okAttempt && rejectedCount > 0 && (
          <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 whitespace-nowrap">
            {rejectedCount} Rejected
          </span>
        )}
        {duration && (
          <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-300 whitespace-nowrap">
            Time taken: {duration}
          </span>
        )}
      </div>

      {/* Dynamic step-by-step chain: 1st -> 2nd -> ... -> OK */}
      <div className="flex flex-wrap items-center gap-1">
        {attempts.map((step, pos) => {
          const isOk = step.status === "OK";
          return (
            <div key={step.idx} className="inline-flex items-center gap-1">
              <div
                className={`rounded-md border px-1.5 py-1 text-[9.5px] leading-tight ${
                  isOk
                    ? "bg-emerald-50 border-emerald-400 text-emerald-900"
                    : "bg-rose-50 border-rose-300 text-rose-900"
                }`}
              >
                <div className="font-extrabold whitespace-nowrap">
                  {isOk ? "\u2713" : "\u2717"} {SETTING_ORDINALS[step.idx]}: {step.status}
                </div>
                {step.timestamp && (
                  <div className="text-[8.5px] font-medium tabular-nums opacity-85 whitespace-nowrap">
                    {step.timestamp}
                  </div>
                )}
                {step.remarks && (
                  <div className="text-[8.5px] italic text-rose-800 max-w-[140px] truncate" title={step.remarks}>
                    &ldquo;{step.remarks}&rdquo;
                  </div>
                )}
              </div>
              {pos < attempts.length - 1 && (
                <span className="text-slate-400 font-bold text-xs select-none">&rarr;</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const StatusBadge = ({ status }) => {
  const map = {
    "SETTING OK": "bg-emerald-100 text-emerald-800 border-emerald-300",
    COMPLETED: "bg-blue-100 text-blue-800 border-blue-300",
    "NOT OK": "bg-rose-100 text-rose-800 border-rose-300",
    IN_PROGRESS: "bg-amber-100 text-amber-800 border-amber-300",
    PENDING: "bg-slate-100 text-slate-700 border-slate-300",
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border whitespace-nowrap ${
        map[status] || map.PENDING
      }`}
    >
      {status}
    </span>
  );
};

const BarRow = ({ label, value, max, colorClass = "bg-blue-600", suffix = "" }) => {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px] gap-2">
        <span className="font-semibold text-slate-700 truncate">{label}</span>
        <span className="font-bold text-slate-900 tabular-nums shrink-0">
          {value}
          {suffix}
        </span>
      </div>
      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${colorClass}`}
          style={{ width: `${value > 0 ? pct : 0}%` }}
        />
      </div>
    </div>
  );
};

export default function Dashboard({
  reports = [],
  issueDetails = [],
  loading = false,
  onSync,
  onBackToForm,
  onOpenRecord,
  onPrintRecord,
}) {
  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window === "undefined") return "overview";
    try {
      const saved = window.sessionStorage.getItem("ir_dashboard_active_tab");
      return TABS.some((t) => t.id === saved) ? saved : "overview";
    } catch {
      return "overview";
    }
  });
  const [previousTab, setPreviousTab] = useState(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    try {
      window.sessionStorage.setItem("ir_dashboard_active_tab", activeTab);
    } catch {
      // Ignore storage errors
    }
  }, [activeTab]);

  const navigateToTab = (nextTab) => {
    if (nextTab === activeTab) return;
    setPreviousTab(activeTab);
    setActiveTab(nextTab);
  };
  const [datePreset, setDatePreset] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [machineFilter, setMachineFilter] = useState("ALL");
  const [inspectorFilter, setInspectorFilter] = useState("ALL");
  const [operationFilter, setOperationFilter] = useState("ALL");
  const [processFilter, setProcessFilter] = useState("ALL");
  const [change4MFilter, setChange4MFilter] = useState("ALL");
  const [showOnlyIssues, setShowOnlyIssues] = useState(false);
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [showActiveLotsModal, setShowActiveLotsModal] = useState(false);
  const [activeLotQuery, setActiveLotQuery] = useState("");
  const [collapsedLots, setCollapsedLots] = useState({});
  const [collapsedAllRecLots, setCollapsedAllRecLots] = useState({});

  // Tracking tab 3-step cascading state (YP Number -> Lot No. -> Operation)
  const [trackYp, setTrackYp] = useState("");
  const [trackLot, setTrackLot] = useState("");
  const [trackOp, setTrackOp] = useState("");
  const [showTrackYpDropdown, setShowTrackYpDropdown] = useState(false);

  const toggleLotGroup = (lotKey) => {
    setCollapsedLots((prev) => ({ ...prev, [lotKey]: !prev[lotKey] }));
  };

  const toggleAllRecLotGroup = (lotKey) => {
    setCollapsedAllRecLots((prev) => ({ ...prev, [lotKey]: !prev[lotKey] }));
  };

  useEffect(() => {
    if (!showActiveLotsModal) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        setShowActiveLotsModal(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showActiveLotsModal]);

  const todayIso = getTodayIso();

  // Normalize all Firestore report docs (skip converted pending docs)
  const records = useMemo(() => {
    return reports
      .filter((r) => {
        const isConverted =
          isPendingDocId(r.docId) && String(r.status ?? "").toUpperCase() === "CONVERTED";
        return !isConverted;
      })
      .map((r) => {
        const rows = restoreRowsArray(r.rows);
        const settingHistory = Array.isArray(r.settingHistory) ? r.settingHistory : [];
        const settingStatus = getSettingStatusSummary(settingHistory);
        const recordType = isInspectionDoc(r.docId, r)
          ? "INSPECTION"
          : isPendingDocId(r.docId)
          ? "PENDING"
          : "LOT_STA";

        const inspectors = Array.from(
          new Set(
            [
              String(r.qaSettingSign ?? "").trim().toUpperCase(),
              ...(Array.isArray(r.qaInspSigns)
                ? r.qaInspSigns.map((n) => String(n ?? "").trim().toUpperCase())
                : []),
            ].filter(Boolean)
          )
        );

        const judgements = Array.isArray(r.judgement) ? r.judgement : [];
        let okCount = 0;
        let notOkCount = 0;
        let missingCount = 0;
        for (const j of judgements) {
          const norm = String(j ?? "").trim().toLowerCase();
          if (norm === "ok") okCount++;
          else if (norm === "not ok") notOkCount++;
          else if (norm === "missing") missingCount++;
        }

        let outOfSpecCount = 0;
        for (const row of rows) {
          for (let c = 6; c <= 17; c++) {
            if (isSettingOutOfSpec(row, c)) outOfSpecCount++;
          }
        }

        const stoppageCodes = Array.isArray(r.stoppageCodes) ? r.stoppageCodes : [];
        const forumChangeCodes = Array.isArray(r.forumChangeCodes) ? r.forumChangeCodes : [];
        const filledSpecRows = rows.filter((row) =>
          row.slice(0, 6).some((c) => String(c ?? "").trim() !== "")
        ).length;

        const rejectedSettings = settingHistory
          .map((h, i) => ({ ...h, idx: i }))
          .filter((h) => h?.status === "Not OK");
        const approvedSettingEntry = settingHistory.find((h) => h?.status === "OK");
        const lotGeneratedAt = r.lotNumber
          ? approvedSettingEntry?.timestamp ||
            formatIsoDateTime(r.completedAt || r.createdAt || "")
          : "—";

        const effectiveDate =
          String(r.reportDate ?? "").slice(0, 10) ||
          String(r.createdAt ?? r.updatedAt ?? "").slice(0, 10);

        const displayStatus =
          settingStatus === "NOT OK"
            ? "NOT OK"
            : String(r.status ?? "").toUpperCase() === "COMPLETED"
            ? "COMPLETED"
            : settingStatus === "SETTING OK"
            ? "SETTING OK"
            : "IN_PROGRESS";

        return {
          ...r,
          rows,
          settingHistory,
          settingStatus,
          settingTimestamp: getLatestSettingTimestamp(settingHistory),
          recordType,
          displayStatus,
          effectiveDate,
          inspectors,
          okCount,
          notOkCount,
          missingCount,
          outOfSpecCount,
          stoppageCodes,
          forumChangeCodes,
          filledSpecRows,
          rejectedSettings,
          rejectedSettingsCount: rejectedSettings.length,
          lotGeneratedAt,
          goodQtyNum: parseNum(r.qtyGood),
          rejectedQtyNum: parseNum(r.qtyRejected),
          prodQtyNum: parseNum(r.productionQty),
          reqQtyNum: parseNum(r.reqQty),
        };
      })
      .sort((a, b) => {
        const da = a.updatedAt || a.createdAt || a.effectiveDate || "";
        const db = b.updatedAt || b.createdAt || b.effectiveDate || "";
        return db.localeCompare(da);
      });
  }, [reports]);

  // Helper to read flexible header names from ISSUE DETAILS rows
  const getIssueCol = (item, candidates) => {
    if (!item || typeof item !== "object") return "";
    const norm = (s) => String(s ?? "").replace(/[\s.\-_/]/g, "").toUpperCase();
    for (const k of candidates) {
      if (item[k] !== undefined && String(item[k]).trim() !== "") {
        return String(item[k]).trim();
      }
    }
    const target = candidates.map(norm);
    for (const [k, v] of Object.entries(item)) {
      if (target.includes(norm(k)) && String(v ?? "").trim() !== "") {
        return String(v).trim();
      }
    }
    return "";
  };

  // Active Lots = all lots (from ISSUE DETAILS + saved INSPECTION REPORTS) with remaining production qty > 0
  const activeLotsList = useMemo(() => {
    const map = new Map();

    // 1. From ISSUE DETAILS (master sheet)
    for (const item of issueDetails) {
      const lotNo = getIssueCol(item, ["LOT NO", "LOT NO."]);
      if (!lotNo) continue;
      const key = lotNo.toUpperCase();
      const reqQty = parseNum(getIssueCol(item, ["REQ. QTY", "REQ QTY", "REQUIRED QTY", "REQ. QUANTITY"]));
      const prodQty = parseNum(getIssueCol(item, ["Production Qty", "PRODUCTION QTY", "PROD QTY", "PROD. QTY", "PRODUCTION QUANTITY"]));
      const balRaw = getIssueCol(item, ["Balance Quantity", "BALANCE QUANTITY", "BALANCE QTY", "BAL QTY", "BAL. QTY"]);
      const remainingQty = balRaw !== "" ? parseNum(balRaw) : Math.max(0, reqQty - prodQty);

      map.set(key, {
        lotNo,
        issueNo: getIssueCol(item, ["ISSUE NO.", "ISSUE NO"]),
        rmiNo: getIssueCol(item, ["RMI NO", "RMI NO.", "RM NO"]),
        partNumber: getIssueCol(item, ["YP NO", "YP NUMBER"]),
        partName: getIssueCol(item, ["PART NAME"]),
        machineInfo: getIssueCol(item, ["MACHINE NO", "MACHINE"]),
        reqQty,
        prodQty,
        remainingQty,
        source: "ISSUE DETAILS",
      });
    }

    // 2. Overlay latest values from saved INSPECTION REPORTS (if updated on form)
    for (const r of records) {
      const lotNo = String(r.lotNumber ?? "").trim();
      if (!lotNo) continue;
      const key = lotNo.toUpperCase();
      const prev = map.get(key);
      const hasBal = String(r.balanceQty ?? "").trim() !== "";
      const hasProd = String(r.productionQty ?? "").trim() !== "";
      const hasReq = String(r.reqQty ?? "").trim() !== "";

      const reqQty = hasReq ? parseNum(r.reqQty) : prev?.reqQty ?? 0;
      const prodQty = hasProd ? parseNum(r.productionQty) : prev?.prodQty ?? 0;
      const remainingQty = hasBal
        ? parseNum(r.balanceQty)
        : hasReq || hasProd
        ? Math.max(0, reqQty - prodQty)
        : prev?.remainingQty ?? 0;

      map.set(key, {
        lotNo: prev?.lotNo || lotNo,
        issueNo: r.issueNo || prev?.issueNo || "",
        rmiNo: r.rmiNo || prev?.rmiNo || "",
        partNumber: r.partNumber || prev?.partNumber || "",
        partName: r.partName || prev?.partName || "",
        machineInfo: r.machineInfo || prev?.machineInfo || "",
        reqQty,
        prodQty,
        remainingQty,
        source: prev ? "BOTH" : "REPORTS",
      });
    }

    return Array.from(map.values())
      .filter((l) => l.remainingQty > 0)
      .sort((a, b) => b.remainingQty - a.remainingQty);
  }, [issueDetails, records]);

  const filteredActiveLots = useMemo(() => {
    const q = activeLotQuery.trim().toLowerCase();
    if (!q) return activeLotsList;
    return activeLotsList.filter((l) =>
      [l.lotNo, l.issueNo, l.rmiNo, l.partNumber, l.partName, l.machineInfo]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }, [activeLotsList, activeLotQuery]);

  const exactActiveLotMatch = useMemo(() => {
    const q = activeLotQuery.trim().toUpperCase();
    if (!q) return null;
    return activeLotsList.find((l) => l.lotNo.toUpperCase() === q) || null;
  }, [activeLotsList, activeLotQuery]);

  // Tracking tab cascading option lists (YP -> Lot No. -> Operation)
  const trackingData = useMemo(() => {
    const norm = (v) => String(v ?? "").replace(/[\s,\-_/]/g, "").toUpperCase();
    const ypSet = new Map();
    const lotsForYp = new Map();
    const opsForYpLot = new Set();

    const ypNorm = norm(trackYp);
    const lotNorm = norm(trackLot);

    const registerYp = (yp) => {
      const clean = String(yp ?? "").trim();
      if (!clean) return;
      const key = norm(clean);
      if (!ypSet.has(key)) ypSet.set(key, clean);
    };

    for (const r of records) {
      registerYp(r.partNumber);
      if (ypNorm && norm(r.partNumber) === ypNorm) {
        if (r.lotNumber) {
          const lk = norm(r.lotNumber);
          if (!lotsForYp.has(lk)) lotsForYp.set(lk, String(r.lotNumber).trim());
        }
        if (lotNorm && norm(r.lotNumber) === lotNorm && r.operationName) {
          opsForYpLot.add(String(r.operationName).trim());
        }
      }
    }

    for (const item of issueDetails) {
      const yp = getIssueCol(item, ["YP NO", "YP NUMBER"]);
      const lot = getIssueCol(item, ["LOT NO", "LOT NO."]);
      registerYp(yp);
      if (ypNorm && norm(yp) === ypNorm) {
        if (lot) {
          const lk = norm(lot);
          if (!lotsForYp.has(lk)) lotsForYp.set(lk, lot);
        }
        if (lotNorm && norm(lot) === lotNorm) {
          for (let p = 1; p <= 7; p++) {
            const op = String(item[`PROCESS-${p}`] ?? "").trim();
            if (op) opsForYpLot.add(op);
          }
        }
      }
    }

    const opNorm = norm(trackOp);
    const matchedRecords =
      ypNorm && lotNorm
        ? records.filter(
            (r) =>
              norm(r.lotNumber) === lotNorm &&
              (!opNorm || norm(r.operationName) === opNorm)
          )
        : ypNorm
        ? records.filter((r) => norm(r.partNumber) === ypNorm)
        : [];

    const matchedIssue = lotNorm
      ? issueDetails.find((i) => norm(getIssueCol(i, ["LOT NO", "LOT NO."])) === lotNorm)
      : null;

    return {
      ypOptions: Array.from(ypSet.values()).sort((a, b) => a.localeCompare(b)),
      lotOptions: Array.from(lotsForYp.values()).sort((a, b) => a.localeCompare(b)),
      opOptions: Array.from(opsForYpLot).sort((a, b) => a.localeCompare(b)),
      matchedRecords,
      matchedIssue,
    };
  }, [records, issueDetails, trackYp, trackLot, trackOp]);

  // Dynamic dropdown filter options
  const filterOptions = useMemo(() => {
    const machines = new Set();
    const inspectors = new Set();
    const operations = new Set();
    for (const r of records) {
      if (r.machineInfo) machines.add(String(r.machineInfo).trim());
      if (r.operationName) operations.add(String(r.operationName).trim());
      r.inspectors.forEach((n) => inspectors.add(n));
    }
    return {
      machines: Array.from(machines).sort(),
      inspectors: Array.from(inspectors).sort(),
      operations: Array.from(operations).sort(),
    };
  }, [records]);

  // Apply date presets + filters + search
  const filteredRecords = useMemo(() => {
    let minDate = fromDate;
    let maxDate = toDate;
    if (datePreset === "today") {
      minDate = todayIso;
      maxDate = todayIso;
    } else if (datePreset === "yesterday") {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      const iso = d.toISOString().slice(0, 10);
      minDate = iso;
      maxDate = iso;
    } else if (datePreset === "7d") {
      const d = new Date();
      d.setDate(d.getDate() - 6);
      minDate = d.toISOString().slice(0, 10);
      maxDate = todayIso;
    } else if (datePreset === "month") {
      minDate = `${todayIso.slice(0, 7)}-01`;
      maxDate = todayIso;
    }

    const q = search.trim().toLowerCase();

    return records.filter((r) => {
      if (minDate && r.effectiveDate && r.effectiveDate < minDate) return false;
      if (maxDate && r.effectiveDate && r.effectiveDate > maxDate) return false;
      if (statusFilter !== "ALL") {
        if (statusFilter === "SETTING OK" && r.settingStatus !== "SETTING OK") return false;
        if (statusFilter === "NOT OK" && r.settingStatus !== "NOT OK") return false;
        if (statusFilter === "IN_PROGRESS" && r.displayStatus !== "IN_PROGRESS") return false;
        if (statusFilter === "COMPLETED" && r.displayStatus !== "COMPLETED") return false;
      }
      if (machineFilter !== "ALL" && String(r.machineInfo ?? "").trim() !== machineFilter) {
        return false;
      }
      if (operationFilter !== "ALL" && String(r.operationName ?? "").trim() !== operationFilter) {
        return false;
      }
      if (processFilter !== "ALL" && String(r.processType ?? "") !== processFilter) {
        return false;
      }
      if (inspectorFilter !== "ALL" && !r.inspectors.includes(inspectorFilter)) {
        return false;
      }
      if (change4MFilter !== "ALL" && !r.forumChangeCodes.includes(change4MFilter)) {
        return false;
      }
      if (
        showOnlyIssues &&
        !(r.outOfSpecCount > 0 || r.notOkCount > 0 || r.displayStatus === "NOT OK")
      ) {
        return false;
      }
      if (q) {
        const hay = [
          r.docId,
          r.settingApprovalNo,
          r.lotNumber,
          r.inspectionReportNo,
          r.issueNo,
          r.rmiNo,
          r.partNumber,
          r.partName,
          r.machineInfo,
          r.customerName,
          r.operationName,
          ...r.inspectors,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    records,
    search,
    datePreset,
    fromDate,
    toDate,
    todayIso,
    statusFilter,
    machineFilter,
    inspectorFilter,
    operationFilter,
    processFilter,
    change4MFilter,
    showOnlyIssues,
  ]);

  // Setting History shows ONE unique row per STA No. (or Lot No. if STA is missing)
  // because multiple daily inspections (18734L28-01, -02, ...) share the same Setting Approval.
  const settingRecords = useMemo(() => {
    const map = new Map();
    for (const r of filteredRecords) {
      const hasSta = Boolean(r.settingApprovalNo);
      const hasHistory = r.settingHistory.some((h) => h?.status);
      if (!hasSta && !hasHistory) continue;

      const key = hasSta
        ? String(r.settingApprovalNo).trim().toUpperCase()
        : r.lotNumber
        ? `LOT__${String(r.lotNumber).trim().toUpperCase()}`
        : `DOC__${r.docId}`;

      const prev = map.get(key);
      if (!prev) {
        map.set(key, r);
        continue;
      }

      // Prefer record with more setting history attempts; tie-break by latest update
      const prevAttempts = prev.settingHistory.filter((h) => h?.status).length;
      const currAttempts = r.settingHistory.filter((h) => h?.status).length;
      const currTime = r.updatedAt || r.createdAt || "";
      const prevTime = prev.updatedAt || prev.createdAt || "";
      if (currAttempts > prevAttempts || (currAttempts === prevAttempts && currTime > prevTime)) {
        map.set(key, r);
      }
    }
    return Array.from(map.values());
  }, [filteredRecords]);

  const inspectionRecords = useMemo(
    () => filteredRecords.filter((r) => r.recordType === "INSPECTION" || r.inspectionReportNo),
    [filteredRecords]
  );

  // Group ALL filtered records into a polished Lot -> Inspection tree
  const allRecordGroups = useMemo(() => {
    const map = new Map();
    for (const r of filteredRecords) {
      const lotKey = r.lotNumber
        ? String(r.lotNumber).trim().toUpperCase()
        : r.settingApprovalNo
        ? `STA__${String(r.settingApprovalNo).trim().toUpperCase()}`
        : `DOC__${r.docId}`;
      if (!map.has(lotKey)) {
        map.set(lotKey, {
          lotKey,
          lotNumber: r.lotNumber || "(No Lot Yet)",
          settingApprovalNo: r.settingApprovalNo || "",
          issueNo: r.issueNo || "",
          rmiNo: r.rmiNo || "",
          partNumber: r.partNumber || "",
          partName: r.partName || "",
          machineInfo: r.machineInfo || "",
          operationName: r.operationName || "",
          settingStatus: r.settingStatus,
          inspectors: new Set(),
          totalGood: 0,
          totalRejected: 0,
          totalOos: 0,
          total4M: 0,
          totalStoppages: 0,
          items: [],
        });
      }
      const g = map.get(lotKey);
      if (!g.settingApprovalNo && r.settingApprovalNo) g.settingApprovalNo = r.settingApprovalNo;
      if (!g.issueNo && r.issueNo) g.issueNo = r.issueNo;
      if (!g.rmiNo && r.rmiNo) g.rmiNo = r.rmiNo;
      if (!g.partNumber && r.partNumber) g.partNumber = r.partNumber;
      if (!g.partName && r.partName) g.partName = r.partName;
      if (!g.machineInfo && r.machineInfo) g.machineInfo = r.machineInfo;
      if (!g.operationName && r.operationName) g.operationName = r.operationName;
      if (r.settingStatus === "SETTING OK") g.settingStatus = "SETTING OK";
      else if (r.settingStatus === "NOT OK" && g.settingStatus !== "SETTING OK") {
        g.settingStatus = "NOT OK";
      }
      r.inspectors.forEach((n) => g.inspectors.add(n));
      g.totalGood += r.goodQtyNum;
      g.totalRejected += r.rejectedQtyNum;
      g.totalOos += r.outOfSpecCount;
      g.total4M += r.forumChangeCodes.length;
      g.totalStoppages += r.stoppageCodes.length;
      g.items.push(r);
    }

    for (const g of map.values()) {
      g.items.sort((a, b) =>
        String(a.inspectionReportNo || a.docId).localeCompare(
          String(b.inspectionReportNo || b.docId),
          undefined,
          { numeric: true }
        )
      );
      g.inspectorList = Array.from(g.inspectors);
    }

    return Array.from(map.values());
  }, [filteredRecords]);

  // Group daily inspections into a collapsible tree structure by Lot No.
  const inspectionLotGroups = useMemo(() => {
    const map = new Map();
    for (const r of inspectionRecords) {
      const lotKey = String(r.lotNumber || "NO_LOT").trim().toUpperCase();
      if (!map.has(lotKey)) {
        map.set(lotKey, {
          lotKey,
          lotNumber: r.lotNumber || "(No Lot No.)",
          settingApprovalNo: r.settingApprovalNo || "",
          partNumber: r.partNumber || "",
          partName: r.partName || "",
          machineInfo: r.machineInfo || "",
          items: [],
          totalOk: 0,
          totalNotOk: 0,
          totalMissing: 0,
          totalOos: 0,
        });
      }
      const group = map.get(lotKey);
      if (!group.settingApprovalNo && r.settingApprovalNo) {
        group.settingApprovalNo = r.settingApprovalNo;
      }
      group.items.push(r);
      group.totalOk += r.okCount;
      group.totalNotOk += r.notOkCount;
      group.totalMissing += r.missingCount;
      group.totalOos += r.outOfSpecCount;
    }

    // Sort child inspections naturally by Inspection No. (e.g. -01, -02, -03)
    for (const group of map.values()) {
      group.items.sort((a, b) =>
        String(a.inspectionReportNo || a.docId).localeCompare(
          String(b.inspectionReportNo || b.docId),
          undefined,
          { numeric: true }
        )
      );
    }

    return Array.from(map.values());
  }, [inspectionRecords]);

  // KPI & Analytics aggregations
  const stats = useMemo(() => {
    const lotSet = new Set();
    const machineSet = new Set();
    const dailyMap = {};
    const machineMap = {};
    const stoppageMap = { "1": 0, "2": 0, "3": 0, "4": 0 };
    const forum4MMap = { "1": 0, "2": 0, "3": 0, "4": 0 };
    const inspectorMap = {};

    let todayCount = 0;
    let settingOk = 0;
    let settingNotOk = 0;
    let settingPending = 0;
    let totalGood = 0;
    let totalRejected = 0;
    let totalProd = 0;
    let totalOkJudge = 0;
    let totalNotOkJudge = 0;
    let totalMissingJudge = 0;
    let total4MReports = 0;
    let totalOutOfSpec = 0;
    let issueReportsCount = 0;
    let allOkReportsCount = 0;
    const problemPartMap = {};

    for (const r of filteredRecords) {
      if (r.effectiveDate === todayIso) todayCount++;
      if (r.lotNumber) lotSet.add(String(r.lotNumber).toUpperCase());
      const hasIssue =
        r.outOfSpecCount > 0 || r.notOkCount > 0 || r.displayStatus === "NOT OK";
      if (hasIssue) {
        issueReportsCount++;
      } else if (r.okCount > 0 || r.displayStatus === "SETTING OK" || r.displayStatus === "COMPLETED") {
        allOkReportsCount++;
      }

      if (r.machineInfo) {
        const m = String(r.machineInfo).trim();
        machineSet.add(m);
        if (!machineMap[m]) {
          machineMap[m] = { reports: 0, good: 0, rejected: 0, stoppages: 0, oos: 0, notOk: 0 };
        }
        machineMap[m].reports += 1;
        machineMap[m].good += r.goodQtyNum;
        machineMap[m].rejected += r.rejectedQtyNum;
        machineMap[m].stoppages += r.stoppageCodes.length;
        machineMap[m].oos += r.outOfSpecCount;
        machineMap[m].notOk += r.notOkCount;
      }

      const partKey = String(r.partNumber || "").trim();
      if (partKey && (r.rejectedQtyNum > 0 || r.outOfSpecCount > 0 || r.notOkCount > 0)) {
        if (!problemPartMap[partKey]) {
          problemPartMap[partKey] = {
            partNumber: partKey,
            partName: r.partName || "",
            rejected: 0,
            oos: 0,
            notOk: 0,
            reports: 0,
          };
        }
        problemPartMap[partKey].rejected += r.rejectedQtyNum;
        problemPartMap[partKey].oos += r.outOfSpecCount;
        problemPartMap[partKey].notOk += r.notOkCount;
        problemPartMap[partKey].reports += 1;
      }

      if (r.settingStatus === "SETTING OK") settingOk++;
      else if (r.settingStatus === "NOT OK") settingNotOk++;
      else settingPending++;

      totalGood += r.goodQtyNum;
      totalRejected += r.rejectedQtyNum;
      totalProd += r.prodQtyNum;
      totalOkJudge += r.okCount;
      totalNotOkJudge += r.notOkCount;
      totalMissingJudge += r.missingCount;
      totalOutOfSpec += r.outOfSpecCount;

      const dKey = r.effectiveDate || "Unknown";
      dailyMap[dKey] = (dailyMap[dKey] || 0) + 1;

      r.stoppageCodes.forEach((c) => {
        if (stoppageMap[c] !== undefined) stoppageMap[c]++;
      });
      if (r.forumChangeCodes.length > 0) total4MReports++;
      r.forumChangeCodes.forEach((c) => {
        if (forum4MMap[c] !== undefined) forum4MMap[c]++;
      });
      r.inspectors.forEach((name) => {
        inspectorMap[name] = (inspectorMap[name] || 0) + 1;
      });
    }

    const totalInspectedQty = totalGood + totalRejected;
    const rejectionRate =
      totalInspectedQty > 0 ? ((totalRejected / totalInspectedQty) * 100).toFixed(2) : "0.00";
    const totalJudgements = totalOkJudge + totalNotOkJudge + totalMissingJudge;
    const passRate =
      totalJudgements > 0 ? ((totalOkJudge / totalJudgements) * 100).toFixed(1) : "0.0";

    const dailySeries = Object.entries(dailyMap)
      .filter(([k]) => k !== "Unknown")
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-14);

    const machineSeries = Object.entries(machineMap).sort((a, b) => b[1].reports - a[1].reports);
    const topProblemMachines = Object.entries(machineMap)
      .filter(([, m]) => m.rejected > 0 || m.oos > 0 || m.notOk > 0)
      .map(([machine, m]) => ({
        machine,
        ...m,
        score: m.rejected + m.oos * 10 + m.notOk * 10,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
    const topProblemParts = Object.values(problemPartMap)
      .sort((a, b) => b.rejected + b.oos * 10 + b.notOk * 10 - (a.rejected + a.oos * 10 + a.notOk * 10))
      .slice(0, 5);
    const inspectorSeries = Object.entries(inspectorMap).sort((a, b) => b[1] - a[1]);

    return {
      totalRecords: filteredRecords.length,
      todayCount,
      settingOk,
      settingNotOk,
      settingPending,
      issueReportsCount,
      allOkReportsCount,
      activeLots: lotSet.size,
      activeMachines: machineSet.size,
      totalGood,
      totalRejected,
      totalProd,
      rejectionRate,
      totalOkJudge,
      totalNotOkJudge,
      totalMissingJudge,
      passRate,
      total4MReports,
      totalOutOfSpec,
      dailySeries,
      machineSeries,
      topProblemMachines,
      topProblemParts,
      stoppageMap,
      forum4MMap,
      inspectorSeries,
    };
  }, [filteredRecords, todayIso]);

  const resetFilters = () => {
    setSearch("");
    setDatePreset("all");
    setFromDate("");
    setToDate("");
    setStatusFilter("ALL");
    setMachineFilter("ALL");
    setInspectorFilter("ALL");
    setOperationFilter("ALL");
    setProcessFilter("ALL");
    setChange4MFilter("ALL");
    setShowOnlyIssues(false);
  };

  const handleExportExcel = () => {
    const exportRows = filteredRecords.map((r) => {
      const hasIssue =
        r.outOfSpecCount > 0 || r.notOkCount > 0 || r.displayStatus === "NOT OK";
      return {
        Date: formatDateShort(r.effectiveDate),
        Status: r.displayStatus,
        "Issue Flag": hasIssue ? "ISSUE" : "OK",
        "STA No.": r.settingApprovalNo || "",
        "Lot No.": r.lotNumber || "",
        "Inspection No.": r.inspectionReportNo || "",
        "Issue No.": r.issueNo || "",
        "RMI No.": r.rmiNo || "",
        "YP Number": r.partNumber || "",
        "Part Name": r.partName || "",
        Machine: r.machineInfo || "",
        Operation: r.operationName || "",
        Process: r.processType || "",
        "Setting Status": r.settingStatus,
        "Setting Timestamp": r.settingTimestamp || "",
        "Q.A. Inspectors": r.inspectors.join(", "),
        "Spec Rows": r.filledSpecRows,
        "Good Qty": r.qtyGood || "",
        "Rejected Qty": r.qtyRejected || "",
        "Production Qty": r.productionQty || "",
        "Balance Qty": r.balanceQty || "",
        "OK Judgements": r.okCount,
        "Not OK Judgements": r.notOkCount,
        "Missing Judgements": r.missingCount,
        "Out of Spec Cells": r.outOfSpecCount,
        "Stoppage Codes": r.stoppageCodes.map((c) => STOPPAGE_LABELS[c] || c).join("; "),
        "4M Changes": r.forumChangeCodes.map((c) => FORUM_4M_LABELS[c] || c).join("; "),
        "Created At": r.createdAt ? formatIsoDateTime(r.createdAt) : "",
        "Updated At": r.updatedAt ? formatIsoDateTime(r.updatedAt) : "",
      };
    });

    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Inspection Records");
    XLSX.writeFile(wb, `Inspection_Dashboard_${todayIso}.xlsx`);
  };

  const handleOpenInForm = (rec) => {
    const mode = rec.recordType === "INSPECTION" ? "full" : "setting";
    onOpenRecord?.(rec.docId, mode);
  };

  const maxDaily = Math.max(1, ...stats.dailySeries.map(([, v]) => v));
  const maxMachine = Math.max(1, ...stats.machineSeries.map(([, v]) => v.reports));
  const maxInspector = Math.max(1, ...stats.inspectorSeries.map(([, v]) => v));
  const maxStoppage = Math.max(1, ...Object.values(stats.stoppageMap));
  const max4M = Math.max(1, ...Object.values(stats.forum4MMap));

  const tabIcons = {
    overview: "\u2302",
    records: "\u25A4",
    settings: "\u25F7",
    inspections: "\u2713",
    tracking: "\u25CE",
    analytics: "\u25D4",
  };

  const hourNow = new Date().getHours();
  const greeting =
    hourNow < 12 ? "Good Morning" : hourNow < 17 ? "Good Afternoon" : "Good Evening";
  const todayReadable = new Date().toLocaleDateString("en-IN", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const okHealthPct =
    stats.totalRecords > 0
      ? Math.round((stats.allOkReportsCount / stats.totalRecords) * 100)
      : 100;

  return (
    <div className="min-h-screen w-full flex flex-col bg-gradient-to-br from-slate-100 via-indigo-50/40 to-sky-50/60 print:hidden">
      {/* Command Center Navbar */}
      <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 px-5 py-3 bg-gradient-to-r from-slate-950 via-indigo-950 to-slate-900 text-white shadow-xl border-b border-indigo-400/20">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-400 via-blue-500 to-indigo-600 text-xs font-black tracking-tight shadow-lg shadow-blue-500/30 ring-1 ring-white/25">
            YU
          </span>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-extrabold tracking-tight leading-tight">
                Quality Inspection Command Center
              </span>
              <span className="hidden sm:inline-flex items-center gap-1 text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Live
              </span>
            </div>
            <div className="text-[10.5px] text-indigo-200/80 font-medium">
              Entry &rarr; Setting History &rarr; Lot No. &rarr; Daily Inspection &rarr; Print
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onSync}
            disabled={loading}
            title="Manual sync (auto-syncs every 5 min)"
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border border-white/15 bg-white/10 hover:bg-white/20 text-white backdrop-blur cursor-pointer disabled:opacity-75 transition-all"
          >
            <span className={`inline-block ${loading ? "animate-spin" : ""}`}>{"\u21BB"}</span>
            <span>{loading ? "Syncing..." : "Sync"}</span>
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={filteredRecords.length === 0}
            className="text-xs font-bold px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white shadow-md shadow-emerald-900/30 cursor-pointer disabled:opacity-50 transition-all"
          >
            Export Excel
          </button>
          <button
            type="button"
            onClick={onBackToForm}
            className="text-xs font-bold px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-md shadow-indigo-900/30 cursor-pointer transition-all"
          >
            &larr; Back to Form
          </button>
        </div>
      </header>

      {/* Modern Floating Pill Tabs with Icons */}
      <nav className="px-4 pt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap items-center gap-1 p-1.5 rounded-2xl bg-white/95 backdrop-blur border border-slate-200/80 shadow-sm max-w-full overflow-x-auto">
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            const count =
              tab.id === "records"
                ? filteredRecords.length
                : tab.id === "settings"
                ? settingRecords.length
                : tab.id === "inspections"
                ? inspectionRecords.length
                : null;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => navigateToTab(tab.id)}
                className={`px-3.5 py-2 text-xs font-bold whitespace-nowrap rounded-xl transition-all duration-200 cursor-pointer flex items-center gap-1.5 ${
                  active
                    ? "bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-500/30 scale-[1.01]"
                    : "text-slate-600 hover:text-slate-950 hover:bg-slate-100"
                }`}
              >
                <span className="text-[11px] opacity-90">{tabIcons[tab.id] || ""}</span>
                <span>{tab.label}</span>
                {count !== null && (
                  <span
                    className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full tabular-nums ${
                      active
                        ? "bg-white/25 text-white"
                        : "bg-slate-200/80 text-slate-700"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {activeTab !== "overview" && (
          <button
            type="button"
            onClick={() => {
              const target =
                previousTab && previousTab !== activeTab ? previousTab : "overview";
              setActiveTab(target);
              setPreviousTab(null);
            }}
            className="mt-2 sm:mt-0 sm:ml-2 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white/90 hover:bg-slate-900 text-slate-800 hover:text-white border border-slate-200 shadow-sm cursor-pointer transition-all"
          >
            &larr; Back to{" "}
            {TABS.find((t) => t.id === (previousTab && previousTab !== activeTab ? previousTab : "overview"))?.label ||
              "Overview"}
          </button>
        )}
      </nav>

      {/* Global Search & Filters Console */}
      <section className="px-4 pt-3">
        <div className="bg-gradient-to-br from-white via-white to-indigo-50/50 backdrop-blur border border-indigo-100 rounded-2xl p-4 shadow-md shadow-indigo-950/5 flex flex-col gap-3">
          {/* Top Search Row */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[240px]">
              <svg
                className="w-4 h-4 text-indigo-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M21 21l-4.35-4.35" />
              </svg>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search STA, Lot, Inspection No., Issue, RMI, YP, Part, Machine..."
                className="w-full text-xs font-medium bg-slate-50/80 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-xl pl-9 pr-8 py-2.5 outline-none focus:ring-2 focus:ring-indigo-200 transition-all placeholder:text-slate-400"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 inline-flex items-center justify-center rounded-full bg-slate-200 hover:bg-rose-500 text-slate-600 hover:text-white text-xs font-bold cursor-pointer transition-colors"
                >
                  &times;
                </button>
              )}
            </div>

            {/* Segmented Date Presets */}
            <div className="inline-flex items-center gap-0.5 p-1 rounded-xl bg-slate-100 border border-slate-200/80 flex-wrap">
              {[
                ["all", "All Time"],
                ["today", "Today"],
                ["yesterday", "Yesterday"],
                ["7d", "Last 7D"],
                ["month", "This Month"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setDatePreset(id);
                    if (id !== "custom") {
                      setFromDate("");
                      setToDate("");
                    }
                  }}
                  className={`text-[11px] font-bold px-2.5 py-1.5 rounded-lg cursor-pointer transition-all ${
                    datePreset === id
                      ? "bg-gradient-to-r from-slate-900 to-indigo-900 text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-950 hover:bg-white/80"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowOnlyIssues((prev) => !prev)}
              className={`text-[11px] font-extrabold px-3 py-2 rounded-xl border cursor-pointer transition-all whitespace-nowrap flex items-center gap-1.5 ${
                showOnlyIssues
                  ? "bg-gradient-to-r from-rose-600 to-pink-600 border-rose-600 text-white shadow-md shadow-rose-500/25"
                  : "bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100"
              }`}
              title="Filter to show only reports with Out-of-Spec cells or Not OK status"
            >
              <span>{showOnlyIssues ? "\u2713 Issues Only" : "Issues Only"}</span>
              {stats.issueReportsCount > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-black tabular-nums ${
                    showOnlyIssues ? "bg-white/25 text-white" : "bg-rose-600 text-white"
                  }`}
                >
                  {stats.issueReportsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={resetFilters}
              className="text-[11px] font-bold px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-900 text-slate-600 hover:text-white cursor-pointer transition-all"
            >
              Reset
            </button>
          </div>

          {/* Labeled Filter Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 pt-2 border-t border-slate-100">
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-1">
                From Date
              </span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setDatePreset("custom");
                  setFromDate(e.target.value);
                }}
                aria-label="From date"
                className="text-[11px] font-semibold text-slate-800 bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-indigo-100 transition-all"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-1">
                To Date
              </span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setDatePreset("custom");
                  setToDate(e.target.value);
                }}
                aria-label="To date"
                className="text-[11px] font-semibold text-slate-800 bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-indigo-100 transition-all"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-1">
                Status
              </span>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="text-[11px] font-semibold text-slate-800 bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-indigo-100 transition-all cursor-pointer"
              >
                <option value="ALL">All Status</option>
                <option value="SETTING OK">Setting OK</option>
                <option value="NOT OK">Not OK</option>
                <option value="COMPLETED">Completed</option>
                <option value="IN_PROGRESS">In Progress</option>
              </select>
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-1">
                Machine
              </span>
              <select
                value={machineFilter}
                onChange={(e) => setMachineFilter(e.target.value)}
                className="text-[11px] font-semibold text-slate-800 bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-indigo-100 transition-all cursor-pointer"
              >
                <option value="ALL">All Machines</option>
                {filterOptions.machines.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-1">
                Operation
              </span>
              <select
                value={operationFilter}
                onChange={(e) => setOperationFilter(e.target.value)}
                className="text-[11px] font-semibold text-slate-800 bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-indigo-100 transition-all cursor-pointer"
              >
                <option value="ALL">All Operations</option>
                {filterOptions.operations.map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-1">
                Process
              </span>
              <select
                value={processFilter}
                onChange={(e) => setProcessFilter(e.target.value)}
                className="text-[11px] font-semibold text-slate-800 bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-indigo-100 transition-all cursor-pointer"
              >
                <option value="ALL">All Process</option>
                <option value="Initial supply">Initial supply</option>
                <option value="Production">Production</option>
              </select>
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-1">
                Q.A. Inspector
              </span>
              <select
                value={inspectorFilter}
                onChange={(e) => setInspectorFilter(e.target.value)}
                className="text-[11px] font-semibold text-slate-800 bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-indigo-100 transition-all cursor-pointer"
              >
                <option value="ALL">All Q.A. Inspectors</option>
                {filterOptions.inspectors.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-1">
                4M Change
              </span>
              <select
                value={change4MFilter}
                onChange={(e) => setChange4MFilter(e.target.value)}
                className="text-[11px] font-semibold text-slate-800 bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-indigo-500 rounded-lg px-2 py-1.5 outline-none focus:ring-2 focus:ring-indigo-100 transition-all cursor-pointer"
              >
                <option value="ALL">All 4M</option>
                <option value="1">1. Man</option>
                <option value="2">2. Machine</option>
                <option value="3">3. Material</option>
                <option value="4">4. Method</option>
              </select>
            </label>
          </div>
        </div>
      </section>

      {/* Main Content Area */}
      <main className="flex-1 p-4 space-y-4">
        {/* TAB 1: OVERVIEW */}
        {activeTab === "overview" && (
          <div className="space-y-4">
            {/* Dynamic Hero Banner */}
            <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-slate-900 via-indigo-950 to-blue-950 text-white p-5 shadow-lg border border-indigo-500/20">
              <div className="pointer-events-none absolute -right-12 -top-12 w-56 h-56 rounded-full bg-cyan-500/20 blur-3xl" />
              <div className="pointer-events-none absolute left-1/3 -bottom-16 w-64 h-40 rounded-full bg-violet-500/20 blur-3xl" />
              <div className="relative flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-[11px] font-bold uppercase tracking-widest text-cyan-300">
                    {greeting} &bull; {todayReadable}
                  </div>
                  <h2 className="text-xl sm:text-2xl font-black tracking-tight">
                    Production Quality Overview
                  </h2>
                  <p className="text-xs text-indigo-200/90 max-w-xl">
                    Real-time visibility across <b className="text-white">{stats.totalRecords}</b> records,{" "}
                    <b className="text-cyan-300">{activeLotsList.length}</b> active lots, and{" "}
                    <b className="text-emerald-300">{stats.passRate}%</b> judgement pass rate.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigateToTab("tracking")}
                    className="text-xs font-bold px-3.5 py-2 rounded-xl bg-white text-slate-950 hover:bg-cyan-50 shadow-sm cursor-pointer transition-all"
                  >
                    &#x25CE; Open Tracking
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateToTab("settings")}
                    className="text-xs font-bold px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/20 cursor-pointer transition-all"
                  >
                    Setting History
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveLotQuery("");
                      setShowActiveLotsModal(true);
                    }}
                    className="text-xs font-bold px-3.5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white shadow-sm cursor-pointer transition-all"
                  >
                    Active Lots ({activeLotsList.length})
                  </button>
                </div>
              </div>

              {/* Overall Quality Health Bar */}
              <div className="relative mt-4 pt-3 border-t border-white/10 flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11px] font-bold">
                  <span className="text-indigo-200">Overall Report Health (All OK vs Issues)</span>
                  <span className="text-emerald-300 tabular-nums">{okHealthPct}% Healthy</span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-white/10 overflow-hidden flex">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-400 to-cyan-400 transition-all duration-500"
                    style={{ width: `${okHealthPct}%` }}
                  />
                  {okHealthPct < 100 && (
                    <div
                      className="h-full bg-gradient-to-r from-orange-400 to-rose-500 transition-all duration-500"
                      style={{ width: `${100 - okHealthPct}%` }}
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Quality Head KPI Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
              {[
                {
                  label: "Total Records",
                  value: stats.totalRecords,
                  sub: `${stats.todayCount} logged today`,
                  accent: "from-slate-800 to-slate-600",
                  tint: "bg-slate-100 text-slate-800",
                  icon: "\u25A4",
                },
                {
                  label: "Active Lots",
                  value: activeLotsList.length,
                  sub: "Check remaining qty \u2192",
                  accent: "from-blue-600 to-indigo-600",
                  tint: "bg-indigo-50 text-indigo-700",
                  icon: "\u25C9",
                  onClick: () => {
                    setActiveLotQuery("");
                    setShowActiveLotsModal(true);
                  },
                },
                {
                  label: "Issues / Out-of-Spec",
                  value: stats.issueReportsCount,
                  sub: `${stats.totalOutOfSpec} OOS \u2022 ${stats.totalNotOkJudge} Not OK`,
                  accent: "from-orange-500 to-rose-600",
                  tint: "bg-rose-50 text-rose-700",
                  icon: "\u26A0",
                  onClick: () => setShowOnlyIssues((prev) => !prev),
                },
                {
                  label: "All OK Reports",
                  value: stats.allOkReportsCount,
                  sub: `${stats.passRate}% judgement pass`,
                  accent: "from-emerald-600 to-teal-500",
                  tint: "bg-emerald-50 text-emerald-700",
                  icon: "\u2713",
                },
                {
                  label: "Total Good Qty",
                  value: stats.totalGood.toLocaleString("en-IN"),
                  sub: `Prod: ${stats.totalProd.toLocaleString("en-IN")}`,
                  accent: "from-emerald-500 to-green-600",
                  tint: "bg-green-50 text-green-700",
                  icon: "\u25B2",
                },
                {
                  label: "Rejected Qty",
                  value: stats.totalRejected.toLocaleString("en-IN"),
                  sub: `Rejection Rate: ${stats.rejectionRate}%`,
                  accent: "from-rose-600 to-red-700",
                  tint: "bg-red-50 text-red-700",
                  icon: "\u25BC",
                },
              ].map((card) => (
                <div
                  key={card.label}
                  onClick={card.onClick}
                  role={card.onClick ? "button" : undefined}
                  tabIndex={card.onClick ? 0 : undefined}
                  onKeyDown={
                    card.onClick
                      ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            card.onClick();
                          }
                        }
                      : undefined
                  }
                  className={`relative overflow-hidden bg-white border border-slate-200/80 rounded-2xl p-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg ${
                    card.onClick ? "cursor-pointer hover:border-indigo-400" : ""
                  }`}
                >
                  <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${card.accent}`} />
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-[10.5px] font-extrabold text-slate-500 uppercase tracking-wider">
                      {card.label}
                    </div>
                    <span className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-xs font-black ${card.tint}`}>
                      {card.icon}
                    </span>
                  </div>
                  <div className="text-2xl font-black text-slate-950 mt-2 tabular-nums tracking-tight">
                    {card.value}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-500 mt-1">
                    {card.sub}
                  </div>
                </div>
              ))}
            </div>

            {/* Recent Records Quick Table */}
            <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden">
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200">
                <h3 className="text-xs font-extrabold text-slate-800 uppercase tracking-wide">
                  Recent Records
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveTab("records")}
                  className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                >
                  View all ({filteredRecords.length}) &rarr;
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 font-bold">Date / Updated</th>
                      <th className="px-3 py-2 font-bold">STA / Lot / IR</th>
                      <th className="px-3 py-2 font-bold">Issue / RMI</th>
                      <th className="px-3 py-2 font-bold">YP &amp; Part</th>
                      <th className="px-3 py-2 font-bold">Quality Flags</th>
                      <th className="px-3 py-2 font-bold">Status</th>
                      <th className="px-3 py-2 font-bold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRecords.slice(0, 8).map((r) => {
                      const hasIssue =
                        r.outOfSpecCount > 0 ||
                        r.notOkCount > 0 ||
                        r.displayStatus === "NOT OK";
                      return (
                        <tr
                          key={r.docId}
                          className={
                            hasIssue
                              ? "bg-rose-50/40 hover:bg-rose-50/80"
                              : "hover:bg-slate-50"
                          }
                        >
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-semibold text-slate-900">
                              {formatDateShort(r.effectiveDate)}
                            </div>
                            <div className="text-[9.5px] text-slate-500 tabular-nums">
                              {r.updatedAt
                                ? `Upd: ${formatIsoDateTime(r.updatedAt)}`
                                : r.createdAt
                                ? `New: ${formatIsoDateTime(r.createdAt)}`
                                : "—"}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {r.settingApprovalNo && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[10px]">
                                  {r.settingApprovalNo}
                                </span>
                              )}
                              {r.lotNumber && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-bold text-[10px]">
                                  {r.lotNumber}
                                </span>
                              )}
                              {r.inspectionReportNo && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 font-bold text-[10px]">
                                  {r.inspectionReportNo}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {r.issueNo || "—"} / {r.rmiNo || "—"}
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-bold text-slate-900">{r.partNumber || "—"}</div>
                            <div className="text-[10px] text-slate-500 truncate max-w-[200px]">
                              {r.partName || "—"}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {r.outOfSpecCount > 0 && (
                                <span className="px-1.5 py-0.5 rounded-full bg-orange-100 text-orange-900 border border-orange-300 font-bold text-[9.5px] whitespace-nowrap">
                                  OOS: {r.outOfSpecCount}
                                </span>
                              )}
                              {r.notOkCount > 0 && (
                                <span className="px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 font-bold text-[9.5px] whitespace-nowrap">
                                  Not OK: {r.notOkCount}
                                </span>
                              )}
                              {!hasIssue && (
                                <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold text-[9.5px] whitespace-nowrap">
                                  All OK
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2"><StatusBadge status={r.displayStatus} /></td>
                          <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => setSelectedRecord(r)}
                              className="text-[10.5px] font-bold px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                            >
                              View
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenInForm(r)}
                              className="text-[10.5px] font-bold px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                            >
                              Open
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Quality Head Insights: Stoppage Reasons + Top Problem Machines / Parts */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Machine Stoppage Breakdown */}
              <div className="bg-white border border-slate-200 rounded-lg shadow-sm p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-extrabold text-slate-800 uppercase tracking-wide">
                    Machine Stoppage Reasons
                  </h3>
                  <span className="text-[10px] font-semibold text-slate-500">
                    Total:{" "}
                    {Object.values(stats.stoppageMap).reduce((sum, n) => sum + n, 0)}
                  </span>
                </div>
                <div className="space-y-2.5">
                  {Object.entries(STOPPAGE_LABELS).map(([code, label]) => {
                    const maxStop = Math.max(1, ...Object.values(stats.stoppageMap));
                    return (
                      <BarRow
                        key={code}
                        label={label}
                        value={stats.stoppageMap[code] || 0}
                        max={maxStop}
                        colorClass="bg-amber-500"
                      />
                    );
                  })}
                </div>
              </div>

              {/* Top Problem Machines & Parts */}
              <div className="bg-white border border-slate-200 rounded-lg shadow-sm p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-extrabold text-slate-800 uppercase tracking-wide">
                    Top Machines &amp; Parts With Issues
                  </h3>
                  <span className="text-[10px] font-semibold text-rose-600">
                    Click machine to filter
                  </span>
                </div>
                {stats.topProblemMachines.length === 0 &&
                stats.topProblemParts.length === 0 ? (
                  <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-4 text-center font-semibold">
                    No rejections or out-of-spec issues in the selected range.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <div className="text-[10px] font-extrabold text-slate-500 uppercase">
                        Machines
                      </div>
                      {stats.topProblemMachines.map((m) => (
                        <button
                          key={m.machine}
                          type="button"
                          onClick={() => setMachineFilter(m.machine)}
                          className="w-full text-left px-2.5 py-1.5 rounded-md border border-slate-200 hover:border-rose-300 hover:bg-rose-50/50 cursor-pointer transition-colors"
                        >
                          <div className="flex items-center justify-between text-[11px] font-bold text-slate-900">
                            <span>{m.machine}</span>
                            <span className="text-rose-700 tabular-nums">
                              Rej: {m.rejected}
                            </span>
                          </div>
                          <div className="text-[9.5px] text-slate-500">
                            OOS: {m.oos} &bull; Not OK: {m.notOk} &bull; Reports: {m.reports}
                          </div>
                        </button>
                      ))}
                    </div>
                    <div className="space-y-2">
                      <div className="text-[10px] font-extrabold text-slate-500 uppercase">
                        Parts (YP No.)
                      </div>
                      {stats.topProblemParts.map((p) => (
                        <button
                          key={p.partNumber}
                          type="button"
                          onClick={() => setSearch(p.partNumber)}
                          className="w-full text-left px-2.5 py-1.5 rounded-md border border-slate-200 hover:border-orange-300 hover:bg-orange-50/50 cursor-pointer transition-colors"
                        >
                          <div className="flex items-center justify-between text-[11px] font-bold text-slate-900">
                            <span className="truncate">{p.partNumber}</span>
                            <span className="text-orange-700 tabular-nums shrink-0 ml-1">
                              Rej: {p.rejected}
                            </span>
                          </div>
                          <div className="text-[9.5px] text-slate-500 truncate">
                            OOS: {p.oos} &bull; Not OK: {p.notOk} &bull; {p.partName}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: ALL RECORDS (POLISHED TREE STRUCTURE BY LOT NO.) */}
        {activeTab === "records" && (
          <div className="space-y-3">
            {allRecordGroups.length > 0 && (
              <div className="flex items-center justify-between px-1">
                <div className="text-[11px] font-bold text-slate-600">
                  {allRecordGroups.length} Lot Group{allRecordGroups.length === 1 ? "" : "s"} &bull;{" "}
                  {filteredRecords.length} Record{filteredRecords.length === 1 ? "" : "s"}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCollapsedAllRecLots({})}
                    className="text-[10.5px] font-bold px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Expand All
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const all = {};
                      allRecordGroups.forEach((g) => {
                        all[g.lotKey] = true;
                      });
                      setCollapsedAllRecLots(all);
                    }}
                    className="text-[10.5px] font-bold px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Collapse All
                  </button>
                </div>
              </div>
            )}

            {allRecordGroups.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl px-4 py-10 text-center text-xs text-slate-500 shadow-sm">
                No records match the current filters.
              </div>
            ) : (
              allRecordGroups.map((g) => {
                const isCollapsed = Boolean(collapsedAllRecLots[g.lotKey]);
                return (
                  <div
                    key={g.lotKey}
                    className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden transition-shadow hover:shadow-md"
                  >
                    {/* Root Node Card: Lot Summary Header */}
                    <button
                      type="button"
                      onClick={() => toggleAllRecLotGroup(g.lotKey)}
                      className="w-full flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-gradient-to-r from-slate-50 via-white to-blue-50/50 hover:to-blue-50 text-left cursor-pointer border-b border-slate-200/80 transition-colors"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <span
                          className={`mt-0.5 inline-flex items-center justify-center w-6 h-6 rounded-md text-[11px] font-bold transition-colors shrink-0 ${
                            isCollapsed
                              ? "bg-slate-200 text-slate-700"
                              : "bg-slate-900 text-white"
                          }`}
                        >
                          {isCollapsed ? "\u25B8" : "\u25BE"}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-extrabold text-slate-950 tracking-tight">
                              {g.lotNumber}
                            </span>
                            {g.settingApprovalNo && (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                                {g.settingApprovalNo}
                              </span>
                            )}
                            <StatusBadge status={g.settingStatus} />
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-slate-600">
                            <span>
                              <b className="text-slate-700">Issue:</b> {g.issueNo || "—"}
                            </span>
                            <span>
                              <b className="text-slate-700">RMI:</b> {g.rmiNo || "—"}
                            </span>
                            <span className="truncate max-w-[260px]">
                              <b className="text-slate-900">{g.partNumber || "—"}</b>
                              {g.partName ? ` \u2022 ${g.partName}` : ""}
                            </span>
                            <span>
                              <b className="text-slate-700">{g.machineInfo || "—"}</b>
                              {g.operationName ? ` (${g.operationName})` : ""}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold shrink-0">
                        <span className="px-2.5 py-1 rounded-full bg-blue-100 text-blue-900 border border-blue-200 tabular-nums">
                          {g.items.length} {g.items.length === 1 ? "Record" : "Records"}
                        </span>
                        <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 border border-slate-200 tabular-nums">
                          <span className="text-emerald-700">{g.totalGood}</span> /{" "}
                          <span className="text-rose-700">{g.totalRejected}</span> Qty
                        </span>
                        {g.total4M > 0 && (
                          <span className="px-2 py-1 rounded-full bg-blue-50 text-blue-800 border border-blue-200">
                            4M: {g.total4M}
                          </span>
                        )}
                        {g.totalStoppages > 0 && (
                          <span className="px-2 py-1 rounded-full bg-amber-50 text-amber-900 border border-amber-200">
                            STP: {g.totalStoppages}
                          </span>
                        )}
                        {g.totalOos > 0 && (
                          <span className="px-2 py-1 rounded-full bg-orange-200 text-orange-950">
                            OOS: {g.totalOos}
                          </span>
                        )}
                      </div>
                    </button>

                    {/* Child Branch Nodes with Vertical Trunk Line */}
                    {!isCollapsed && (
                      <div className="bg-slate-50/40 px-4 py-3">
                        <div className="ml-3 pl-5 border-l-2 border-indigo-200 space-y-2">
                          {g.items.map((r) => {
                            const dotColor =
                              r.displayStatus === "NOT OK"
                                ? "bg-rose-500 ring-rose-200"
                                : r.displayStatus === "COMPLETED"
                                ? "bg-blue-600 ring-blue-200"
                                : r.displayStatus === "SETTING OK"
                                ? "bg-emerald-500 ring-emerald-200"
                                : "bg-amber-500 ring-amber-200";
                            return (
                              <div key={r.docId} className="relative flex items-center">
                                {/* Horizontal branch line */}
                                <span
                                  aria-hidden="true"
                                  className="absolute -left-5 top-1/2 -translate-y-1/2 w-5 h-[2px] bg-indigo-200"
                                />
                                {/* Node dot */}
                                <span
                                  aria-hidden="true"
                                  className={`absolute -left-[25px] top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full ring-2 ${dotColor}`}
                                />

                                <div className="w-full bg-white border border-slate-200 hover:border-indigo-300 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 transition-all hover:shadow-sm">
                                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 min-w-0">
                                    <div className="min-w-[115px]">
                                      <div className="text-[11.5px] font-extrabold text-indigo-900">
                                        {r.inspectionReportNo || r.docId}
                                      </div>
                                      <div className="text-[10px] text-slate-500 font-medium">
                                        {formatDateShort(r.effectiveDate)}
                                      </div>
                                    </div>

                                    <StatusBadge status={r.displayStatus} />

                                    <div className="text-[10.5px] text-slate-700">
                                      <span className="text-slate-400 font-semibold mr-1">Q.A.:</span>
                                      <span className="font-bold">
                                        {r.inspectors.join(", ") || "—"}
                                      </span>
                                    </div>

                                    <div className="text-[10.5px] tabular-nums">
                                      <span className="text-slate-400 font-semibold mr-1">Qty:</span>
                                      <span className="font-bold text-emerald-700">
                                        {r.qtyGood || 0}
                                      </span>{" "}
                                      /{" "}
                                      <span className="font-bold text-rose-700">
                                        {r.qtyRejected || 0}
                                      </span>
                                    </div>

                                    <div className="flex flex-wrap gap-1">
                                      {r.forumChangeCodes.length > 0 && (
                                        <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-800">
                                          4M:{r.forumChangeCodes.join(",")}
                                        </span>
                                      )}
                                      {r.stoppageCodes.length > 0 && (
                                        <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">
                                          STP:{r.stoppageCodes.join(",")}
                                        </span>
                                      )}
                                      {r.outOfSpecCount > 0 && (
                                        <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-orange-200 text-orange-950">
                                          OOS:{r.outOfSpecCount}
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => setSelectedRecord(r)}
                                      className="text-[10.5px] font-bold px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 cursor-pointer"
                                    >
                                      View
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleOpenInForm(r)}
                                      className="text-[10.5px] font-bold px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                                    >
                                      Open
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onPrintRecord?.(r)}
                                      className="text-[10.5px] font-bold px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-700 text-white cursor-pointer"
                                    >
                                      Print
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* TAB 3: SETTING HISTORY */}
        {activeTab === "settings" && (
          <div className="space-y-3">
            {/* Summary Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-white border border-amber-200 border-l-4 border-l-amber-500 rounded-lg p-3 shadow-sm">
                <div className="text-[10px] font-bold uppercase text-slate-500">
                  Total STA / Setting Records
                </div>
                <div className="text-xl font-extrabold text-slate-900 tabular-nums mt-0.5">
                  {settingRecords.length}
                </div>
              </div>
              <div className="bg-white border border-emerald-200 border-l-4 border-l-emerald-600 rounded-lg p-3 shadow-sm">
                <div className="text-[10px] font-bold uppercase text-slate-500">
                  Lots Generated (Setting OK)
                </div>
                <div className="text-xl font-extrabold text-emerald-800 tabular-nums mt-0.5">
                  {settingRecords.filter((r) => Boolean(r.lotNumber) && r.settingStatus === "SETTING OK").length}
                </div>
              </div>
              <div className="bg-white border border-rose-200 border-l-4 border-l-rose-600 rounded-lg p-3 shadow-sm">
                <div className="text-[10px] font-bold uppercase text-slate-500">
                  Total Rejected Settings (Not OK)
                </div>
                <div className="text-xl font-extrabold text-rose-700 tabular-nums mt-0.5">
                  {settingRecords.reduce((sum, r) => sum + (r.rejectedSettingsCount || 0), 0)}
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-amber-50 border-b border-amber-200 text-amber-950">
                    <tr>
                      <th className="px-3 py-2 font-bold">STA No.</th>
                      <th className="px-3 py-2 font-bold">Lot No. &amp; Generated Date/Time</th>
                      <th className="px-3 py-2 font-bold">Issue / RMI</th>
                      <th className="px-3 py-2 font-bold">YP / Machine</th>
                      <th className="px-3 py-2 font-bold">Setting Status</th>
                      <th className="px-3 py-2 font-bold">Rejected Count</th>
                      <th className="px-3 py-2 font-bold">Setting History (Date, Time &amp; Remarks)</th>
                      <th className="px-3 py-2 font-bold">Q.A. Sign</th>
                      <th className="px-3 py-2 font-bold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {settingRecords.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                          No Setting History records found.
                        </td>
                      </tr>
                    ) : (
                      settingRecords.map((r) => (
                        <tr key={r.docId} className="hover:bg-amber-50/30">
                          <td className="px-3 py-2 font-extrabold text-amber-900 whitespace-nowrap">
                            {r.settingApprovalNo || "—"}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-bold text-slate-900">{r.lotNumber || "Not generated"}</div>
                            <div className="text-[10px] font-medium text-emerald-800 tabular-nums">
                              {r.lotNumber ? r.lotGeneratedAt : "—"}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">{r.issueNo || "—"} / {r.rmiNo || "—"}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-bold">{r.partNumber || "—"}</div>
                            <div className="text-[10px] text-slate-500">{r.machineInfo || "—"}</div>
                          </td>
                          <td className="px-3 py-2"><StatusBadge status={r.settingStatus} /></td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {r.rejectedSettingsCount > 0 ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300 tabular-nums">
                                {r.rejectedSettingsCount} Rejected
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 tabular-nums">
                                0 Rejected
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <SettingTimeline
                              history={r.settingHistory}
                              lotNumber={r.lotNumber}
                            />
                          </td>
                          <td className="px-3 py-2 font-bold">{r.qaSettingSign || "—"}</td>
                          <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => setSelectedRecord(r)}
                              className="text-[10px] font-bold px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                            >
                              View
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenRecord?.(r.docId, "setting")}
                              className="text-[10px] font-bold px-2 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white cursor-pointer"
                            >
                              Open STA
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: DAILY INSPECTIONS (TREE GROUPED BY LOT NO.) */}
        {activeTab === "inspections" && (
          <div className="space-y-3">
            {inspectionLotGroups.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg px-4 py-10 text-center text-xs text-slate-500 shadow-sm">
                No Daily Inspection records found.
              </div>
            ) : (
              inspectionLotGroups.map((group) => {
                const isCollapsed = Boolean(collapsedLots[group.lotKey]);
                return (
                  <div
                    key={group.lotKey}
                    className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden"
                  >
                    {/* Tree Parent Node: Lot No. */}
                    <button
                      type="button"
                      onClick={() => toggleLotGroup(group.lotKey)}
                      className="w-full flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-indigo-50/80 hover:bg-indigo-100/70 border-b border-indigo-200/80 text-left cursor-pointer transition-colors"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-indigo-600 text-white text-[10px] font-bold">
                          {isCollapsed ? "\u25B8" : "\u25BE"}
                        </span>
                        <span className="text-xs font-extrabold text-slate-900">
                          {group.lotNumber}
                        </span>
                        {group.settingApprovalNo && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                            {group.settingApprovalNo}
                          </span>
                        )}
                        <span className="text-[11px] font-semibold text-slate-600">
                          {group.partNumber || "—"}
                          {group.machineInfo ? ` \u2022 ${group.machineInfo}` : ""}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[10.5px] font-bold">
                        <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-900 border border-indigo-300 tabular-nums">
                          {group.items.length}{" "}
                          {group.items.length === 1 ? "Inspection" : "Inspections"}
                        </span>
                        <span className="text-emerald-700 tabular-nums">OK:{group.totalOk}</span>
                        <span className="text-rose-700 tabular-nums">NOK:{group.totalNotOk}</span>
                        <span className="text-amber-700 tabular-nums">MIS:{group.totalMissing}</span>
                        {group.totalOos > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-orange-200 text-orange-950 tabular-nums">
                            OOS:{group.totalOos}
                          </span>
                        )}
                      </div>
                    </button>

                    {/* Tree Child Nodes: Individual Daily Inspections */}
                    {!isCollapsed && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                            <tr>
                              <th className="pl-6 pr-3 py-1.5 font-bold w-8" />
                              <th className="px-3 py-1.5 font-bold">Date</th>
                              <th className="px-3 py-1.5 font-bold">Inspection No.</th>
                              <th className="px-3 py-1.5 font-bold">Inspection Times</th>
                              <th className="px-3 py-1.5 font-bold">Judgements</th>
                              <th className="px-3 py-1.5 font-bold">Out of Spec</th>
                              <th className="px-3 py-1.5 font-bold text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {group.items.map((r, idx) => {
                              const isLast = idx === group.items.length - 1;
                              return (
                                <tr key={r.docId} className="hover:bg-indigo-50/30">
                                  <td className="pl-6 pr-1 py-2 font-mono text-slate-400 text-xs select-none whitespace-nowrap">
                                    {isLast ? "\u2514\u2500" : "\u251C\u2500"}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-slate-800">
                                    {formatDateShort(r.effectiveDate)}
                                  </td>
                                  <td className="px-3 py-2 font-extrabold text-indigo-900 whitespace-nowrap">
                                    {r.inspectionReportNo || r.docId}
                                  </td>
                                  <td className="px-3 py-2 text-[10px]">
                                    {(Array.isArray(r.inspectionTimes) ? r.inspectionTimes : [])
                                      .filter(Boolean)
                                      .join(", ") || "—"}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-[10.5px] font-bold">
                                    <span className="text-emerald-700">OK:{r.okCount}</span>{" "}
                                    <span className="text-rose-700">NOK:{r.notOkCount}</span>{" "}
                                    <span className="text-amber-700">MIS:{r.missingCount}</span>
                                  </td>
                                  <td className="px-3 py-2">
                                    {r.outOfSpecCount > 0 ? (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-orange-200 text-orange-950">
                                        {r.outOfSpecCount} cell(s)
                                      </span>
                                    ) : (
                                      <span className="text-[10px] font-semibold text-emerald-700">
                                        0
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                                    <button
                                      type="button"
                                      onClick={() => setSelectedRecord(r)}
                                      className="text-[10px] font-bold px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                                    >
                                      View
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onOpenRecord?.(r.docId, "full")}
                                      className="text-[10px] font-bold px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                                    >
                                      Open Full
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onPrintRecord?.(r)}
                                      className="text-[10px] font-bold px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-white cursor-pointer"
                                    >
                                      Print
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* TAB 5: TRACKING (YP NUMBER -> LOT NO. -> OPERATION) */}
        {activeTab === "tracking" && (
          <div className="space-y-4">
            <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Lot &amp; Operation Tracking
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Select YP Number &rarr; Lot No. &rarr; Operation to view complete tracking records below
                  </p>
                </div>
                {(trackYp || trackLot || trackOp) && (
                  <button
                    type="button"
                    onClick={() => {
                      setTrackYp("");
                      setTrackLot("");
                      setTrackOp("");
                    }}
                    className="text-xs font-bold px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    Clear Selection
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* Step 1: YP Number (compact searchable dropdown) */}
                <div className="flex flex-col gap-1 relative">
                  <label className="text-[10.5px] font-extrabold uppercase tracking-wider text-blue-700">
                    1. YP Number
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={trackYp}
                      onFocus={() => setShowTrackYpDropdown(true)}
                      onBlur={() => {
                        window.setTimeout(() => setShowTrackYpDropdown(false), 150);
                      }}
                      onChange={(e) => {
                        setTrackYp(e.target.value);
                        setTrackLot("");
                        setTrackOp("");
                        setShowTrackYpDropdown(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setShowTrackYpDropdown(false);
                      }}
                      placeholder="Enter or select YP Number..."
                      autoComplete="off"
                      className={`w-full text-xs font-bold border border-slate-300 rounded-xl px-3 py-2 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-200 ${
                        trackYp ? "pr-7" : ""
                      }`}
                    />
                    {trackYp && (
                      <button
                        type="button"
                        onClick={() => {
                          setTrackYp("");
                          setTrackLot("");
                          setTrackOp("");
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-rose-600 text-sm font-bold cursor-pointer"
                        aria-label="Clear YP Number"
                      >
                        &times;
                      </button>
                    )}
                  </div>
                  {showTrackYpDropdown && (() => {
                    const q = trackYp.trim().toLowerCase();
                    const matches = q
                      ? trackingData.ypOptions.filter((yp) => yp.toLowerCase().includes(q))
                      : trackingData.ypOptions;
                    const shown = matches.slice(0, 50);
                    return (
                      <div className="absolute left-0 right-0 top-full mt-1 max-h-52 overflow-y-auto bg-white border border-slate-300 rounded-xl shadow-xl z-40">
                        <div className="sticky top-0 bg-slate-100 px-3 py-1 text-[10px] font-bold text-slate-600 border-b border-slate-200 flex justify-between">
                          <span>Select YP Number</span>
                          <span className="tabular-nums">{matches.length}</span>
                        </div>
                        {shown.length === 0 ? (
                          <div className="px-3 py-3 text-[11px] text-slate-500 text-center">
                            No matching YP Number
                          </div>
                        ) : (
                          shown.map((yp) => (
                            <button
                              key={yp}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setTrackYp(yp);
                                setTrackLot("");
                                setTrackOp("");
                                setShowTrackYpDropdown(false);
                              }}
                              className={`w-full text-left px-3 py-1.5 text-xs font-semibold border-b border-slate-100 last:border-b-0 cursor-pointer ${
                                trackYp.toLowerCase() === yp.toLowerCase()
                                  ? "bg-blue-50 text-blue-900 font-bold"
                                  : "text-slate-800 hover:bg-blue-50"
                              }`}
                            >
                              {yp}
                            </button>
                          ))
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* Step 2: Lot No. */}
                <div className="flex flex-col gap-1">
                  <label className="text-[10.5px] font-extrabold uppercase tracking-wider text-indigo-700">
                    2. Lot Number
                  </label>
                  <select
                    value={trackLot}
                    disabled={!trackYp.trim()}
                    onChange={(e) => {
                      setTrackLot(e.target.value);
                      setTrackOp("");
                    }}
                    className="text-xs font-bold border border-slate-300 rounded-xl px-3 py-2 bg-white outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  >
                    <option value="">
                      {!trackYp.trim()
                        ? "Select YP Number first"
                        : trackingData.lotOptions.length === 0
                        ? "No Lot Nos. found for this YP"
                        : `Select Lot No. (${trackingData.lotOptions.length})`}
                    </option>
                    {trackingData.lotOptions.map((lot) => (
                      <option key={lot} value={lot}>
                        {lot}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Step 3: Operation */}
                <div className="flex flex-col gap-1">
                  <label className="text-[10.5px] font-extrabold uppercase tracking-wider text-emerald-700">
                    3. Operation
                  </label>
                  <select
                    value={trackOp}
                    disabled={!trackLot}
                    onChange={(e) => setTrackOp(e.target.value)}
                    className="text-xs font-bold border border-slate-300 rounded-xl px-3 py-2 bg-white outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  >
                    <option value="">
                      {!trackLot
                        ? "Select Lot No. first"
                        : trackingData.opOptions.length === 0
                        ? "All Operations"
                        : `All / Select Operation (${trackingData.opOptions.length})`}
                    </option>
                    {trackingData.opOptions.map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Tracking Summary Strip (when Lot selected) */}
            {trackLot && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white border border-slate-200 border-l-4 border-l-blue-600 rounded-xl p-3 shadow-sm">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Selected Lot</div>
                  <div className="text-base font-extrabold text-slate-900 mt-0.5">{trackLot}</div>
                  <div className="text-[10px] text-slate-500">{trackOp || "All Operations"}</div>
                </div>
                <div className="bg-white border border-slate-200 border-l-4 border-l-amber-500 rounded-xl p-3 shadow-sm">
                  <div className="text-[10px] font-bold uppercase text-slate-500">STA / Setting</div>
                  <div className="text-base font-extrabold text-amber-900 mt-0.5">
                    {trackingData.matchedRecords.find((r) => r.settingApprovalNo)?.settingApprovalNo || "—"}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {trackingData.matchedRecords.some((r) => r.settingStatus === "SETTING OK")
                      ? "Setting Approved"
                      : "Pending"}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 border-l-4 border-l-indigo-600 rounded-xl p-3 shadow-sm">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Inspections Found</div>
                  <div className="text-xl font-extrabold text-indigo-900 mt-0.5 tabular-nums">
                    {trackingData.matchedRecords.length}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 border-l-4 border-l-emerald-600 rounded-xl p-3 shadow-sm">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Req / Prod / Rem</div>
                  <div className="text-xs font-extrabold text-slate-900 mt-1 tabular-nums">
                    {(() => {
                      const i = trackingData.matchedIssue;
                      const req = i ? getIssueCol(i, ["REQ. QTY", "REQ QTY", "REQUIRED QTY"]) : "—";
                      const prod = i ? getIssueCol(i, ["Production Qty", "PRODUCTION QTY", "PROD QTY"]) : "—";
                      const bal = i ? getIssueCol(i, ["Balance Quantity", "BALANCE QUANTITY", "BALANCE QTY"]) : "—";
                      return `${req || "0"} / ${prod || "0"} / ${bal || "0"}`;
                    })()}
                  </div>
                </div>
              </div>
            )}

            {/* Tracking Data Table */}
            <div className="bg-white border border-slate-200/80 rounded-2xl shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 font-bold">Date</th>
                      <th className="px-3 py-2 font-bold">STA</th>
                      <th className="px-3 py-2 font-bold">Lot No.</th>
                      <th className="px-3 py-2 font-bold">Inspection No.</th>
                      <th className="px-3 py-2 font-bold">Operation</th>
                      <th className="px-3 py-2 font-bold">Status</th>
                      <th className="px-3 py-2 font-bold">Times</th>
                      <th className="px-3 py-2 font-bold">Judgements</th>
                      <th className="px-3 py-2 font-bold">Good / Rej</th>
                      <th className="px-3 py-2 font-bold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {!trackYp.trim() ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                          Start by selecting a <b>YP Number</b> above to track its Lots, Operations, and Inspections.
                        </td>
                      </tr>
                    ) : trackingData.matchedRecords.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                          No saved inspection records found for this selection yet.
                        </td>
                      </tr>
                    ) : (
                      trackingData.matchedRecords.map((r) => (
                        <tr key={r.docId} className="hover:bg-blue-50/40">
                          <td className="px-3 py-2 whitespace-nowrap">{formatDateShort(r.effectiveDate)}</td>
                          <td className="px-3 py-2 font-bold text-amber-900 whitespace-nowrap">{r.settingApprovalNo || "—"}</td>
                          <td className="px-3 py-2 font-bold whitespace-nowrap">{r.lotNumber || "—"}</td>
                          <td className="px-3 py-2 font-extrabold text-indigo-900 whitespace-nowrap">{r.inspectionReportNo || r.docId}</td>
                          <td className="px-3 py-2 whitespace-nowrap">{r.operationName || "—"}</td>
                          <td className="px-3 py-2"><StatusBadge status={r.displayStatus} /></td>
                          <td className="px-3 py-2 text-[10px]">
                            {(Array.isArray(r.inspectionTimes) ? r.inspectionTimes : [])
                              .filter(Boolean)
                              .join(", ") || "—"}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap font-bold text-[10.5px]">
                            <span className="text-emerald-700">OK:{r.okCount}</span>{" "}
                            <span className="text-rose-700">NOK:{r.notOkCount}</span>{" "}
                            <span className="text-amber-700">MIS:{r.missingCount}</span>
                          </td>
                          <td className="px-3 py-2 tabular-nums whitespace-nowrap">
                            <span className="text-emerald-700 font-bold">{r.qtyGood || 0}</span> /{" "}
                            <span className="text-rose-700 font-bold">{r.qtyRejected || 0}</span>
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => setSelectedRecord(r)}
                              className="text-[10px] font-bold px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                            >
                              View
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenInForm(r)}
                              className="text-[10px] font-bold px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              onClick={() => onPrintRecord?.(r)}
                              className="text-[10px] font-bold px-2 py-1 rounded bg-slate-900 hover:bg-slate-700 text-white cursor-pointer"
                            >
                              Print
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 6: ANALYTICS (INTERACTIVE DRILL-DOWN TABLES & CARDS) */}
        {activeTab === "analytics" && (() => {
          const machineAgg = new Map();
          const inspectorAgg = new Map();
          let totalStoppagesLogged = 0;
          let total4MLogged = 0;

          for (const r of filteredRecords) {
            totalStoppagesLogged += r.stoppageCodes.length;
            total4MLogged += r.forumChangeCodes.length;

            if (r.machineInfo) {
              const m = String(r.machineInfo).trim();
              if (!machineAgg.has(m)) {
                machineAgg.set(m, { machine: m, reports: 0, lots: new Set(), good: 0, rej: 0, oos: 0 });
              }
              const row = machineAgg.get(m);
              row.reports += 1;
              if (r.lotNumber) row.lots.add(String(r.lotNumber).toUpperCase());
              row.good += r.goodQtyNum;
              row.rej += r.rejectedQtyNum;
              row.oos += r.outOfSpecCount;
            }

            for (const name of r.inspectors) {
              if (!inspectorAgg.has(name)) {
                inspectorAgg.set(name, { name, reports: 0, ok: 0, nok: 0, mis: 0 });
              }
              const row = inspectorAgg.get(name);
              row.reports += 1;
              row.ok += r.okCount;
              row.nok += r.notOkCount;
              row.mis += r.missingCount;
            }
          }

          const machineRows = Array.from(machineAgg.values()).sort((a, b) => b.reports - a.reports);
          const inspectorRows = Array.from(inspectorAgg.values()).sort((a, b) => b.reports - a.reports);

          return (
            <div className="space-y-4">
              {/* Clear Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { label: "Active Machines", value: machineRows.length, sub: machineRows[0] ? `Top: ${machineRows[0].machine}` : "None", accent: "from-blue-600 to-indigo-600" },
                  { label: "Q.A. Inspectors", value: inspectorRows.length, sub: inspectorRows[0] ? `Top: ${inspectorRows[0].name}` : "None", accent: "from-indigo-500 to-violet-600" },
                  { label: "Stoppages Logged", value: totalStoppagesLogged, sub: "Across filtered records", accent: "from-amber-500 to-orange-500" },
                  { label: "4M Changes Logged", value: total4MLogged, sub: "Man / Machine / Mat / Method", accent: "from-emerald-500 to-teal-600" },
                ].map((c) => (
                  <div
                    key={c.label}
                    className="relative overflow-hidden bg-white border border-slate-200/80 rounded-2xl p-4 shadow-sm"
                  >
                    <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${c.accent}`} />
                    <div className="text-[10.5px] font-extrabold text-slate-500 uppercase tracking-wider">
                      {c.label}
                    </div>
                    <div className="text-2xl font-black text-slate-950 mt-1.5 tabular-nums">
                      {c.value}
                    </div>
                    <div className="text-[10.5px] font-medium text-slate-500 mt-0.5 truncate">
                      {c.sub}
                    </div>
                  </div>
                ))}
              </div>

              {/* Actionable Drill-down Tables */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-white border border-slate-200/80 rounded-2xl shadow-sm overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                    <div>
                      <h3 className="text-xs font-extrabold text-slate-900 uppercase tracking-wide">
                        Machine-wise Breakdown
                      </h3>
                      <p className="text-[10px] text-slate-500">
                        Click &ldquo;View&rdquo; to filter records by machine
                      </p>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="px-3 py-2 font-bold">Machine</th>
                          <th className="px-3 py-2 font-bold text-center">Records</th>
                          <th className="px-3 py-2 font-bold text-center">Lots</th>
                          <th className="px-3 py-2 font-bold text-right">Good / Rej</th>
                          <th className="px-3 py-2 font-bold text-center">OOS</th>
                          <th className="px-3 py-2 font-bold text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {machineRows.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                              No machine data in current filter.
                            </td>
                          </tr>
                        ) : (
                          machineRows.map((m) => (
                            <tr key={m.machine} className="hover:bg-blue-50/40">
                              <td className="px-3 py-2 font-extrabold text-slate-900">{m.machine}</td>
                              <td className="px-3 py-2 text-center font-bold tabular-nums">{m.reports}</td>
                              <td className="px-3 py-2 text-center tabular-nums">{m.lots.size}</td>
                              <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                                <span className="text-emerald-700 font-bold">{m.good}</span> /{" "}
                                <span className="text-rose-700 font-bold">{m.rej}</span>
                              </td>
                              <td className="px-3 py-2 text-center">
                                {m.oos > 0 ? (
                                  <span className="px-1.5 py-0.5 rounded bg-orange-200 text-orange-950 font-bold text-[10px]">
                                    {m.oos}
                                  </span>
                                ) : (
                                  <span className="text-emerald-700 font-semibold">0</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMachineFilter(m.machine);
                                    navigateToTab("records");
                                  }}
                                  className="text-[10px] font-bold px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                                >
                                  View &rarr;
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-white border border-slate-200/80 rounded-2xl shadow-sm overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200">
                    <h3 className="text-xs font-extrabold text-slate-900 uppercase tracking-wide">
                      Q.A. Inspector Breakdown
                    </h3>
                    <p className="text-[10px] text-slate-500">
                      Click &ldquo;View&rdquo; to see reports handled by each inspector
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="px-3 py-2 font-bold">Inspector</th>
                          <th className="px-3 py-2 font-bold text-center">Records</th>
                          <th className="px-3 py-2 font-bold text-center">OK</th>
                          <th className="px-3 py-2 font-bold text-center">Not OK</th>
                          <th className="px-3 py-2 font-bold text-center">Missing</th>
                          <th className="px-3 py-2 font-bold text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {inspectorRows.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                              No inspector data in current filter.
                            </td>
                          </tr>
                        ) : (
                          inspectorRows.map((ins) => (
                            <tr key={ins.name} className="hover:bg-indigo-50/40">
                              <td className="px-3 py-2 font-extrabold text-slate-900">{ins.name}</td>
                              <td className="px-3 py-2 text-center font-bold tabular-nums">{ins.reports}</td>
                              <td className="px-3 py-2 text-center font-bold text-emerald-700 tabular-nums">{ins.ok}</td>
                              <td className="px-3 py-2 text-center font-bold text-rose-700 tabular-nums">{ins.nok}</td>
                              <td className="px-3 py-2 text-center font-bold text-amber-700 tabular-nums">{ins.mis}</td>
                              <td className="px-3 py-2 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setInspectorFilter(ins.name);
                                    navigateToTab("records");
                                  }}
                                  className="text-[10px] font-bold px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                                >
                                  View &rarr;
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Compact Clickable Stoppage & 4M Metric Cards */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-sm">
                  <h3 className="text-xs font-extrabold text-slate-900 uppercase tracking-wide mb-2.5">
                    Stoppage Reasons Count
                  </h3>
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(STOPPAGE_LABELS).map(([code, label]) => {
                      const cnt = stats.stoppageMap[code] || 0;
                      return (
                        <div
                          key={code}
                          className={`rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2 ${
                            cnt > 0
                              ? "bg-amber-50 border-amber-300 text-amber-950"
                              : "bg-slate-50 border-slate-200 text-slate-500"
                          }`}
                        >
                          <span className="text-[11px] font-semibold truncate">{label}</span>
                          <span className="text-base font-black tabular-nums">{cnt}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-sm">
                  <div className="flex items-center justify-between mb-2.5">
                    <h3 className="text-xs font-extrabold text-slate-900 uppercase tracking-wide">
                      4M Change Count
                    </h3>
                    <span className="text-[10px] text-slate-500">Click card to filter</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(FORUM_4M_LABELS).map(([code, label]) => {
                      const cnt = stats.forum4MMap[code] || 0;
                      return (
                        <button
                          key={code}
                          type="button"
                          onClick={() => {
                            if (cnt > 0) {
                              setChange4MFilter(code);
                              navigateToTab("records");
                            }
                          }}
                          className={`rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-all ${
                            cnt > 0
                              ? "bg-emerald-50 border-emerald-300 text-emerald-950 hover:shadow-sm cursor-pointer"
                              : "bg-slate-50 border-slate-200 text-slate-500 cursor-default"
                          }`}
                        >
                          <span className="text-[11px] font-semibold truncate">{label}</span>
                          <span className="text-base font-black tabular-nums">{cnt}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
      </main>

      {/* Active Lots Remaining Qty Modal */}
      {showActiveLotsModal && (
        <div
          className="fixed inset-0 z-[105] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-3"
          role="dialog"
          aria-modal="true"
          aria-labelledby="active-lots-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowActiveLotsModal(false);
          }}
        >
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3 bg-blue-700 text-white">
              <div>
                <h2 id="active-lots-title" className="text-sm font-bold">
                  Active Lots — Remaining Production Qty ({activeLotsList.length})
                </h2>
                <div className="text-[10.5px] text-blue-100">
                  Enter Lot Number to check Production &amp; Remaining Qty (Esc to close)
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowActiveLotsModal(false)}
                  className="text-xs font-bold px-3 py-1 rounded-md bg-white/15 hover:bg-white/25 text-white border border-white/25 cursor-pointer"
                >
                  &larr; Back
                </button>
                <button
                  type="button"
                  onClick={() => setShowActiveLotsModal(false)}
                  className="w-7 h-7 inline-flex items-center justify-center rounded-full hover:bg-blue-600 text-white text-lg font-bold leading-none cursor-pointer"
                  aria-label="Close Active Lots popup"
                >
                  &times;
                </button>
              </div>
            </div>

            <div className="p-4 border-b border-slate-200 space-y-3">
              <div className="relative">
                <input
                  type="text"
                  autoFocus
                  value={activeLotQuery}
                  onChange={(e) => setActiveLotQuery(e.target.value)}
                  placeholder="Enter Lot Number (e.g. 18734L28J-1) or YP / Issue / RMI..."
                  className="w-full text-sm font-semibold border border-slate-300 rounded-md px-3 py-2 pr-8 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-300"
                />
                {activeLotQuery && (
                  <button
                    type="button"
                    onClick={() => setActiveLotQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-rose-600 text-base font-bold cursor-pointer"
                    aria-label="Clear search"
                  >
                    &times;
                  </button>
                )}
              </div>

              {exactActiveLotMatch && (
                <div className="grid grid-cols-3 gap-2 rounded-lg bg-blue-50 border border-blue-200 p-3 text-center">
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Req Qty</div>
                    <div className="text-lg font-extrabold text-slate-900 tabular-nums">
                      {exactActiveLotMatch.reqQty.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-emerald-700">Production Qty</div>
                    <div className="text-lg font-extrabold text-emerald-800 tabular-nums">
                      {exactActiveLotMatch.prodQty.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-amber-800">Remaining Qty</div>
                    <div className="text-lg font-extrabold text-amber-700 tabular-nums">
                      {exactActiveLotMatch.remainingQty.toLocaleString()}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="overflow-y-auto flex-1">
              <table className="w-full text-left text-[11px]">
                <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-slate-700">
                  <tr>
                    <th className="px-3 py-2 font-bold">Lot No.</th>
                    <th className="px-3 py-2 font-bold">Issue / RMI</th>
                    <th className="px-3 py-2 font-bold">YP / Part Name</th>
                    <th className="px-3 py-2 font-bold">Machine</th>
                    <th className="px-3 py-2 font-bold text-right">Req Qty</th>
                    <th className="px-3 py-2 font-bold text-right">Prod Qty</th>
                    <th className="px-3 py-2 font-bold text-right">Remaining Qty</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredActiveLots.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No active lot with remaining qty matches &ldquo;{activeLotQuery}&rdquo;.
                      </td>
                    </tr>
                  ) : (
                    filteredActiveLots.map((l) => (
                      <tr
                        key={l.lotNo}
                        onClick={() => setActiveLotQuery(l.lotNo)}
                        className={`cursor-pointer transition-colors ${
                          exactActiveLotMatch?.lotNo === l.lotNo
                            ? "bg-blue-50"
                            : "hover:bg-slate-50"
                        }`}
                      >
                        <td className="px-3 py-2 font-extrabold text-blue-900 whitespace-nowrap">
                          {l.lotNo}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {l.issueNo || "—"} / {l.rmiNo || "—"}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900">{l.partNumber || "—"}</div>
                          <div className="text-[10px] text-slate-500 truncate max-w-[180px]">
                            {l.partName || "—"}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">{l.machineInfo || "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {l.reqQty.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums font-semibold text-emerald-700">
                          {l.prodQty.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums font-extrabold text-amber-700">
                          {l.remainingQty.toLocaleString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Detail Lifecycle Modal */}
      {selectedRecord && (
        <div
          className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-3"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3 bg-slate-900 text-white">
              <div>
                <h2 className="text-sm font-bold">
                  Record Lifecycle: {selectedRecord.inspectionReportNo || selectedRecord.lotNumber || selectedRecord.settingApprovalNo || selectedRecord.docId}
                </h2>
                <div className="text-[10.5px] text-slate-300">
                  Doc ID: {selectedRecord.docId} &bull; Date: {formatDateShort(selectedRecord.effectiveDate)}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedRecord(null)}
                  className="text-xs font-bold px-3 py-1.5 rounded bg-white/15 hover:bg-white/25 text-white border border-white/25 cursor-pointer"
                >
                  &larr; Back
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onPrintRecord?.(selectedRecord);
                    setSelectedRecord(null);
                  }}
                  className="text-xs font-bold px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                >
                  Print / PDF
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleOpenInForm(selectedRecord);
                    setSelectedRecord(null);
                  }}
                  className="text-xs font-bold px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                >
                  Open in Form
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedRecord(null)}
                  className="w-7 h-7 rounded-full hover:bg-slate-700 text-lg font-bold leading-none cursor-pointer"
                  aria-label="Close"
                >
                  &times;
                </button>
              </div>
            </div>

            <div className="overflow-y-auto p-4 space-y-4 text-xs">
              {/* Step-by-step Lifecycle */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                <div className="rounded-lg border border-slate-200 p-3 bg-slate-50/70">
                  <div className="text-[10px] font-extrabold uppercase text-slate-500 mb-1">
                    1. Material Issue Entry
                  </div>
                  <div><b>Issue No:</b> {selectedRecord.issueNo || "—"} | <b>RMI:</b> {selectedRecord.rmiNo || "—"}</div>
                  <div><b>Size:</b> {selectedRecord.rmSize || "—"} | <b>Grade:</b> {selectedRecord.grade || "—"}</div>
                  <div><b>Issue Wt:</b> {selectedRecord.issueWt || "—"} | <b>CH Wt:</b> {selectedRecord.chWt || "—"}</div>
                  <div><b>Req Qty:</b> {selectedRecord.reqQty || "—"}</div>
                </div>

                <div className="rounded-lg border border-amber-200 p-3 bg-amber-50/50">
                  <div className="text-[10px] font-extrabold uppercase text-amber-800 mb-1">
                    2. Setting Approval &amp; Lot
                  </div>
                  <div><b>STA No:</b> {selectedRecord.settingApprovalNo || "—"} | <b>Lot No:</b> {selectedRecord.lotNumber || "—"}</div>
                  <div><b>Setting Time:</b> {selectedRecord.settingDateTime || "—"}</div>
                  <div><b>Q.A. Sign:</b> {selectedRecord.qaSettingSign || "—"}</div>
                  <div className="mt-2">
                    <SettingTimeline
                      history={selectedRecord.settingHistory}
                      lotNumber={selectedRecord.lotNumber}
                    />
                  </div>
                </div>

                <div className="rounded-lg border border-indigo-200 p-3 bg-indigo-50/50">
                  <div className="text-[10px] font-extrabold uppercase text-indigo-800 mb-1">
                    3. Inspection, Qty &amp; 4M
                  </div>
                  <div><b>Inspection No:</b> {selectedRecord.inspectionReportNo || "—"}</div>
                  <div><b>Good / Rejected:</b> {selectedRecord.qtyGood || 0} / {selectedRecord.qtyRejected || 0}</div>
                  <div>
                    <b>Stoppage:</b>{" "}
                    {selectedRecord.stoppageCodes.map((c) => STOPPAGE_LABELS[c] || c).join(", ") || "None"}
                  </div>
                  <div>
                    <b>4M:</b>{" "}
                    {selectedRecord.forumChangeCodes
                      .map((c) => {
                        const rem = selectedRecord.forumChangeRemarks?.[c];
                        return `${FORUM_4M_LABELS[c] || c}${rem ? ` (${rem})` : ""}`;
                      })
                      .join(", ") || "None"}
                  </div>
                </div>
              </div>

              {/* Table Preview */}
              <div className="border border-slate-300 rounded-lg overflow-x-auto">
                <table className="w-full text-[10px] border-collapse">
                  <thead className="bg-slate-200 text-slate-900">
                    <tr>
                      <th className="border border-slate-300 px-1.5 py-1">Sr</th>
                      <th className="border border-slate-300 px-1.5 py-1">Dimension</th>
                      <th className="border border-slate-300 px-1.5 py-1">Min</th>
                      <th className="border border-slate-300 px-1.5 py-1">Max</th>
                      <th className="border border-slate-300 px-1.5 py-1">Instrument</th>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <th key={`s${n}`} className="border border-slate-300 px-1 py-1">S{n}</th>
                      ))}
                      {[1, 2, 3, 4, 5, 6].map((n) => (
                        <th key={`i${n}`} className="border border-slate-300 px-1 py-1">I{n}</th>
                      ))}
                      <th className="border border-slate-300 px-1 py-1">Last</th>
                      <th className="border border-slate-300 px-1.5 py-1">Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedRecord.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-50">
                        {[0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 19].map((cIdx) => {
                          const oos = isSettingOutOfSpec(row, cIdx);
                          return (
                            <td
                              key={cIdx}
                              className={`border border-slate-200 px-1 py-0.5 ${
                                oos ? "bg-orange-200 text-orange-950 font-bold" : ""
                              } ${cIdx === 0 || cIdx >= 6 && cIdx <= 17 ? "text-center" : ""}`}
                            >
                              {row[cIdx]}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
