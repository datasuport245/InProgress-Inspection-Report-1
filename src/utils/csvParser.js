/**
 * RFC-4180 compliant CSV parser (handles quoted commas, escaped quotes, CRLF/LF newlines)
 * Returns an array of objects keyed by trimmed column headers.
 */
export function parseCsvToObjects(csvText) {
  const rows = [];
  let currentRow = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i++; // skip escaped quote
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        currentRow.push(currentCell);
        currentCell = "";
      } else if (ch === "\r" && next === "\n") {
        currentRow.push(currentCell);
        rows.push(currentRow);
        currentRow = [];
        currentCell = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        currentRow.push(currentCell);
        rows.push(currentRow);
        currentRow = [];
        currentCell = "";
      } else {
        currentCell += ch;
      }
    }
  }

  // Push last cell/row if any
  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  if (rows.length === 0) return [];

  const headers = rows[0].map((h, i) => {
    const clean = String(h ?? "").replace(/^\uFEFF/, "").trim();
    return clean || `COL_${i + 1}`;
  });

  const objects = [];
  for (let r = 1; r < rows.length; r++) {
    const arr = rows[r];
    const hasData = arr.some((val) => String(val ?? "").trim() !== "");
    if (!hasData) continue;

    const obj = { id: `csv_${r}`, _rowIndex: r };
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = arr[c] !== undefined ? String(arr[c]) : "";
    }
    objects.push(obj);
  }

  return objects;
}

export async function fetchSheetCsv(url, timeoutMs = 4000) {
  const sep = url.includes("?") ? "&" : "?";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${url}${sep}_t=${Date.now()}`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`CSV fetch failed (${res.status})`);
    }
    const text = await res.text();
    return parseCsvToObjects(text);
  } finally {
    clearTimeout(timer);
  }
}
