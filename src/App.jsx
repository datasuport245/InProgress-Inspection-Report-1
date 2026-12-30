import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, deleteDoc, doc, getDoc, getDocs, runTransaction, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import { fetchSheetCsv } from "./utils/csvParser";
import PrintView from "./components/PrintView";
import Dashboard from "./components/Dashboard";
import YuLogo from "./components/YuLogo";
import ComboBoxCell from "./components/ComboBoxCell";
import { isSettingOutOfSpec } from "./utils/specCheck";

const DASHBOARD_PASSWORD = "QH@123";
const DASHBOARD_HASH = "#dashboard";
const DASHBOARD_ACTIVE_KEY = "ir_dashboard_active";

const DEFAULT_ROW_COUNT = 10;
const TOTAL_COLS = 20;
const REPORTS_COLLECTION = "INSPECTION REPORTS";
const STA_COLLECTION = "STA RECORDS";
const COUNTER_DOC_PATH = ["_counters", "inspectionReports"];
const PART_DETAILS_CSV_URL = import.meta.env.VITE_PART_DETAILS_CSV_URL || "";
const ISSUE_DETAILS_CSV_URL = import.meta.env.VITE_ISSUE_DETAILS_CSV_URL || "";

// 19 displayed columns summing to exactly 100.0% (col index 18 "Correct/Incorrect" hidden)
const COL_WIDTHS = [
  "w-[2.6%]", // A: Sr. No.
  "w-[10.6%]", // B: Dimension
  "w-[6.2%]", // C: SIZE (MIN)
  "w-[6.2%]", // D: SIZE (MAX)
  "w-[9.8%]", // E: INSTRUMENT
  "w-[8.2%]", // F: SAMPLE SIZE & FREQUENCY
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
  "w-[8.4%]", // T: REMARKS
];

const createEmptyRow = () => Array(TOTAL_COLS).fill("");

const normalizeKey = (val) =>
  String(val ?? "")
    .replace(/[\s,\-_/]/g, "")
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

// Lot-based daily Inspection Number helpers:
// e.g. Lot No "18734L28J-1" -> prefix "18734L28-" -> "18734L28-01", "18734L28-02", ...
const buildIrPrefixFromLot = (lotNo) => {
  const clean = String(lotNo ?? "").trim().toUpperCase();
  if (!clean) return "";
  const stripped = clean.replace(/J-\d+$/i, "").replace(/-\d+$/, "");
  return `${stripped}-`;
};

const formatLotIrNumber = (lotNo, seq) => {
  const prefix = buildIrPrefixFromLot(lotNo);
  if (!prefix) return "";
  return `${prefix}${String(seq).padStart(2, "0")}`;
};

const parseLotIrSequence = (irStr, lotNo) => {
  const prefix = buildIrPrefixFromLot(lotNo);
  if (!prefix) return 0;
  const clean = String(irStr ?? "").trim().toUpperCase();
  if (!clean.startsWith(prefix)) return 0;
  const suffix = clean.slice(prefix.length);
  return /^\d+$/.test(suffix) ? parseInt(suffix, 10) : 0;
};

const isLotBasedIrId = (idStr) => /^[A-Z0-9]+-\d{2,}$/i.test(String(idStr ?? "").trim());

const isAnyInspectionReportId = (idStr) =>
  parseIrNumber(idStr) > 0 || isLotBasedIrId(idStr);

// Strip ONLY "Inspection (BY Operator)" fields while keeping ALL header + Setting Approval data
const clearOperatorInspectionFields = (formState) => ({
  ...formState,
  inspectionDates: Array(6).fill(""),
  inspectionTimes: Array(6).fill(""),
  qaInspSigns: Array(6).fill(""),
  qaInspSign: "",
  judgement: Array.from({ length: 12 }, (_, i) =>
    i < 5 && Array.isArray(formState.judgement) ? formState.judgement[i] ?? "" : ""
  ),
  rows: (Array.isArray(formState.rows) ? formState.rows : []).map((row) =>
    row.map((cell, cIdx) => (cIdx >= 11 && cIdx <= 17 ? "" : cell))
  ),
});

const formatStaNumber = (num) => `STA-${String(num).padStart(2, "0")}`;

const parseStaNumber = (staStr) => {
  const match = String(staStr ?? "")
    .trim()
    .toUpperCase()
    .match(/^STA[- ]?(\d+)$/);
  return match ? parseInt(match[1], 10) : 0;
};

const normalizeStaNumber = (staStr) => {
  const num = parseStaNumber(staStr);
  return num > 0 ? formatStaNumber(num) : String(staStr ?? "").trim().toUpperCase();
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

const getCurrentTimestamp = () => {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${dd}-${mm}-${yyyy} ${hh}:${min}:${ss}`;
};

const createEmptySettingHistory = () =>
  Array.from({ length: 5 }, () => ({ status: "", remarks: "", timestamp: "" }));

const SETTING_ORDINALS = ["1st", "2nd", "3rd", "4th", "5th"];

const createInitialState = (irNo = "") => ({
  inspectionReportNo: irNo,
  settingApprovalNo: "",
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
  judgement: Array(12).fill(""),
  judgementRemarks: "",
  operatorSign: "",
  qaInspSign: "",
  qaSettingSign: "",
  qaInspSigns: Array(6).fill(""),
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

const QA_INSPECTOR_OPTIONS = ["NIKHIL", "SANDEEP", "MOHIT", "SURENDAR"];

const STOPPAGE_OPTIONS = [
  { code: "1", label: "1. Tooling change", colSpan: 2 },
  { code: "2", label: "2. New setting", colSpan: 3 },
  { code: "3", label: "3. Loading wire on machine", colSpan: 5 },
  { code: "4", label: "4. Any other problem", colSpan: 4 },
];

const FORUM_CHANGE_OPTIONS = [
  { code: "1", label: "1. Man", colSpan: 2 },
  { code: "2", label: "2. Machine", colSpan: 3 },
  { code: "3", label: "3. Material", colSpan: 5 },
  { code: "4", label: "4. Method", colSpan: 4 },
];

const cellBorder = "border border-slate-900 align-middle p-0 break-words";
const headerShaded = `${cellBorder} bg-slate-200/80 print:bg-[#eaeaea] print-exact`;
const lightShaded = `${cellBorder} bg-slate-100/90 print:bg-[#f5f5f5] print-exact`;
const baseInput =
  "w-full h-full min-h-[26px] border-0 bg-transparent outline-none text-[11.5px] text-slate-950 px-1.5 py-0.5 transition-colors focus:bg-blue-50 focus:shadow-[inset_0_0_0_1.5px_#3b82f6] print:min-h-[20px] print:text-[10px] print:focus:bg-transparent print:focus:shadow-none";

export default function App() {
  const [form, setForm] = useState(() => createInitialState(""));
  const [isLoadedReport, setIsLoadedReport] = useState(false);
  const [hasSelectedExistingLot, setHasSelectedExistingLot] = useState(false);
  const [loadedDocId, setLoadedDocId] = useState("");
  const [isEditMode, setIsEditMode] = useState(false);
  const [dbHasToolDieNumber, setDbHasToolDieNumber] = useState(false);

  // Firestore data caches
  const [issueDetails, setIssueDetails] = useState([]);
  const [partDetails, setPartDetails] = useState([]);
  const [savedIrList, setSavedIrList] = useState([]);
  const [savedPendingIds, setSavedPendingIds] = useState([]);
  const [savedLotIds, setSavedLotIds] = useState([]);
  const [savedStaMap, setSavedStaMap] = useState({});
  const [savedStaList, setSavedStaList] = useState([]);
  const [savedReportsByLot, setSavedReportsByLot] = useState({});
  const [savedSpecTemplates, setSavedSpecTemplates] = useState([]);
  const [allReportDocs, setAllReportDocs] = useState([]);
  const [qaInspectorOptions, setQaInspectorOptions] = useState(QA_INSPECTOR_OPTIONS);
  const [dbLoading, setDbLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [generatedLotPopup, setGeneratedLotPopup] = useState("");

  // Dashboard states:
  // - Refreshing (F5) while on #dashboard stays on Dashboard WITHOUT asking password again
  //   and silently refreshes data in the background.
  // - Leaving to the Form clears the active flag so clicking Dashboard from Form requires password.
  const [showDashboard, setShowDashboard] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return (
        window.location.hash === DASHBOARD_HASH &&
        window.sessionStorage.getItem(DASHBOARD_ACTIVE_KEY) === "1"
      );
    } catch {
      return false;
    }
  });
  const [showPasswordModal, setShowPasswordModal] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return (
        window.location.hash === DASHBOARD_HASH &&
        window.sessionStorage.getItem(DASHBOARD_ACTIVE_KEY) !== "1"
      );
    } catch {
      return window.location.hash === DASHBOARD_HASH;
    }
  });
  const [dashboardPasswordInput, setDashboardPasswordInput] = useState("");
  const [dashboardPasswordError, setDashboardPasswordError] = useState("");
  const [showDashboardPassword, setShowDashboardPassword] = useState(false);
  const [printOverrideForm, setPrintOverrideForm] = useState(null);

  // Searchable dropdown states
  const [showLotDropdown, setShowLotDropdown] = useState(false);
  const [showIrDropdown, setShowIrDropdown] = useState(false);
  const [showStaDropdown, setShowStaDropdown] = useState(false);
  const [showYpDropdown, setShowYpDropdown] = useState(false);
  const [showOpDropdown, setShowOpDropdown] = useState(false);

  // 3-step cascading search state (YP Number -> Lot No. -> Operation)
  const [cascadeYp, setCascadeYp] = useState("");
  const [cascadeOpOptions, setCascadeOpOptions] = useState([]);

  const gridBodyRef = useRef(null);
  const lotBoxRef = useRef(null);
  const irBoxRef = useRef(null);
  const staBoxRef = useRef(null);
  const ypBoxRef = useRef(null);
  const opBoxRef = useRef(null);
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
          .filter((id) => isAnyInspectionReportId(id))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        pendingIds = allDocIds.filter((id) => isPendingDocId(id));
        lotReportIds = allDocIds.filter(
          (id) => !isAnyInspectionReportId(id) && !isPendingDocId(id)
        );
        setSavedIrList(irIds);
        setSavedPendingIds(pendingIds);
        setSavedLotIds(lotReportIds);

        // Merge default Q.A. inspector names with any saved custom names from Firestore reports
        // and index STA numbers + Lot No -> saved report metadata
        const inspectorSet = new Set(QA_INSPECTOR_OPTIONS);
        const staDocMap = {};
        const staEntryByNo = new Map();
        const lotMetaMap = {};
        const specTemplateMap = new Map();

        for (const reportDoc of reportRes.value.docs) {
          const data = reportDoc.data();
          const docId = reportDoc.id;
          const isConvertedPending =
            isPendingDocId(docId) && String(data?.status ?? "").toUpperCase() === "CONVERTED";

          const sSign = String(data?.qaSettingSign ?? "").trim().toUpperCase();
          if (sSign) inspectorSet.add(sSign);
          if (Array.isArray(data?.qaInspSigns)) {
            for (const name of data.qaInspSigns) {
              const clean = String(name ?? "").trim().toUpperCase();
              if (clean) inspectorSet.add(clean);
            }
          }

          // Cache spec template (cols 0..5 only: Sr. No. to SAMPLE SIZE & FREQUENCY) keyed by YP + Operation
          const tplYpNorm = normalizeKey(data?.partNumber);
          const tplOpNorm = normalizeKey(data?.operationName);
          if (tplYpNorm && Array.isArray(data?.rows) && data.rows.length > 0) {
            const specRows = data.rows
              .map((r) => {
                const row = createEmptyRow();
                for (let c = 0; c <= 5; c++) {
                  row[c] = Array.isArray(r) ? String(r[c] ?? "") : String(r?.[`c${c}`] ?? "");
                }
                return row;
              })
              .filter((row) => row.slice(0, 6).some((cell) => cell.trim() !== ""));
            if (specRows.length > 0) {
              const tplKey = `${tplYpNorm}__${tplOpNorm}`;
              const existingTpl = specTemplateMap.get(tplKey);
              if (!existingTpl || specRows.length > existingTpl.rows.length) {
                specTemplateMap.set(tplKey, {
                  ypNorm: tplYpNorm,
                  opNorm: tplOpNorm,
                  operationTitle: String(data?.operationTitle ?? ""),
                  rows: specRows,
                });
              }
            }
          }

          // Skip converted pending docs so STA numbers never duplicate or shadow the finalized Lot doc
          if (isConvertedPending) continue;

          const rawSta = normalizeStaNumber(data?.settingApprovalNo ?? "");
          if (parseStaNumber(rawSta) > 0) {
            const existingSta = staEntryByNo.get(rawSta);
            const currentPriority = isPendingDocId(docId)
              ? 1
              : isAnyInspectionReportId(docId)
              ? 2
              : 3; // Prefer finalized Lot doc over IR/pending
            const existingPriority = existingSta
              ? isPendingDocId(existingSta.docId)
                ? 1
                : isAnyInspectionReportId(existingSta.docId)
                ? 2
                : 3
              : 0;

            if (!existingSta || currentPriority >= existingPriority) {
              staDocMap[rawSta] = docId;
              staEntryByNo.set(rawSta, {
                staNo: rawSta,
                docId,
                issueNo: String(data?.issueNo ?? ""),
                rmiNo: String(data?.rmiNo ?? ""),
                lotNumber: String(data?.lotNumber ?? ""),
                partNumber: String(data?.partNumber ?? ""),
                partName: String(data?.partName ?? ""),
                machineInfo: String(data?.machineInfo ?? ""),
              });
            }
          }

          const rawLot = String(
            data?.lotNumber || (!isPendingDocId(docId) && !isAnyInspectionReportId(docId) ? docId : "")
          )
            .trim()
            .toUpperCase();
          if (rawLot) {
            const existing = lotMetaMap[rawLot] || {
              docId,
              lotNumber: rawLot,
              inspectionReportNo: "",
              settingApprovalNo: "",
              issueNo: "",
              rmiNo: "",
              partName: "",
              partNumber: "",
              machineInfo: "",
            };
            const irVal = isAnyInspectionReportId(docId)
              ? docId
              : String(data?.inspectionReportNo ?? "").trim().toUpperCase();
            if (irVal) existing.inspectionReportNo = irVal;
            if (parseStaNumber(rawSta) > 0) existing.settingApprovalNo = rawSta;
            if (!existing.issueNo && data?.issueNo) existing.issueNo = String(data.issueNo);
            if (!existing.rmiNo && data?.rmiNo) existing.rmiNo = String(data.rmiNo);
            if (!existing.partName && data?.partName) existing.partName = String(data.partName);
            if (!existing.partNumber && data?.partNumber) existing.partNumber = String(data.partNumber);
            if (!existing.machineInfo && data?.machineInfo) existing.machineInfo = String(data.machineInfo);
            // Prefer finalized lot/IR doc as primary docId for full record loading
            if (parseIrNumber(docId) > 0 || (!isPendingDocId(docId) && isPendingDocId(existing.docId))) {
              existing.docId = docId;
            }
            lotMetaMap[rawLot] = existing;
          }
        }

        const staEntries = Array.from(staEntryByNo.values());

        staEntries.sort((a, b) => parseStaNumber(a.staNo) - parseStaNumber(b.staNo));
        setSavedStaMap(staDocMap);
        setSavedStaList(staEntries);
        setSavedReportsByLot(lotMetaMap);
        setSavedSpecTemplates(Array.from(specTemplateMap.values()));
        setAllReportDocs(
          reportRes.value.docs.map((d) => ({ docId: d.id, ...d.data() }))
        );
        setQaInspectorOptions(Array.from(inspectorSet));
      } else {
        console.error("INSPECTION REPORTS load failed:", reportRes.reason);
        errors.push(`REPORTS: ${reportRes.reason?.code || reportRes.reason?.message || "failed"}`);
      }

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

  // Keep Dashboard data silently updated in the background every 5 minutes (saves Firestore free-tier reads)
  useEffect(() => {
    if (!showDashboard) return;
    const timer = window.setInterval(() => {
      loadData(false);
    }, 300000);
    return () => window.clearInterval(timer);
  }, [showDashboard, loadData]);

  // Close dropdowns on outside click or Escape key
  useEffect(() => {
    const handleOutside = (e) => {
      if (lotBoxRef.current && !lotBoxRef.current.contains(e.target)) {
        setShowLotDropdown(false);
      }
      if (irBoxRef.current && !irBoxRef.current.contains(e.target)) {
        setShowIrDropdown(false);
      }
      if (staBoxRef.current && !staBoxRef.current.contains(e.target)) {
        setShowStaDropdown(false);
      }
      if (ypBoxRef.current && !ypBoxRef.current.contains(e.target)) {
        setShowYpDropdown(false);
      }
      if (opBoxRef.current && !opBoxRef.current.contains(e.target)) {
        setShowOpDropdown(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setShowLotDropdown(false);
        setShowIrDropdown(false);
        setShowStaDropdown(false);
        setShowYpDropdown(false);
        setShowOpDropdown(false);
        const active = document.activeElement;
        if (
          active &&
          ((lotBoxRef.current && lotBoxRef.current.contains(active)) ||
            (irBoxRef.current && irBoxRef.current.contains(active)) ||
            (staBoxRef.current && staBoxRef.current.contains(active)) ||
            (ypBoxRef.current && ypBoxRef.current.contains(active)) ||
            (opBoxRef.current && opBoxRef.current.contains(active)))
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
    const seenLots = new Set();
    const combined = [];

    for (const item of issueDetails) {
      const lotKey = String(item["LOT NO"] ?? "").trim().toUpperCase();
      if (lotKey) seenLots.add(lotKey);
      const savedMeta = lotKey ? savedReportsByLot[lotKey] : null;
      combined.push({
        ...item,
        _savedIrNo: savedMeta?.inspectionReportNo || "",
        _savedStaNo: savedMeta?.settingApprovalNo || "",
        _savedDocId: savedMeta?.docId || "",
      });
    }

    // Include saved finalized Lot reports that aren't in Google Sheet ISSUE DETAILS yet
    for (const [lotKey, meta] of Object.entries(savedReportsByLot)) {
      if (seenLots.has(lotKey)) continue;
      combined.push({
        id: `saved_${meta.docId}`,
        "LOT NO": meta.lotNumber,
        "YP NO": meta.partNumber,
        "PART NAME": meta.partName,
        "MACHINE NO": meta.machineInfo,
        "ISSUE NO.": meta.issueNo,
        _savedIrNo: meta.inspectionReportNo || "",
        _savedStaNo: meta.settingApprovalNo || "",
        _savedDocId: meta.docId || "",
        _isSavedOnly: true,
      });
    }

    // If user started the YP -> Lot -> Operation cascade, show ONLY lots for that YP Number
    const cascadeYpNorm = normalizeKey(cascadeYp);
    const scoped = cascadeYpNorm
      ? combined.filter((item) => normalizeKey(item["YP NO"]) === cascadeYpNorm)
      : combined;

    const list = q
      ? scoped.filter((item) => {
          const lot = String(item["LOT NO"] ?? "").toLowerCase();
          const yp = String(item["YP NO"] ?? "").toLowerCase();
          const part = String(item["PART NAME"] ?? "").toLowerCase();
          const uid = String(item["UNIQUEID"] ?? "").toLowerCase();
          const machine = String(item["MACHINE NO"] ?? "").toLowerCase();
          const issueNo = getIssueField(item, ["ISSUE NO.", "ISSUE NO"]).toLowerCase();
          const irNo = String(item._savedIrNo ?? "").toLowerCase();
          const staNo = String(item._savedStaNo ?? "").toLowerCase();
          return (
            lot.includes(q) ||
            yp.includes(q) ||
            part.includes(q) ||
            uid.includes(q) ||
            machine.includes(q) ||
            issueNo.includes(q) ||
            irNo.includes(q) ||
            staNo.includes(q)
          );
        })
      : scoped;
    return list.slice(0, 40);
  }, [form.lotNumber, issueDetails, savedReportsByLot, cascadeYp]);

  const filteredStas = useMemo(() => {
    const q = String(form.settingApprovalNo ?? "").trim().toUpperCase();
    if (!q) return savedStaList;
    return savedStaList.filter(
      (entry) =>
        entry.staNo.toUpperCase().includes(q) ||
        entry.issueNo.toUpperCase().includes(q) ||
        entry.rmiNo.toUpperCase().includes(q) ||
        entry.lotNumber.toUpperCase().includes(q) ||
        String(entry.partNumber ?? "").toUpperCase().includes(q) ||
        String(entry.partName ?? "").toUpperCase().includes(q)
    );
  }, [form.settingApprovalNo, savedStaList]);

  // Unique YP Number suggestions for Step 1 of cascade (YP -> Lot No. -> Operation)
  const filteredYpMatches = useMemo(() => {
    const q = normalizeKey(form.partNumber);
    const ypMap = new Map();

    const addYp = (ypRaw, partNameRaw, lotNoRaw, staNoRaw) => {
      const yp = String(ypRaw ?? "").trim();
      if (!yp) return;
      const ypKey = normalizeKey(yp);
      if (!ypMap.has(ypKey)) {
        ypMap.set(ypKey, {
          key: ypKey,
          partNumber: yp,
          partName: String(partNameRaw ?? "").trim(),
          lots: new Set(),
          stas: new Set(),
        });
      }
      const entry = ypMap.get(ypKey);
      if (!entry.partName && partNameRaw) entry.partName = String(partNameRaw).trim();
      if (lotNoRaw) entry.lots.add(String(lotNoRaw).trim().toUpperCase());
      if (staNoRaw) entry.stas.add(String(staNoRaw).trim().toUpperCase());
    };

    for (const s of savedStaList) {
      addYp(s.partNumber, s.partName, s.lotNumber, s.staNo);
    }
    for (const item of issueDetails) {
      addYp(item["YP NO"], item["PART NAME"], item["LOT NO"], "");
    }
    for (const p of partDetails) {
      addYp(p["Y.P./NPD NUMBER"], p["PART NAME"], "", "");
    }

    const list = Array.from(ypMap.values()).filter(
      (entry) =>
        !q ||
        entry.key.includes(q) ||
        normalizeKey(entry.partName).includes(q)
    );
    return list
      .map((e) => ({
        ...e,
        lotCount: e.lots.size,
        staList: Array.from(e.stas),
      }))
      .sort((a, b) => b.staList.length - a.staList.length || b.lotCount - a.lotCount)
      .slice(0, 40);
  }, [form.partNumber, savedStaList, issueDetails, partDetails]);

  const getNextStaNumber = useCallback(() => {
    const maxSta = savedStaList.reduce(
      (max, entry) => Math.max(max, parseStaNumber(entry.staNo)),
      0
    );
    return formatStaNumber(maxSta + 1);
  }, [savedStaList]);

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

  const isSettingApprovalOk = useMemo(() => {
    const history = Array.isArray(form.settingHistory)
      ? form.settingHistory
      : createEmptySettingHistory();
    return history.some((entry) => entry?.status === "OK");
  }, [form.settingHistory]);

  // Lock Sr. No. through Setting Approval (cols 0..10) once a Lot / STA / saved report is loaded
  const isSettingLocked = Boolean(
    hasSelectedExistingLot || isLoadedReport || form.lotNumber.trim()
  );

  // Lock PROCESS checkbox once selected & saved on a record (can only be selected once per form)
  const isProcessLocked = Boolean(
    form.processType && (isLoadedReport || hasSelectedExistingLot)
  );

  const isSheetCompleteForLot = isSettingApprovalOk && Boolean(form.rmiNo.trim());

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
    if (finalMatches.length > 0) {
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
    }

    // Fallback: reuse Sr. No. to SAMPLE SIZE & FREQUENCY (cols 0..5 ONLY)
    // from any saved INSPECTION REPORTS record matching the same YP Number + Operation
    const savedTpl =
      (procNorm &&
        savedSpecTemplates.find(
          (tpl) =>
            tpl.ypNorm === ypNorm &&
            tpl.opNorm &&
            (tpl.opNorm === procNorm ||
              tpl.opNorm.includes(procNorm) ||
              procNorm.includes(tpl.opNorm))
        )) ||
      savedSpecTemplates.find((tpl) => tpl.ypNorm === ypNorm);

    if (savedTpl && savedTpl.rows.length > 0) {
      const clonedSpecRows = savedTpl.rows.map((r) => {
        const row = createEmptyRow();
        for (let c = 0; c <= 5; c++) {
          row[c] = String(r[c] ?? "");
        }
        return row;
      });
      return {
        finalMatches: clonedSpecRows,
        autoRows: clonedSpecRows,
        matchedOp: savedTpl.operationTitle || "",
      };
    }

    return { finalMatches: [], autoRows: [], matchedOp: "" };
  };

  const hasAnyRowData = (rows) =>
    rows.some((row) => row.some((cell) => String(cell ?? "").trim() !== ""));

  const updateField = (field, value) => {
    // Once a record/Lot is loaded, lock all header metadata fields EXCEPT Customer Name, Operator Name,
    // and search/lookup fields (YP, Lot, STA, IR, Issue, RMI) + interactive workflow fields.
    const HEADER_LOCKED_FIELDS = [
      "partName",
      "machineInfo",
      "operationTitle",
      "reportDate",
      "rmSize",
      "grade",
      "issueWt",
      "chWt",
      "reqQty",
      "productionQty",
      "balanceQty",
    ];
    if (isSettingLocked && HEADER_LOCKED_FIELDS.includes(field)) return;
    if (isSettingLocked && field === "toolDieNumber" && dbHasToolDieNumber) return;
    if (isSettingLocked && field === "operationName" && cascadeOpOptions.length === 0) return;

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
    // If user types an ISSUE NO. that already has a saved STA / Lot record, auto-load it immediately
    if (field === "issueNo" && isFirstProcessEditable && !hasAnyRowData(form.rows)) {
      const valNorm = normalizeKey(value);
      if (valNorm.length >= 2) {
        const matchedSavedSta =
          savedStaList.find(
            (e) => normalizeKey(e.issueNo) === valNorm && Boolean(e.lotNumber)
          ) || savedStaList.find((e) => normalizeKey(e.issueNo) === valNorm);
        if (matchedSavedSta?.docId) {
          setForm((prev) => ({
            ...prev,
            issueNo: value,
            lotNumber: matchedSavedSta.lotNumber || prev.lotNumber,
            settingApprovalNo: matchedSavedSta.staNo || prev.settingApprovalNo,
          }));
          handleLoadReport(matchedSavedSta.docId, { clearOperatorInspection: true });
          showToast(
            `Loaded Issue ${value} — Lot ${matchedSavedSta.lotNumber || "—"} / ${matchedSavedSta.staNo}`,
            "success"
          );
          return;
        }
      }
    }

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

      // Keep top-right Form Date synced with Setting Time date (approval date)
      if (field === "settingDateTime" && value) {
        const m = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
        if (m) next.reportDate = m[1];
      }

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

  const updateJudgement = (index, value) => {
    setForm((prev) => {
      const current = Array.isArray(prev.judgement) ? prev.judgement : Array(12).fill("");
      const next = Array.from({ length: 12 }, (_, i) => (i === index ? value : current[i] ?? ""));
      return { ...prev, judgement: next };
    });
  };

  const updateQaInspSign = (index, value) => {
    setForm((prev) => {
      const current = Array.isArray(prev.qaInspSigns) ? prev.qaInspSigns : Array(6).fill("");
      const next = Array.from({ length: 6 }, (_, i) => (i === index ? value : current[i] ?? ""));
      return { ...prev, qaInspSigns: next };
    });
  };

  const updateCell = (rowIndex, colIndex, value) => {
    if (isSettingLocked && colIndex <= 10) return;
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

  // Mirror Setting Approval data into dedicated Firestore collection: "STA RECORDS/{STA-XX}"
  // so developers can directly view/edit any STA record in Firebase Console.
  const syncStaRecordToFirestore = async (staNoRaw, sourceForm, linkedDocId = "") => {
    const staNo = normalizeStaNumber(staNoRaw);
    if (!staNo || parseStaNumber(staNo) === 0) return;
    try {
      const settingRows = (Array.isArray(sourceForm.rows) ? sourceForm.rows : []).map((row) => {
        const obj = {};
        for (let c = 0; c <= 10; c++) {
          obj[`c${c}`] = Array.isArray(row) ? String(row[c] ?? "") : String(row?.[`c${c}`] ?? "");
        }
        return obj;
      });
      const settingHistory = Array.isArray(sourceForm.settingHistory)
        ? sourceForm.settingHistory.map((h) => ({
            status: String(h?.status ?? ""),
            remarks: String(h?.remarks ?? ""),
            timestamp: String(h?.timestamp ?? ""),
          }))
        : createEmptySettingHistory();
      const settingStatus = settingHistory.some((h) => h.status === "OK")
        ? "APPROVED"
        : settingHistory.some((h) => h.status === "Not OK")
        ? "REJECTED"
        : "IN_PROGRESS";

      await setDoc(
        doc(db, STA_COLLECTION, staNo),
        {
          settingApprovalNo: staNo,
          lotNumber: String(sourceForm.lotNumber ?? ""),
          linkedDocId: String(linkedDocId ?? ""),
          issueNo: String(sourceForm.issueNo ?? ""),
          rmiNo: String(sourceForm.rmiNo ?? ""),
          partNumber: String(sourceForm.partNumber ?? ""),
          partName: String(sourceForm.partName ?? ""),
          customerName: String(sourceForm.customerName ?? ""),
          machineInfo: String(sourceForm.machineInfo ?? ""),
          toolDieNumber: String(sourceForm.toolDieNumber ?? ""),
          operatorName: String(sourceForm.operatorName ?? ""),
          operationName: String(sourceForm.operationName ?? ""),
          operationTitle: String(sourceForm.operationTitle ?? ""),
          processType: String(sourceForm.processType ?? ""),
          reportDate: String(sourceForm.reportDate ?? ""),
          settingDateTime: String(sourceForm.settingDateTime ?? ""),
          qaSettingSign: String(sourceForm.qaSettingSign ?? "").trim().toUpperCase(),
          settingStatus,
          settingHistory,
          settingJudgements: Array.from({ length: 5 }, (_, i) =>
            String((Array.isArray(sourceForm.judgement) ? sourceForm.judgement[i] : "") ?? "")
          ),
          rows: settingRows,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    } catch (err) {
      // Non-blocking in case Firestore rules haven't been deployed for "STA RECORDS" yet
      console.warn(`Could not sync ${STA_COLLECTION}/${staNo}:`, err);
    }
  };

  const generateAndSaveLotNumber = async (targetForm) => {
    const rmiNo = String(targetForm.rmiNo ?? "").trim();
    if (!rmiNo) {
      showToast("Enter RMI NO to generate Lot Number", "warning");
      return;
    }

    setSaving(true);
    try {
      const normalizedQaSettingSign = String(targetForm.qaSettingSign ?? "")
        .trim()
        .toUpperCase();
      const normalizedQaInspSigns = Array.from({ length: 6 }, (_, i) =>
        String(
          (Array.isArray(targetForm.qaInspSigns) ? targetForm.qaInspSigns[i] : "") ?? ""
        )
          .trim()
          .toUpperCase()
      );
      const rowsObjects = targetForm.rows.map((row) => {
        const obj = {};
        row.forEach((cell, idx) => {
          obj[`c${idx}`] = String(cell ?? "");
        });
        return obj;
      });
      const staNo =
        parseStaNumber(targetForm.settingApprovalNo) > 0
          ? normalizeStaNumber(targetForm.settingApprovalNo)
          : getNextStaNumber();
      const basePayload = {
        ...targetForm,
        settingApprovalNo: staNo,
        qaSettingSign: normalizedQaSettingSign,
        qaInspSigns: normalizedQaInspSigns,
        rows: rowsObjects,
        updatedAt: new Date().toISOString(),
      };

      const prefix = buildLotPrefix(rmiNo, targetForm.reportDate);
      const existingLots = [
        ...issueDetails.map((item) => item["LOT NO"]),
        ...savedLotIds,
      ];
      const fallbackSeq = getMaxLotSequence(prefix, existingLots);

      const generatedLotNo = await runTransaction(db, async (transaction) => {
        let nextSeq = fallbackSeq + 1;
        let candidateLot = `${prefix}${nextSeq}`;
        let candidateRef = doc(db, REPORTS_COLLECTION, candidateLot);
        let candidateSnap = await transaction.get(candidateRef);

        while (candidateSnap.exists()) {
          nextSeq += 1;
          candidateLot = `${prefix}${nextSeq}`;
          candidateRef = doc(db, REPORTS_COLLECTION, candidateLot);
          candidateSnap = await transaction.get(candidateRef);
        }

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

      const pendingToMark = isPendingReport
        ? loadedDocId
        : buildPendingDocId(targetForm.issueNo, rmiNo);
      if (pendingToMark && savedPendingIds.includes(pendingToMark)) {
        try {
          await setDoc(
            doc(db, REPORTS_COLLECTION, pendingToMark),
            {
              status: "CONVERTED",
              convertedToLot: generatedLotNo,
              lotNumber: generatedLotNo,
              settingApprovalNo: staNo,
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );
        } catch (err) {
          console.warn("Could not mark pending doc as converted:", err);
        }
        setSavedPendingIds((prev) => prev.filter((id) => id !== pendingToMark));
      }

      setSavedLotIds((prev) => Array.from(new Set([...prev, generatedLotNo])));
      await syncStaRecordToFirestore(
        staNo,
        {
          ...targetForm,
          lotNumber: generatedLotNo,
          qaSettingSign: normalizedQaSettingSign,
        },
        generatedLotNo
      );
      setSavedStaMap((prev) => ({ ...prev, [staNo]: generatedLotNo }));
      setSavedStaList((prev) => {
        const filtered = prev.filter((e) => e.staNo !== staNo);
        return [
          ...filtered,
          {
            staNo,
            docId: generatedLotNo,
            issueNo: String(targetForm.issueNo ?? ""),
            rmiNo,
            lotNumber: generatedLotNo,
          },
        ].sort((a, b) => parseStaNumber(a.staNo) - parseStaNumber(b.staNo));
      });
      setSavedReportsByLot((prev) => ({
        ...prev,
        [generatedLotNo.toUpperCase()]: {
          ...(prev[generatedLotNo.toUpperCase()] || {}),
          docId: generatedLotNo,
          lotNumber: generatedLotNo,
          inspectionReportNo: "",
          settingApprovalNo: staNo,
          issueNo: String(targetForm.issueNo ?? ""),
          rmiNo,
          partName: String(targetForm.partName ?? ""),
          partNumber: String(targetForm.partNumber ?? ""),
          machineInfo: String(targetForm.machineInfo ?? ""),
        },
      }));
      setForm((prev) => ({
        ...prev,
        settingHistory: targetForm.settingHistory,
        settingApprovalNo: staNo,
        lotNumber: generatedLotNo,
        inspectionReportNo: "",
      }));
      setIsLoadedReport(true);
      setLoadedDocId(generatedLotNo);
      setHasSelectedExistingLot(false);
      setGeneratedLotPopup(generatedLotNo);
      setQaInspectorOptions((prev) => {
        const set = new Set(prev);
        if (normalizedQaSettingSign) set.add(normalizedQaSettingSign);
        for (const n of normalizedQaInspSigns) {
          if (n) set.add(n);
        }
        return Array.from(set);
      });
      showToast(
        `Setting Approval OK (${staNo})! Lot No generated: ${generatedLotNo}`,
        "success"
      );
    } catch (err) {
      console.error("Lot generation failed:", err);
      showToast(
        `Lot No generation failed: ${err?.code || err?.message || "check Firestore rules"}`,
        "error"
      );
    } finally {
      setSaving(false);
    }
  };

  const updateSettingHistoryStatus = (index, status) => {
    const current = Array.isArray(form.settingHistory)
      ? form.settingHistory
      : createEmptySettingHistory();
    // Once ANY setting is marked OK, Setting History is permanently locked and cannot be changed
    if (current.some((item) => item?.status === "OK")) return;
    const wasAlreadyOk = current[index]?.status === "OK";
    const nextStatus = current[index]?.status === status ? "" : status;
    const nextHistory = current.map((item, idx) => {
      if (idx < index) return item;
      if (idx === index) {
        return {
          status: nextStatus,
          remarks: nextStatus === "Not OK" ? item.remarks : "",
          timestamp: nextStatus ? getCurrentTimestamp() : "",
        };
      }
      // Reset downstream settings when an earlier setting is changed
      return { status: "", remarks: "", timestamp: "" };
    });

    const updatedForm = { ...form, settingHistory: nextHistory };
    setForm(updatedForm);

    if (
      status === "OK" &&
      nextStatus === "OK" &&
      !wasAlreadyOk &&
      !hasSelectedExistingLot &&
      !isCompletedLotReport &&
      !form.lotNumber.trim()
    ) {
      if (form.rmiNo.trim()) {
        generateAndSaveLotNumber(updatedForm);
      } else {
        showToast(
          "Setting OK marked! Enter RMI NO to generate Lot Number",
          "warning"
        );
      }
    }
  };

  const updateSettingHistoryRemarks = (index, remarks) => {
    if (isSettingApprovalOk) return;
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

  // Collect unique Operations for a given YP Number + Lot No. across saved reports, ISSUE DETAILS, and PART DETAILS
  const getOperationsForYpLot = useCallback(
    (ypNo, lotNo) => {
      const ypNorm = normalizeKey(ypNo);
      const lotNorm = normalizeKey(lotNo);
      const ops = new Set();

      // From saved INSPECTION REPORTS
      for (const r of allReportDocs) {
        const isConverted =
          isPendingDocId(r.docId) && String(r.status ?? "").toUpperCase() === "CONVERTED";
        if (isConverted) continue;
        const rLot = normalizeKey(r.lotNumber);
        const rYp = normalizeKey(r.partNumber);
        if ((lotNorm && rLot === lotNorm) || (ypNorm && rYp === ypNorm)) {
          const op = String(r.operationName ?? "").trim();
          if (op) ops.add(op);
        }
      }

      // From ISSUE DETAILS (PROCESS-1 .. PROCESS-7)
      for (const item of issueDetails) {
        const iLot = normalizeKey(item["LOT NO"]);
        const iYp = normalizeKey(item["YP NO"]);
        if ((lotNorm && iLot === lotNorm) || (!lotNorm && ypNorm && iYp === ypNorm)) {
          for (let p = 1; p <= 7; p++) {
            const val = String(item[`PROCESS-${p}`] ?? "").trim();
            if (val) ops.add(val);
          }
        }
      }

      // From PART DETAILS
      if (ypNorm) {
        for (const p of partDetails) {
          const pYp = normalizeKey(p["Y.P./NPD NUMBER"]);
          if (pYp && (pYp === ypNorm || pYp.includes(ypNorm) || ypNorm.includes(pYp))) {
            const op = String(p["PROCESS"] ?? "").trim();
            if (op) ops.add(op);
          }
        }
      }

      return Array.from(ops);
    },
    [allReportDocs, issueDetails, partDetails]
  );

  // Step 1 of cascade: user selects YP Number -> filter & open Lot No. dropdown
  const handleSelectCascadeYp = (ypNo) => {
    setCascadeYp(ypNo);
    setCascadeOpOptions([]);
    setShowYpDropdown(false);
    setShowOpDropdown(false);
    setForm((prev) => ({
      ...prev,
      partNumber: ypNo,
      lotNumber: "",
      operationName: "",
    }));
    setIsLoadedReport(false);
    setLoadedDocId("");
    setHasSelectedExistingLot(false);
    setShowLotDropdown(true);
    showToast(`Step 2: Select Lot No. for YP ${ypNo}`, "info");
  };

  // Step 3 of cascade: once YP + Lot + Operation are chosen, load FULL saved STA/Lot data
  // (Sr. No. -> Setting Approval locked) OR fresh ISSUE DETAILS + spec rows (cols 0..5).
  const handleLoadCascadeSelection = async (ypNo, lotNo, operationName) => {
    const ypNorm = normalizeKey(ypNo);
    const lotNorm = normalizeKey(lotNo);
    const opNorm = normalizeKey(operationName);

    setShowOpDropdown(false);
    setShowLotDropdown(false);
    setShowYpDropdown(false);
    setCascadeYp("");
    setCascadeOpOptions([]);

    // Priority 1: Saved STA / Lot / Inspection report matching Lot + Operation
    const savedMatch =
      allReportDocs.find((r) => {
        const isConverted =
          isPendingDocId(r.docId) && String(r.status ?? "").toUpperCase() === "CONVERTED";
        if (isConverted) return false;
        const rLot = normalizeKey(r.lotNumber);
        const rOp = normalizeKey(r.operationName);
        return lotNorm && rLot === lotNorm && (!opNorm || !rOp || rOp === opNorm);
      }) ||
      allReportDocs.find((r) => {
        const isConverted =
          isPendingDocId(r.docId) && String(r.status ?? "").toUpperCase() === "CONVERTED";
        if (isConverted) return false;
        return lotNorm && normalizeKey(r.lotNumber) === lotNorm;
      });

    if (savedMatch?.docId) {
      await handleLoadReport(savedMatch.docId, { clearOperatorInspection: true });
      if (operationName) {
        setForm((prev) => ({ ...prev, operationName }));
      }
      showToast(
        `Loaded Lot ${lotNo} / ${operationName || "—"} (${savedMatch.settingApprovalNo || "saved"}) — Inspection blank for daily entry`,
        "success"
      );
      return;
    }

    // Priority 2: Fresh ISSUE DETAILS + PART DETAILS / savedSpecTemplates
    const matchedIssue =
      issueDetails.find((i) => lotNorm && normalizeKey(i["LOT NO"]) === lotNorm) ||
      issueDetails.find((i) => ypNorm && normalizeKey(i["YP NO"]) === ypNorm);

    const resolvedYp = String(ypNo || matchedIssue?.["YP NO"] || "").trim();
    const res = resolvedYp
      ? matchPartDetailsRows(resolvedYp, operationName, false)
      : { finalMatches: [], autoRows: [], matchedOp: "" };
    const maxLotIrSeq = savedIrList.reduce(
      (max, id) => Math.max(max, parseLotIrSequence(id, lotNo)),
      0
    );
    const nextIrNo = lotNo ? formatLotIrNumber(lotNo, maxLotIrSeq + 1) : "";
    const parsedSetting = parseExcelDateTime(matchedIssue?.["SETTING DATE"]);

    setForm({
      ...createInitialState(nextIrNo),
      lotNumber: lotNo,
      partName: String(matchedIssue?.["PART NAME"] ?? "").trim(),
      partNumber: resolvedYp,
      machineInfo: String(matchedIssue?.["MACHINE NO"] ?? "").trim(),
      operationName: operationName || String(matchedIssue?.["PROCESS-1"] ?? "").trim(),
      operationTitle: res.matchedOp || "1st OPERATION",
      issueNo: matchedIssue ? getIssueField(matchedIssue, ["ISSUE NO.", "ISSUE NO"]) : "",
      rmSize: matchedIssue ? getIssueField(matchedIssue, ["SIZE", "RM SIZE", "WIRE SIZE"]) : "",
      grade: matchedIssue ? getIssueField(matchedIssue, ["GRADE", "MATERIAL GRADE"]) : "",
      rmiNo: matchedIssue ? getIssueField(matchedIssue, ["RMI NO", "RMI NO.", "RM NO"]) : "",
      issueWt: matchedIssue ? getIssueField(matchedIssue, ["ISSUE WT", "ISSUE WT.", "ISSUE WEIGHT"]) : "",
      chWt: matchedIssue ? getIssueField(matchedIssue, ["CH WT.", "CH WT", "CH WEIGHT"]) : "",
      reqQty: matchedIssue ? getIssueField(matchedIssue, ["REQ. QTY", "REQ QTY", "REQUIRED QTY", "REQ. QUANTITY"]) : "",
      productionQty: matchedIssue ? getIssueField(matchedIssue, ["Production Qty", "PRODUCTION QTY", "PROD QTY", "PROD. QTY", "PRODUCTION QUANTITY"]) : "",
      balanceQty: matchedIssue ? getIssueField(matchedIssue, ["Balance Quantity", "BALANCE QUANTITY", "BALANCE QTY", "BAL QTY", "BAL. QTY"]) : "",
      reportDate: parsedSetting.date || getTodayDateInput(),
      settingDateTime: parsedSetting.dateTime || "",
      rows:
        res.autoRows.length > 0
          ? res.autoRows
          : Array.from({ length: DEFAULT_ROW_COUNT }, createEmptyRow),
    });
    setIsLoadedReport(false);
    setLoadedDocId("");
    setHasSelectedExistingLot(Boolean(lotNo));
    setIsEditMode(false);
    showToast(
      res.autoRows.length > 0
        ? `Loaded ${res.autoRows.length} spec row(s) for ${lotNo} / ${operationName || "—"}`
        : `Loaded Lot ${lotNo} / ${operationName || "—"}`,
      "success"
    );
  };

  // Select a Lot No from Firestore ISSUE DETAILS / saved reports.
  // If coming from YP cascade or multiple Operations exist, prompt Step 3 (Operation dropdown).
  const handleSelectLot = async (issue) => {
    const lotNoRaw = String(issue["LOT NO"] ?? "").trim();
    const ypForLot = String(cascadeYp || issue["YP NO"] || "").trim();
    const ops = getOperationsForYpLot(ypForLot, lotNoRaw);

    if (cascadeYp || ops.length > 1) {
      if (ops.length > 1) {
        setCascadeOpOptions(ops);
        setShowLotDropdown(false);
        setShowOpDropdown(true);
        setForm((prev) => ({
          ...prev,
          partNumber: ypForLot || prev.partNumber,
          lotNumber: lotNoRaw,
          operationName: "",
        }));
        showToast(`Step 3: Select Operation for Lot ${lotNoRaw}`, "info");
        return;
      }
      // Exactly 0 or 1 operation -> load right away
      await handleLoadCascadeSelection(ypForLot, lotNoRaw, ops[0] || "");
      return;
    }

    const lotKey = lotNoRaw.toUpperCase();
    const savedMeta =
      issue._savedDocId
        ? {
            docId: issue._savedDocId,
            inspectionReportNo: issue._savedIrNo,
            settingApprovalNo: issue._savedStaNo,
          }
        : lotKey
        ? savedReportsByLot[lotKey]
        : null;

    if (savedMeta?.docId) {
      setShowLotDropdown(false);
      await handleLoadReport(savedMeta.docId, { clearOperatorInspection: true });
      const tags = [savedMeta.settingApprovalNo, savedMeta.inspectionReportNo]
        .filter(Boolean)
        .join(" / ");
      showToast(
        tags
          ? `Loaded Lot ${lotNoRaw} (${tags}) — ready for new daily Inspection`
          : `Loaded Lot ${lotNoRaw} — ready for new daily Inspection`,
        "success"
      );
      return;
    }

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
    const maxLotIrSeq = savedIrList.reduce(
      (max, id) => Math.max(max, parseLotIrSequence(id, lotNoRaw)),
      0
    );
    const nextIrNo = formatLotIrNumber(lotNoRaw, maxLotIrSeq + 1);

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

  // Load a saved report by Inspection Report No. (e.g. 18734L28-01 or legacy YQA-IR-01)
  // Pass { clearOperatorInspection: true } when loading via STA or Lot No. so daily Inspection (BY Operator) stays blank.
  const handleLoadReport = async (irIdRaw, { clearOperatorInspection = false } = {}) => {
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

      const resolvedLotNo = String(data.lotNumber || (!isPendingDocId(irId) && !isAnyInspectionReportId(irId) ? irId : "")).trim();
      const computeNextLotIr = (lotNo) => {
        if (!lotNo) return "";
        const maxSeq = savedIrList.reduce(
          (max, id) => Math.max(max, parseLotIrSequence(id, lotNo)),
          0
        );
        return formatLotIrNumber(lotNo, maxSeq + 1);
      };

      const restoredIr = clearOperatorInspection
        ? computeNextLotIr(resolvedLotNo)
        : isAnyInspectionReportId(irId)
        ? irId
        : String(data.inspectionReportNo ?? "");
      const restoredSettingHistory = Array.isArray(data.settingHistory) && data.settingHistory.length === 5
        ? data.settingHistory.map((item) => ({
            status: String(item?.status ?? ""),
            remarks: String(item?.remarks ?? ""),
            timestamp: String(item?.timestamp ?? ""),
          }))
        : createEmptySettingHistory();
      // Backfill any missing Issue & Material Details fields from ISSUE DETAILS by LOT NO
      // (for older saved reports created before those fields existed)
      const lotKey = normalizeKey(resolvedLotNo);
      const matchedIssue = lotKey
        ? issueDetails.find((item) => normalizeKey(item["LOT NO"]) === lotKey)
        : null;
      const issueBackfill = matchedIssue
        ? {
            issueNo: data.issueNo || getIssueField(matchedIssue, ["ISSUE NO.", "ISSUE NO"]),
            rmSize: data.rmSize || getIssueField(matchedIssue, ["SIZE", "RM SIZE", "WIRE SIZE"]),
            grade: data.grade || getIssueField(matchedIssue, ["GRADE", "MATERIAL GRADE"]),
            rmiNo: data.rmiNo || getIssueField(matchedIssue, ["RMI NO", "RMI NO.", "RM NO"]),
            issueWt: data.issueWt || getIssueField(matchedIssue, ["ISSUE WT", "ISSUE WT.", "ISSUE WEIGHT"]),
            chWt: data.chWt || getIssueField(matchedIssue, ["CH WT.", "CH WT", "CH WEIGHT"]),
            reqQty:
              data.reqQty ||
              getIssueField(matchedIssue, ["REQ. QTY", "REQ QTY", "REQUIRED QTY", "REQ. QUANTITY"]),
            productionQty:
              data.productionQty ||
              getIssueField(matchedIssue, [
                "Production Qty",
                "PRODUCTION QTY",
                "PROD QTY",
                "PROD. QTY",
                "PRODUCTION QUANTITY",
              ]),
            balanceQty:
              data.balanceQty ||
              getIssueField(matchedIssue, [
                "Balance Quantity",
                "BALANCE QUANTITY",
                "BALANCE QTY",
                "BAL QTY",
                "BAL. QTY",
              ]),
          }
        : {};

      const settingDateOnly = String(data.settingDateTime ?? "").match(/^(\d{4}-\d{2}-\d{2})/);
      const mergedForm = {
        ...createInitialState(restoredIr),
        ...data,
        ...issueBackfill,
        reportDate: settingDateOnly
          ? settingDateOnly[1]
          : data.reportDate || getTodayDateInput(),
        lotNumber: resolvedLotNo || data.lotNumber || "",
        inspectionReportNo: restoredIr,
        settingHistory: restoredSettingHistory,
        rows: restoredRows,
      };

      if (clearOperatorInspection) {
        setForm(clearOperatorInspectionFields(mergedForm));
        // Ready to save as a brand-new daily Inspection report under Lot-based IR No
        setIsLoadedReport(false);
        setLoadedDocId("");
        setDbHasToolDieNumber(Boolean(String(mergedForm.toolDieNumber ?? "").trim()));
        setHasSelectedExistingLot(Boolean(resolvedLotNo));
      } else {
        setForm(mergedForm);
        setIsLoadedReport(true);
        setLoadedDocId(irId);
        setDbHasToolDieNumber(Boolean(String(mergedForm.toolDieNumber ?? "").trim()));
        setHasSelectedExistingLot(isAnyInspectionReportId(irId));
      }
      setIsEditMode(false);
      setShowIrDropdown(false);
      if (!clearOperatorInspection) {
        showToast(`Loaded full report ${irId} (including Inspection)`, "success");
      }
    } catch (err) {
      console.error("Failed to load report:", err);
      showToast(`Error loading ${irId}`, "error");
    }
  };

  // Load a saved Setting Approval record by STA number (e.g. STA-01 / STA 01)
  // Loads all data EXCEPT Inspection (BY Operator), ready for new daily inspection entry.
  const handleLoadBySta = async (staRaw) => {
    const normalizedSta = normalizeStaNumber(staRaw);
    if (!normalizedSta || parseStaNumber(normalizedSta) === 0) {
      showToast("Enter a valid Setting Approval No. (e.g. STA-01)", "warning");
      return;
    }

    const mappedDocId = savedStaMap[normalizedSta];
    setShowStaDropdown(false);

    if (mappedDocId) {
      await handleLoadReport(mappedDocId, { clearOperatorInspection: true });
      showToast(
        `Loaded Setting Approval ${normalizedSta} (Inspection by Operator cleared for daily entry)`,
        "success"
      );
      return;
    }

    // Fallback: try direct doc ID lookup just in case it was saved after initial load
    try {
      const snap = await getDoc(doc(db, REPORTS_COLLECTION, normalizedSta));
      if (snap.exists()) {
        await handleLoadReport(normalizedSta, { clearOperatorInspection: true });
        showToast(
          `Loaded Setting Approval ${normalizedSta} (Inspection by Operator cleared for daily entry)`,
          "success"
        );
      } else {
        showToast(`No saved record found for ${normalizedSta}`, "warning");
      }
    } catch (err) {
      console.error("Failed to load STA record:", err);
      showToast(`Error loading ${normalizedSta}`, "error");
    }
  };

  // Load a partially filled 1st-process sheet by ISSUE NO. + RMI NO (on Enter)
  const handleLoadPendingByIssueRmi = async () => {
    const issueNo = form.issueNo.trim();
    const rmiNo = form.rmiNo.trim();
    if (!issueNo && !rmiNo) {
      showToast("Enter ISSUE NO. (or both ISSUE NO. and RMI NO), then press Enter", "warning");
      return;
    }

    const issueNorm = normalizeKey(issueNo);
    const rmiNorm = normalizeKey(rmiNo);

    // First look up saved STA / Lot record by ISSUE NO. (+ optional RMI NO)
    const matchedSta =
      savedStaList.find(
        (e) =>
          issueNorm &&
          normalizeKey(e.issueNo) === issueNorm &&
          (!rmiNorm || normalizeKey(e.rmiNo) === rmiNorm) &&
          Boolean(e.lotNumber)
      ) ||
      savedStaList.find(
        (e) =>
          issueNorm &&
          normalizeKey(e.issueNo) === issueNorm &&
          (!rmiNorm || normalizeKey(e.rmiNo) === rmiNorm)
      );

    if (matchedSta?.docId) {
      await handleLoadReport(matchedSta.docId, { clearOperatorInspection: true });
      showToast(
        `Loaded Issue ${issueNo} — Lot ${matchedSta.lotNumber || "—"} / ${matchedSta.staNo}`,
        "success"
      );
      return;
    }

    if (!issueNo || !rmiNo) {
      showToast("No saved Lot/STA found for that ISSUE NO. — enter both ISSUE NO. and RMI NO", "warning");
      return;
    }

    const pendingId = buildPendingDocId(issueNo, rmiNo);
    if (!pendingId) return;

    try {
      const snap = await getDoc(doc(db, REPORTS_COLLECTION, pendingId));
      if (!snap.exists()) {
        // Fallback: check ISSUE DETAILS by normalized Issue No / RMI No and auto-fill header + spec rows
        const matchedIssue = issueDetails.find((item) => {
          const itemIssue = normalizeKey(getIssueField(item, ["ISSUE NO.", "ISSUE NO"]));
          const itemRmi = normalizeKey(getIssueField(item, ["RMI NO", "RMI NO.", "RM NO"]));
          return (issueNorm && itemIssue === issueNorm) || (rmiNorm && itemRmi === rmiNorm);
        });
        if (matchedIssue) {
          const ypNo = String(matchedIssue["YP NO"] ?? "").trim();
          const proc = String(matchedIssue["PROCESS-1"] ?? "").trim();
          const res = ypNo ? matchPartDetailsRows(ypNo, proc, false) : { finalMatches: [], autoRows: [], matchedOp: "" };
          setForm((prev) => ({
            ...prev,
            partName: String(matchedIssue["PART NAME"] ?? "").trim() || prev.partName,
            partNumber: ypNo || prev.partNumber,
            customerName: getIssueField(matchedIssue, ["CUSTOMER NAME", "CUSTOMER"]) || prev.customerName,
            machineInfo: String(matchedIssue["MACHINE NO"] ?? "").trim() || prev.machineInfo,
            toolDieNumber: getIssueField(matchedIssue, ["TOOL & DIE", "TOOL & DIE NUMBER", "DIE NO"]) || prev.toolDieNumber,
            operatorName: getIssueField(matchedIssue, ["OPERATOR NAME", "OPERATOR"]) || prev.operatorName,
            operationName: proc || prev.operationName,
            operationTitle: res.matchedOp || prev.operationTitle,
            issueNo: getIssueField(matchedIssue, ["ISSUE NO.", "ISSUE NO"]) || prev.issueNo,
            rmSize: getIssueField(matchedIssue, ["SIZE", "RM SIZE", "WIRE SIZE"]) || prev.rmSize,
            grade: getIssueField(matchedIssue, ["GRADE", "MATERIAL GRADE"]) || prev.grade,
            rmiNo: getIssueField(matchedIssue, ["RMI NO", "RMI NO.", "RM NO"]) || prev.rmiNo,
            issueWt: getIssueField(matchedIssue, ["ISSUE WT", "ISSUE WT.", "ISSUE WEIGHT"]) || prev.issueWt,
            chWt: getIssueField(matchedIssue, ["CH WT.", "CH WT", "CH WEIGHT"]) || prev.chWt,
            reqQty: getIssueField(matchedIssue, ["REQ. QTY", "REQ QTY", "REQUIRED QTY", "REQ. QUANTITY"]) || prev.reqQty,
            productionQty: getIssueField(matchedIssue, ["Production Qty", "PRODUCTION QTY", "PROD QTY", "PROD. QTY", "PRODUCTION QUANTITY"]) || prev.productionQty,
            balanceQty: getIssueField(matchedIssue, ["Balance Quantity", "BALANCE QUANTITY", "BALANCE QTY", "BAL QTY", "BAL. QTY"]) || prev.balanceQty,
            rows: res.autoRows.length > 0 && !hasAnyRowData(prev.rows) ? res.autoRows : prev.rows,
          }));
          showToast(
            res.autoRows.length > 0
              ? `Loaded Issue ${issueNo || "—"} / RMI ${rmiNo || "—"} with ${res.autoRows.length} spec row(s)`
              : `Loaded header for Issue ${issueNo || "—"} / RMI ${rmiNo || "—"}`,
            "success"
          );
          return;
        }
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
              timestamp: String(item?.timestamp ?? ""),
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
    // Validate: any filled Setting Approval (1-5), Inspection (1-6), or Last Pcs column
    // must have its required Time and Judgement filled before saving.
    const missingItems = [];
    if (!String(form.processType ?? "").trim()) {
      missingItems.push("PROCESS (Initial supply / Production)");
    }
    const judgements = Array.isArray(form.judgement) ? form.judgement : [];
    const inspTimes = Array.isArray(form.inspectionTimes) ? form.inspectionTimes : [];

    // Setting Approval 1..5 (row cols 6..10, judgement idx 0..4, shared settingDateTime)
    let anySettingFilled = false;
    for (let s = 0; s < 5; s++) {
      const colIdx = 6 + s;
      const hasData = form.rows.some((row) => String(row?.[colIdx] ?? "").trim() !== "");
      if (!hasData) continue;
      anySettingFilled = true;
      if (!String(judgements[s] ?? "").trim()) {
        missingItems.push(`Setting ${s + 1} Judgement`);
      }
    }
    if (anySettingFilled && !String(form.settingDateTime ?? "").trim()) {
      missingItems.unshift("Setting Time");
    }

    // Inspection (BY Operator) 1..6 (row cols 11..16, judgement idx 5..10, inspectionTimes idx 0..5)
    for (let k = 0; k < 6; k++) {
      const colIdx = 11 + k;
      const hasData = form.rows.some((row) => String(row?.[colIdx] ?? "").trim() !== "");
      if (!hasData) continue;
      if (!String(inspTimes[k] ?? "").trim()) {
        missingItems.push(`Insp ${k + 1} Time`);
      }
      if (!String(judgements[5 + k] ?? "").trim()) {
        missingItems.push(`Insp ${k + 1} Judgement`);
      }
    }

    // Last Pcs Insp. By Q.A. Insp. (row col 17, judgement idx 11)
    const hasLastPcsData = form.rows.some((row) => String(row?.[17] ?? "").trim() !== "");
    if (hasLastPcsData && !String(judgements[11] ?? "").trim()) {
      missingItems.push("Last Pcs Judgement");
    }

    if (missingItems.length > 0) {
      showToast(`Cannot save — missing: ${missingItems.join(", ")}`, "error");
      return;
    }

    setSaving(true);
    try {
      const normalizedQaSettingSign = String(form.qaSettingSign ?? "")
        .trim()
        .toUpperCase();
      const normalizedQaInspSigns = Array.from({ length: 6 }, (_, i) =>
        String((Array.isArray(form.qaInspSigns) ? form.qaInspSigns[i] : "") ?? "")
          .trim()
          .toUpperCase()
      );
      const registerSavedQaNames = () => {
        setQaInspectorOptions((prev) => {
          const set = new Set(prev);
          if (normalizedQaSettingSign) set.add(normalizedQaSettingSign);
          for (const n of normalizedQaInspSigns) {
            if (n) set.add(n);
          }
          return Array.from(set);
        });
      };

      const rowsObjects = form.rows.map((row) => {
        const obj = {};
        row.forEach((cell, idx) => {
          obj[`c${idx}`] = String(cell ?? "");
        });
        return obj;
      });

      const basePayload = {
        ...form,
        qaSettingSign: normalizedQaSettingSign,
        qaInspSigns: normalizedQaInspSigns,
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
        if (parseStaNumber(form.settingApprovalNo) > 0) {
          await syncStaRecordToFirestore(
            form.settingApprovalNo,
            { ...form, qaSettingSign: normalizedQaSettingSign },
            existingId
          );
        }
        registerSavedQaNames();
        showToast(`Updated ${existingId}!`, "success");
        return;
      }

      // Case 2: Manual / Multi-day 1st process entry (not linked to an existing sheet Lot No.)
      if (!hasSelectedExistingLot) {
        // 2a: Setting Approval is OK (+ RMI NO filled) -> finalize & generate Lot No (NO Inspection Report No.)
        if (isSheetCompleteForLot) {
          await generateAndSaveLotNumber(form);
          return;
        }

        // 2b: Setting Approval is NOT OK yet -> save directly under ISSUE NO. + RMI NO (NO Draft ID!)
        const pendingId = buildPendingDocId(form.issueNo, form.rmiNo);
        if (!pendingId) {
          showToast(
            "Enter ISSUE NO. and RMI NO to save progress (reopen later with Enter)",
            "warning"
          );
          return;
        }

        const isExistingPending = savedPendingIds.includes(pendingId) || loadedDocId === pendingId;
        const staNo =
          parseStaNumber(form.settingApprovalNo) > 0
            ? normalizeStaNumber(form.settingApprovalNo)
            : getNextStaNumber();
        await setDoc(doc(db, REPORTS_COLLECTION, pendingId), {
          ...basePayload,
          settingApprovalNo: staNo,
          lotNumber: "",
          inspectionReportNo: "",
          reportType: "LOT_ISSUE",
          status: "IN_PROGRESS",
          ...(isExistingPending ? {} : { createdAt: new Date().toISOString() }),
        });

        setSavedPendingIds((prev) => Array.from(new Set([...prev, pendingId])));
        await syncStaRecordToFirestore(
          staNo,
          { ...form, lotNumber: "", qaSettingSign: normalizedQaSettingSign },
          pendingId
        );
        setSavedStaMap((prev) => ({ ...prev, [staNo]: pendingId }));
        setSavedStaList((prev) => {
          const filtered = prev.filter((e) => e.staNo !== staNo);
          return [
            ...filtered,
            {
              staNo,
              docId: pendingId,
              issueNo: form.issueNo.trim(),
              rmiNo: form.rmiNo.trim(),
              lotNumber: "",
            },
          ].sort((a, b) => parseStaNumber(a.staNo) - parseStaNumber(b.staNo));
        });
        setForm((prev) => ({
          ...prev,
          settingApprovalNo: staNo,
          lotNumber: "",
          inspectionReportNo: "",
        }));
        setIsLoadedReport(true);
        setLoadedDocId(pendingId);
        setHasSelectedExistingLot(false);
        registerSavedQaNames();
        showToast(
          `Progress saved (${staNo}) for Issue ${form.issueNo.trim()} / RMI ${form.rmiNo.trim()} — mark Setting Approval OK to generate Lot No.`,
          "info"
        );
        return;
      }

      // Case 3: LOT-BASED DAILY INSPECTION REPORT MODE
      // e.g. Lot "18734L28J-1" -> "18734L28-01", "18734L28-02", "18734L28-03", ...
      const activeLotNo = String(form.lotNumber ?? "").trim().toUpperCase();
      if (activeLotNo) {
        const fallbackLotIrSeq = savedIrList.reduce(
          (max, id) => Math.max(max, parseLotIrSequence(id, activeLotNo)),
          0
        );

        const savedIrId = await runTransaction(db, async (transaction) => {
          let nextSeq = fallbackLotIrSeq + 1;
          let candidateId = formatLotIrNumber(activeLotNo, nextSeq);
          let candidateRef = doc(db, REPORTS_COLLECTION, candidateId);
          let candidateSnap = await transaction.get(candidateRef);

          while (candidateSnap.exists()) {
            nextSeq += 1;
            candidateId = formatLotIrNumber(activeLotNo, nextSeq);
            candidateRef = doc(db, REPORTS_COLLECTION, candidateId);
            candidateSnap = await transaction.get(candidateRef);
          }

          transaction.set(candidateRef, {
            ...basePayload,
            inspectionReportNo: candidateId,
            lotNumber: activeLotNo,
            reportType: "DAILY_INSPECTION",
            status: "COMPLETED",
            createdAt: new Date().toISOString(),
          });

          return candidateId;
        });

        setSavedIrList((prev) =>
          Array.from(new Set([...prev, savedIrId])).sort((a, b) =>
            a.localeCompare(b, undefined, { numeric: true })
          )
        );
        setSavedReportsByLot((prev) => ({
          ...prev,
          [activeLotNo]: {
            ...(prev[activeLotNo] || {}),
            docId: prev[activeLotNo]?.docId || activeLotNo,
            lotNumber: activeLotNo,
            inspectionReportNo: savedIrId,
            settingApprovalNo:
              form.settingApprovalNo || prev[activeLotNo]?.settingApprovalNo || "",
          },
        }));
        setForm((prev) => ({ ...prev, inspectionReportNo: savedIrId }));
        setIsLoadedReport(true);
        setLoadedDocId(savedIrId);
        setHasSelectedExistingLot(true);
        registerSavedQaNames();
        showToast(`Saved daily inspection as ${savedIrId}!`, "success");
        return;
      }

      // Legacy fallback if no Lot No is set: atomic YQA-IR-XX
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
        return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      });
      setForm((prev) => ({ ...prev, inspectionReportNo: savedIrId }));
      setIsLoadedReport(true);
      setLoadedDocId(savedIrId);
      setHasSelectedExistingLot(true);
      registerSavedQaNames();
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
    rowsBackupRef.current = null;
    setIsLoadedReport(false);
    setLoadedDocId("");
    setHasSelectedExistingLot(false);
    setDbHasToolDieNumber(false);
    setIsEditMode(false);
    setForm(createInitialState(""));
  };

  const handleClearFormByLot = () => {
    rowsBackupRef.current = null;
    setIsLoadedReport(false);
    setLoadedDocId("");
    setHasSelectedExistingLot(false);
    setDbHasToolDieNumber(false);
    setIsEditMode(false);
    setShowLotDropdown(false);
    setShowStaDropdown(false);
    setShowIrDropdown(false);
    setShowYpDropdown(false);
    setShowOpDropdown(false);
    setCascadeYp("");
    setCascadeOpOptions([]);
    setForm(createInitialState(""));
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

  const handleOpenDashboardClick = () => {
    setDashboardPasswordInput("");
    setDashboardPasswordError("");
    setShowDashboardPassword(false);
    setShowPasswordModal(true);
    if (window.location.hash !== DASHBOARD_HASH) {
      window.history.replaceState(null, "", DASHBOARD_HASH);
    }
  };

  const handleClosePasswordModal = () => {
    setShowPasswordModal(false);
    setDashboardPasswordInput("");
    setDashboardPasswordError("");
    if (window.location.hash === DASHBOARD_HASH && !showDashboard) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  };

  const handleSubmitDashboardPassword = (e) => {
    e?.preventDefault();
    if (dashboardPasswordInput === DASHBOARD_PASSWORD) {
      try {
        window.sessionStorage.setItem(DASHBOARD_ACTIVE_KEY, "1");
      } catch {
        // Ignore storage errors
      }
      setShowPasswordModal(false);
      setDashboardPasswordInput("");
      setDashboardPasswordError("");
      setShowDashboard(true);
      if (window.location.hash !== DASHBOARD_HASH) {
        window.history.replaceState(null, "", DASHBOARD_HASH);
      }
    } else {
      setDashboardPasswordError("Incorrect password. Please try again.");
    }
  };

  const handleBackToFormFromDashboard = () => {
    try {
      window.sessionStorage.removeItem(DASHBOARD_ACTIVE_KEY);
    } catch {
      // Ignore storage errors
    }
    setShowDashboard(false);
    if (window.location.hash === DASHBOARD_HASH) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  };

  const handleOpenRecordFromDashboard = async (docId, mode = "full") => {
    try {
      window.sessionStorage.removeItem(DASHBOARD_ACTIVE_KEY);
    } catch {
      // Ignore storage errors
    }
    setShowDashboard(false);
    if (window.location.hash === DASHBOARD_HASH) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    await handleLoadReport(docId, {
      clearOperatorInspection: mode === "setting",
    });
  };

  const handlePrintRecordFromDashboard = (rec) => {
    const printForm = {
      ...createInitialState(rec.inspectionReportNo || ""),
      ...rec,
      rows: Array.isArray(rec.rows) ? rec.rows : createInitialState("").rows,
      inspectionDates: Array.isArray(rec.inspectionDates)
        ? rec.inspectionDates
        : Array(6).fill(""),
      inspectionTimes: Array.isArray(rec.inspectionTimes)
        ? rec.inspectionTimes
        : Array(6).fill(""),
      settingHistory: Array.isArray(rec.settingHistory)
        ? rec.settingHistory
        : createEmptySettingHistory(),
      stoppageCodes: Array.isArray(rec.stoppageCodes) ? rec.stoppageCodes : [],
      forumChangeCodes: Array.isArray(rec.forumChangeCodes) ? rec.forumChangeCodes : [],
      forumChangeRemarks:
        rec.forumChangeRemarks && typeof rec.forumChangeRemarks === "object"
          ? rec.forumChangeRemarks
          : {},
    };
    setPrintOverrideForm(printForm);
    window.setTimeout(() => {
      window.print();
      window.setTimeout(() => setPrintOverrideForm(null), 500);
    }, 120);
  };

  if (showDashboard) {
    return (
      <>
        <PrintView form={printOverrideForm || form} />
        <Dashboard
          reports={allReportDocs}
          issueDetails={issueDetails}
          loading={dbLoading}
          onSync={() => loadData(true)}
          onBackToForm={handleBackToFormFromDashboard}
          onOpenRecord={handleOpenRecordFromDashboard}
          onPrintRecord={handlePrintRecordFromDashboard}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen w-full flex flex-col bg-slate-100 print:bg-white">
      {/* Dashboard Password Modal */}
      {showPasswordModal && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/60 backdrop-blur-[1px] p-4 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dashboard-lock-title"
        >
          <form
            onSubmit={handleSubmitDashboardPassword}
            className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-sm overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 bg-slate-900 text-white">
              <h2 id="dashboard-lock-title" className="text-sm font-bold tracking-wide">
                Dashboard Access
              </h2>
              <button
                type="button"
                onClick={handleClosePasswordModal}
                aria-label="Close"
                className="w-7 h-7 inline-flex items-center justify-center rounded-full hover:bg-slate-700 text-white text-lg font-bold leading-none cursor-pointer"
              >
                &times;
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              <p className="text-xs text-slate-600">
                Enter Dashboard password to view records &amp; analytics.
              </p>
              <div className="relative">
                <input
                  type={showDashboardPassword ? "text" : "password"}
                  autoFocus
                  value={dashboardPasswordInput}
                  onChange={(e) => {
                    setDashboardPasswordInput(e.target.value);
                    if (dashboardPasswordError) setDashboardPasswordError("");
                  }}
                  placeholder="Enter password"
                  className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 pr-14 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-300"
                />
                <button
                  type="button"
                  onClick={() => setShowDashboardPassword((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  {showDashboardPassword ? "Hide" : "Show"}
                </button>
              </div>
              {dashboardPasswordError && (
                <div className="text-[11px] font-bold text-rose-600">
                  {dashboardPasswordError}
                </div>
              )}
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleClosePasswordModal}
                  className="text-xs font-semibold px-3.5 py-2 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="text-xs font-bold px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                >
                  Unlock
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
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
                  <span className="ml-1 font-normal text-amber-300/80">(Setting OK)</span>
                </>
              ) : (
                <>
                  {isPendingReport
                    ? `Issue ${form.issueNo || "?"} / RMI ${form.rmiNo || "?"}`
                    : "In Progress"}
                  <span className="ml-1 font-normal text-amber-300/80">
                    (mark Setting OK for Lot No)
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
          <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full border tracking-wide bg-amber-500/20 border-amber-400/40 text-amber-200">
            {form.settingApprovalNo || getNextStaNumber()}
            {!form.settingApprovalNo && (
              <span className="ml-1 font-normal text-amber-300/80">(auto)</span>
            )}
          </span>
          {form.lotNumber && form.inspectionReportNo && (
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full border tracking-wide bg-indigo-500/20 border-indigo-400/40 text-indigo-200">
              {form.inspectionReportNo}
            </span>
          )}
          {dbLoading && (
            <span className="text-[11px] text-slate-400">Loading...</span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            className="text-xs font-semibold px-3 py-1.5 rounded-md border border-cyan-500/60 bg-cyan-600/20 hover:bg-cyan-600 text-cyan-200 hover:text-white cursor-pointer transition-colors"
            onClick={handleOpenDashboardClick}
            title="Open Quality Inspection Dashboard"
          >
            Dashboard
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-md border border-slate-700 bg-transparent hover:bg-slate-800 text-slate-200 cursor-pointer transition-colors disabled:opacity-70"
            onClick={() => loadData(true)}
            disabled={dbLoading}
            title="Refresh latest data (auto-syncs every 5 min on Dashboard)"
          >
            <span className={`inline-block ${dbLoading ? "animate-spin" : ""}`}>{"\u21BB"}</span>
            <span>{dbLoading ? "Syncing..." : "Sync"}</span>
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
      <PrintView form={printOverrideForm || form} />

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

                <td colSpan={10} rowSpan={3} className={`${cellBorder} text-center px-3 py-1 bg-white`}>
                  {/* Screen editable title */}
                  <div className="font-['Trebuchet_MS',Arial,Helvetica,sans-serif] text-[19px] xl:text-[24px] font-extrabold tracking-[0.4px] text-slate-950 flex items-center justify-center flex-nowrap whitespace-nowrap gap-0.5 print:hidden">
                    <span>INPROCESS INSPECTION REPORT (</span>
                    <input
                      type="text"
                      readOnly={isSettingLocked}
                      className={`w-[165px] xl:w-[215px] text-center bg-transparent border-0 border-b border-dashed border-slate-300 outline-none font-inherit text-inherit tracking-inherit ${
                        isSettingLocked ? "cursor-not-allowed" : "focus:border-blue-600 focus:bg-blue-50"
                      }`}
                      value={form.operationTitle}
                      onChange={(e) => updateField("operationTitle", e.target.value)}
                      title={isSettingLocked ? "Locked — only Customer Name & Operator Name can be edited" : undefined}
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
                  <label htmlFor="reportDate" className="block text-[10px] leading-tight font-bold mb-1 print:text-[9px]">
                    Approval Date:
                  </label>
                  <input
                    type="date"
                    id="reportDate"
                    readOnly={isSettingLocked}
                    disabled={isSettingLocked}
                    className={`w-full text-[9px] font-medium text-center border border-slate-300 rounded px-0 py-0.5 outline-none print:hidden ${
                      isSettingLocked
                        ? "bg-slate-100 text-slate-600 cursor-not-allowed"
                        : "bg-white focus:border-blue-500 focus:ring-1 focus:ring-blue-300"
                    }`}
                    value={form.reportDate}
                    onChange={(e) => updateField("reportDate", e.target.value)}
                    title={isSettingLocked ? "Locked — synced from Setting Approval Date" : undefined}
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
                  <label
                    className={`inline-flex items-center justify-center gap-1 select-none w-full h-full ${
                      isProcessLocked ? "cursor-not-allowed" : "cursor-pointer"
                    }`}
                    title={isProcessLocked ? "Process is already selected and locked for this form" : undefined}
                  >
                    <input
                      type="checkbox"
                      disabled={isProcessLocked}
                      className="w-3.5 h-3.5 accent-blue-600 cursor-pointer disabled:cursor-not-allowed print:hidden"
                      checked={form.processType === "Initial supply"}
                      onChange={() => {
                        if (isProcessLocked) return;
                        updateField(
                          "processType",
                          form.processType === "Initial supply" ? "" : "Initial supply"
                        );
                      }}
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
                  <label
                    className={`inline-flex items-center justify-center gap-1 select-none w-full h-full ${
                      isProcessLocked ? "cursor-not-allowed" : "cursor-pointer"
                    }`}
                    title={isProcessLocked ? "Process is already selected and locked for this form" : undefined}
                  >
                    <input
                      type="checkbox"
                      disabled={isProcessLocked}
                      className="w-3.5 h-3.5 accent-blue-600 cursor-pointer disabled:cursor-not-allowed print:hidden"
                      checked={form.processType === "Production"}
                      onChange={() => {
                        if (isProcessLocked) return;
                        updateField(
                          "processType",
                          form.processType === "Production" ? "" : "Production"
                        );
                      }}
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
                      readOnly={isSettingLocked}
                      className={`${baseInput} flex-1 min-w-0 ${
                        isSettingLocked ? "bg-slate-50/80 text-slate-800 cursor-not-allowed" : ""
                      }`}
                      placeholder="Auto-fills from Lot No"
                      value={form.partName}
                      onChange={(e) => updateField("partName", e.target.value)}
                      title={isSettingLocked ? "Locked — only Customer Name & Operator Name can be edited" : undefined}
                    />
                  </div>
                </td>
                <td colSpan={5} className={`${cellBorder} relative overflow-visible`}>
                  <div ref={ypBoxRef} className="relative w-full h-full">
                    <div className="flex items-center w-full h-full px-1.5 gap-1 relative">
                      <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                        YP Number:
                      </span>
                      <input
                        type="text"
                        className={`${baseInput} flex-1 min-w-0 font-bold ${
                          form.partNumber ? "pr-5 print:pr-1" : ""
                        }`}
                        placeholder="Search YP (e.g. 99110-1038)"
                        value={form.partNumber}
                        onFocus={() => setShowYpDropdown(true)}
                        onChange={(e) => {
                          updateField("partNumber", e.target.value);
                          setShowYpDropdown(true);
                        }}
                        aria-label="Search and select YP Number"
                        autoComplete="off"
                      />
                      {form.partNumber && (
                        <button
                          type="button"
                          onClick={handleClearFormByLot}
                          title="Clear YP Number & reset whole form"
                          aria-label="Clear YP Number and reset form"
                          className="absolute right-1 top-1/2 -translate-y-1/2 w-4 h-4 inline-flex items-center justify-center rounded-full bg-slate-200 hover:bg-rose-600 text-slate-700 hover:text-white text-[10px] font-bold leading-none cursor-pointer transition-colors print:hidden"
                        >
                          &times;
                        </button>
                      )}
                    </div>

                    {showYpDropdown && (
                      <div className="absolute left-0 top-full mt-0.5 w-[340px] max-h-64 overflow-y-auto bg-white border border-slate-300 rounded-md shadow-xl z-40 print:hidden">
                        <div className="sticky top-0 bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600 border-b border-slate-200 flex justify-between">
                          <span>Search by YP Number</span>
                          <span>{filteredYpMatches.length} shown</span>
                        </div>
                        {filteredYpMatches.length === 0 ? (
                          <div className="px-3 py-3 text-[11px] text-slate-500 text-center">
                            {dbLoading ? "Loading..." : "No matching YP Number found"}
                          </div>
                        ) : (
                          filteredYpMatches.map((m) => (
                            <button
                              key={m.key}
                              type="button"
                              onClick={() => handleSelectCascadeYp(m.partNumber)}
                              className="w-full text-left px-2.5 py-1.5 hover:bg-blue-50 border-b border-slate-100 last:border-b-0 cursor-pointer transition-colors"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-extrabold text-blue-800">
                                  {m.partNumber}
                                </span>
                                <div className="flex items-center gap-1">
                                  {m.staList.slice(0, 2).map((sta) => (
                                    <span
                                      key={sta}
                                      className="text-[9px] font-bold px-1.5 py-[1px] rounded bg-amber-100 text-amber-900 border border-amber-300"
                                    >
                                      {sta}
                                    </span>
                                  ))}
                                  <span className="text-[9px] font-semibold px-1.5 py-[1px] rounded bg-slate-100 text-slate-700">
                                    {m.lotCount} {m.lotCount === 1 ? "Lot" : "Lots"}
                                  </span>
                                </div>
                              </div>
                              <div className="text-[10px] text-slate-600 truncate">
                                {m.partName || "—"}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </td>
                <td colSpan={6} className={cellBorder}>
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
                              {(item._savedStaNo || item._savedIrNo) && (
                                <div className="flex items-center gap-1 mt-0.5">
                                  {item._savedStaNo && (
                                    <span className="text-[9px] font-bold px-1.5 py-[1px] rounded bg-amber-100 text-amber-900 border border-amber-300">
                                      {item._savedStaNo}
                                    </span>
                                  )}
                                  {item._savedIrNo && (
                                    <span className="text-[9px] font-bold px-1.5 py-[1px] rounded bg-indigo-100 text-indigo-900 border border-indigo-300">
                                      {item._savedIrNo}
                                    </span>
                                  )}
                                </div>
                              )}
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
                      readOnly={isSettingLocked}
                      className={`${baseInput} flex-1 min-w-0 ${
                        isSettingLocked ? "bg-slate-50/80 text-slate-800 cursor-not-allowed" : ""
                      }`}
                      placeholder="e.g. BM-20"
                      value={form.machineInfo}
                      onChange={(e) => updateField("machineInfo", e.target.value)}
                      title={isSettingLocked ? "Locked — only Customer Name & Operator Name can be edited" : undefined}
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
                      readOnly={isSettingLocked && dbHasToolDieNumber}
                      className={`${baseInput} flex-1 min-w-0 ${
                        isSettingLocked && dbHasToolDieNumber
                          ? "bg-slate-50/80 text-slate-800 cursor-not-allowed"
                          : ""
                      }`}
                      placeholder={
                        isSettingLocked && !dbHasToolDieNumber ? "Enter Tool & Die No." : ""
                      }
                      value={form.toolDieNumber}
                      onChange={(e) => updateField("toolDieNumber", e.target.value)}
                      title={
                        isSettingLocked && dbHasToolDieNumber
                          ? "Locked — already saved in database"
                          : undefined
                      }
                    />
                  </div>
                </td>
                <td colSpan={3} className={cellBorder}>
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
                <td colSpan={3} className={`${cellBorder} relative overflow-visible`}>
                  <div ref={opBoxRef} className="relative w-full h-full">
                    <div className="flex items-center w-full h-full px-1.5 gap-1">
                      <span className="font-bold text-[11px] whitespace-nowrap shrink-0 text-slate-800">
                        Operation:
                      </span>
                      <input
                        type="text"
                        readOnly={isSettingLocked && cascadeOpOptions.length === 0}
                        className={`${baseInput} flex-1 min-w-0 ${
                          cascadeOpOptions.length > 0
                            ? "font-bold text-blue-900 bg-blue-50/70"
                            : isSettingLocked
                            ? "bg-slate-50/80 text-slate-800 cursor-not-allowed"
                            : ""
                        }`}
                        placeholder={cascadeOpOptions.length > 0 ? "Select operation..." : ""}
                        value={form.operationName}
                        onFocus={() => {
                          if (cascadeOpOptions.length > 0) setShowOpDropdown(true);
                        }}
                        onChange={(e) => {
                          updateField("operationName", e.target.value);
                          if (cascadeOpOptions.length > 0) setShowOpDropdown(true);
                        }}
                        title={
                          isSettingLocked && cascadeOpOptions.length === 0
                            ? "Locked — only Customer Name & Operator Name can be edited"
                            : undefined
                        }
                        autoComplete="off"
                      />
                    </div>
                    {showOpDropdown && cascadeOpOptions.length > 0 && (
                      <div className="absolute right-0 top-full mt-0.5 w-[220px] max-h-56 overflow-y-auto bg-white border border-blue-300 rounded-md shadow-xl z-40 print:hidden">
                        <div className="sticky top-0 bg-blue-50 px-2.5 py-1 text-[10px] font-bold text-blue-900 border-b border-blue-200">
                          Step 3: Select Operation ({cascadeOpOptions.length})
                        </div>
                        {cascadeOpOptions.map((op) => (
                          <button
                            key={op}
                            type="button"
                            onClick={() =>
                              handleLoadCascadeSelection(
                                cascadeYp || form.partNumber,
                                form.lotNumber,
                                op
                              )
                            }
                            className="w-full text-left px-2.5 py-2 text-[11px] font-bold text-slate-900 hover:bg-blue-50 border-b border-slate-100 last:border-b-0 cursor-pointer"
                          >
                            {op}
                          </button>
                        ))}
                      </div>
                    )}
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
                        placeholder={isLotGenerationMode ? "Skipped (Lot mode)" : "18734L28-01"}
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
                <td colSpan={19} className="border border-slate-900 p-0">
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
                        <div className="relative flex items-center w-full">
                          <input
                            type="text"
                            readOnly={
                              isSettingLocked &&
                              field !== "issueNo" &&
                              field !== "rmiNo"
                            }
                            className={`w-full min-h-[26px] border-0 bg-transparent outline-none text-[11px] font-semibold text-slate-950 px-1.5 py-0.5 text-center transition-colors ${
                              isSettingLocked && field !== "issueNo" && field !== "rmiNo"
                                ? "bg-slate-50/80 text-slate-700 cursor-not-allowed"
                                : "focus:bg-blue-50 focus:shadow-[inset_0_0_0_1.5px_#3b82f6]"
                            } ${
                              numeric ? "tabular-nums" : ""
                            } ${field === "issueNo" && form.issueNo ? "pr-5" : ""}`}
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
                          {field === "issueNo" && form.issueNo && (
                            <button
                              type="button"
                              onClick={handleClearFormByLot}
                              title="Clear ISSUE NO. & reset whole form"
                              aria-label="Clear Issue Number and reset form"
                              className="absolute right-1 top-1/2 -translate-y-1/2 w-4 h-4 inline-flex items-center justify-center rounded-full bg-slate-200 hover:bg-rose-600 text-slate-700 hover:text-white text-[10px] font-bold leading-none cursor-pointer transition-colors print:hidden"
                            >
                              &times;
                            </button>
                          )}
                        </div>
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
                <th colSpan={5} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1 relative overflow-visible`}>
                  <div ref={staBoxRef} className="relative flex flex-col items-center gap-1">
                    <span>Setting Approval</span>
                    <div className="flex items-center justify-center gap-1 print:hidden">
                      <span className="text-[9px] font-bold text-amber-900 whitespace-nowrap">
                        STA:
                      </span>
                      <div className="relative flex items-center">
                        <input
                          type="text"
                          className={`w-[104px] text-[9.5px] font-extrabold text-center uppercase border border-amber-400 rounded bg-white px-1.5 py-[1.5px] text-amber-900 outline-none focus:border-amber-600 focus:ring-1 focus:ring-amber-300 ${
                            form.settingApprovalNo ? "pr-4" : ""
                          }`}
                          placeholder="Search STA-01"
                          value={form.settingApprovalNo || ""}
                          onFocus={() => setShowStaDropdown(true)}
                          onChange={(e) => {
                            updateField("settingApprovalNo", e.target.value.toUpperCase());
                            setShowStaDropdown(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleLoadBySta(form.settingApprovalNo);
                            }
                          }}
                          aria-label="Setting Approval Number"
                          autoComplete="off"
                        />
                        {form.settingApprovalNo && (
                          <button
                            type="button"
                            onClick={handleClearFormByLot}
                            title="Clear STA No. & reset whole form"
                            aria-label="Clear STA Number and reset form"
                            className="absolute right-0.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 inline-flex items-center justify-center rounded-full bg-slate-200 hover:bg-rose-600 text-slate-700 hover:text-white text-[9px] font-bold leading-none cursor-pointer"
                          >
                            &times;
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLoadBySta(form.settingApprovalNo)}
                        title="Load saved Setting Approval by STA No."
                        className="text-[9px] font-bold px-1.5 py-[2px] rounded bg-amber-600 hover:bg-amber-500 text-white cursor-pointer shrink-0"
                      >
                        Load
                      </button>
                    </div>
                    {showStaDropdown && (
                      <div className="absolute left-1/2 -translate-x-1/2 top-full mt-0.5 w-[230px] max-h-48 overflow-y-auto bg-white border border-slate-300 rounded-md shadow-xl z-40 text-left font-normal print:hidden">
                        <div className="sticky top-0 bg-slate-100 px-2.5 py-1 text-[9.5px] font-bold text-slate-600 border-b border-slate-200">
                          Saved STA Numbers ({filteredStas.length})
                        </div>
                        {filteredStas.length === 0 ? (
                          <div className="px-2.5 py-2 text-[10px] text-slate-500">
                            {dbLoading
                              ? "Loading from Firestore..."
                              : "No saved STA match (will assign on save)"}
                          </div>
                        ) : (
                          filteredStas.map((entry) => (
                            <button
                              key={`${entry.staNo}-${entry.docId}`}
                              type="button"
                              onClick={() => handleLoadBySta(entry.staNo)}
                              className="w-full text-left px-2.5 py-1.5 hover:bg-amber-50 border-b border-slate-100 last:border-b-0 cursor-pointer"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10.5px] font-extrabold text-amber-900">
                                  {entry.staNo}
                                </span>
                                {entry.lotNumber && (
                                  <span className="text-[9px] font-semibold text-blue-700">
                                    {entry.lotNumber}
                                  </span>
                                )}
                              </div>
                              <div className="text-[9.5px] text-slate-600 truncate">
                                {entry.partNumber ? `YP: ${entry.partNumber} \u2022 ` : ""}
                                Issue: {entry.issueNo || "—"} &bull; RMI: {entry.rmiNo || "—"}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </th>
                <th colSpan={7} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1 py-1`}>
                  Inspection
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
                      disabled={isSettingLocked}
                      title={
                        isSettingLocked
                          ? "Setting Time is locked for saved Lot/STA records"
                          : undefined
                      }
                      aria-label="Setting date and time"
                      className={`min-w-0 flex-1 max-w-[165px] text-[9.5px] font-medium border border-slate-300 rounded-[3px] px-1 py-[1px] outline-none print:hidden ${
                        isSettingLocked
                          ? "bg-slate-100 text-slate-600 cursor-not-allowed"
                          : "bg-white focus:border-blue-500 focus:ring-1 focus:ring-blue-300"
                      }`}
                    />
                    <span className="hidden print:inline text-[8.5px] font-semibold text-black whitespace-nowrap">
                      {formatDateTimePrint(form.settingDateTime)}
                    </span>
                  </div>
                </th>
                <th colSpan={6} className={`${headerShaded} text-center font-bold text-[10.5px] leading-[1.15] px-1.5 py-0.5`}>
                  <div className="flex items-center justify-center gap-2">
                    <span>Inspection Time</span>
                    <span className="text-[9.5px] font-semibold px-1.5 py-[1px] rounded bg-white border border-slate-300 text-slate-800 whitespace-nowrap">
                      {formatDatePrint(getTodayDateInput())}
                    </span>
                  </div>
                </th>
                <th rowSpan={2} className={`${headerShaded} text-center font-bold text-[10px] leading-[1.15] px-1 py-1`}>
                  Last Pcs
                  <br />
                  Insp. By
                  <br />
                  Q.A. Insp.
                </th>
              </tr>

              <tr className="h-[44px] print:h-[32px]">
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

                {/* Inspection Time 1..6 with manual Time input (date shown in header) */}
                {[0, 1, 2, 3, 4, 5].map((idx) => (
                  <th
                    key={idx}
                    className={`${headerShaded} text-center align-top p-[2px]`}
                  >
                    <div className="flex flex-col items-center gap-[3px] h-full justify-between">
                      <div className="w-full flex items-center justify-between px-0.5">
                        <span className="text-[10px] font-bold text-slate-900 leading-none">
                          {idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleFillNow(idx)}
                          title="Set current time"
                          className="text-[8.5px] font-semibold px-1 py-[1px] rounded bg-white border border-slate-300 text-blue-700 hover:bg-blue-50 hover:border-blue-400 cursor-pointer leading-none print:hidden"
                        >
                          Now
                        </button>
                      </div>
                      <input
                        type="time"
                        value={form.inspectionTimes[idx]}
                        onChange={(e) => updateInspectionTime(idx, e.target.value)}
                        aria-label={`Inspection ${idx + 1} time`}
                        className="w-full text-[8.5px] font-medium text-center border border-slate-300 rounded-[3px] bg-white px-0.5 py-[1px] outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-300 print:hidden"
                      />
                      <div className="hidden print:flex flex-col items-center leading-[1.15] text-[7.5px] font-semibold text-black">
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
                    if (colIndex === 18) return null;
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
                        ) : !isEditMode || (isSettingLocked && colIndex <= 10) ? (
                          <div
                            className={`w-full min-h-[30px] print:min-h-[20px] flex items-center px-1.5 py-1 text-[10.5px] print:text-[9.5px] leading-[1.25] whitespace-normal break-words ${
                              outOfSpecClass || "text-slate-950"
                            } ${
                              isEditMode && isSettingLocked && colIndex <= 10
                                ? "bg-slate-100/80 select-text"
                                : ""
                            } ${
                              isCentered ? "justify-center text-center" : "text-left"
                            } ${colIndex === 0 ? "font-semibold" : ""}`}
                            title={
                              isEditMode && isSettingLocked && colIndex <= 10
                                ? "Locked — Sr. No. to Setting Approval cannot be edited here"
                                : undefined
                            }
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
              {/* JUDGEMENT ROW (Setting Approval + Inspection remarks) */}
              <tr className="h-[30px] print:h-[23px]">
                <td colSpan={6} className={`${lightShaded} font-bold text-left px-2 py-1`}>
                  Judgement :-
                </td>
                {Array.from({ length: 12 }, (_, idx) => {
                  const val = Array.isArray(form.judgement) ? form.judgement[idx] ?? "" : "";
                  const norm = val.trim().toLowerCase();
                  const colorClass =
                    norm === "ok"
                      ? "bg-emerald-50 text-emerald-800 font-bold"
                      : norm === "not ok"
                      ? "bg-rose-50 text-rose-700 font-bold"
                      : norm === "missing"
                      ? "bg-amber-50 text-amber-800 font-bold"
                      : "text-slate-950 font-semibold";
                  const label =
                    idx < 5
                      ? `Setting ${idx + 1} judgement`
                      : idx < 11
                      ? `Inspection ${idx - 4} judgement`
                      : "Last Pcs judgement";
                  const isSettingJudgementLocked = isSettingLocked && idx < 5;
                  return (
                    <td key={idx} className={cellBorder}>
                      <input
                        type="text"
                        readOnly={isSettingJudgementLocked}
                        disabled={isSettingJudgementLocked}
                        className={`${baseInput} text-center px-0.5 text-[10px] ${colorClass} ${
                          isSettingJudgementLocked ? "cursor-not-allowed opacity-90" : ""
                        }`}
                        placeholder="—"
                        value={val}
                        onChange={(e) => updateJudgement(idx, e.target.value)}
                        title={
                          isSettingJudgementLocked
                            ? "Locked — Setting Approval judgement cannot be edited here"
                            : undefined
                        }
                        aria-label={label}
                      />
                    </td>
                  );
                })}
                <td colSpan={1} className={cellBorder}>
                  <input
                    type="text"
                    className={`${baseInput} px-1.5 text-[10px]`}
                    placeholder="Remarks"
                    value={form.judgementRemarks || ""}
                    onChange={(e) => updateField("judgementRemarks", e.target.value)}
                    aria-label="Judgement remarks"
                  />
                </td>
              </tr>

              <tr className="h-[30px] print:h-[23px]">
                <td colSpan={6} className={`${lightShaded} font-bold text-left px-2 py-1 whitespace-nowrap`}>
                  Q.A. Insp. Sign :-
                </td>
                <td colSpan={5} className={`${cellBorder} ${isSettingLocked ? "bg-slate-100/80" : ""}`}>
                  {isSettingLocked ? (
                    <div
                      className="w-full min-h-[28px] flex items-center justify-center text-[10.5px] font-semibold text-slate-900 uppercase px-1"
                      title="Locked — Setting Approval Q.A. Sign cannot be edited here"
                    >
                      {form.qaSettingSign || ""}
                    </div>
                  ) : (
                    <ComboBoxCell
                      value={form.qaSettingSign || ""}
                      options={qaInspectorOptions}
                      onChange={(val) => updateField("qaSettingSign", val.toUpperCase())}
                      placeholder="Select / type..."
                      ariaLabel="Q.A. Insp. Sign for Setting Approval"
                      uppercase
                      centered
                    />
                  )}
                </td>
                {Array.from({ length: 6 }, (_, idx) => {
                  const val = Array.isArray(form.qaInspSigns)
                    ? form.qaInspSigns[idx] ?? ""
                    : "";
                  return (
                    <td key={idx} className={cellBorder}>
                      <ComboBoxCell
                        value={val}
                        options={qaInspectorOptions}
                        onChange={(nextVal) => updateQaInspSign(idx, nextVal.toUpperCase())}
                        placeholder="—"
                        ariaLabel={`Q.A. Insp. Sign for Inspection Time ${idx + 1}`}
                        uppercase
                        centered
                        compact
                      />
                    </td>
                  );
                })}
                <td colSpan={2} className={cellBorder}>
                  <input
                    type="text"
                    className={`${baseInput} px-1.5 text-[10px]`}
                    placeholder="Last Pcs / Sign"
                    value={form.qaInspSign || ""}
                    onChange={(e) => updateField("qaInspSign", e.target.value)}
                    aria-label="Last Pcs Q.A. Insp. Sign"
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
                <td colSpan={8} className={`${lightShaded} text-left font-bold px-2 py-1`}>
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
                <td colSpan={8} className={cellBorder}>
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

              {/* 4M CHANGE MANAGEMENT */}
              <tr className="h-[30px] text-[10.5px] print:h-[23px]">
                <td colSpan={5} className={`${lightShaded} font-bold text-left px-2 py-1`}>
                  4M:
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
                  <td colSpan={19} className={`${cellBorder} bg-blue-50/30`}>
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
                <td colSpan={19} className={`${cellBorder} bg-white`}>
                  <div className="flex flex-col divide-y divide-slate-200">
                    <div className="flex items-center justify-between px-2 py-1 bg-slate-100 border-b border-slate-300">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-[11px] text-slate-800">
                          Setting History
                        </span>
                        {isSettingApprovalOk && (
                          <span className="text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300">
                            Locked (Approved)
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-500">
                        {isSettingApprovalOk
                          ? "Setting is approved OK and permanently locked"
                          : "Select OK to approve, or Not OK to add remarks and unlock next setting (max 5)"}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-300">
                      {Array.from({ length: visibleSettingCount }, (_, idx) => {
                        const entry = (form.settingHistory && form.settingHistory[idx]) || {
                          status: "",
                          remarks: "",
                          timestamp: "",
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
                                <label
                                  className={`inline-flex items-center gap-1 select-none text-[10.5px] font-bold text-emerald-800 ${
                                    isSettingApprovalOk ? "cursor-not-allowed" : "cursor-pointer"
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={isSettingApprovalOk}
                                    className="w-3.5 h-3.5 accent-emerald-600 cursor-pointer disabled:cursor-not-allowed"
                                    checked={isOk}
                                    onChange={() => updateSettingHistoryStatus(idx, "OK")}
                                  />
                                  OK
                                </label>
                                <label
                                  className={`inline-flex items-center gap-1 select-none text-[10.5px] font-bold text-rose-700 ${
                                    isSettingApprovalOk ? "cursor-not-allowed opacity-60" : "cursor-pointer"
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={isSettingApprovalOk}
                                    className="w-3.5 h-3.5 accent-rose-600 cursor-pointer disabled:cursor-not-allowed"
                                    checked={isNotOk}
                                    onChange={() => updateSettingHistoryStatus(idx, "Not OK")}
                                  />
                                  Not OK
                                </label>
                              </div>
                            </div>
                            {entry.timestamp && (
                              <div className="text-[9.5px] font-medium text-slate-600 tabular-nums">
                                {entry.timestamp}
                              </div>
                            )}
                            {isNotOk && (
                              <input
                                type="text"
                                readOnly={isSettingApprovalOk}
                                disabled={isSettingApprovalOk}
                                className={`w-full text-[10.5px] border border-rose-300 rounded px-2 py-1 outline-none ${
                                  isSettingApprovalOk
                                    ? "bg-slate-100 text-slate-600 cursor-not-allowed"
                                    : "bg-white focus:border-rose-500 focus:ring-1 focus:ring-rose-300"
                                }`}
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

            </tfoot>
          </table>
        </div>
      </main>
    </div>
  );
}
