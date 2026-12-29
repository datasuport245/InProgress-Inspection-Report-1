import fs from "node:fs";
import path from "node:path";
import XLSX from "xlsx";
import { initializeApp } from "firebase/app";
import { getFirestore, doc, writeBatch } from "firebase/firestore";

const ROOT_DIR = process.cwd();
const EXCEL_FILE = path.join(ROOT_DIR, "Inprocess_Inspection_Report-v2.xlsx");
const ENV_FILE = path.join(ROOT_DIR, ".env.local");
const SHEETS_TO_IMPORT = ["PART DETAILS", "ISSUE DETAILS"];
const BATCH_SIZE = 400;

function loadEnvFile(filePath) {
  const env = {};
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    env[key] = val;
  }
  return env;
}

function sheetToExactRows(workbook, sheetName) {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) {
    throw new Error(`Sheet "${sheetName}" not found in workbook.`);
  }

  // raw: false keeps exact formatted display text from Excel;
  // header: 1 gives raw arrays so we keep exact original column headers even if duplicate/blank.
  const matrix = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: false,
    defval: "",
  });

  if (matrix.length === 0) return { headers: [], rows: [] };

  const rawHeaders = matrix[0].map((h, i) => {
    const text = String(h ?? "")
      .replace(/\./g, "")
      .replace(/\s+/g, " ")
      .trim();
    return text || `COL_${i + 1}`;
  });

  const rows = [];
  for (let r = 1; r < matrix.length; r++) {
    const arr = matrix[r];
    const hasData = arr.some((cell) => String(cell ?? "").trim() !== "");
    if (!hasData) continue;

    const record = { _rowIndex: r };
    for (let c = 0; c < rawHeaders.length; c++) {
      const header = rawHeaders[c];
      record[header] = arr[c] !== undefined ? String(arr[c]) : "";
    }
    rows.push(record);
  }

  return { headers: rawHeaders, rows };
}

async function uploadCollection(db, collectionName, rows) {
  let uploaded = 0;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((rowData) => {
      const docId = `row_${String(rowData._rowIndex).padStart(4, "0")}`;
      const ref = doc(db, collectionName, docId);
      batch.set(ref, rowData);
    });
    await batch.commit();
    uploaded += chunk.length;
    console.log(`  [${collectionName}] Uploaded ${uploaded}/${rows.length} rows`);
  }
}

async function main() {
  const isDryRun = process.argv.includes("--dry-run");

  if (!fs.existsSync(EXCEL_FILE)) {
    throw new Error(`Excel file not found: ${EXCEL_FILE}`);
  }

  const workbook = XLSX.readFile(EXCEL_FILE, {
    cellText: true,
    cellDates: false,
  });

  console.log("Available sheets:", workbook.SheetNames.join(", "));

  const parsedSheets = {};
  for (const sheetName of SHEETS_TO_IMPORT) {
    const { headers, rows } = sheetToExactRows(workbook, sheetName);
    parsedSheets[sheetName] = { headers, rows };
    console.log(
      `\nSheet: "${sheetName}" -> ${rows.length} non-empty rows, ${headers.length} columns`
    );
    console.log("  Headers:", headers.join(" | "));
    if (rows.length > 0) {
      console.log("  Sample row 1:", JSON.stringify(rows[0]));
    }
  }

  if (isDryRun) {
    console.log("\nDry run complete. No data written to Firestore.");
    return;
  }

  const env = loadEnvFile(ENV_FILE);
  const firebaseConfig = {
    apiKey: env.VITE_FIREBASE_API_KEY,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: env.VITE_FIREBASE_APP_ID,
    measurementId: env.VITE_FIREBASE_MEASUREMENT_ID,
  };

  const app = initializeApp(firebaseConfig);
  const db = getFirestore(app);

  console.log(`\nUploading to Firestore project: ${firebaseConfig.projectId}`);
  for (const sheetName of SHEETS_TO_IMPORT) {
    await uploadCollection(db, sheetName, parsedSheets[sheetName].rows);
  }

  console.log("\nAll sheets imported successfully!");
  process.exit(0);
}

main().catch((err) => {
  console.error("\nImport failed:", err);
  process.exit(1);
});
