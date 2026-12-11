// src/components/GstReports.jsx
import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  FileSpreadsheet,
  Download,
  FileJson,
  ShieldCheck,
  Receipt,
  Building2,
  Package,
  AlertCircle,
  ArrowRight,
} from 'lucide-react';
import {
  calculateBillTaxSummary,
  extractStateFromGstin,
  formatGstrDate,
  formatStateLabel,
  getLocalDateKey,
  getLocalMonthKey,
  normalizeGstin,
  normalizeGstRate,
  parseSaleDateObject,
  roundCurrency,
} from '../utils/gst';

function getQuarterDateRange(quarterKey) {
  const [fyYearStr, q] = String(quarterKey).split('-');
  const fy = Number(fyYearStr) || 2026;
  if (q === 'Q1') return [`${fy}-04-01`, `${fy}-06-30`];
  if (q === 'Q2') return [`${fy}-07-01`, `${fy}-09-30`];
  if (q === 'Q3') return [`${fy}-10-01`, `${fy}-12-31`];
  return [`${fy + 1}-01-01`, `${fy + 1}-03-31`];
}

function formatInr(value) {
  return `₹${Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function GstReports({ sales = [], businessInfo = {}, openPage }) {
  const storeGstin = normalizeGstin(businessInfo.gstin) || '33ABEFP8960D1Z7';
  const storeStateCode = String(
    businessInfo.stateCode || extractStateFromGstin(storeGstin)?.code || '33'
  ).padStart(2, '0');
  const storeStateLabel = formatStateLabel(storeStateCode, businessInfo.stateName);
  const defaultGstRate = normalizeGstRate(businessInfo.defaultGstRate, 18);

  const [periodMode, setPeriodMode] = useState('month'); // 'month' | 'quarter' | 'custom'
  const [selectedMonth, setSelectedMonth] = useState(() => getLocalMonthKey(new Date()));
  const [selectedQuarter, setSelectedQuarter] = useState(() => {
    const now = new Date();
    const fyStart = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    const q = now.getMonth() >= 3 && now.getMonth() <= 5
      ? 'Q1'
      : now.getMonth() >= 6 && now.getMonth() <= 8
        ? 'Q2'
        : now.getMonth() >= 9 && now.getMonth() <= 11
          ? 'Q3'
          : 'Q4';
    return `${fyStart}-${q}`;
  });
  const [rangeStartDate, setRangeStartDate] = useState(() => `${getLocalMonthKey(new Date())}-01`);
  const [rangeEndDate, setRangeEndDate] = useState(() => getLocalDateKey(new Date()));
  const [activeReportTab, setActiveReportTab] = useState('gstr3b'); // 'gstr3b' | 'b2b' | 'b2c' | 'hsn' | 'docs'

  const availableMonths = useMemo(() => {
    const months = new Set([selectedMonth]);
    sales.forEach((sale) => {
      const parsed = parseSaleDateObject(sale);
      if (parsed) months.add(getLocalMonthKey(parsed));
    });
    return [...months].sort().reverse();
  }, [sales, selectedMonth]);

  const availableQuarters = useMemo(() => {
    const quarters = new Set([selectedQuarter]);
    sales.forEach((sale) => {
      const parsed = parseSaleDateObject(sale);
      if (!parsed) return;
      const m = parsed.getMonth();
      const fyStart = m >= 3 ? parsed.getFullYear() : parsed.getFullYear() - 1;
      const q = m >= 3 && m <= 5 ? 'Q1' : m >= 6 && m <= 8 ? 'Q2' : m >= 9 && m <= 11 ? 'Q3' : 'Q4';
      quarters.add(`${fyStart}-${q}`);
    });
    return [...quarters].sort().reverse();
  }, [sales, selectedQuarter]);

  const periodFilteredDocs = useMemo(() => {
    return sales.filter((sale) => {
      const parsed = parseSaleDateObject(sale);
      if (!parsed) return false;
      if (periodMode === 'month') return getLocalMonthKey(parsed) === selectedMonth;
      const dateKey = getLocalDateKey(parsed);
      if (periodMode === 'quarter') {
        const [start, end] = getQuarterDateRange(selectedQuarter);
        return dateKey >= start && dateKey <= end;
      }
      if (!rangeStartDate || !rangeEndDate || rangeStartDate > rangeEndDate) return false;
      return dateKey >= rangeStartDate && dateKey <= rangeEndDate;
    });
  }, [sales, periodMode, selectedMonth, selectedQuarter, rangeStartDate, rangeEndDate]);

  const taxInvoices = useMemo(
    () => periodFilteredDocs.filter((sale) => (sale.documentType || 'Estimate') === 'Sale'),
    [periodFilteredDocs]
  );

  const excludedEstimates = useMemo(
    () => periodFilteredDocs.filter((sale) => (sale.documentType || 'Estimate') !== 'Sale'),
    [periodFilteredDocs]
  );

  const reportData = useMemo(() => {
    const slabMap = new Map();
    const b2bRows = [];
    const b2clRows = [];
    const b2csMap = new Map();
    const hsnMap = new Map();

    let totalTaxable = 0;
    let totalExempt = 0;
    let totalCgst = 0;
    let totalSgst = 0;
    let totalIgst = 0;
    let totalInvoiceValue = 0;

    for (const sale of taxInvoices) {
      const saleDateObj = parseSaleDateObject(sale);
      const formattedDate = formatGstrDate(saleDateObj);
      const customerGstin = normalizeGstin(sale.customerGstin);
      const isB2B = customerGstin.length === 15;
      const placeOfSupply = String(sale.placeOfSupply || '').trim() || storeStateLabel;
      const supplyType =
        sale.supplyType === 'INTER_STATE' || Number(sale.igst || 0) > 0
          ? 'INTER_STATE'
          : 'INTRA_STATE';

      const rawItems = (Array.isArray(sale.items) ? sale.items : []).filter((item) => !item.displayOnly);
      const summary =
        rawItems.length > 0
          ? calculateBillTaxSummary(rawItems, { defaultGstRate, supplyType })
          : {
              supplyType,
              subtotal: Number(sale.subtotal || 0),
              cgst: Number(sale.cgst || 0),
              sgst: Number(sale.sgst || 0),
              igst: Number(sale.igst || 0),
              totalTax: Number(sale.cgst || 0) + Number(sale.sgst || 0) + Number(sale.igst || 0),
              grandTotal: Number(sale.grandTotal ?? sale.total ?? 0),
              rateBreakdown: [
                {
                  rate: defaultGstRate,
                  taxableAmount: Number(sale.subtotal || 0),
                  cgst: Number(sale.cgst || 0),
                  sgst: Number(sale.sgst || 0),
                  igst: Number(sale.igst || 0),
                  totalTax:
                    Number(sale.cgst || 0) + Number(sale.sgst || 0) + Number(sale.igst || 0),
                  grossAmount: Number(sale.grandTotal ?? sale.total ?? 0),
                },
              ],
            };

      totalInvoiceValue += summary.grandTotal;
      totalCgst += summary.cgst;
      totalSgst += summary.sgst;
      totalIgst += summary.igst;

      for (const slab of summary.rateBreakdown) {
        if (slab.rate === 0) totalExempt += slab.taxableAmount;
        else totalTaxable += slab.taxableAmount;

        const existingSlab = slabMap.get(slab.rate) || {
          rate: slab.rate,
          taxableAmount: 0,
          cgst: 0,
          sgst: 0,
          igst: 0,
          totalTax: 0,
          grossAmount: 0,
          invoiceCount: new Set(),
        };
        existingSlab.taxableAmount += slab.taxableAmount;
        existingSlab.cgst += slab.cgst;
        existingSlab.sgst += slab.sgst;
        existingSlab.igst += slab.igst;
        existingSlab.totalTax += slab.totalTax;
        existingSlab.grossAmount += slab.grossAmount;
        existingSlab.invoiceCount.add(sale.invoiceNo);
        slabMap.set(slab.rate, existingSlab);

        if (isB2B) {
          b2bRows.push({
            customerGstin,
            customerName: sale.customerName || 'Registered Buyer',
            invoiceNo: sale.invoiceNo,
            invoiceDate: formattedDate,
            invoiceValue: roundCurrency(summary.grandTotal),
            placeOfSupply,
            supplyType: supplyType === 'INTER_STATE' ? 'Inter-State' : 'Intra-State',
            rate: slab.rate,
            taxableValue: roundCurrency(slab.taxableAmount),
            igst: roundCurrency(slab.igst),
            cgst: roundCurrency(slab.cgst),
            sgst: roundCurrency(slab.sgst),
          });
        } else if (supplyType === 'INTER_STATE' && summary.grandTotal > 250000) {
          b2clRows.push({
            invoiceNo: sale.invoiceNo,
            invoiceDate: formattedDate,
            invoiceValue: roundCurrency(summary.grandTotal),
            placeOfSupply,
            rate: slab.rate,
            taxableValue: roundCurrency(slab.taxableAmount),
            igst: roundCurrency(slab.igst),
          });
        } else {
          const b2csKey = `${placeOfSupply}::${supplyType}::${slab.rate}`;
          const b2csBucket = b2csMap.get(b2csKey) || {
            supplyType: supplyType === 'INTER_STATE' ? 'OE (Inter-State)' : 'OE (Intra-State)',
            placeOfSupply,
            rate: slab.rate,
            taxableValue: 0,
            igst: 0,
            cgst: 0,
            sgst: 0,
            totalValue: 0,
          };
          b2csBucket.taxableValue += slab.taxableAmount;
          b2csBucket.igst += slab.igst;
          b2csBucket.cgst += slab.cgst;
          b2csBucket.sgst += slab.sgst;
          b2csBucket.totalValue += slab.grossAmount;
          b2csMap.set(b2csKey, b2csBucket);
        }
      }

      // HSN Summary (Table 12)
      if (rawItems.length > 0) {
        for (const item of rawItems) {
          const qty = Math.max(0, Number(item.qty) || 0);
          const gross = (Number(item.price) || 0) * qty;
          const rate = normalizeGstRate(item.gstRate, defaultGstRate);
          const taxable = rate > 0 ? gross / (1 + rate / 100) : gross;
          const tax = gross - taxable;
          const hsnCode = String(item.hsnCode || '').trim().toUpperCase() || 'UNSPECIFIED';
          const uqc = /^pieces?$/i.test(String(item.baseUnit || 'Pieces')) ? 'PCS-PIECES' : 'OTH-OTHERS';
          const hsnKey = `${hsnCode}::${rate}::${uqc}`;
          const bucket = hsnMap.get(hsnKey) || {
            hsnCode,
            description: item.name || hsnCode,
            uqc,
            rate,
            totalQty: 0,
            totalValue: 0,
            taxableValue: 0,
            igst: 0,
            cgst: 0,
            sgst: 0,
          };
          bucket.totalQty += qty;
          bucket.totalValue += gross;
          bucket.taxableValue += taxable;
          if (supplyType === 'INTER_STATE') {
            bucket.igst += tax;
          } else {
            bucket.cgst += tax / 2;
            bucket.sgst += tax / 2;
          }
          hsnMap.set(hsnKey, bucket);
        }
      }
    }

    const sortedInvoiceNos = taxInvoices
      .map((s) => String(s.invoiceNo || ''))
      .filter(Boolean)
      .sort();

    return {
      totalInvoices: taxInvoices.length,
      excludedEstimatesCount: excludedEstimates.length,
      totalTaxable: roundCurrency(totalTaxable),
      totalExempt: roundCurrency(totalExempt),
      totalCgst: roundCurrency(totalCgst),
      totalSgst: roundCurrency(totalSgst),
      totalIgst: roundCurrency(totalIgst),
      totalTax: roundCurrency(totalCgst + totalSgst + totalIgst),
      totalInvoiceValue: roundCurrency(totalInvoiceValue),
      slabs: [...slabMap.values()]
        .sort((a, b) => a.rate - b.rate)
        .map((s) => ({
          rate: s.rate,
          invoiceCount: s.invoiceCount.size,
          taxableAmount: roundCurrency(s.taxableAmount),
          cgst: roundCurrency(s.cgst),
          sgst: roundCurrency(s.sgst),
          igst: roundCurrency(s.igst),
          totalTax: roundCurrency(s.totalTax),
          grossAmount: roundCurrency(s.grossAmount),
        })),
      b2bRows,
      b2clRows,
      b2csRows: [...b2csMap.values()]
        .sort((a, b) => a.placeOfSupply.localeCompare(b.placeOfSupply) || a.rate - b.rate)
        .map((row) => ({
          ...row,
          taxableValue: roundCurrency(row.taxableValue),
          igst: roundCurrency(row.igst),
          cgst: roundCurrency(row.cgst),
          sgst: roundCurrency(row.sgst),
          totalValue: roundCurrency(row.totalValue),
        })),
      hsnRows: [...hsnMap.values()]
        .sort((a, b) => a.hsnCode.localeCompare(b.hsnCode) || a.rate - b.rate)
        .map((row) => ({
          ...row,
          totalQty: roundCurrency(row.totalQty),
          totalValue: roundCurrency(row.totalValue),
          taxableValue: roundCurrency(row.taxableValue),
          igst: roundCurrency(row.igst),
          cgst: roundCurrency(row.cgst),
          sgst: roundCurrency(row.sgst),
        })),
      docSummary: {
        natureOfDocument: 'Invoices for outward supply',
        srNoFrom: sortedInvoiceNos[0] || '-',
        srNoTo: sortedInvoiceNos[sortedInvoiceNos.length - 1] || '-',
        totalIssued: taxInvoices.length,
        cancelled: 0,
        netIssued: taxInvoices.length,
      },
    };
  }, [taxInvoices, excludedEstimates.length, defaultGstRate, storeStateLabel]);

  const periodSlug =
    periodMode === 'month'
      ? selectedMonth
      : periodMode === 'quarter'
        ? selectedQuarter
        : `${rangeStartDate}_to_${rangeEndDate}`;

  const handleExportWorkbook = () => {
    const wb = XLSX.utils.book_new();

    const gstr3bRows = [
      {
        Section: '3.1(a) Outward taxable supplies (other than zero rated, nil rated and exempted)',
        'Taxable Value': reportData.totalTaxable,
        IGST: reportData.totalIgst,
        CGST: reportData.totalCgst,
        SGST: reportData.totalSgst,
        'Total Tax': reportData.totalTax,
      },
      {
        Section: '3.1(c) Other outward supplies (Nil rated, exempted)',
        'Taxable Value': reportData.totalExempt,
        IGST: 0,
        CGST: 0,
        SGST: 0,
        'Total Tax': 0,
      },
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(gstr3bRows), 'GSTR-3B Summary');

    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        reportData.slabs.map((s) => ({
          'GST Rate (%)': s.rate,
          'Tax Invoices': s.invoiceCount,
          'Taxable Value': s.taxableAmount,
          CGST: s.cgst,
          SGST: s.sgst,
          IGST: s.igst,
          'Total GST': s.totalTax,
          'Invoice Total': s.grossAmount,
        }))
      ),
      'Rate Slabs'
    );

    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        reportData.b2bRows.map((r) => ({
          'GSTIN/UIN of Recipient': r.customerGstin,
          'Receiver Name': r.customerName,
          'Invoice Number': r.invoiceNo,
          'Invoice date': r.invoiceDate,
          'Invoice Value': r.invoiceValue,
          'Place Of Supply': r.placeOfSupply,
          'Invoice Type': 'Regular B2B',
          Rate: r.rate,
          'Taxable Value': r.taxableValue,
          'Integrated Tax': r.igst,
          'Central Tax': r.cgst,
          'State/UT Tax': r.sgst,
        }))
      ),
      'GSTR-1 B2B'
    );

    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        reportData.b2csRows.map((r) => ({
          Type: r.supplyType,
          'Place Of Supply': r.placeOfSupply,
          Rate: r.rate,
          'Taxable Value': r.taxableValue,
          'Integrated Tax': r.igst,
          'Central Tax': r.cgst,
          'State/UT Tax': r.sgst,
          'Total Value': r.totalValue,
        }))
      ),
      'GSTR-1 B2CS'
    );

    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        reportData.b2clRows.map((r) => ({
          'Invoice Number': r.invoiceNo,
          'Invoice date': r.invoiceDate,
          'Invoice Value': r.invoiceValue,
          'Place Of Supply': r.placeOfSupply,
          Rate: r.rate,
          'Taxable Value': r.taxableValue,
          'Integrated Tax': r.igst,
        }))
      ),
      'GSTR-1 B2CL'
    );

    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        reportData.hsnRows.map((r) => ({
          HSN: r.hsnCode,
          Description: r.description,
          UQC: r.uqc,
          'Total Quantity': r.totalQty,
          'Total Value': r.totalValue,
          Rate: r.rate,
          'Taxable Value': r.taxableValue,
          'Integrated Tax Amount': r.igst,
          'Central Tax Amount': r.cgst,
          'State/UT Tax Amount': r.sgst,
        }))
      ),
      'HSN Summary'
    );

    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        {
          'Nature of Document': reportData.docSummary.natureOfDocument,
          'Sr. No. From': reportData.docSummary.srNoFrom,
          'Sr. No. To': reportData.docSummary.srNoTo,
          'Total Number': reportData.docSummary.totalIssued,
          Cancelled: reportData.docSummary.cancelled,
          'Net Issued': reportData.docSummary.netIssued,
        },
      ]),
      'Document Summary'
    );

    XLSX.writeFile(wb, `GST_Filing_Report_${storeGstin}_${periodSlug}.xlsx`);
  };

  const handleExportGstr1Json = () => {
    let fp = '';
    if (periodMode === 'month' && /^\d{4}-\d{2}$/.test(selectedMonth)) {
      const [y, m] = selectedMonth.split('-');
      fp = `${m}${y}`;
    } else {
      const now = new Date();
      fp = `${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;
    }

    const b2bByCustomer = new Map();
    for (const row of reportData.b2bRows) {
      if (!b2bByCustomer.has(row.customerGstin)) {
        b2bByCustomer.set(row.customerGstin, { ctin: row.customerGstin, invMap: new Map() });
      }
      const custGroup = b2bByCustomer.get(row.customerGstin);
      if (!custGroup.invMap.has(row.invoiceNo)) {
        custGroup.invMap.set(row.invoiceNo, {
          inum: row.invoiceNo,
          idt: row.invoiceDate,
          val: row.invoiceValue,
          pos: row.placeOfSupply.slice(0, 2),
          rchrg: 'N',
          inv_typ: 'R',
          itms: [],
        });
      }
      custGroup.invMap.get(row.invoiceNo).itms.push({
        num: custGroup.invMap.get(row.invoiceNo).itms.length + 1,
        itm_det: {
          rt: row.rate,
          txval: row.taxableValue,
          iamt: row.igst,
          camt: row.cgst,
          samt: row.sgst,
          csamt: 0,
        },
      });
    }

    const payload = {
      gstin: storeGstin,
      fp,
      gt: reportData.totalInvoiceValue,
      cur_gt: reportData.totalInvoiceValue,
      b2b: [...b2bByCustomer.values()].map((entry) => ({
        ctin: entry.ctin,
        inv: [...entry.invMap.values()],
      })),
      b2cs: reportData.b2csRows.map((row) => ({
        sply_ty: row.supplyType.includes('Inter-State') ? 'INTER' : 'INTRA',
        pos: row.placeOfSupply.slice(0, 2),
        typ: 'OE',
        rt: row.rate,
        txval: row.taxableValue,
        iamt: row.igst,
        camt: row.cgst,
        samt: row.sgst,
        csamt: 0,
      })),
      b2cl: reportData.b2clRows.map((row) => ({
        pos: row.placeOfSupply.slice(0, 2),
        inv: [
          {
            inum: row.invoiceNo,
            idt: row.invoiceDate,
            val: row.invoiceValue,
            itms: [
              {
                num: 1,
                itm_det: {
                  rt: row.rate,
                  txval: row.taxableValue,
                  iamt: row.igst,
                  csamt: 0,
                },
              },
            ],
          },
        ],
      })),
      hsn: {
        data: reportData.hsnRows.map((row, idx) => ({
          num: idx + 1,
          hsn_sc: row.hsnCode,
          desc: row.description,
          uqc: row.uqc.split('-')[0],
          qty: row.totalQty,
          val: row.totalValue,
          txval: row.taxableValue,
          iamt: row.igst,
          camt: row.cgst,
          samt: row.sgst,
          csamt: 0,
          rt: row.rate,
        })),
      },
      doc_issue: {
        doc_det: [
          {
            doc_num: 1,
            docs: [
              {
                num: 1,
                from: reportData.docSummary.srNoFrom,
                to: reportData.docSummary.srNoTo,
                totnum: reportData.docSummary.totalIssued,
                cancel: reportData.docSummary.cancelled,
                net_issue: reportData.docSummary.netIssued,
              },
            ],
          },
        ],
      },
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `GSTR1_${storeGstin}_${periodSlug}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="w-full space-y-6">
      <section className="flex flex-col gap-4 rounded-2xl border border-indigo-100 bg-indigo-50/40 p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-indigo-100 p-2.5 text-indigo-600">
            <FileSpreadsheet size={20} />
          </div>
          <div>
            <h2 className="font-semibold text-gray-900">GST Filing Reports (GSTR-1 &amp; GSTR-3B)</h2>
            <p className="mt-1 text-xs text-gray-500">
              Supplier GSTIN: <strong>{storeGstin}</strong> ({storeStateLabel}) · Tax Invoices only (Estimates excluded automatically)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex rounded-lg border border-gray-200 bg-white p-1">
            {[
              { id: 'month', label: 'Month' },
              { id: 'quarter', label: 'Quarter' },
              { id: 'custom', label: 'Custom' },
            ].map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setPeriodMode(mode.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                  periodMode === mode.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {periodMode === 'month' && (
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 outline-none"
            >
              {availableMonths.map((month) => (
                <option key={month} value={month}>
                  {new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', {
                    month: 'long',
                    year: 'numeric',
                  })}
                </option>
              ))}
            </select>
          )}

          {periodMode === 'quarter' && (
            <select
              value={selectedQuarter}
              onChange={(e) => setSelectedQuarter(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 outline-none"
            >
              {availableQuarters.map((q) => (
                <option key={q} value={q}>
                  FY {q.replace('-', ' · ')}
                </option>
              ))}
            </select>
          )}

          {periodMode === 'custom' && (
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={rangeStartDate}
                onChange={(e) => setRangeStartDate(e.target.value)}
                className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-800 outline-none"
              />
              <span className="text-xs text-gray-400">to</span>
              <input
                type="date"
                value={rangeEndDate}
                onChange={(e) => setRangeEndDate(e.target.value)}
                className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-800 outline-none"
              />
            </div>
          )}

          <button
            type="button"
            disabled={reportData.totalInvoices === 0}
            onClick={handleExportWorkbook}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-200 disabled:text-gray-400 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
          >
            <Download size={14} /> Export GST Excel (.xlsx)
          </button>

          <button
            type="button"
            disabled={reportData.totalInvoices === 0}
            onClick={handleExportGstr1Json}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-gray-200 disabled:text-gray-400 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
          >
            <FileJson size={14} /> Export GSTR-1 JSON
          </button>
        </div>
      </section>

      {reportData.excludedEstimatesCount > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          <span className="flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0 text-amber-600" />
            <span>
              <strong>{reportData.excludedEstimatesCount} Estimate(s)</strong> in this period are excluded from GST filing totals so your GSTR-1/3B matches only Tax Invoices.
            </span>
          </span>
          {openPage && (
            <button
              type="button"
              onClick={() => openPage('TodaySales', 'Revenue & Audit')}
              className="inline-flex items-center gap-1 font-semibold underline shrink-0 cursor-pointer"
            >
              View Revenue &amp; Audit <ArrowRight size={13} />
            </button>
          )}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">Tax Invoices</p>
          <p className="mt-3 text-2xl font-bold text-gray-900">{reportData.totalInvoices}</p>
          <p className="mt-1 text-xs text-gray-400">
            B2B: {reportData.b2bRows.length} rows · B2CS: {reportData.b2csRows.length} slabs
          </p>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">Taxable Value</p>
          <p className="mt-3 text-2xl font-bold text-gray-900">{formatInr(reportData.totalTaxable)}</p>
          <p className="mt-1 text-xs text-gray-400">Exempt/0%: {formatInr(reportData.totalExempt)}</p>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">CGST + SGST</p>
          <p className="mt-3 text-2xl font-bold text-indigo-700">
            {formatInr(reportData.totalCgst + reportData.totalSgst)}
          </p>
          <p className="mt-1 text-xs text-gray-400">
            CGST {formatInr(reportData.totalCgst)} · SGST {formatInr(reportData.totalSgst)}
          </p>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">IGST</p>
          <p className="mt-3 text-2xl font-bold text-purple-700">{formatInr(reportData.totalIgst)}</p>
          <p className="mt-1 text-xs text-gray-400">Inter-state supplies</p>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">Total Output Tax</p>
          <p className="mt-3 text-2xl font-bold text-emerald-700">{formatInr(reportData.totalTax)}</p>
          <p className="mt-1 text-xs text-gray-400">Gross: {formatInr(reportData.totalInvoiceValue)}</p>
        </div>
      </div>

      {/* Sub-Report Tabs */}
      <div className="rounded-2xl border border-gray-100 bg-white shadow-[0_2px_12px_rgba(0,0,0,0.04)] overflow-hidden">
        <div className="flex flex-wrap gap-1 border-b border-gray-100 bg-gray-50/70 p-3">
          {[
            { id: 'gstr3b', label: 'GSTR-3B & Rate Slabs', icon: ShieldCheck },
            { id: 'b2b', label: `GSTR-1 B2B (${reportData.b2bRows.length})`, icon: Building2 },
            { id: 'b2c', label: `GSTR-1 B2CS / B2CL (${reportData.b2csRows.length + reportData.b2clRows.length})`, icon: Receipt },
            { id: 'hsn', label: `HSN Summary (${reportData.hsnRows.length})`, icon: Package },
            { id: 'docs', label: 'Documents Issued (Table 13)', icon: FileSpreadsheet },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveReportTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold cursor-pointer transition-colors ${
                  activeReportTab === tab.id
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-gray-600 hover:bg-white hover:text-gray-900'
                }`}
              >
                <Icon size={14} /> {tab.label}
              </button>
            );
          })}
        </div>

        <div className="p-6 overflow-x-auto">
          {activeReportTab === 'gstr3b' && (
            <div className="space-y-6">
              <div>
                <h3 className="text-sm font-bold text-gray-900 mb-3">GSTR-3B Table 3.1 — Outward Supplies</h3>
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50 text-xs uppercase text-gray-500">
                      <th className="p-3">Nature of Supplies</th>
                      <th className="p-3 text-right">Taxable Value</th>
                      <th className="p-3 text-right">IGST</th>
                      <th className="p-3 text-right">CGST</th>
                      <th className="p-3 text-right">SGST</th>
                      <th className="p-3 text-right">Total Tax</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    <tr>
                      <td className="p-3 font-medium text-gray-800">
                        (a) Outward taxable supplies (other than zero rated, nil rated &amp; exempted)
                      </td>
                      <td className="p-3 text-right font-semibold">{formatInr(reportData.totalTaxable)}</td>
                      <td className="p-3 text-right">{formatInr(reportData.totalIgst)}</td>
                      <td className="p-3 text-right">{formatInr(reportData.totalCgst)}</td>
                      <td className="p-3 text-right">{formatInr(reportData.totalSgst)}</td>
                      <td className="p-3 text-right font-bold text-indigo-700">{formatInr(reportData.totalTax)}</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-gray-800">
                        (c) Other outward supplies (Nil rated, exempted / 0% GST)
                      </td>
                      <td className="p-3 text-right font-semibold">{formatInr(reportData.totalExempt)}</td>
                      <td className="p-3 text-right">₹0.00</td>
                      <td className="p-3 text-right">₹0.00</td>
                      <td className="p-3 text-right">₹0.00</td>
                      <td className="p-3 text-right font-bold">₹0.00</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div>
                <h3 className="text-sm font-bold text-gray-900 mb-3">Rate-Wise GST Slab Summary</h3>
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50 text-xs uppercase text-gray-500">
                      <th className="p-3">GST Slab</th>
                      <th className="p-3 text-center">Invoices</th>
                      <th className="p-3 text-right">Taxable Value</th>
                      <th className="p-3 text-right">CGST</th>
                      <th className="p-3 text-right">SGST</th>
                      <th className="p-3 text-right">IGST</th>
                      <th className="p-3 text-right">Total Tax</th>
                      <th className="p-3 text-right">Gross Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {reportData.slabs.length === 0 ? (
                      <tr>
                        <td colSpan="8" className="p-8 text-center text-gray-400">
                          No tax invoices recorded in this period.
                        </td>
                      </tr>
                    ) : (
                      reportData.slabs.map((slab) => (
                        <tr key={slab.rate}>
                          <td className="p-3 font-bold text-indigo-700">{slab.rate}%</td>
                          <td className="p-3 text-center">{slab.invoiceCount}</td>
                          <td className="p-3 text-right">{formatInr(slab.taxableAmount)}</td>
                          <td className="p-3 text-right">{formatInr(slab.cgst)}</td>
                          <td className="p-3 text-right">{formatInr(slab.sgst)}</td>
                          <td className="p-3 text-right">{formatInr(slab.igst)}</td>
                          <td className="p-3 text-right font-semibold text-purple-700">{formatInr(slab.totalTax)}</td>
                          <td className="p-3 text-right font-bold">{formatInr(slab.grossAmount)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeReportTab === 'b2b' && (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50 text-xs uppercase text-gray-500">
                  <th className="p-3">Buyer GSTIN</th>
                  <th className="p-3">Receiver Name</th>
                  <th className="p-3">Invoice No</th>
                  <th className="p-3">Date</th>
                  <th className="p-3">Place of Supply</th>
                  <th className="p-3 text-center">Rate</th>
                  <th className="p-3 text-right">Taxable Value</th>
                  <th className="p-3 text-right">CGST</th>
                  <th className="p-3 text-right">SGST</th>
                  <th className="p-3 text-right">IGST</th>
                  <th className="p-3 text-right">Invoice Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {reportData.b2bRows.length === 0 ? (
                  <tr>
                    <td colSpan="11" className="p-8 text-center text-gray-400">
                      No B2B invoices (with 15-character Customer GSTIN) in this period.
                    </td>
                  </tr>
                ) : (
                  reportData.b2bRows.map((row, idx) => (
                    <tr key={`${row.invoiceNo}-${row.rate}-${idx}`}>
                      <td className="p-3 font-mono text-xs font-bold text-indigo-700">{row.customerGstin}</td>
                      <td className="p-3 font-medium">{row.customerName}</td>
                      <td className="p-3 font-semibold">{row.invoiceNo}</td>
                      <td className="p-3 text-xs text-gray-500">{row.invoiceDate}</td>
                      <td className="p-3 text-xs">{row.placeOfSupply}</td>
                      <td className="p-3 text-center">{row.rate}%</td>
                      <td className="p-3 text-right">{formatInr(row.taxableValue)}</td>
                      <td className="p-3 text-right">{formatInr(row.cgst)}</td>
                      <td className="p-3 text-right">{formatInr(row.sgst)}</td>
                      <td className="p-3 text-right">{formatInr(row.igst)}</td>
                      <td className="p-3 text-right font-bold">{formatInr(row.invoiceValue)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeReportTab === 'b2c' && (
            <div className="space-y-6">
              <div>
                <h3 className="text-sm font-bold text-gray-900 mb-3">GSTR-1 B2CS — Small Unregistered Supplies</h3>
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50 text-xs uppercase text-gray-500">
                      <th className="p-3">Type</th>
                      <th className="p-3">Place of Supply</th>
                      <th className="p-3 text-center">GST Rate</th>
                      <th className="p-3 text-right">Taxable Value</th>
                      <th className="p-3 text-right">CGST</th>
                      <th className="p-3 text-right">SGST</th>
                      <th className="p-3 text-right">IGST</th>
                      <th className="p-3 text-right">Total Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {reportData.b2csRows.length === 0 ? (
                      <tr>
                        <td colSpan="8" className="p-8 text-center text-gray-400">
                          No B2CS supplies in this period.
                        </td>
                      </tr>
                    ) : (
                      reportData.b2csRows.map((row, idx) => (
                        <tr key={`${row.placeOfSupply}-${row.rate}-${idx}`}>
                          <td className="p-3 text-xs font-semibold text-gray-600">{row.supplyType}</td>
                          <td className="p-3 font-medium">{row.placeOfSupply}</td>
                          <td className="p-3 text-center font-semibold text-indigo-700">{row.rate}%</td>
                          <td className="p-3 text-right">{formatInr(row.taxableValue)}</td>
                          <td className="p-3 text-right">{formatInr(row.cgst)}</td>
                          <td className="p-3 text-right">{formatInr(row.sgst)}</td>
                          <td className="p-3 text-right">{formatInr(row.igst)}</td>
                          <td className="p-3 text-right font-bold">{formatInr(row.totalValue)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {reportData.b2clRows.length > 0 && (
                <div>
                  <h3 className="text-sm font-bold text-gray-900 mb-3">GSTR-1 B2CL — Large Inter-State (&gt; ₹2,50,000)</h3>
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-gray-100 bg-gray-50 text-xs uppercase text-gray-500">
                        <th className="p-3">Invoice No</th>
                        <th className="p-3">Date</th>
                        <th className="p-3">Place of Supply</th>
                        <th className="p-3 text-center">Rate</th>
                        <th className="p-3 text-right">Taxable Value</th>
                        <th className="p-3 text-right">IGST</th>
                        <th className="p-3 text-right">Invoice Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {reportData.b2clRows.map((row, idx) => (
                        <tr key={`${row.invoiceNo}-${idx}`}>
                          <td className="p-3 font-semibold">{row.invoiceNo}</td>
                          <td className="p-3 text-xs text-gray-500">{row.invoiceDate}</td>
                          <td className="p-3">{row.placeOfSupply}</td>
                          <td className="p-3 text-center">{row.rate}%</td>
                          <td className="p-3 text-right">{formatInr(row.taxableValue)}</td>
                          <td className="p-3 text-right">{formatInr(row.igst)}</td>
                          <td className="p-3 text-right font-bold">{formatInr(row.invoiceValue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeReportTab === 'hsn' && (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50 text-xs uppercase text-gray-500">
                  <th className="p-3">HSN / SAC</th>
                  <th className="p-3">Description</th>
                  <th className="p-3">UQC</th>
                  <th className="p-3 text-right">Total Qty</th>
                  <th className="p-3 text-center">GST %</th>
                  <th className="p-3 text-right">Taxable Value</th>
                  <th className="p-3 text-right">CGST</th>
                  <th className="p-3 text-right">SGST</th>
                  <th className="p-3 text-right">IGST</th>
                  <th className="p-3 text-right">Total Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {reportData.hsnRows.length === 0 ? (
                  <tr>
                    <td colSpan="10" className="p-8 text-center text-gray-400">
                      No item-level HSN lines recorded in this period.
                    </td>
                  </tr>
                ) : (
                  reportData.hsnRows.map((row, idx) => (
                    <tr key={`${row.hsnCode}-${row.rate}-${idx}`}>
                      <td className="p-3 font-mono text-xs font-bold text-indigo-700">{row.hsnCode}</td>
                      <td className="p-3">{row.description}</td>
                      <td className="p-3 text-xs text-gray-500">{row.uqc}</td>
                      <td className="p-3 text-right">{row.totalQty}</td>
                      <td className="p-3 text-center">{row.rate}%</td>
                      <td className="p-3 text-right">{formatInr(row.taxableValue)}</td>
                      <td className="p-3 text-right">{formatInr(row.cgst)}</td>
                      <td className="p-3 text-right">{formatInr(row.sgst)}</td>
                      <td className="p-3 text-right">{formatInr(row.igst)}</td>
                      <td className="p-3 text-right font-bold">{formatInr(row.totalValue)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeReportTab === 'docs' && (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50 text-xs uppercase text-gray-500">
                  <th className="p-3">Nature of Document</th>
                  <th className="p-3">Sr. No. From</th>
                  <th className="p-3">Sr. No. To</th>
                  <th className="p-3 text-center">Total Issued</th>
                  <th className="p-3 text-center">Cancelled</th>
                  <th className="p-3 text-center">Net Issued</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="p-3 font-medium">{reportData.docSummary.natureOfDocument}</td>
                  <td className="p-3 font-mono text-xs">{reportData.docSummary.srNoFrom}</td>
                  <td className="p-3 font-mono text-xs">{reportData.docSummary.srNoTo}</td>
                  <td className="p-3 text-center font-semibold">{reportData.docSummary.totalIssued}</td>
                  <td className="p-3 text-center">{reportData.docSummary.cancelled}</td>
                  <td className="p-3 text-center font-bold text-emerald-700">{reportData.docSummary.netIssued}</td>
                </tr>
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
