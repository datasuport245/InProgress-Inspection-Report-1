import YuLogo from "./YuLogo";
import { isSettingOutOfSpec } from "../utils/specCheck";

const ROWS_PER_PAGE = 11;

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

const cell = "border border-black align-middle p-0 break-words";
const shaded = `${cell} bg-[#eaeaea] print-exact`;
const light = `${cell} bg-[#f5f5f5] print-exact`;

export default function PrintView({ form }) {
  // Split rows into fixed chunks so EVERY printed page gets the exact header + rows + footer
  const pages = [];
  for (let i = 0; i < form.rows.length; i += ROWS_PER_PAGE) {
    pages.push(form.rows.slice(i, i + ROWS_PER_PAGE));
  }
  if (pages.length === 0) {
    pages.push([]);
  }

  return (
    <div className="hidden print:block w-full bg-white text-black">
      {pages.map((pageRows, pageIndex) => (
        <section
          key={pageIndex}
          className={`w-full ${
            pageIndex < pages.length - 1 ? "print-page-break" : ""
          }`}
        >
          <table className="w-full border-collapse table-fixed text-[9.5px] leading-[1.15] border-[1.5px] border-black">
            <colgroup>
              {COL_WIDTHS.map((w, idx) => (
                <col key={idx} className={w} />
              ))}
            </colgroup>

            <tbody>
              {/* ROWS 1-3: TOP HEADER */}
              <tr className="h-[22px]">
                <td colSpan={2} rowSpan={3} className={`${cell} text-center p-0.5`}>
                  <YuLogo className="w-[58px] h-[56px] block mx-auto" />
                </td>
                <td colSpan={11} rowSpan={3} className={`${cell} text-center px-2 py-1`}>
                  <div className="font-['Trebuchet_MS',Arial,Helvetica,sans-serif] text-[18px] font-extrabold tracking-[0.4px] whitespace-nowrap">
                    INPROCESS INSPECTION REPORT ({form.operationTitle || "1st OPERATION"})
                  </div>
                </td>
                <td colSpan={2} className={`${shaded} text-center font-bold text-[9.5px]`}>
                  PROCESS
                </td>
                <td colSpan={2} className={`${shaded} text-center font-bold text-[9.5px]`}>
                  FREQ.
                </td>
                <td rowSpan={3} className={`${cell} text-center font-bold px-1 py-0.5`}>
                  <div className="text-[9.5px] font-bold mb-0.5">Date:</div>
                  <div className="text-[9px] font-semibold whitespace-nowrap">
                    {formatDatePrint(form.reportDate)}
                  </div>
                </td>
                <td className={`${light} font-bold text-[9.5px] text-left px-1 py-0.5`}>
                  Fmt No.
                </td>
                <td className={`${cell} text-[9.5px] font-semibold text-center`}>F-QA-03</td>
              </tr>

              <tr className="h-[22px]">
                <td
                  colSpan={2}
                  className={`${cell} text-center text-[9.5px] px-0.5 ${
                    form.processType === "Initial supply" ? "font-bold" : ""
                  }`}
                >
                  {form.processType === "Initial supply" ? "☑" : "☐"} Initial supply
                </td>
                <td colSpan={2} className={`${cell} text-center text-[9.5px] font-medium`}>
                  2 Hr
                </td>
                <td className={`${light} font-bold text-[9.5px] text-left px-1 py-0.5`}>
                  Rev. No.
                </td>
                <td className={`${cell} text-[9.5px] font-semibold text-center`}>00</td>
              </tr>

              <tr className="h-[24px]">
                <td
                  colSpan={2}
                  className={`${cell} text-center text-[9.5px] px-0.5 ${
                    form.processType === "Production" ? "font-bold" : ""
                  }`}
                >
                  {form.processType === "Production" ? "☑" : "☐"} Production
                </td>
                <td colSpan={2} className={`${cell} text-center text-[8.5px] leading-[1.1] px-0.5`}>
                  As per operation std (F-PD-10)
                </td>
                <td className={`${light} font-bold text-[9.5px] text-left px-1 py-0.5`}>
                  Eff. Date
                </td>
                <td className={`${cell} text-[9.5px] font-semibold text-center`}>01-06-08</td>
              </tr>

              {/* ROW 4: METADATA LINE 1 */}
              <tr className="h-[23px]">
                <td colSpan={6} className={`${cell} px-1.5 py-0.5`}>
                  <span className="font-bold">Part Name: </span>
                  <span>{form.partName}</span>
                </td>
                <td colSpan={5} className={`${cell} px-1.5 py-0.5`}>
                  <span className="font-bold">Part Number: </span>
                  <span className="font-bold">{form.partNumber}</span>
                </td>
                <td colSpan={7} className={`${cell} px-1.5 py-0.5`}>
                  <span className="font-bold">Customer Name: </span>
                  <span>{form.customerName}</span>
                </td>
                <td colSpan={2} className={`${cell} px-1 py-0.5`}>
                  <span className="font-bold">Lot No: </span>
                  <span className="font-semibold">{form.lotNumber}</span>
                </td>
              </tr>

              {/* ROW 5: METADATA LINE 2 */}
              <tr className="h-[25px]">
                <td colSpan={6} className={`${cell} px-1.5 py-0.5`}>
                  <span className="font-bold">Machine Name &amp; Number: </span>
                  <span>{form.machineInfo}</span>
                </td>
                <td colSpan={5} className={`${cell} px-1.5 py-0.5`}>
                  <span className="font-bold">Tool &amp; Die Number: </span>
                  <span>{form.toolDieNumber}</span>
                </td>
                <td colSpan={4} className={`${cell} px-1.5 py-0.5`}>
                  <span className="font-bold">Operator Name: </span>
                  <span className="font-bold">{form.operatorName}</span>
                </td>
                <td colSpan={3} className={`${cell} px-1.5 py-0.5`}>
                  <span className="font-bold">Operation: </span>
                  <span>{form.operationName}</span>
                </td>
                <td colSpan={2} className={`${cell} px-1 py-0.5 leading-[1.1]`}>
                  <div className="text-[7.5px] font-bold uppercase tracking-wide">
                    Inspection Report No.
                  </div>
                  <div className="text-[10px] font-extrabold">{form.inspectionReportNo}</div>
                </td>
              </tr>

              {/* ROW 5B: ISSUE & MATERIAL DETAILS STRIP */}
              <tr>
                <td colSpan={20} className="border border-black p-0">
                  <div className="grid grid-cols-[1.15fr_0.9fr_1.05fr_1.15fr_0.9fr_0.9fr_0.95fr_1.05fr_1.05fr] w-full divide-x divide-black">
                    {[
                      { label: "ISSUE NO.", value: form.issueNo },
                      { label: "SIZE", value: form.rmSize },
                      { label: "GRADE", value: form.grade },
                      { label: "RMI NO", value: form.rmiNo },
                      { label: "ISSUE WT", value: form.issueWt },
                      { label: "CH WT.", value: form.chWt },
                      { label: "REQ. QTY", value: form.reqQty, groupStart: true },
                      { label: "Production Qty", value: form.productionQty },
                      { label: "Balance Quantity", value: form.balanceQty },
                    ].map(({ label, value, groupStart }) => (
                      <div
                        key={label}
                        className={`flex flex-col min-w-0 ${
                          groupStart ? "border-l-[1.5px] border-l-black" : ""
                        }`}
                      >
                        <div className="bg-[#f5f5f5] print-exact px-1 py-[1.5px] text-[7.5px] font-bold text-center border-b border-black whitespace-nowrap leading-[1.1]">
                          {label}
                        </div>
                        <div className="px-1 py-[2px] min-h-[15px] text-[8.5px] font-semibold text-center leading-[1.1] break-words">
                          {value}
                        </div>
                      </div>
                    ))}
                  </div>
                </td>
              </tr>

              {/* ROWS 6-8: TABLE COLUMN HEADERS */}
              <tr className="h-[22px]">
                <th rowSpan={3} className={`${shaded} text-center font-bold text-[9.5px] px-0.5`}>
                  Sr.
                  <br />
                  No.
                </th>
                <th rowSpan={3} className={`${shaded} text-center font-bold text-[9.5px] px-1`}>
                  Dimension
                </th>
                <th colSpan={2} rowSpan={2} className={`${shaded} text-center font-bold text-[9.5px]`}>
                  SIZE
                </th>
                <th rowSpan={3} className={`${shaded} text-center font-bold text-[9.5px]`}>
                  INSTRUMENT
                </th>
                <th rowSpan={3} className={`${shaded} text-center font-bold text-[9px] leading-[1.1]`}>
                  SAMPLE SIZE &amp;
                  <br />
                  FREQUENCY
                </th>
                <th colSpan={5} className={`${shaded} text-center font-bold text-[9.5px]`}>
                  Setting Approval (BY Q.A. Insp.)
                  {form.settingApprovalNo ? ` (${form.settingApprovalNo})` : ""}
                </th>
                <th colSpan={7} className={`${shaded} text-center font-bold text-[9.5px]`}>
                  Inspection (BY Operator)
                </th>
                <th rowSpan={3} className={`${shaded} text-center font-bold text-[8.5px] leading-[1.1]`}>
                  Correct /
                  <br />
                  Incorrect
                  <br />
                  Dimension
                  <br />
                  (OK / Not OK)
                </th>
                <th rowSpan={3} className={`${shaded} text-center font-bold text-[9.5px]`}>
                  REMARKS
                </th>
              </tr>

              <tr className="h-[20px]">
                <th colSpan={5} className={`${shaded} font-bold text-[9px] px-1`}>
                  <div className="flex items-center justify-between gap-1">
                    <span>Setting Time</span>
                    <span className="text-[8px] font-semibold">
                      {formatDateTimePrint(form.settingDateTime)}
                    </span>
                  </div>
                </th>
                <th colSpan={6} className={`${shaded} text-center font-bold text-[9.5px]`}>
                  Inspection Time
                </th>
                <th rowSpan={2} className={`${shaded} text-center font-bold text-[8.5px] leading-[1.1]`}>
                  Last Pcs
                  <br />
                  Insp. By
                  <br />
                  Q.A. Insp.
                </th>
              </tr>

              <tr className="h-[34px]">
                <th className={`${shaded} text-center font-bold text-[9px]`}>
                  SIZE
                  <br />
                  (MIN)
                </th>
                <th className={`${shaded} text-center font-bold text-[9px]`}>
                  SIZE
                  <br />
                  (MAX)
                </th>
                {[1, 2, 3, 4, 5].map((n) => (
                  <th key={n} className={`${shaded} text-center font-bold text-[9.5px]`}>
                    {n}
                  </th>
                ))}
                {[0, 1, 2, 3, 4, 5].map((idx) => (
                  <th key={idx} className={`${shaded} text-center align-top p-[2px]`}>
                    <div className="text-[8.5px] font-bold text-left leading-none mb-0.5">
                      {idx + 1}
                    </div>
                    <div className="flex flex-col items-center leading-[1.1] text-[7.5px] font-semibold">
                      {form.inspectionDates[idx] && (
                        <span>{formatDatePrint(form.inspectionDates[idx])}</span>
                      )}
                      {form.inspectionTimes[idx] && (
                        <span>{form.inspectionTimes[idx]}</span>
                      )}
                    </div>
                  </th>
                ))}
              </tr>

              {/* PAGE DATA ROWS */}
              {pageRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((val, cIdx) => {
                    const isCentered = cIdx === 0 || (cIdx >= 6 && cIdx <= 18);
                    const outOfSpec = isSettingOutOfSpec(row, cIdx);
                    return (
                      <td
                        key={cIdx}
                        className={`${cell} px-1 py-1 min-h-[22px] h-[22px] text-[9px] leading-[1.15] ${
                          isCentered ? "text-center" : "text-left"
                        } ${cIdx === 0 ? "font-bold" : ""} ${
                          outOfSpec
                            ? "bg-orange-200 text-orange-950 font-bold print-exact"
                            : ""
                        } ${
                          cIdx === 18 && val === "OK"
                            ? "font-bold text-emerald-900"
                            : cIdx === 18 && val === "Not OK"
                            ? "font-bold text-rose-800"
                            : ""
                        }`}
                      >
                        {val}
                      </td>
                    );
                  })}
                </tr>
              ))}

              {/* FOOTER BLOCK (ON EVERY PAGE) */}
              <tr className="h-[21px]">
                <td colSpan={6} className={`${light} font-bold text-left px-1.5`}>
                  Judgement :-
                </td>
                {Array.from({ length: 12 }, (_, idx) => {
                  const val = Array.isArray(form.judgement) ? form.judgement[idx] ?? "" : "";
                  const norm = val.trim().toLowerCase();
                  const colorClass =
                    norm === "ok"
                      ? "font-bold text-emerald-900"
                      : norm === "not ok"
                      ? "font-bold text-rose-800"
                      : norm === "missing"
                      ? "font-bold text-amber-800"
                      : "font-semibold";
                  return (
                    <td
                      key={idx}
                      className={`${cell} text-center px-0.5 text-[8.5px] ${colorClass}`}
                    >
                      {val}
                    </td>
                  );
                })}
                <td colSpan={2} className={`${cell} px-1 text-[8.5px]`}>
                  {form.judgementRemarks || ""}
                </td>
              </tr>

              <tr className="h-[21px]">
                <td colSpan={6} className={`${light} font-bold text-left px-1.5 whitespace-nowrap`}>
                  Q.A. Insp. Sign :-
                </td>
                <td colSpan={5} className={`${cell} text-center px-1 text-[8.5px] font-semibold`}>
                  {form.qaSettingSign || ""}
                </td>
                {Array.from({ length: 6 }, (_, idx) => (
                  <td
                    key={idx}
                    className={`${cell} text-center px-0.5 text-[7.5px] font-semibold`}
                  >
                    {Array.isArray(form.qaInspSigns) ? form.qaInspSigns[idx] ?? "" : ""}
                  </td>
                ))}
                <td colSpan={3} className={`${cell} px-1 text-[8.5px]`}>
                  {form.qaInspSign || ""}
                </td>
              </tr>

              <tr className="h-[23px]">
                <td colSpan={3} className={`${light} text-center font-bold text-[8.5px] leading-[1.1] px-0.5`}>
                  Total Production
                  <br />
                  (as per lot)
                </td>
                <td colSpan={3} className={`${light} text-center font-bold text-[8.5px] leading-[1.1] px-0.5`}>
                  Balance Production
                  <br />
                  (as per lot)
                </td>
                <td colSpan={3} className={`${light} text-left font-bold text-[9px] leading-[1.1] px-1`}>
                  Qty of Good / OK
                  <br />
                  Material
                </td>
                <td colSpan={2} className={`${cell} text-center font-semibold`}>
                  {form.qtyGood}
                </td>
                <td colSpan={9} className={`${light} text-left font-bold px-1.5`}>
                  Reasons for Machine Stoppage
                </td>
              </tr>

              <tr className="h-[23px]">
                <td colSpan={3} className={`${cell} text-center font-semibold px-1`}>
                  {form.totalProdLeft}
                </td>
                <td colSpan={3} className={`${cell} text-center font-semibold px-1`}>
                  {form.totalProdRight}
                </td>
                <td colSpan={3} className={`${light} text-left font-bold text-[9px] leading-[1.1] px-1`}>
                  Qty of Rejected
                  <br />
                  Material
                </td>
                <td colSpan={2} className={`${cell} text-center font-semibold`}>
                  {form.qtyRejected}
                </td>
                <td colSpan={9} className={`${cell} px-1.5`}>
                  {form.stoppageReasonText}
                </td>
              </tr>

              <tr className="h-[21px] text-[9px]">
                <td colSpan={5} className={`${light} font-bold text-left px-1.5`}>
                  Reasons for Machine Stoppage:
                </td>
                {STOPPAGE_OPTIONS.map((opt) => {
                  const checked = form.stoppageCodes.includes(opt.code);
                  return (
                    <td
                      key={opt.code}
                      colSpan={opt.colSpan}
                      className={`${light} font-bold text-left px-1.5 ${
                        checked ? "underline" : ""
                      }`}
                    >
                      {checked ? `☑ ${opt.label}` : opt.label}
                    </td>
                  );
                })}
              </tr>

              {/* 4M CHANGE MANAGEMENT */}
              <tr className="h-[21px] text-[9px]">
                <td colSpan={5} className={`${light} font-bold text-left px-1.5`}>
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
                      className={`${light} font-bold text-left px-1.5 ${
                        checked ? "underline" : ""
                      }`}
                    >
                      {checked ? `☑ ${opt.label}` : `☐ ${opt.label}`}
                    </td>
                  );
                })}
              </tr>

              {Array.isArray(form.forumChangeCodes) && form.forumChangeCodes.length > 0 && (
                <tr className="text-[8.5px]">
                  <td colSpan={20} className={`${cell} px-1.5 py-0.5`}>
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5">
                      {FORUM_CHANGE_OPTIONS.filter((opt) =>
                        form.forumChangeCodes.includes(opt.code)
                      ).map((opt) => (
                        <span key={opt.code}>
                          <span className="font-bold">{opt.label} Remarks:</span>{" "}
                          <span>{form.forumChangeRemarks?.[opt.code] || ""}</span>
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              )}

              {/* SETTING HISTORY */}
              <tr className="text-[8.5px]">
                <td colSpan={20} className={`${cell} p-0`}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 px-1.5 py-0.5">
                    <span className="font-bold">Setting History:</span>
                    {(Array.isArray(form.settingHistory) ? form.settingHistory : [])
                      .map((entry, idx) => ({ ...entry, idx }))
                      .filter((entry) => entry.status || entry.idx === 0)
                      .map((entry) => {
                        const ord = ["1st", "2nd", "3rd", "4th", "5th"][entry.idx];
                        return (
                          <span key={entry.idx} className="whitespace-nowrap">
                            <span className="font-bold">{ord}:</span>{" "}
                            <span>
                              {entry.status === "OK"
                                ? `☑ OK${entry.timestamp ? ` [${entry.timestamp}]` : ""}`
                                : entry.status === "Not OK"
                                ? `☑ Not OK${entry.remarks ? ` (${entry.remarks})` : ""}${
                                    entry.timestamp ? ` [${entry.timestamp}]` : ""
                                  }`
                                : "☐ OK  ☐ Not OK"}
                            </span>
                          </span>
                        );
                      })}
                  </div>
                </td>
              </tr>

              <tr className="h-[23px]">
                <td colSpan={9} className={`${cell} px-1.5`}>
                  <span className="font-bold">Inspected By: </span>
                  <span>{form.inspectedBy}</span>
                </td>
                <td colSpan={11} className={`${cell} px-1.5`}>
                  <span className="font-bold">Approved By : </span>
                  <span>{form.approvedBy}</span>
                </td>
              </tr>
            </tbody>
          </table>

          <div className="mt-1 text-right text-[9px] font-bold text-black">
            Page {pageIndex + 1} of {pages.length}
          </div>
        </section>
      ))}
    </div>
  );
}
