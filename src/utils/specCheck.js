/**
 * Safely parse a numeric spec/reading value (e.g. "65.8", "15°", "6.80 MAX").
 * Returns null for blank, dash, or descriptive text (like "NO BURR").
 */
export function parseNumericValue(raw) {
  const str = String(raw ?? "").trim();
  if (!str) return null;

  // Match simple numeric values with optional unit/MAX/MIN suffix
  const match = str.match(
    /^(-?\d+(?:\.\d+)?)\s*(?:°|mm|cm|kg|max|min|sec|hv|hrc|pcs)?\.?$/i
  );
  if (!match) return null;

  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

/**
 * Returns true if a Setting column cell (colIndex 6..10) is
 * strictly less than SIZE (MIN) (col 2) or greater than SIZE (MAX) (col 3).
 */
export function isSettingOutOfSpec(row, colIndex) {
  if (!row || colIndex < 6 || colIndex > 10) return false;

  const val = parseNumericValue(row[colIndex]);
  if (val === null) return false;

  const min = parseNumericValue(row[2]);
  const max = parseNumericValue(row[3]);

  if (min !== null && val < min) return true;
  if (max !== null && val > max) return true;

  return false;
}
