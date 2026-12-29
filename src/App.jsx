import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, deleteDoc, doc, getDoc, getDocs, runTransaction, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import { fetchSheetCsv } from "./utils/csvParser";
import PrintView from "./components/PrintView";
import YuLogo from "./components/YuLogo";
import ComboBoxCell from "./components/ComboBoxCell";
import { isSettingOutOfSpec } from "./utils/specCheck";

const DEFAULT_ROW_COUNT = 10;
const TOTAL_COLS = 20;
const REPORTS_COLLECTION = "INSPECTION REPORTS";
const COUNTER_DOC_PATH = ["_counters", "inspectionReports"];
const PART_DETAILS_CSV_URL = import.meta.env.VITE_PART_DETAILS_CSV_URL || "";
const ISSUE_DETAILS_CSV_URL = import.meta.env.VITE_ISSUE_DETAILS_CSV_URL || "";

// 20 columns summing to exactly 100.0%
const COL_WIDTHS = [
  "w-[2.6%]", // A: Sr. No.
  "w-[8.4%]", // B: Dimension
  "w-[6.2%]", // C: SIZE (MIN)
  "w-[6.2%]", // D: SIZE (MAX)
  "w-[8.2%]", // E: INSTRUMENT
  "w-[7.2%]", // F: SAMPLE SIZE & FREQUENCY
  "w-[3.2%]", // G: Setting 1
  "w-[3.2%]", // H: Setting 2
  "w-[3.2%]", // I: Setting 3
  "w-[3.2%]", // J: Setting 4
  "w-[3.2%]", // K: Setting 5
  "w-[4.4%]", // L: Insp Time 1
  "w-[4.4%]", // M: Insp Time 2
  "w-[4.4%]", // N: Insp Time 3
  "w-[4.4%]", // O: Insp Time 4
  "w-[4.4%]", // P: Insp Time 5
  "w-[4.4%]", // Q: Insp Time 6
  "w-[5.6%]", // R: Last Pcs Insp. By Q.A. Insp.
  "w-[6.4%]", // S: Correct / Incorrect
  "w-[6.8%]", // T: REMARKS
];

const createEmptyRow = () => Array(TOTAL_COLS).fill("");

const normalizeKey = (val) =>
  String(val ?? "")
    .replace(/[\s\-_/]/g, "")
    .toUpperCase();

const normalizeHeaderKey = (val) =>
  String(val ?? "")
    .replace(/[\s.\-_/]/g, "")
    .toUpperCase();

const getIssueField = (issue, candidates) => {
  if (!issue || typeof issue !== "object") return "";
  for (const key of candidates) {
    if (issue[key] !== undefined && String(issue[key]).trim() !== "") {
      return String(issue[key]).trim();
    }
  }
  const normalizedCandidates = candidates.map(normalizeHeaderKey);
  for (const [k, v] of Object.entries(issue)) {
    if (normalizedCandidates.includes(normalizeHeaderKey(k))) {
      const str = String(v ?? "").trim();
      if (str !== "") return str;
    }
  }
  return "";
};

const MONTH_CODES = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L"];

// Build Lot Number prefix: RMI NO + Month code (A=Jan..L=Dec) + 2-digit Date + "J-"
const buildLotPrefix = (rmiNo, reportDate) => {
  const cleanRmi = String(rmiNo ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s/]+/g, "");
  if (!cleanRmi) return "";

  let monthIdx = new Date().getMonth();
  let day = new Date().getDate();
  const m = String(reportDate ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    monthIdx = Math.max(0, Math.min(11, parseInt(m[2], 10) - 1));
    day = parseInt(m[3], 10);
  }
  const monthCode = MONTH_CODES[monthIdx] || "A";
  const dayStr = String(day).padStart(2, "0");
  return `${cleanRmi}${monthCode}${dayStr}J-`;
};

// Find highest trailing numeric sequence for a given Lot prefix
const getMaxLotSequence = (prefix, lotIds) => {
  if (!prefix) return 0;
  const upperPrefix = prefix.toUpperCase();
  let maxSeq = 0;
  for (const id of lotIds) {
    const clean = String(id ?? "").trim().toUpperCase();
    if (!clean.startsWith(upperPrefix)) continue;
    const suffix = clean.slice(upperPrefix.length);
    if (/^\d+$/.test(suffix)) {
      maxSeq = Math.max(maxSeq, parseInt(suffix, 10));
    }
  }
  return maxSeq;
};

// Build deterministic Firestore doc ID for an in-progress (no Lot No. yet) sheet
// keyed by ISSUE NO. + RMI NO — NO DRAFT-XX IDs generated!
const buildPendingDocId = (issueNo, rmiNo) => {
  const cleanIssue = String(issueNo ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\-_]/g, "");
  const cleanRmi = String(rmiNo ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\-_]/g, "");
  if (!cleanIssue || !cleanRmi) return "";
  return `PENDING__${cleanIssue}__${cleanRmi}`;
};

const isPendingDocId = (idStr) =>
  String(idStr ?? "").trim().toUpperCase().startsWith("PENDING__");

const formatIrNumber = (num) => `YQA-IR-${String(num).padStart(2, "0")}`;

const parseIrNumber = (irStr) => {
  const match = String(irStr ?? "")
    .trim()
    .toUpperCase()
    .match(/^YQA-IR-(\d+)$/);
  return match ? parseInt(match[1], 10) : 0;
};

const getTodayDateInput = () => {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
};

const formatDatePrint = (val) => {
  if (!val) return "";
  const m = String(val).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(val);
};

const formatDateTimePrint = (val) => {
  if (!val) return "";
  const m = String(val).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}` : String(val);
};

// Parse Excel-formatted "M/D/YYYY H:MM(:SS)" into HTML date & datetime-local values
const parseExcelDateTime = (raw) => {
  const str = String(raw ?? "").trim();
  if (!str) return { date: "", dateTime: "" };

  const m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    const month = String(m[1]).padStart(2, "0");
    const day = String(m[2]).padStart(2, "0");
    const hour = m[4] !== undefined ? String(m[4]).padStart(2, "0") : "00";
    const minute = m[5] !== undefined ? String(m[5]).padStart(2, "0") : "00";
    const date = `${year}-${month}-${day}`;
    return { date, dateTime: `${date}T${hour}:${minute}` };
  }

  return { date: "", dateTime: "" };
};

const createEmptySettingHistory = () =>
  Array.from({ length: 5 }, () => ({ status: "", remarks: "" }));

const SETTING_ORDINALS = ["1st", "2nd", "3rd", "4th", "5th"];

const createInitialState = (irNo = "YQA-IR-01") => ({
  inspectionReportNo: irNo,
  operationTitle: "1st OPERATION",
  processType: "",
  reportDate: getTodayDateInput(),
  partName: "",
  partNumber: "",
  customerName: "",
  lotNumber: "",
  machineInfo: "",
  toolDieNumber: "",
  operatorName: "",
  operationName: "",
  issueNo: "",
  rmSize: "",
  grade: "",
  rmiNo: "",
  issueWt: "",
  chWt: "",
  reqQty: "",
  productionQty: "",
  balanceQty: "",
  settingDateTime: "",
  settingHistory: createEmptySettingHistory(),
  inspectionDates: Array(6).fill(""),
  inspectionTimes: Array(6).fill(""),
  rows: Array.from({ length: DEFAULT_ROW_COUNT }, createEmptyRow),
  operatorSign: "",
  qaInspSign: "",
  qtyGood: "",
  qtyRejected: "",
  totalProdLeft: "",
  totalProdRight: "",
  stoppageReasonText: "",
  stoppageCodes: [],
  forumChangeCodes: [],
  forumChangeRemarks: {},
  inspectedBy: "",
  approvedBy: "",
});

const STOPPAGE_OPTIONS = [
  { code: "1", label: "1. Tooling change", colSpan: 2 },
  { code: "2", label: "2. New setting", colSpan: 3 },
  { code: "3", label: "3. Loading wire on machine", colSpan: 5 },
  { code: "4", label: "4. Any other problem", colSpan: 5 },
];

const FORUM_CHANGE_OPTIONS = [
  { code: "1", label: "1. Man", colSpan: 2 },
  { code: "2", label: "2. Machine", colSpan: 3 },
  { code: "3", label: "3. Material", colSpan: 5 },
  { code: "4", label: "4. Method", colSpan: 5 },
];

const cellBorder = "border border-slate-900 align-middle p-0 break-words";
const headerShaded = `${cellBorder} bg-slate-200/80 print:bg-[#eaeaea] print-exact`;
const lightShaded = `${cellBorder} bg-slate-100/90 print:bg-[#f5f5f5] print-exact`;
const baseInput =
  "w-full h-full min-h-[26px] border-0 bg-transparent outline-none text-[11.5px] text-slate-950 px-1.5 py-0.5 transition-colors focus:bg-blue-50 focus:shadow-[inset_0_0_0_1.5px_#3b82f6] print:min-h-[20px] print:text-[10px] print:focus:bg-transparent print:focus:shadow-none";

export default function App() {
  const [form, setForm] = useState(() => createInitialState("YQA-IR-01"));
  const [isLoadedReport, setIsLoadedReport] = useState(false);
  const [hasSelectedExistingLot, setHasSelectedExistingLot] = useState(false);
  const [loadedDocId, setLoadedDocId] = useState("");
  const [isEditMode, setIsEditMode] = useState(false);

  // Firestore data caches
  const [issueDetails, setIssueDetails] = useState([]);
  const [partDetails, setPartDetails] = useState([]);
  const [savedIrList, setSavedIrList] = useState([]);
  const [savedPendingIds, setSavedPendingIds] = useState([]);
  const [savedLotIds, setSavedLotIds] = useState([]);
  const [dbLoading, setDbLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [generatedLotPopup, setGeneratedLotPopup] = useState("");

  // Searchable dropdown states
  const [showLotDropdown, setShowLotDropdown] = useState(false);
  const [showIrDropdown, setShowIrDropdown] = useState(false);

  const gridBodyRef = useRef(null);
  const lotBoxRef = useRef(null);
  const irBoxRef = useRef(null);
  const rowsBackupRef = useRef(null);

  const showToast = (message, type = "info") => {
    setToast({ message, type });
    window.clearTimeout(window.__irToastTimer);
    window.__irToastTimer = window.setTimeout(() => setToast(null), 3200);
  };

  // Load live Google Sheet CSV (with automatic Firestore fallback) + saved IR counter
  const loadData = useCallback(async (isManualSync = false) => {
    setDbLoading(true);
    try {
      const fetchIssues = async () => {
        if (ISSUE_DETAILS_CSV_URL) {
          try {
            const csvRows = await fetchSheetCsv(ISSUE_DETAILS_CSV_URL);
            if (csvRows.length > 0 && "LOT NO" in csvRows[0]) {
              return csvRows;
            }
          } catch (err) {
            console.warn("ISSUE DETAILS CSV failed, falling back to Firestore:", err);
          }
        }
        const issueSnap = await getDocs(collection(db, "ISSUE DETAILS"));
        return issueSnap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a._rowIndex ?? 0) - (b._rowIndex ?? 0));
      };

      const fetchParts = async () => {
        if (PART_DETAILS_CSV_URL) {
          try {
            const csvRows = await fetchSheetCsv(PART_DETAILS_CSV_URL);
            if (csvRows.length > 0 && "Y.P./NPD NUMBER" in csvRows[0]) {
              return csvRows;
            }
          } catch (err) {
            console.warn("PART DETAILS CSV failed, falling back to Firestore:", err);
          }
        }
        const partSnap = await getDocs(collection(db, "PART DETAILS"));
        return partSnap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a._rowIndex ?? 0) - (b._rowIndex ?? 0));
      };

      const [issuesRes, partsRes, reportRes, counterRes] = await Promise.allSettled([
        fetchIssues(),
        fetchParts(),
        getDocs(collection(db, REPORTS_COLLECTION)),
        getDoc(doc(db, COUNTER_DOC_PATH[0], COUNTER_DOC_PATH[1])),
      ]);

      const errors = [];

      if (issuesRes.status === "fulfilled") {
        setIssueDetails(issuesRes.value);
      } else {
        console.error("ISSUE DETAILS load failed:", issuesRes.reason);
        errors.push(`ISSUE DETAILS: ${issuesRes.reason?.code || issuesRes.reason?.message || "failed"}`);
      }

      if (partsRes.status === "fulfilled") {
        setPartDetails(partsRes.value);
      } else {
        console.error("PART DETAILS load failed:", partsRes.reason);
        errors.push(`PART DETAILS: ${partsRes.reason?.code || partsRes.reason?.message || "failed"}`);
      }

      let irIds = [];
      let pendingIds = [];
      let lotReportIds = [];
      if (reportRes.status === "fulfilled") {
        const allDocIds = reportRes.value.docs.map((d) => d.id);
        irIds = allDocIds
          .filter((id) => parseIrNumber(id) > 0)
          .sort((a, b) => parseIrNumber(a) - parseIrNumber(b));
        pendingIds = allDocIds.filter((id) => isPendingDocId(id));
        lotReportIds = allDocIds.filter(
          (id) => parseIrNumber(id) === 0 && !isPendingDocId(id)
        );
        setSavedIrList(irIds);
        setSavedPendingIds(pendingIds);
        setSavedLotIds(lotReportIds);
      } else {
        console.error("INSPECTION REPORTS load failed:", reportRes.reason);
        errors.push(`REPORTS: ${reportRes.reason?.code || reportRes.reason?.message || "failed"}`);
      }

      const counterNum =
        counterRes.status === "fulfilled" && counterRes.value.exists()
          ? Number(counterRes.value.data()?.lastNumber ?? 0)
          : 0;
      const maxSavedNum = irIds.reduce((max, id) => Math.max(max, parseIrNumber(id)), 0);
      const nextIr = formatIrNumber(Math.max(maxSavedNum, counterNum) + 1);
      setForm((prev) => ({
        ...prev,
        inspectionReportNo: prev.lotNumber ? prev.inspectionReportNo : nextIr,
      }));

      if (errors.length > 0) {
        showToast(errors[0], "error");
      } else if (isManualSync) {
        showToast("Sheet data synced!", "success");
      }
    } catch (err) {
      console.error("Failed to load data:", err);
      showToast("Data load error — check console/rules", "error");
    } finally {
      setDbLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  // Close dropdowns on outside click or Escape key
  useEffect(() => {
    const handleOutside = (e) => {
      if (lotBoxRef.current && !lotBoxRef.current.contains(e.target)) {
        setShowLotDropdown(false);
      }
      if (irBoxRef.current && !irBoxRef.current.contains(e.target)) {
        setShowIrDropdown(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setShowLotDropdown(false);
        setShowIrDropdown(false);
        const active = document.activeElement;
        if (
          active &&
          ((lotBoxRef.current && lotBoxRef.current.contains(active)) ||
            (irBoxRef.current && irBoxRef.current.contains(active)))
        ) {
          active.blur();
        }
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // Filtered Lot No suggestions (searches LOT NO, YP NO, PART NAME, UNIQUEID, MACHINE NO)
  const dimensionOptions = useMemo(() => {
    const seen = new Set();
    const list = [];
    for (const p of partDetails) {
      const val = getIssueField(p, ["DIMENSION", "Dimension"]);
      if (!val) continue;
      const key = val.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(val);
      }
    }
    return list.sort((a, b) => a.localeCompare(b));
  }, [partDetails]);

  const instrumentOptions = useMemo(() => {
    const seen = new Set();
    const list = [];
    for (const p of partDetails) {
      const val = getIssueField(p, ["INSTRUMENT", "Instrument"]);
      if (!val) continue;
      const key = val.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(val);
      }
    }
    return list.sort((a, b) => a.localeCompare(b));
  }, [partDetails]);

  const sampleFreqOptions = useMemo(() => {
    const seen = new Set();
    const list = [];
    for (const p of partDetails) {
      const val = getIssueField(p, [
        "SAMPLE SIZE & FREQUENCY",
        "SAMPLE SIZE AND FREQUENCY",
        "Sample Size & Frequency",
      ]);
      if (!val) continue;
      const key = val.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(val);
      }
    }
    return list.sort((a, b) => a.localeCompare(b));
  }, [partDetails]);

  const filteredLots = useMemo(() => {
    const q = form.lotNumber.trim().toLowerCase();
    const list = q
      ? issueDetails.filter((item) => {
          const lot = String(item["LOT NO"] ?? "").toLowerCase();
          const yp = String(item["YP NO"] ?? "").toLowerCase();
          const part = String(item["PART NAME"] ?? "").toLowerCase();
          const uid = String(item["UNIQUEID"] ?? "").toLowerCase();
          const machine = String(item["MACHINE NO"] ?? "").toLowerCase();
          const issueNo = getIssueField(item, ["ISSUE NO.", "ISSUE NO"]).toLowerCase();
          return (
            lot.includes(q) ||
            yp.includes(q) ||
            part.includes(q) ||
            uid.includes(q) ||
            machine.includes(q) ||
            issueNo.includes(q)
          );
        })
      : issueDetails;
    return list.slice(0, 40);
  }, [form.lotNumber, issueDetails]);

  // Filtered saved IR numbers + finalized Lot reports (pending sheets are opened by ISSUE NO. + RMI NO + Enter)
  const allSavedReportIds = useMemo(
    () => [...savedIrList, ...savedLotIds],
    [savedIrList, savedLotIds]
  );

  const filteredIrs = useMemo(() => {
    const q = form.inspectionReportNo.trim().toUpperCase();
    if (!q) return allSavedReportIds;
    return allSavedReportIds.filter((id) => id.toUpperCase().includes(q));
  }, [form.inspectionReportNo, allSavedReportIds]);

  const isPendingReport = isPendingDocId(loadedDocId);
  const isCompletedLotReport =
    isLoadedReport && !isPendingReport && parseIrNumber(loadedDocId) === 0;
  const isLotGenerationMode =
    !hasSelectedExistingLot && !isCompletedLotReport && Boolean(form.rmiNo.trim());

  // How many Setting History steps are currently visible (1st always, +next only if previous is "Not OK", max 5)
  const visibleSettingCount = useMemo(() => {
    const history = Array.isArray(form.settingHistory)
      ? form.settingHistory
      : createEmptySettingHistory();
    let count = 1;
    for (let i = 0; i < 4; i++) {
      if (history[i]?.status === "Not OK") {
        count = i + 2;
      } else {
        break;
      }
    }
    return count;
  }, [form.settingHistory]);

  const missingFieldsForLot = useMemo(() => {
    const missing = [];
    const requiredFields = [
      ["partName", "Part Name"],
      ["partNumber", "Part Number"],
      ["customerName", "Customer Name"],
      ["machineInfo", "Machine Name & Number"],
      ["toolDieNumber", "Tool & Die Number"],
      ["operatorName", "Operator Name"],
      ["operationName", "Operation"],
      ["issueNo", "ISSUE NO."],
      ["rmSize", "SIZE"],
      ["grade", "GRADE"],
      ["rmiNo", "RMI NO"],
      ["issueWt", "ISSUE WT"],
      ["chWt", "CH WT."],
      ["reqQty", "REQ. QTY"],
      ["productionQty", "Production Qty"],
      ["balanceQty", "Balance Quantity"],
      ["operatorSign", "Operator Sign."],
      ["qaInspSign", "Q.A. Insp. Sign"],
      ["totalProdLeft", "Total Production (as per lot)"],
      ["totalProdRight", "Balance Production (as per lot)"],
      ["qtyGood", "Qty of Good / OK Material"],
      ["qtyRejected", "Qty of Rejected Material"],
      ["inspectedBy", "Inspected By"],
      ["approvedBy", "Approved By"],
    ];

    for (const [key, label] of requiredFields) {
      if (!String(form[key] ?? "").trim()) {
        missing.push(label);
      }
    }

    const hasTableData = form.rows.some((row) =>
      row.some((cell) => String(cell ?? "").trim() !== "")
    );
    if (!hasTableData) {
      missing.push("Inspection table rows");
    }

    const settingHistory = Array.isArray(form.settingHistory)
      ? form.settingHistory
      : createEmptySettingHistory();
    for (let i = 0; i < visibleSettingCount; i++) {
      const entry = settingHistory[i] || { status: "", remarks: "" };
      if (!entry.status) {
        missing.push(`${SETTING_ORDINALS[i]} Setting status (OK / Not OK)`);
        break;
      }
      if (entry.status === "Not OK" && !String(entry.remarks ?? "").trim()) {
        missing.push(`${SETTING_ORDINALS[i]} Setting remarks`);
      }
    }

    return missing;
  }, [form, visibleSettingCount]);

  const isSheetCompleteForLot = missingFieldsForLot.length === 0;

  const previewGeneratedLotNo = useMemo(() => {
    if (!isLotGenerationMode) return "";
    const prefix = buildLotPrefix(form.rmiNo, form.reportDate);
    if (!prefix) return "";
    const existingLots = [
      ...issueDetails.map((item) => item["LOT NO"]),
      ...savedLotIds,
    ];
    const nextSeq = getMaxLotSequence(prefix, existingLots) + 1;
    return `${prefix}${nextSeq}`;
  }, [isLotGenerationMode, form.rmiNo, form.reportDate, issueDetails, savedLotIds]);

  const matchPartDetailsRows = (ypNo, processName, exactOnly = false) => {
    const ypNorm = normalizeKey(ypNo);
    const procNorm = normalizeKey(processName);
    if (!ypNorm) return { finalMatches: [], autoRows: [], matchedOp: "" };

    const allMatches = partDetails.filter((p) => {
      const pYpNorm = normalizeKey(p["Y.P./NPD NUMBER"]);
      if (!pYpNorm) return false;
      return exactOnly
        ? pYpNorm === ypNorm
        : pYpNorm.includes(ypNorm) || ypNorm.includes(pYpNorm);
    });

    const processMatches =
      procNorm && allMatches.length > 0
        ? allMatches.filter((p) => {
            const pProcNorm = normalizeKey(p["PROCESS"]);
            return pProcNorm && (pProcNorm.includes(procNorm) || procNorm.includes(pProcNorm));
          })
        : [];

    const finalMatches = processMatches.length > 0 ? processMatches : allMatches;
    const autoRows = finalMatches.map((p, idx) => {
      const row = createEmptyRow();
      row[0] = String(p["SR. NO"] ?? idx + 1);
      row[1] = String(p["DIMENSION"] ?? "");
      row[2] = String(p["SIZE (MIN)"] ?? "");
      row[3] = String(p["SIZE (MAX)"] ?? "");
      row[4] = String(p["INSTRUMENT"] ?? "");
      row[5] = String(p["SAMPLE SIZE & FREQUENCY"] ?? "");
      return row;
    });
    const matchedOp = finalMatches[0]?.["OPERATION"]
      ? String(finalMatches[0]["OPERATION"])
      : "";

    return { finalMatches, autoRows, matchedOp };
  };

  const hasAnyRowData = (rows) =>
    rows.some((row) => row.some((cell) => String(cell ?? "").trim() !== ""));

  const updateField = (field, value) => {
    let matchedIssue = null;
    let fetchedPartRowsCount = 0;

    const isFirstProcessEditable = !hasSelectedExistingLot && !isCompletedLotReport;

    if (isFirstProcessEditable && (field === "issueNo" || field === "rmiNo")) {
      const valNorm = normalizeKey(value);
      if (valNorm.length >= 2) {
        matchedIssue = issueDetails.find((item) => {
          const itemIssue = normalizeKey(getIssueField(item, ["ISSUE NO.", "ISSUE NO"]));
          const itemRmi = normalizeKey(getIssueField(item, ["RMI NO", "RMI NO.", "RM NO"]));
          return field === "issueNo"
            ? itemIssue && itemIssue === valNorm
            : itemRmi && itemRmi === valNorm;
        });
      }
    }

    let matchedPartResult = null;
    if (matchedIssue && !hasAnyRowData(form.rows)) {
      const ypNo = String(matchedIssue["YP NO"] ?? "").trim();
      const proc = String(matchedIssue["PROCESS-1"] ?? form.operationName ?? "").trim();
      if (ypNo) {
        const res = matchPartDetailsRows(ypNo, proc, false);
        if (res.finalMatches.length > 0) {
          matchedPartResult = res;
          fetchedPartRowsCount = res.finalMatches.length;
        }
      }
    } else if (
      isFirstProcessEditable &&
      (field === "partNumber" || field === "operationName") &&
      !hasAnyRowData(form.rows)
    ) {
      const nextPart = field === "partNumber" ? value : form.partNumber;
      const nextOp = field === "operationName" ? value : form.operationName;
      if (String(nextPart ?? "").trim()) {
        const res = matchPartDetailsRows(nextPart, nextOp, true);
        if (res.finalMatches.length > 0) {
          matchedPartResult = res;
          fetchedPartRowsCount = res.finalMatches.length;
        }
      }
    }

    setForm((prev) => {
      const next = { ...prev, [field]: value };

      if (matchedIssue) {
        // Auto-fill header metadata fields from ISSUE DETAILS
        const partName = String(matchedIssue["PART NAME"] ?? "").trim();
        const ypNo = String(matchedIssue["YP NO"] ?? "").trim();
        const customer = getIssueField(matchedIssue, ["CUSTOMER NAME", "CUSTOMER"]);
        const machine = String(matchedIssue["MACHINE NO"] ?? "").trim();
        const toolDie = getIssueField(matchedIssue, ["TOOL & DIE", "TOOL & DIE NUMBER", "DIE NO"]);
        const operator = getIssueField(matchedIssue, ["OPERATOR NAME", "OPERATOR"]);
        const process1 = String(matchedIssue["PROCESS-1"] ?? "").trim();

        if (partName) next.partName = partName;
        if (ypNo) next.partNumber = ypNo;
        if (customer) next.customerName = customer;
        if (machine) next.machineInfo = machine;
        if (toolDie) next.toolDieNumber = toolDie;
        if (operator) next.operatorName = operator;
        if (process1) next.operationName = process1;

        // Fill any empty Issue & Material Details fields from the matched row
        if (field !== "issueNo" && !next.issueNo) {
          next.issueNo = getIssueField(matchedIssue, ["ISSUE NO.", "ISSUE NO"]);
        }
        if (!next.rmSize) {
          next.rmSize = getIssueField(matchedIssue, ["SIZE", "RM SIZE", "WIRE SIZE"]);
        }
        if (!next.grade) {
          next.grade = getIssueField(matchedIssue, ["GRADE", "MATERIAL GRADE"]);
        }
        if (field !== "rmiNo" && !next.rmiNo) {
          next.rmiNo = getIssueField(matchedIssue, ["RMI NO", "RMI NO.", "RM NO"]);
        }
        if (!next.issueWt) {
          next.issueWt = getIssueField(matchedIssue, ["ISSUE WT", "ISSUE WT.", "ISSUE WEIGHT"]);
        }
        if (!next.chWt) {
          next.chWt = getIssueField(matchedIssue, ["CH WT.", "CH WT", "CH WEIGHT"]);
        }
        if (!next.reqQty) {
          next.reqQty = getIssueField(matchedIssue, ["REQ. QTY", "REQ QTY", "REQUIRED QTY", "REQ. QUANTITY"]);
        }
        if (!next.productionQty) {
          next.productionQty = getIssueField(matchedIssue, [
            "Production Qty",
            "PRODUCTION QTY",
            "PROD QTY",
            "PROD. QTY",
            "PRODUCTION QUANTITY",
          ]);
        }
        if (!next.balanceQty) {
          next.balanceQty = getIssueField(matchedIssue, [
            "Balance Quantity",
            "BALANCE QUANTITY",
            "BALANCE QTY",
            "BAL QTY",
            "BAL. QTY",
          ]);
        }
      }

      if (matchedPartResult && !hasAnyRowData(prev.rows)) {
        next.rows = matchedPartResult.autoRows;
        if (matchedPartResult.matchedOp) {
          next.operationTitle = matchedPartResult.matchedOp;
        }
      }

      return next;
    });

    if (matchedIssue && fetchedPartRowsCount > 0) {
      showToast(
        `Matched ISSUE DETAILS & loaded ${fetchedPartRowsCount} dimension row(s) — editable before Lot No.`,
        "success"
      );
    } else if (matchedIssue) {
      showToast("Matched ISSUE DETAILS — header auto-filled", "success");
    } else if (fetchedPartRowsCount > 0) {
      showToast(
        `Loaded ${fetchedPartRowsCount} dimension row(s) from PART DETAILS — editable before Lot No.`,
        "success"
      );
    }
  };

  const updateInspectionDate = (index, value) => {
    setForm((prev) => {
      const next = [...prev.inspectionDates];
      next[index] = value;
      return { ...prev, inspectionDates: next };
    });
  };

  const updateInspectionTime = (index, value) => {
    setForm((prev) => {
      const next = [...prev.inspectionTimes];
      next[index] = value;
      return { ...prev, inspectionTimes: next };
    });
  };

  const updateCell = (rowIndex, colIndex, value) => {
    setForm((prev) => {
      const nextRows = prev.rows.map((row, r) =>
        r === rowIndex ? row.map((cell, c) => (c === colIndex ? value : cell)) : row
      );
      return { ...prev, rows: nextRows };
    });
  };

  const toggleStoppageCode = (code) => {
    setForm((prev) => {
      const exists = prev.stoppageCodes.includes(code);
      const stoppageCodes = exists
        ? prev.stoppageCodes.filter((c) => c !== code)
        : [...prev.stoppageCodes, code];
      return { ...prev, stoppageCodes };
    });
  };

  const toggleForumChangeCode = (code) => {
    setForm((prev) => {
      const currentCodes = Array.isArray(prev.forumChangeCodes) ? prev.forumChangeCodes : [];
      const exists = currentCodes.includes(code);
      const forumChangeCodes = exists
        ? currentCodes.filter((c) => c !== code)
        : [...currentCodes, code];
      return { ...prev, forumChangeCodes };
    });
  };

  const updateForumChangeRemark = (code, text) => {
    setForm((prev) => ({
      ...prev,
      forumChangeRemarks: {
        ...(prev.forumChangeRemarks && typeof prev.forumChangeRemarks === "object"
          ? prev.forumChangeRemarks
          : {}),
        [code]: text,
      },
    }));
  };

  const updateSettingHistoryStatus = (index, status) => {
    setForm((prev) => {
      const current = Array.isArray(prev.settingHistory)
        ? prev.settingHistory
        : createEmptySettingHistory();
      const next = current.map((item, idx) => {
        if (idx < index) return item;
        if (idx === index) {
          const nextStatus = item.status === status ? "" : status;
          return {
            status: nextStatus,
            remarks: nextStatus === "Not OK" ? item.remarks : "",
          };
        }
        // Reset downstream settings when an earlier setting is changed
        return { status: "", remarks: "" };
      });
      return { ...prev, settingHistory: next };
    });
  };

  const updateSettingHistoryRemarks = (index, remarks) => {
    setForm((prev) => {
      const current = Array.isArray(prev.settingHistory)
        ? prev.settingHistory
        : createEmptySettingHistory();
      const next = current.map((item, idx) =>
        idx === index ? { ...item, remarks } : item
      );
      return { ...prev, settingHistory: next };
    });
  };

  // Select a Lot No from Firestore ISSUE DETAILS and auto-fill header + PART DETAILS rows
  const handleSelectLot = (issue) => {
    const ypNo = String(issue["YP NO"] ?? "").trim();
    const process1 = String(issue["PROCESS-1"] ?? "").trim();
    const ypNorm = normalizeKey(ypNo);
    const procNorm = normalizeKey(process1);

    // Match PART DETAILS rows by Y.P./NPD NUMBER
    const allMatches = ypNorm
      ? partDetails.filter((p) => {
          const pYpNorm = normalizeKey(p["Y.P./NPD NUMBER"]);
          return pYpNorm && (pYpNorm.includes(ypNorm) || ypNorm.includes(pYpNorm));
        })
      : [];

    // Prefer rows matching PROCESS-1 when available
    const processMatches =
      procNorm && allMatches.length > 0
        ? allMatches.filter((p) => {
            const pProcNorm = normalizeKey(p["PROCESS"]);
            return pProcNorm && (pProcNorm.includes(procNorm) || procNorm.includes(pProcNorm));
          })
        : [];

    const finalMatches = processMatches.length > 0 ? processMatches : allMatches;

    const autoRows =
      finalMatches.length > 0
        ? finalMatches.map((p, idx) => {
            const row = createEmptyRow();
            row[0] = String(p["SR. NO"] ?? idx + 1);
            row[1] = String(p["DIMENSION"] ?? "");
            row[2] = String(p["SIZE (MIN)"] ?? "");
            row[3] = String(p["SIZE (MAX)"] ?? "");
            row[4] = String(p["INSTRUMENT"] ?? "");
            row[5] = String(p["SAMPLE SIZE & FREQUENCY"] ?? "");
            return row;
          })
        : Array.from({ length: DEFAULT_ROW_COUNT }, createEmptyRow);

    const matchedOp = finalMatches[0]?.["OPERATION"]
      ? String(finalMatches[0]["OPERATION"])
      : "";

    const parsedSetting = parseExcelDateTime(issue["SETTING DATE"]);
    const maxIrNum = savedIrList.reduce((max, id) => Math.max(max, parseIrNumber(id)), 0);
    const nextIrNo = formatIrNumber(maxIrNum + 1);

    // Always open a fresh, clean sheet (specs + metadata only — NO filled operator readings).
    // Filled operator data is loaded ONLY when an Inspection Report No. is entered/loaded.
    setForm({
      ...createInitialState(nextIrNo),
      lotNumber: String(issue["LOT NO"] ?? ""),
      partName: String(issue["PART NAME"] ?? ""),
      partNumber: ypNo,
      machineInfo: String(issue["MACHINE NO"] ?? ""),
      operationName: process1,
      operationTitle: matchedOp || "1st OPERATION",
      issueNo: getIssueField(issue, ["ISSUE NO.", "ISSUE NO"]),
      rmSize: getIssueField(issue, ["SIZE", "RM SIZE", "WIRE SIZE"]),
      grade: getIssueField(issue, ["GRADE", "MATERIAL GRADE"]),
      rmiNo: getIssueField(issue, ["RMI NO", "RMI NO.", "RM NO"]),
      issueWt: getIssueField(issue, ["ISSUE WT", "ISSUE WT.", "ISSUE WEIGHT"]),
      chWt: getIssueField(issue, ["CH WT.", "CH WT", "CH WEIGHT"]),
      reqQty: getIssueField(issue, ["REQ. QTY", "REQ QTY", "REQUIRED QTY", "REQ. QUANTITY"]),
      productionQty: getIssueField(issue, [
        "Production Qty",
        "PRODUCTION QTY",
        "PROD QTY",
        "PROD. QTY",
        "PRODUCTION QUANTITY",
      ]),
      balanceQty: getIssueField(issue, [
        "Balance Quantity",
        "BALANCE QUANTITY",
        "BALANCE QTY",
        "BAL QTY",
        "BAL. QTY",
      ]),
      reportDate: parsedSetting.date || getTodayDateInput(),
      settingDateTime: parsedSetting.dateTime || "",
      rows: autoRows,
    });

    setIsLoadedReport(false);
    setLoadedDocId("");
    setHasSelectedExistingLot(true);
    setIsEditMode(false);
    setShowLotDropdown(false);

    if (finalMatches.length > 0) {
      showToast(
        `Loaded ${finalMatches.length} dimension rows for Lot ${issue["LOT NO"]}`,
        "success"
      );
    } else {
      showToast(
        `Lot loaded, but no PART DETAILS found for ${ypNo}`,
        "warning"
      );
    }
  };

  // Load a saved report by Inspection Report No. (e.g. YQA-IR-01)
  const handleLoadReport = async (irIdRaw) => {
    const irId = String(irIdRaw ?? "").trim().toUpperCase();
    if (!irId) return;

    try {
      const snap = await getDoc(doc(db, REPORTS_COLLECTION, irId));
      if (!snap.exists()) {
        showToast(`No saved report found for ${irId}`, "warning");
        return;
      }

      const data = snap.data();
      // Firestore doesn't allow nested arrays directly — we store rows as array of objects
      const restoredRows = Array.isArray(data.rows)
        ? data.rows.map((r) => {
            if (Array.isArray(r)) return r;
            const arr = createEmptyRow();
            for (let i = 0; i < TOTAL_COLS; i++) {
              arr[i] = r[`c${i}`] ?? "";
            }
            return arr;
          })
        : Array.from({ length: DEFAULT_ROW_COUNT }, createEmptyRow);

      const restoredIr = parseIrNumber(irId) > 0 ? irId : String(data.inspectionReportNo ?? "");
      const restoredSettingHistory = Array.isArray(data.settingHistory) && data.settingHistory.length === 5
        ? data.settingHistory.map((item) => ({
            status: String(item?.status ?? ""),
            remarks: String(item?.remarks ?? ""),
          }))
        : createEmptySettingHistory();
      setForm({
        ...createInitialState(restoredIr),
        ...data,
        inspectionReportNo: restoredIr,
        settingHistory: restoredSettingHistory,
        rows: restoredRows,
      });
      setIsLoadedReport(true);
      setLoadedDocId(irId);
      setHasSelectedExistingLot(parseIrNumber(irId) > 0);
      setIsEditMode(false);
      setShowIrDropdown(false);
      showToast(`Loaded saved report ${irId}`, "success");
    } catch (err) {
      console.error("Failed to load report:", err);
      showToast(`Error loading ${irId}`, "error");
    }
  };

  // Load a partially filled 1st-process sheet by ISSUE NO. + RMI NO (on Enter)
  const handleLoadPendingByIssueRmi = async () => {
    const issueNo = form.issueNo.trim();
    const rmiNo = form.rmiNo.trim();
    if (!issueNo || !rmiNo) {
      showToast("Enter both ISSUE NO. and RMI NO, then press Enter", "warning");
      return;
    }

    const pendingId = buildPendingDocId(issueNo, rmiNo);
    if (!pendingId) return;

    try {
      const snap = await getDoc(doc(db, REPORTS_COLLECTION, pendingId));
      if (!snap.exists()) {
        showToast(
          `No saved partial sheet found for Issue ${issueNo} / RMI ${rmiNo}`,
          "info"
        );
        return;
      }

      const data = snap.data();
      const restoredRows = Array.isArray(data.rows)
        ? data.rows.map((r) => {
            if (Array.isArray(r)) return r;
            const arr = createEmptyRow();
            for (let i = 0; i < TOTAL_COLS; i++) {
              arr[i] = r[`c${i}`] ?? "";
            }
            return arr;
          })
        : Array.from({ length: DEFAULT_ROW_COUNT }, createEmptyRow);

      const restoredSettingHistory =
        Array.isArray(data.settingHistory) && data.settingHistory.length === 5
          ? data.settingHistory.map((item) => ({
              status: String(item?.status ?? ""),
              remarks: String(item?.remarks ?? ""),
            }))
          : createEmptySettingHistory();

      setForm({
        ...createInitialState(""),
        ...data,
        inspectionReportNo: "",
        lotNumber: "",
        settingHistory: restoredSettingHistory,
        rows: restoredRows,
      });
      setIsLoadedReport(true);
      setLoadedDocId(pendingId);
      setHasSelectedExistingLot(false);
      setIsEditMode(false);
      showToast(`Loaded partial sheet (Issue ${issueNo} / RMI ${rmiNo})`, "success");
    } catch (err) {
      console.error("Failed to load partial sheet:", err);
      showToast("Error loading saved sheet", "error");
    }
  };

  // Save current report to Firestore.
  // - Multi-day / 1st process mode (no existing Lot selected from dropdown):
  //   NO DRAFT-XX ID is generated! Partial progress is saved under ISSUE NO. + RMI NO
  //   and can be reopened anytime by entering ISSUE NO. + RMI NO and pressing Enter.
  //   Once the ENTIRE sheet is completely filled (ignoring Inspection Report No.),
  //   generates unique Lot No = RMI NO + Month code (A-L) + Date (DD) + J-{seq},
  //   removes the pending doc, shows a persistent popup, and does NOT generate YQA-IR-XX.
  // - Normal IR mode (existing Lot selected from dropdown):
  //   atomically reserves the next unique YQA-IR-XX number.
  const handleSaveReport = async () => {
    setSaving(true);
    try {
      const rowsObjects = form.rows.map((row) => {
        const obj = {};
        row.forEach((cell, idx) => {
          obj[`c${idx}`] = String(cell ?? "");
        });
        return obj;
      });

      const basePayload = {
        ...form,
        rows: rowsObjects,
        updatedAt: new Date().toISOString(),
      };

      // Case 1: Updating an already-completed saved report (IR report or finalized Lot report)
      if (isLoadedReport && !isPendingReport) {
        const existingId = (
          loadedDocId ||
          form.inspectionReportNo.trim() ||
          form.lotNumber.trim()
        ).toUpperCase();
        await setDoc(doc(db, REPORTS_COLLECTION, existingId), {
          ...basePayload,
          inspectionReportNo:
            parseIrNumber(existingId) > 0 ? existingId : form.inspectionReportNo,
        });
        showToast(`Updated ${existingId}!`, "success");
        return;
      }

      // Case 2: Manual / Multi-day 1st process entry (not linked to an existing sheet Lot No.)
      if (!hasSelectedExistingLot) {
        // 2a: Whole sheet IS complete -> finalize & generate Lot No (NO Inspection Report No.)
        if (isSheetCompleteForLot) {
          const prefix = buildLotPrefix(form.rmiNo, form.reportDate);
          const existingLots = [
            ...issueDetails.map((item) => item["LOT NO"]),
            ...savedLotIds,
          ];
          const fallbackSeq = getMaxLotSequence(prefix, existingLots);
          const lotCounterRef = doc(db, COUNTER_DOC_PATH[0], "lotNumbers");

          const generatedLotNo = await runTransaction(db, async (transaction) => {
            const counterSnap = await transaction.get(lotCounterRef);
            const storedLast = counterSnap.exists()
              ? Number(counterSnap.data()?.[prefix] ?? 0)
              : 0;

            let nextSeq = Math.max(storedLast, fallbackSeq) + 1;
            let candidateLot = `${prefix}${nextSeq}`;
            let candidateRef = doc(db, REPORTS_COLLECTION, candidateLot);
            let candidateSnap = await transaction.get(candidateRef);

            while (candidateSnap.exists()) {
              nextSeq += 1;
              candidateLot = `${prefix}${nextSeq}`;
              candidateRef = doc(db, REPORTS_COLLECTION, candidateLot);
              candidateSnap = await transaction.get(candidateRef);
            }

            transaction.set(lotCounterRef, { [prefix]: nextSeq }, { merge: true });
            transaction.set(candidateRef, {
              ...basePayload,
              lotNumber: candidateLot,
              inspectionReportNo: "",
              reportType: "LOT_ISSUE",
              status: "COMPLETED",
              createdAt: new Date().toISOString(),
              completedAt: new Date().toISOString(),
            });

            return candidateLot;
          });

          // Remove the temporary pending doc once finalized under its Lot No
          const pendingToDelete = isPendingReport
            ? loadedDocId
            : buildPendingDocId(form.issueNo, form.rmiNo);
          if (pendingToDelete && savedPendingIds.includes(pendingToDelete)) {
            await deleteDoc(doc(db, REPORTS_COLLECTION, pendingToDelete));
            setSavedPendingIds((prev) => prev.filter((id) => id !== pendingToDelete));
          }

          setSavedLotIds((prev) => Array.from(new Set([...prev, generatedLotNo])));
          setForm((prev) => ({
            ...prev,
            lotNumber: generatedLotNo,
            inspectionReportNo: "",
          }));
          setIsLoadedReport(true);
          setLoadedDocId(generatedLotNo);
          setHasSelectedExistingLot(false);
          setGeneratedLotPopup(generatedLotNo);
          showToast(
            `Sheet complete! Saved & generated Lot No: ${generatedLotNo}`,
            "success"
          );
          return;
        }

        // 2b: Sheet is NOT complete yet -> save directly under ISSUE NO. + RMI NO (NO Draft ID!)
        const pendingId = buildPendingDocId(form.issueNo, form.rmiNo);
        if (!pendingId) {
          showToast(
            "Enter ISSUE NO. and RMI NO to save progress (reopen later with Enter)",
            "warning"
          );
          return;
        }

        const isExistingPending = savedPendingIds.includes(pendingId) || loadedDocId === pendingId;
        await setDoc(doc(db, REPORTS_COLLECTION, pendingId), {
          ...basePayload,
          lotNumber: "",
          inspectionReportNo: "",
          reportType: "LOT_ISSUE",
          status: "IN_PROGRESS",
          ...(isExistingPending ? {} : { createdAt: new Date().toISOString() }),
        });

        setSavedPendingIds((prev) => Array.from(new Set([...prev, pendingId])));
        setForm((prev) => ({
          ...prev,
          lotNumber: "",
          inspectionReportNo: "",
        }));
        setIsLoadedReport(true);
        setLoadedDocId(pendingId);
        setHasSelectedExistingLot(false);
        showToast(
          `Progress saved for Issue ${form.issueNo.trim()} / RMI ${form.rmiNo.trim()} — ${missingFieldsForLot.length} field(s) left before Lot No.`,
          "info"
        );
        return;
      }

      // Case 3: NORMAL IR REPORT MODE (existing Lot selected): atomically reserve next YQA-IR-XX
      const counterRef = doc(db, COUNTER_DOC_PATH[0], COUNTER_DOC_PATH[1]);
      const fallbackMax = savedIrList.reduce(
        (max, id) => Math.max(max, parseIrNumber(id)),
        0
      );

      const savedIrId = await runTransaction(db, async (transaction) => {
        const counterSnap = await transaction.get(counterRef);
        const currentLast = counterSnap.exists()
          ? Number(counterSnap.data()?.lastNumber ?? 0)
          : fallbackMax;

        let nextNumber = Math.max(currentLast, fallbackMax) + 1;
        let candidateId = formatIrNumber(nextNumber);

        let candidateRef = doc(db, REPORTS_COLLECTION, candidateId);
        let candidateSnap = await transaction.get(candidateRef);
        while (candidateSnap.exists()) {
          nextNumber += 1;
          candidateId = formatIrNumber(nextNumber);
          candidateRef = doc(db, REPORTS_COLLECTION, candidateId);
          candidateSnap = await transaction.get(candidateRef);
        }

        transaction.set(counterRef, { lastNumber: nextNumber }, { merge: true });
        transaction.set(candidateRef, {
          ...basePayload,
          inspectionReportNo: candidateId,
          createdAt: new Date().toISOString(),
        });

        return candidateId;
      });

      setSavedIrList((prev) => {
        const set = new Set([...prev, savedIrId]);
        return Array.from(set).sort((a, b) => parseIrNumber(a) - parseIrNumber(b));
      });
      setForm((prev) => ({ ...prev, inspectionReportNo: savedIrId }));
      setIsLoadedReport(true);
      setLoadedDocId(savedIrId);
      setHasSelectedExistingLot(true);
      showToast(`Saved as ${savedIrId}!`, "success");
    } catch (err) {
      console.error("Save failed:", err);
      showToast("Save failed — check Firestore rules", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEditMode = () => {
    if (!isEditMode) {
      rowsBackupRef.current = form.rows.map((r) => [...r]);
      setIsEditMode(true);
    } else {
      const prevRows = rowsBackupRef.current;
      const hasChanges =
        prevRows && JSON.stringify(prevRows) !== JSON.stringify(form.rows);
      rowsBackupRef.current = null;
      setIsEditMode(false);
      if (hasChanges) {
        showToast("Changes updated", "success");
      }
    }
  };

  const handleCancelEdit = () => {
    if (rowsBackupRef.current) {
      setForm((prev) => ({ ...prev, rows: rowsBackupRef.current }));
      rowsBackupRef.current = null;
    }
    setIsEditMode(false);
    showToast("Changes cancelled", "error");
  };

  const handleAddRow = () => {
    if (!isEditMode) {
      rowsBackupRef.current = form.rows.map((r) => [...r]);
    }
    setForm((prev) => ({
      ...prev,
      rows: [...prev.rows, createEmptyRow()],
    }));
    setIsEditMode(true);
  };

  const handleNewReport = () => {
    if (!window.confirm("Start a new blank inspection report?")) return;
    const maxNum = savedIrList.reduce((max, id) => Math.max(max, parseIrNumber(id)), 0);
    rowsBackupRef.current = null;
    setIsLoadedReport(false);
    setLoadedDocId("");
    setHasSelectedExistingLot(false);
    setIsEditMode(false);
    setForm(createInitialState(formatIrNumber(maxNum + 1)));
  };

  const handleClearFormByLot = () => {
    const maxNum = savedIrList.reduce((max, id) => Math.max(max, parseIrNumber(id)), 0);
    rowsBackupRef.current = null;
    setIsLoadedReport(false);
    setLoadedDocId("");
    setHasSelectedExistingLot(false);
    setIsEditMode(false);
    setShowLotDropdown(false);
    setForm(createInitialState(formatIrNumber(maxNum + 1)));
    showToast("Form cleared", "error");
  };

  const handlePrint = () => {
    window.print();
  };

  const handleFillNow = (index) => {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    const hh = String(now.getHours()).padStart(2, "0");
    const min = String(now.getMinutes()).padStart(2, "0");
    updateInspectionDate(index, `${yyyy}-${mm}-${dd}`);
    updateInspectionTime(index, `${hh}:${min}`);
  };

  // Excel-style arrow / Enter navigation inside the inspection table
  const handleGridKeyDown = (event, rowIndex, colIndex) => {
    const tbody = gridBodyRef.current;
    if (!tbody) return;

    const target = event.target;
    let nextRow = rowIndex;
    let nextCol = colIndex;

    if (event.key === "ArrowDown" || (event.key === "Enter" && !event.shiftKey)) {
      nextRow = Math.min(form.rows.length - 1, rowIndex + 1);
    } else if (event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey)) {
      nextRow = Math.max(0, rowIndex - 1);
    } else if (
      event.key === "ArrowRight" &&
      target.tagName === "INPUT" &&
      target.selectionStart === target.value.length
    ) {
      nextCol = Math.min(TOTAL_COLS - 1, colIndex + 1);
    } else if (
      event.key === "ArrowLeft" &&
      target.tagName === "INPUT" &&
      target.selectionStart === 0
    ) {
      nextCol = Math.max(0, colIndex - 1);
    } else {
      return;
    }

    if (nextRow !== rowIndex || nextCol !== colIndex) {
      event.preventDefault();
      const rowEl = tbody.children[nextRow];
      const control = rowEl?.children[nextCol]?.querySelector("input, select");
      control?.focus();
    }
  };

  return (
    <div className="min-h-screen w-full flex flex-col bg-slate-100 print:bg-white">
      {/* Modern Top Action Bar (hidden when printing) */}
      <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-slate-900 text-white shadow-md print:hidden">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-blue-600 text-xs font-extrabold tracking-tight">
            YU
          </span>
          <span className="text-sm font-bold tracking-wide">
            Inprocess Inspection Report
          </span>
          <span
            className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border tracking-wide ${
              isLotGenerationMode
                ? "bg-amber-500/20 border-amber-400/40 text-amber-200"
                : "bg-indigo-500/20 border-indigo-400/40 text-indigo-200"
            }`}
          >
            {isLotGenerationMode ? (
              isSheetCompleteForLot ? (
                <>
                  Lot: {previewGeneratedLotNo}
                  <span className="ml-1 font-normal text-amber-300/80">(ready on save)</span>
                </>
              ) : (
                <>
                  {isPendingReport
                    ? `Issue ${form.issueNo || "?"} / RMI ${form.rmiNo || "?"}`
                    : "In Progress"}
                  <span className="ml-1 font-normal text-amber-300/80">
                    ({missingFieldsForLot.length} left for Lot No)
                  </span>
                </>
              )
            ) : (
              <>
                {form.inspectionReportNo || (loadedDocId ? loadedDocId : "—")}
                {!isLoadedReport && (
                  <span className="ml-1 font-normal text-indigo-300/80">(auto)</span>
                )}
              </>
            )}
          </span>
          {dbLoading && (
            <span className="text-[11px] text-slate-400">Loading...</span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            className="text-xs font-semibold px-2.5 py-1.5 rounded-md border border-slate-700 bg-transparent hover:bg-slate-800 text-slate-200 cursor-pointer transition-colors disabled:opacity-50"
            onClick={() => loadData(true)}
            disabled={dbLoading}
            title="Refresh latest data from Google Sheet"
          >
            {dbLoading ? "Syncing..." : "↻ Sync"}
          </button>
          <button
            type="button"
            className={`text-xs font-semibold px-3 py-1.5 rounded-md border cursor-pointer transition-colors ${
              isEditMode
                ? "border-amber-500 bg-amber-500 hover:bg-amber-400 text-slate-950"
                : "border-slate-600 bg-slate-800 hover:bg-slate-700 text-white"
            }`}
            onClick={handleToggleEditMode}
          >
            {isEditMode ? "Done Editing" : "Edit Table"}
          </button>
          {isEditMode && (
            <button
              type="button"
              className="text-xs font-semibold px-3 py-1.5 rounded-md border border-rose-500/70 bg-rose-600/20 hover:bg-rose-600 text-rose-200 hover:text-white cursor-pointer transition-colors"
              onClick={handleCancelEdit}
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            className="text-xs font-semibold px-3 py-1.5 rounded-md border border-slate-600 bg-slate-800 hover:bg-slate-700 cursor-pointer transition-colors"
            onClick={handleAddRow}
          >
            + Add Row
          </button>
          <button
            type="button"
            className="text-xs font-semibold px-3 py-1.5 rounded-md border border-emerald-600 bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer transition-colors disabled:opacity-60"
            onClick={handleSaveReport}
            disabled={saving}
          >
            {saving ? "Saving..." : "Save Report"}
          </button>
          <button
            type="button"
            className="text-xs font-semibold px-3 py-1.5 rounded-md border border-slate-700 bg-transparent hover:bg-slate-800 text-slate-200 cursor-pointer transition-colors"
            onClick={handleNewReport}
          >
            New
          </button>
          <button
            type="button"
            className="text-xs font-semibold px-3.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white shadow-sm cursor-pointer transition-colors"
            onClick={handlePrint}
          >
            Print / PDF
          </button>
        </div>
      </header>

      {/* Persistent Modal Popup when a new Lot No. is generated (closes only on explicit button click) */}
      {generatedLotPopup && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/60 backdrop-blur-[1px] p-4 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lot-generated-title"
        >
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 bg-emerald-600 text-white">
              <h2
                id="lot-generated-title"
                className="text-sm font-bold tracking-wide"
              >
                Lot Number Generated
              </h2>
              <button
                type="button"
                onClick={() => setGeneratedLotPopup("")}
                aria-label="Close popup"
                className="w-7 h-7 inline-flex items-center justify-center rounded-full hover:bg-emerald-500 text-white text-lg font-bold leading-none cursor-pointer transition-colors"
              >
                &times;
              </button>
            </div>
            <div className="p-6 text-center space-y-4">
              <p className="text-xs font-medium text-slate-600">
                Report complete aur save ho gayi hai. Aapka naya Lot Number:
              </p>
              <div className="px-4 py-3 rounded-lg bg-slate-100 border border-slate-300 text-2xl font-extrabold tracking-wider text-slate-950 select-all">
                {generatedLotPopup}
              </div>
              <div className="flex items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(generatedLotPopup);
                    showToast(`Copied ${generatedLotPopup}`, "info");
                  }}
                  className="text-xs font-semibold px-4 py-2 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 cursor-pointer transition-colors"
                >
                  Copy Lot No.
                </button>
                <button
                  type="button"
                  onClick={() => setGeneratedLotPopup("")}
                  className="text-xs font-bold px-5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Top-Center Toast Notification */}
      {toast && (
        <div
          className={`fixed top-16 left-1/2 -translate-x-1/2 z-50 px-5 py-2.5 rounded-lg text-xs font-bold shadow-xl border print:hidden ${
            toast.type === "success"
              ? "bg-emerald-600 border-emerald-400 text-white"
              : toast.type === "error"
              ? "bg-rose-600 border-rose-400 text-white"
              : toast.type === "warning"
              ? "bg-amber-500 border-amber-300 text-slate-950"
              : "bg-slate-800 border-slate-600 text-white"
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Dedicated Multi-Page Print Layout (Header + Footer + Page No on EVERY page) */}
      <PrintView form={form} />

      {/* Full-Width Sheet Container (screen only) */}
      <main className="flex-1 w-full p-2 sm:p-3 overflow-x-auto [-webkit-overflow-scrolling:touch] print:hidden">
        <div className="bg-white rounded-md border border-slate-300 shadow-sm w-full min-w-345 overflow-visible">
          <table className="w-full border-collapse table-fixed text-[11px] leading-[1.2] border-[1.5px] border-slate-900">
            <colgroup>
              {COL_WIDTHS.map((widthClass, idx) => (
                <col key={idx} className={widthClass} />
              ))}
            </colgroup>

            <thead className="print:table-header-group">
              {/* ROWS 1-3: TOP HEADER */}
              <tr className="h-[26px]">
                <td colSpan={2} rowSpan={3} className={`${cellBorder} text-center p-1 bg-white`}>
                  <YuLogo className="w-[70px] h-[68px] block mx-auto" />
                </td>

                <td colSpan={11} rowSpan={3} className={`${cellBorder} text-center px-3 py-1 bg-white`}>
                  {/* Screen editable title */}
                  <div className="font-['Trebuchet_MS',Arial,Helvetica,sans-serif] text-[19px] xl:text-[24px] font-extrabold tracking-[0.4px] text-slate-950 flex items-center justify-center flex-nowrap whitespace-nowrap gap-0.5 print:hidden">
                    <span>INPROCESS INSPECTION REPORT (</span>
                    <input
                      type="text"
                      className="w-[165px] xl:w-[215px] text-center bg-transparent border-0 border-b border-dashed border-slate-300 outline-none font-inherit text-inherit tracking-inherit focus:border-blue-600 focus:bg-blue-50"
                      value={form.operationTitle}
                      onChange={(e) => updateField("operationTitle", e.target.value)}
                      aria-label="Operation title"
                    />
                    <span>)</span>
                  </div>
                  {/* Print clean single-line title */}
                  
                  <div className="hidden print:block font-['Trebuchet_MS',Arial,Helvetica,sans-serif] text-[18px] font-extrabold tracking-[0.4px] text-black whitespace-nowrap">
                    INPROCESS INSPECTION REPORT ({form.operationTitle || "1st OPERATION"})
                  </div>
                </td>

                <td colSpan={2} className={`${headerShaded} text-center font-bold text-[10.5px] tracking-wide`}>
                  PROCESS
                </td>
                <td colSpan={2} className={`${headerShaded} text-center font-bold text-[10.5px] tracking-wide`}>
                  FREQ.
                </td>

                <td rowSpan={3} className={`${cellBorder} text-center font-bold px-1 py-1 bg-slate-50/70 print:bg-white`}>
                  <label htmlFor="reportDate" className="block text-[11px] font-bold mb-1 print:text-[10px]">
                    Date:
                  </label>
                  <input
                    type="date"
                    id="reportDate"
                    className="w-full text-[9px] font-medium text-center border border-slate-300 rounded bg-white px-0 py-0.5 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-300 print:hidden"
                    value={form.reportDate}
                    onChange={(e) => updateField("reportDate", e.target.value)}
                  />
                  <span className="hidden print:block text-[9.5px] font-semibold text-black whitespace-nowrap">
                    {formatDatePrint(form.reportDate)}
                  </span>
                </td>

                <td className={`${lightShaded} font-bold text-[10.5px] text-left px-1.5 py-0.5`}>
                  Fmt No.
                </td>
                <td className={`${cellBorder} text-[10.5px] font-semibold text-center`}>F-QA-03</td>
              </tr>

              <tr className="h-[28px]">
                <td
                  colSpan={2}
                  className={`${cellBorder} text-center text-[10.5px] px-1 ${
                    form.processType === "Initial supply"
                      ? "bg-blue-50 font-bold text-blue-900"
                      : ""
                  }`}
                >
                  <label className="inline-flex items-center justify-center gap-1 cursor-pointer select-none w-full h-full">
                    <input
                      type="checkbox"
                      className="w-3.5 h-3.5 accent-blue-600 cursor-pointer print:hidden"
                      checked={form.processType === "Initial supply"}
                      onChange={() =>
                        updateField(
                          "processType",
                          form.processType === "Initial supply" ? "" : "Initial supply"
                        )
                      }
                    />
                    <span>Initial supply</span>
                  </label>
                </td>
                <td colSpan={2} className={`${cellBorder} text-center text-[10.5px] font-medium`}>
                  2 Hr
                </td>
                <td className={`${lightShaded} font-bold text-[10.5px] text-left px-1.5 py-0.5`}>
                  Rev. No.
                </td>
                <td className={`${cellBorder} text-[10.5px] font-semibold text-center`}>00</td>
              </tr>

              <tr className="h-[30px]">
                <td
                  colSpan={2}
                  className={`${cellBorder} text-center text-[10.5px] px-1 ${
                    form.processType === "Production"
                      ? "bg-blue-50 font-bold text-blue-900"
                      : ""
                  }`}
                >
                  <label className="inline-flex items-center justify-center gap-1 cursor-pointer select-none w-full h-full">
                    <input
                      type="checkbox"
                      className="w-3.5 h-3.5 accent-blue-600 cursor-pointer print:hidden"
                      checked={form.processType === "Production"}
                      onChange={() =>
                        updateField(
                          "processType",
                          form.processType === "Production" ? "" : "Production"
                        )
                      }
                    />
                    <span>Production</span>
                  </label>
                </td>
                <td colSpan={2} className={`${cellBorder} text-center text-[9.5px] leading-[1.15] px-1`}>
                  As per operation std (F-PD-10)
                </td>
                <td className={`${lightShaded} font-bold text-[10.5px] text-left px-1.5 py-0.5`}>
                  Eff. Date
                </td>
                <td className={`${cellBorder} text-[10.5px] font-semibold text-center`}>01-06-08</td>
              </tr>

              {/* ROW 4: METADATA LINE 1 */}
              <tr className="h-[34px] print:h-[26px]">
                <td colSpan={6} className={cellBorder}>
                  <div className="flex items-center w-full h-full px-1.5 gap-1">
                    <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                      Part Name:
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0`}
                      placeholder="Auto-fills from Lot No"
                      value={form.partName}
                      onChange={(e) => updateField("partName", e.target.value)}
                    />
                  </div>
                </td>
                <td colSpan={5} className={cellBorder}>
                  <div className="flex items-center w-full h-full px-1.5 gap-1">
                    <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                      Part Number:
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0 font-bold`}
                      placeholder="e.g. 99110-1038"
                      value={form.partNumber}
                      onChange={(e) => updateField("partNumber", e.target.value)}
                    />
                  </div>
                </td>
                <td colSpan={7} className={cellBorder}>
                  <div className="flex items-center justify-center w-full h-full px-1.5 gap-1">
                    <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                      Customer Name:
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0`}
                      placeholder="Enter customer"
                      value={form.customerName}
                      onChange={(e) => updateField("customerName", e.target.value)}
                    />
                  </div>
                </td>

                {/* LOT NO: Searchable Dropdown from Firestore ISSUE DETAILS */}
                <td colSpan={2} className={`${cellBorder} relative overflow-visible`}>
                  <div ref={lotBoxRef} className="relative w-full h-full">
                    <div className="flex items-center w-full h-full px-1 gap-1 relative">
                      <span className="font-bold text-[10.5px] whitespace-nowrap shrink-0 text-slate-800">
                        Lot No:
                      </span>
                      <input
                        type="text"
                        className={`${baseInput} flex-1 min-w-0 font-semibold text-blue-900 print:text-black ${
                          form.lotNumber ? "pr-5 print:pr-1" : ""
                        }`}
                        placeholder={dbLoading ? "Loading..." : "Search..."}
                        value={form.lotNumber}
                        onFocus={() => setShowLotDropdown(true)}
                        onChange={(e) => {
                          updateField("lotNumber", e.target.value);
                          setShowLotDropdown(true);
                        }}
                        aria-label="Search and select Lot Number"
                        autoComplete="off"
                      />
                      {form.lotNumber && (
                        <button
                          type="button"
                          onClick={handleClearFormByLot}
                          title="Clear Lot No & reset whole form"
                          aria-label="Clear Lot Number and reset form"
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-4 h-4 inline-flex items-center justify-center rounded-full bg-slate-200 hover:bg-rose-600 text-slate-700 hover:text-white text-[11px] font-bold leading-none cursor-pointer transition-colors print:hidden"
                        >
                          &times;
                        </button>
                      )}
                    </div>

                    {showLotDropdown && (
                      <div className="absolute right-0 top-full mt-0.5 w-[340px] max-h-64 overflow-y-auto bg-white border border-slate-300 rounded-md shadow-xl z-40 print:hidden">
                        <div className="sticky top-0 bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600 border-b border-slate-200 flex justify-between">
                          <span>Select Lot No (ISSUE DETAILS)</span>
                          <span>{filteredLots.length} shown</span>
                        </div>
                        {filteredLots.length === 0 ? (
                          <div className="px-3 py-3 text-[11px] text-slate-500 text-center">
                            {dbLoading ? "Loading from Firestore..." : "No matching lot found"}
                          </div>
                        ) : (
                          filteredLots.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => handleSelectLot(item)}
                              className="w-full text-left px-2.5 py-1.5 hover:bg-blue-50 border-b border-slate-100 last:border-b-0 cursor-pointer transition-colors"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-bold text-slate-900">
                                  {item["LOT NO"] || "(No Lot No)"}
                                </span>
                                <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                  {item["MACHINE NO"] || item["UNIQUEID"]}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-600 truncate">
                                <span className="font-semibold text-blue-700">
                                  {item["YP NO"]}
                                </span>{" "}
                                &bull; {item["PART NAME"]}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </td>
              </tr>

              {/* ROW 5: METADATA LINE 2 */}
              <tr className="h-[36px] print:h-[28px]">
                <td colSpan={6} className={cellBorder}>
                  <div className="flex items-center w-full h-full px-1.5 gap-1">
                    <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                      Machine Name &amp; Number:
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0`}
                      placeholder="e.g. BM-20"
                      value={form.machineInfo}
                      onChange={(e) => updateField("machineInfo", e.target.value)}
                    />
                  </div>
                </td>
                <td colSpan={5} className={cellBorder}>
                  <div className="flex items-center w-full h-full px-1.5 gap-1">
                    <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                      Tool &amp; Die Number:
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0`}
                      value={form.toolDieNumber}
                      onChange={(e) => updateField("toolDieNumber", e.target.value)}
                    />
                  </div>
                </td>
                <td colSpan={4} className={cellBorder}>
                  <div className="flex items-center w-full h-full px-1.5 gap-1">
                    <span className="font-bold text-[11px] leading-[1.05] shrink-0 text-slate-800">
                      Operator Name:
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0 font-bold`}
                      value={form.operatorName}
                      onChange={(e) => updateField("operatorName", e.target.value)}
                    />
                  </div>
                </td>
                <td colSpan={3} className={cellBorder}>
                  <div className="flex items-center w-full h-full px-1.5 gap-1">
                    <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                      Operation:
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0`}
                      value={form.operationName}
                      onChange={(e) => updateField("operationName", e.target.value)}
                    />
                  </div>
                </td>

                {/* INSPECTION REPORT NO. (Replaced 1 & 2 cells) */}
                <td colSpan={2} className={`${cellBorder} bg-indigo-50/60 print:bg-white relative overflow-visible`}>
                  <div ref={irBoxRef} className="relative flex flex-col justify-center h-full px-1.5 py-0.5">
                    <span className="text-[9px] font-bold uppercase tracking-wide text-slate-700 leading-none mb-0.5">
                      Inspection Report No.
                    </span>
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        className="w-full min-w-0 border-0 bg-transparent outline-none text-[11.5px] font-extrabold text-indigo-900 print:text-black px-0 py-0 leading-tight focus:bg-white rounded"
                        value={isLotGenerationMode ? "" : form.inspectionReportNo}
                        onFocus={() => setShowIrDropdown(true)}
                        onChange={(e) => {
                          updateField("inspectionReportNo", e.target.value.toUpperCase());
                          setShowIrDropdown(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleLoadReport(form.inspectionReportNo);
                          }
                        }}
                        placeholder={isLotGenerationMode ? "Skipped (Lot mode)" : "YQA-IR-01"}
                        aria-label="Inspection Report Number"
                      />
                      <button
                        type="button"
                        onClick={() => handleLoadReport(form.inspectionReportNo)}
                        title="Load saved report by IR No."
                        className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer shrink-0 print:hidden"
                      >
                        Load
                      </button>
                    </div>

                    {showIrDropdown && allSavedReportIds.length > 0 && (
                      <div className="absolute right-0 top-full mt-0.5 w-[200px] max-h-48 overflow-y-auto bg-white border border-slate-300 rounded-md shadow-xl z-40 print:hidden">
                        <div className="sticky top-0 bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600 border-b border-slate-200">
                          Saved Reports ({filteredIrs.length})
                        </div>
                        {filteredIrs.length === 0 ? (
                          <div className="px-2.5 py-2 text-[10.5px] text-slate-500">
                            No saved match (will create new)
                          </div>
                        ) : (
                          filteredIrs.map((irId) => (
                            <button
                              key={irId}
                              type="button"
                              onClick={() => handleLoadReport(irId)}
                              className="w-full text-left px-2.5 py-1.5 text-[11px] font-bold text-indigo-900 hover:bg-indigo-50 border-b border-slate-100 last:border-b-0 cursor-pointer"
                            >
                              {irId}
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </td>
              </tr>

              {/* ROW 5B: ISSUE & MATERIAL DETAILS STRIP (auto-filled from ISSUE DETAILS) */}
              <tr>
                <td colSpan={20} className="border border-slate-900 p-0">
                  <div className="grid grid-cols-[1.15fr_0.9fr_1.05fr_1.15fr_0.9fr_0.9fr_0.95fr_1.05fr_1.05fr] w-full divide-x divide-slate-900">
                    {[
                      { label: "ISSUE NO.", field: "issueNo", placeholder: "Auto-fill" },
                      { label: "SIZE", field: "rmSize", placeholder: "—" },
                      { label: "GRADE", field: "grade", placeholder: "—" },
                      { label: "RMI NO", field: "rmiNo", placeholder: "—" },
                      { label: "ISSUE WT", field: "issueWt", placeholder: "—", numeric: true },
                      { label: "CH WT.", field: "chWt", placeholder: "—", numeric: true },
                      { label: "REQ. QTY", field: "reqQty", placeholder: "—", numeric: true, groupStart: true },
                      { label: "Production Qty", field: "productionQty", placeholder: "—", numeric: true, highlight: "emerald" },
                      { label: "Balance Quantity", field: "balanceQty", placeholder: "—", numeric: true, highlight: "amber" },
                    ].map(({ label, field, placeholder, numeric, groupStart, highlight }) => (
                      <div
                        key={field}
                        className={`flex flex-col min-w-0 ${
                          groupStart ? "border-l-2 border-l-slate-900" : ""
                        }`}
                      >
                        <div
                          className={`px-1.5 py-[3px] text-[9.5px] font-bold tracking-wide text-center border-b border-slate-400/80 whitespace-nowrap truncate ${
                            highlight === "emerald"
                              ? "bg-emerald-50 text-emerald-900"
                              : highlight === "amber"
                              ? "bg-amber-50 text-amber-900"
                              : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {label}
                        </div>
                        <input
                          type="text"
                          className={`w-full min-h-[26px] border-0 bg-transparent outline-none text-[11px] font-semibold text-slate-950 px-1.5 py-0.5 text-center transition-colors focus:bg-blue-50 focus:shadow-[inset_0_0_0_1.5px_#3b82f6] ${
                            numeric ? "tabular-nums" : ""
                          }`}
                          placeholder={placeholder}
                          value={form[field]}
                          onChange={(e) => updateField(field, e.target.value)}
                          onKeyDown={(e) => {
                            if (
                              e.key === "Enter" &&
                              (field === "issueNo" || field === "rmiNo")
                            ) {
                              e.preventDefault();
                              handleLoadPendingByIssueRmi();
                            }
                          }}
                          title={
                            field === "issueNo" || field === "rmiNo"
                              ? "Press Enter with ISSUE NO. & RMI NO filled to reopen a saved partial sheet"
                              : undefined
                          }
                          aria-label={label}
                        />
                      </div>
                    ))}
                  </div>
                </td>
              </tr>

              {/* ROWS 6-8: TABLE COLUMN HEADERS */}
              <tr className="h-[28px]">
                <th rowSpan={3} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-0.5 py-1`}>
                  Sr.
                  <br />
                  No.
                </th>
                <th rowSpan={3} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1`}>
                  Dimension
                </th>
                <th colSpan={2} rowSpan={2} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1`}>
                  SIZE
                </th>
                <th rowSpan={3} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1`}>
                  INSTRUMENT
                </th>
                <th rowSpan={3} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1`}>
                  SAMPLE SIZE &amp;
                  <br />
                  FREQUENCY
                </th>
                <th colSpan={5} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1`}>
                  Setting Approval (BY Q.A. Insp.)
                </th>
                <th colSpan={7} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1`}>
                  Inspection (BY Operator)
                </th>
                <th rowSpan={3} className={`${headerShaded} text-center font-bold text-[10px] leading-[1.15] px-1 py-1`}>
                  Correct /
                  <br />
                  Incorrect
                  <br />
                  Dimension
                  <br />
                  (OK / Not OK)
                </th>
                <th rowSpan={3} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1`}>
                  REMARKS
                </th>
              </tr>

              <tr className="h-[28px] print:h-[22px]">
                <th colSpan={5} className={`${headerShaded} font-bold text-[10.5px] leading-[1.15] px-1.5 py-0.5`}>
                  <div className="flex items-center justify-between gap-2 w-full">
                    <span className="whitespace-nowrap">Setting Time</span>
                    <input
                      type="datetime-local"
                      value={form.settingDateTime}
                      onChange={(e) => updateField("settingDateTime", e.target.value)}
                      aria-label="Setting date and time"
                      className="min-w-0 flex-1 max-w-[165px] text-[9.5px] font-medium border border-slate-300 rounded-[3px] bg-white px-1 py-[1px] outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-300 print:hidden"
                    />
                    <span className="hidden print:inline text-[8.5px] font-semibold text-black whitespace-nowrap">
                      {formatDateTimePrint(form.settingDateTime)}
                    </span>
                  </div>
                </th>
                <th colSpan={6} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-0.5`}>
                  Inspection Time <span className="font-medium text-slate-600 print:hidden">(Date &amp; Time)</span>
                </th>
                <th rowSpan={2} className={`${headerShaded} text-center font-bold text-[10px] leading-[1.15] px-1 py-1`}>
                  Last Pcs
                  <br />
                  Insp. By
                  <br />
                  Q.A. Insp.
                </th>
              </tr>

              <tr className="h-[56px] print:h-[42px]">
                <th className={`${headerShaded} text-center font-bold text-[10px] leading-[1.15] px-1 py-1`}>
                  SIZE
                  <br />
                  (MIN)
                </th>
                <th className={`${headerShaded} text-center font-bold text-[10px] leading-[1.15] px-1 py-1`}>
                  SIZE
                  <br />
                  (MAX)
                </th>

                {/* Setting Time 1..5 */}
                {[1, 2, 3, 4, 5].map((num) => (
                  <th key={num} className={`${headerShaded} text-center font-bold text-[10.5px]`}>
                    {num}
                  </th>
                ))}

                {/* Inspection Time 1..6 with Date & Time inputs for Machine Operator */}
                {[0, 1, 2, 3, 4, 5].map((idx) => (
                  <th
                    key={idx}
                    className={`${headerShaded} text-center align-top p-[2px]`}
                  >
                    <div className="flex flex-col items-center gap-[2px] h-full justify-between">
                      <div className="w-full flex items-center justify-between px-0.5">
                        <span className="text-[10px] font-bold text-slate-900 leading-none">
                          {idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleFillNow(idx)}
                          title="Set current date & time"
                          className="text-[8.5px] font-semibold px-1 py-[1px] rounded bg-white border border-slate-300 text-blue-700 hover:bg-blue-50 hover:border-blue-400 cursor-pointer leading-none print:hidden"
                        >
                          Now
                        </button>
                      </div>
                      <input
                        type="date"
                        value={form.inspectionDates[idx]}
                        onChange={(e) => updateInspectionDate(idx, e.target.value)}
                        aria-label={`Inspection ${idx + 1} date`}
                        className="w-full text-[8.5px] font-medium text-center border border-slate-300 rounded-[3px] bg-white px-0.5 py-[1px] outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-300 print:hidden"
                      />
                      <input
                        type="time"
                        value={form.inspectionTimes[idx]}
                        onChange={(e) => updateInspectionTime(idx, e.target.value)}
                        aria-label={`Inspection ${idx + 1} time`}
                        className="w-full text-[8.5px] font-medium text-center border border-slate-300 rounded-[3px] bg-white px-0.5 py-[1px] outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-300 print:hidden"
                      />
                      <div className="hidden print:flex flex-col items-center leading-[1.15] text-[7.5px] font-semibold text-black">
                        {form.inspectionDates[idx] && (
                          <span>{formatDatePrint(form.inspectionDates[idx])}</span>
                        )}
                        {form.inspectionTimes[idx] && (
                          <span>{form.inspectionTimes[idx]}</span>
                        )}
                      </div>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>

            {/* ROWS 9+: DEFAULT 10 ROWS (AUTO-ADJUSTS ON DATA FETCH) */}
            <tbody ref={gridBodyRef}>
              {form.rows.map((row, rowIndex) => (
                <tr
                  key={rowIndex}
                  className={`transition-colors ${
                    isEditMode ? "hover:bg-blue-50/40" : "hover:bg-slate-50/60"
                  }`}
                >
                  {row.map((cell, colIndex) => {
                    const isCentered =
                      colIndex === 0 || (colIndex >= 6 && colIndex <= 17);
                    const isWrapTextCol = colIndex === 19;
                    const outOfSpec = isSettingOutOfSpec(row, colIndex);
                    const outOfSpecClass = outOfSpec
                      ? "bg-orange-200 text-orange-950 font-bold"
                      : "";

                    return (
                      <td
                        key={colIndex}
                        className={`${cellBorder} ${outOfSpec ? "bg-orange-200 print-exact" : ""}`}
                        title={
                          outOfSpec
                            ? `Out of spec (Min: ${row[2] || "-"}, Max: ${row[3] || "-"})`
                            : undefined
                        }
                      >
                        {colIndex === 18 ? (
                          isEditMode ? (
                            <select
                              className={`w-full h-full min-h-[30px] print:min-h-[20px] border-0 text-[10.5px] font-bold text-center [text-align-last:center] outline-none appearance-none cursor-pointer focus:bg-blue-50 focus:shadow-[inset_0_0_0_1.5px_#3b82f6] print:bg-transparent print:focus:shadow-none ${
                                cell === "OK"
                                  ? "bg-emerald-50 text-emerald-800 print:text-emerald-900"
                                  : cell === "Not OK"
                                  ? "bg-rose-50 text-rose-700 print:text-rose-800"
                                  : "bg-transparent text-slate-900"
                              }`}
                              value={cell}
                              onChange={(e) => updateCell(rowIndex, colIndex, e.target.value)}
                              onKeyDown={(e) => handleGridKeyDown(e, rowIndex, colIndex)}
                              aria-label={`Row ${rowIndex + 1} OK or Not OK`}
                            >
                              <option value=""></option>
                              <option value="OK">OK</option>
                              <option value="Not OK">Not OK</option>
                            </select>
                          ) : (
                            <div
                              className={`w-full min-h-[30px] print:min-h-[20px] flex items-center justify-center text-[10.5px] font-bold px-1 py-1 ${
                                cell === "OK"
                                  ? "bg-emerald-50 text-emerald-800 print:text-emerald-900"
                                  : cell === "Not OK"
                                  ? "bg-rose-50 text-rose-700 print:text-rose-800"
                                  : "text-slate-900"
                              }`}
                            >
                              {cell}
                            </div>
                          )
                        ) : !isEditMode ? (
                          <div
                            className={`w-full min-h-[30px] print:min-h-[20px] flex items-center px-1.5 py-1 text-[10.5px] print:text-[9.5px] leading-[1.25] whitespace-normal break-words ${
                              outOfSpecClass || "text-slate-950"
                            } ${
                              isCentered ? "justify-center text-center" : "text-left"
                            } ${colIndex === 0 ? "font-semibold" : ""}`}
                          >
                            {cell}
                          </div>
                        ) : colIndex === 1 || colIndex === 4 || colIndex === 5 ? (
                          <ComboBoxCell
                            value={cell}
                            options={
                              colIndex === 1
                                ? dimensionOptions
                                : colIndex === 4
                                ? instrumentOptions
                                : sampleFreqOptions
                            }
                            onChange={(val) => updateCell(rowIndex, colIndex, val)}
                            onKeyDown={(e) => handleGridKeyDown(e, rowIndex, colIndex)}
                            placeholder={
                              colIndex === 1
                                ? "Dimension..."
                                : colIndex === 4
                                ? "Instrument..."
                                : "Sample & Freq..."
                            }
                            ariaLabel={`Row ${rowIndex + 1} ${
                              colIndex === 1
                                ? "Dimension"
                                : colIndex === 4
                                ? "Instrument"
                                : "Sample Size & Frequency"
                            }`}
                          />
                        ) : isWrapTextCol ? (
                          <textarea
                            rows={cell && String(cell).length > 18 ? 2 : 1}
                            className="w-full min-h-[30px] border-0 bg-transparent outline-none text-[10.5px] leading-[1.25] text-slate-950 px-1.5 py-1 resize-y align-middle focus:bg-blue-50 focus:shadow-[inset_0_0_0_1.5px_#3b82f6]"
                            value={cell}
                            onChange={(e) => updateCell(rowIndex, colIndex, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key !== "Enter") {
                                handleGridKeyDown(e, rowIndex, colIndex);
                              }
                            }}
                            aria-label={`Row ${rowIndex + 1} Column ${colIndex + 1}`}
                          />
                        ) : (
                          <input
                            type="text"
                            inputMode={colIndex === 2 || colIndex === 3 ? "decimal" : undefined}
                            className={`${baseInput} ${
                              colIndex === 2 || colIndex === 3
                                ? "h-[30px] tabular-nums"
                                : "h-full min-h-[30px]"
                            } print:min-h-[20px] ${
                              isCentered ? "text-center" : ""
                            } ${colIndex === 0 ? "font-semibold" : ""} ${outOfSpecClass}`}
                            value={cell}
                            onChange={(e) => updateCell(rowIndex, colIndex, e.target.value)}
                            onKeyDown={(e) => handleGridKeyDown(e, rowIndex, colIndex)}
                            aria-label={`Row ${rowIndex + 1} Column ${colIndex + 1}`}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>

            {/* FOOTER */}
            <tfoot>
              <tr className="h-[30px] print:h-[23px]">
                <td colSpan={6} className={`${lightShaded} font-bold text-left px-2 py-1`}>
                  Operator Sign. :-
                </td>
                <td colSpan={14} className={cellBorder}>
                  <input
                    type="text"
                    className={`${baseInput} px-2`}
                    value={form.operatorSign}
                    onChange={(e) => updateField("operatorSign", e.target.value)}
                  />
                </td>
              </tr>

              <tr className="h-[30px] print:h-[23px]">
                <td colSpan={6} className={`${lightShaded} font-bold text-left px-2 py-1`}>
                  Q.A. Insp. Sign :-
                </td>
                <td colSpan={14} className={cellBorder}>
                  <input
                    type="text"
                    className={`${baseInput} px-2`}
                    value={form.qaInspSign}
                    onChange={(e) => updateField("qaInspSign", e.target.value)}
                  />
                </td>
              </tr>

              <tr className="h-[32px] print:h-[25px]">
                <td colSpan={3} className={`${lightShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-0.5`}>
                  Total Production
                  <br />
                  (as per lot)
                </td>
                <td colSpan={3} className={`${lightShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-0.5`}>
                  Balance Production
                  <br />
                  (as per lot)
                </td>
                <td colSpan={3} className={`${lightShaded} text-left font-bold text-[10.5px] leading-[1.15] px-1.5 py-0.5`}>
                  Qty of Good / OK
                  <br />
                  Material
                </td>
                <td colSpan={2} className={cellBorder}>
                  <input
                    type="number"
                    className={`${baseInput} text-center font-semibold text-emerald-800`}
                    min="0"
                    value={form.qtyGood}
                    onChange={(e) => updateField("qtyGood", e.target.value)}
                  />
                </td>
                <td colSpan={9} className={`${lightShaded} text-left font-bold px-2 py-1`}>
                  Reasons for Machine Stoppage
                </td>
              </tr>

              <tr className="h-[32px] print:h-[25px]">
                <td colSpan={3} className={cellBorder}>
                  <input
                    type="text"
                    className={`${baseInput} text-center font-semibold`}
                    placeholder="Total prod."
                    value={form.totalProdLeft}
                    onChange={(e) => updateField("totalProdLeft", e.target.value)}
                  />
                </td>
                <td colSpan={3} className={cellBorder}>
                  <input
                    type="text"
                    className={`${baseInput} text-center font-semibold`}
                    placeholder="Balance prod."
                    value={form.totalProdRight}
                    onChange={(e) => updateField("totalProdRight", e.target.value)}
                  />
                </td>
                <td colSpan={3} className={`${lightShaded} text-left font-bold text-[10.5px] leading-[1.15] px-1.5 py-0.5`}>
                  Qty of Rejected
                  <br />
                  Material
                </td>
                <td colSpan={2} className={cellBorder}>
                  <input
                    type="number"
                    className={`${baseInput} text-center font-semibold text-rose-700`}
                    min="0"
                    value={form.qtyRejected}
                    onChange={(e) => updateField("qtyRejected", e.target.value)}
                  />
                </td>
                <td colSpan={9} className={cellBorder}>
                  <input
                    type="text"
                    className={`${baseInput} px-2`}
                    placeholder="Enter stoppage code or remarks"
                    value={form.stoppageReasonText}
                    onChange={(e) => updateField("stoppageReasonText", e.target.value)}
                  />
                </td>
              </tr>

              <tr className="h-[30px] text-[10.5px] print:h-[23px]">
                <td colSpan={5} className={`${lightShaded} font-bold text-left px-2 py-1`}>
                  Reasons for Machine Stoppage:
                </td>
                {STOPPAGE_OPTIONS.map((opt) => {
                  const checked = form.stoppageCodes.includes(opt.code);
                  return (
                    <td
                      key={opt.code}
                      colSpan={opt.colSpan}
                      className={`${lightShaded} font-bold text-left px-2 py-1 ${
                        checked ? "bg-amber-50 text-amber-900" : ""
                      }`}
                    >
                      <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          className="w-3.5 h-3.5 accent-slate-900 cursor-pointer print:hidden"
                          checked={checked}
                          onChange={() => toggleStoppageCode(opt.code)}
                        />
                        <span className={checked ? "underline" : ""}>{opt.label}</span>
                      </label>
                    </td>
                  );
                })}
              </tr>

              {/* FORUM CHANGE MANAGEMENT */}
              <tr className="h-[30px] text-[10.5px] print:h-[23px]">
                <td colSpan={5} className={`${lightShaded} font-bold text-left px-2 py-1`}>
                  Forum Change Management:
                </td>
                {FORUM_CHANGE_OPTIONS.map((opt) => {
                  const selectedCodes = Array.isArray(form.forumChangeCodes)
                    ? form.forumChangeCodes
                    : [];
                  const checked = selectedCodes.includes(opt.code);
                  return (
                    <td
                      key={opt.code}
                      colSpan={opt.colSpan}
                      className={`${lightShaded} font-bold text-left px-2 py-1 ${
                        checked ? "bg-blue-50 text-blue-900" : ""
                      }`}
                    >
                      <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          className="w-3.5 h-3.5 accent-blue-600 cursor-pointer print:hidden"
                          checked={checked}
                          onChange={() => toggleForumChangeCode(opt.code)}
                        />
                        <span className={checked ? "underline" : ""}>{opt.label}</span>
                      </label>
                    </td>
                  );
                })}
              </tr>

              {Array.isArray(form.forumChangeCodes) && form.forumChangeCodes.length > 0 && (
                <tr>
                  <td colSpan={20} className={`${cellBorder} bg-blue-50/30`}>
                    <div className="flex flex-col gap-1.5 px-2 py-1.5">
                      {FORUM_CHANGE_OPTIONS.filter((opt) =>
                        form.forumChangeCodes.includes(opt.code)
                      ).map((opt) => (
                        <div key={opt.code} className="flex items-center gap-2">
                          <span className="text-[10.5px] font-bold text-blue-950 whitespace-nowrap min-w-[130px]">
                            {opt.label} Remarks:
                          </span>
                          <input
                            type="text"
                            className="flex-1 min-w-0 text-[10.5px] border border-blue-300 rounded bg-white px-2 py-1 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-300"
                            placeholder={`Enter remarks for ${opt.label}`}
                            value={form.forumChangeRemarks?.[opt.code] || ""}
                            onChange={(e) =>
                              updateForumChangeRemark(opt.code, e.target.value)
                            }
                            aria-label={`${opt.label} remarks`}
                          />
                        </div>
                      ))}
                    </div>
                  </td>
                </tr>
              )}

              {/* SETTING HISTORY (1st to 5th progressive OK / Not OK) */}
              <tr>
                <td colSpan={20} className={`${cellBorder} bg-white`}>
                  <div className="flex flex-col divide-y divide-slate-200">
                    <div className="flex items-center justify-between px-2 py-1 bg-slate-100 border-b border-slate-300">
                      <span className="font-bold text-[11px] text-slate-800">
                        Setting History
                      </span>
                      <span className="text-[10px] text-slate-500">
                        Select OK to approve, or Not OK to add remarks and unlock next setting (max 5)
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-300">
                      {Array.from({ length: visibleSettingCount }, (_, idx) => {
                        const entry = (form.settingHistory && form.settingHistory[idx]) || {
                          status: "",
                          remarks: "",
                        };
                        const isOk = entry.status === "OK";
                        const isNotOk = entry.status === "Not OK";
                        return (
                          <div
                            key={idx}
                            className={`p-2 flex flex-col gap-1.5 ${
                              isOk
                                ? "bg-emerald-50/60"
                                : isNotOk
                                ? "bg-rose-50/60"
                                : "bg-white"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10.5px] font-bold text-slate-900">
                                {SETTING_ORDINALS[idx]} Setting
                              </span>
                              <div className="flex items-center gap-2.5">
                                <label className="inline-flex items-center gap-1 cursor-pointer select-none text-[10.5px] font-bold text-emerald-800">
                                  <input
                                    type="checkbox"
                                    className="w-3.5 h-3.5 accent-emerald-600 cursor-pointer"
                                    checked={isOk}
                                    onChange={() => updateSettingHistoryStatus(idx, "OK")}
                                  />
                                  OK
                                </label>
                                <label className="inline-flex items-center gap-1 cursor-pointer select-none text-[10.5px] font-bold text-rose-700">
                                  <input
                                    type="checkbox"
                                    className="w-3.5 h-3.5 accent-rose-600 cursor-pointer"
                                    checked={isNotOk}
                                    onChange={() => updateSettingHistoryStatus(idx, "Not OK")}
                                  />
                                  Not OK
                                </label>
                              </div>
                            </div>
                            {isNotOk && (
                              <input
                                type="text"
                                className="w-full text-[10.5px] border border-rose-300 rounded bg-white px-2 py-1 outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-300"
                                placeholder={`Enter remarks for ${SETTING_ORDINALS[idx]} setting (required)`}
                                value={entry.remarks}
                                onChange={(e) =>
                                  updateSettingHistoryRemarks(idx, e.target.value)
                                }
                                aria-label={`${SETTING_ORDINALS[idx]} setting remarks`}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </td>
              </tr>

              <tr className="h-[32px] print:h-[25px]">
                <td colSpan={9} className={cellBorder}>
                  <div className="flex items-center w-full h-full px-2 gap-1">
                    <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                      Inspected By:
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0`}
                      value={form.inspectedBy}
                      onChange={(e) => updateField("inspectedBy", e.target.value)}
                    />
                  </div>
                </td>
                <td colSpan={11} className={cellBorder}>
                  <div className="flex items-center w-full h-full px-2 gap-1">
                    <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                      Approved By :
                    </span>
                    <input
                      type="text"
                      className={`${baseInput} flex-1 min-w-0`}
                      value={form.approvedBy}
                      onChange={(e) => updateField("approvedBy", e.target.value)}
                    />
                  </div>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </main>
    </div>
  );
}
