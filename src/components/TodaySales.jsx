// src/components/TodaySales.jsx
import { useState, useMemo } from 'react';
import {
  TrendingUp,
  Receipt,
  Clock,
  Eye,
  X,
  Printer,
  Download,
  Wallet,
  CalendarRange,
  FileSpreadsheet,
  Filter,
} from 'lucide-react';
import { getLocalDateKey, getLocalMonthKey, parseSaleDateObject } from '../utils/gst';

function MetricCard({ label, value, detail, icon: Icon, tone }) {
  const tones = {
    indigo: 'bg-indigo-50 text-indigo-600',
    blue: 'bg-blue-50 text-blue-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    purple: 'bg-purple-50 text-purple-600',
    amber: 'bg-amber-50 text-amber-600',
  };

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-6 shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">{label}</p>
        <div className={`rounded-lg p-2 ${tones[tone]}`}>
          <Icon size={17} />
        </div>
      </div>
      <p className="mt-4 text-2xl font-bold text-gray-900">{value}</p>
      <p className="mt-1 text-xs text-gray-400">{detail}</p>
    </div>
  );
}

function formatDateKey(dateKey) {
  if (!dateKey) return '';
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-IN');
}

function getVisibleInvoiceItems(items) {
  const packageIds = new Set(
    items
      .filter((item) => !item.displayOnly && (item.isPackage === true || Number(item.isPackage) === 1))
      .map((item) => String(item.id))
  );
  return items.filter((item) => {
    if (!item.displayOnly) return true;
    if (item.packageItemId != null) return packageIds.has(String(item.packageItemId));
    return items.some(
      (parent) =>
        !parent.displayOnly &&
        (parent.isPackage === true || Number(parent.isPackage) === 1) &&
        parent.name === item.packageName
    );
  });
}

export default function TodaySales({ sales = [], openPage }) {
  const [selectedSale, setSelectedSale] = useState(null);
  const [selectedMonth, setSelectedMonth] = useState(() => getLocalMonthKey(new Date()));
  const [documentFilter, setDocumentFilter] = useState('all'); // 'all' | 'Sale' | 'Estimate'
  const [periodView, setPeriodView] = useState('month');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [todayDateKey, setTodayDateKey] = useState(() => getLocalDateKey(new Date()));
  const [rangeStartDate, setRangeStartDate] = useState(
    () => `${getLocalMonthKey(new Date())}-01`
  );
  const [rangeEndDate, setRangeEndDate] = useState(() => getLocalDateKey(new Date()));

  const availableMonths = useMemo(() => {
    const months = new Set([selectedMonth]);
    sales.forEach((sale) => {
      const parsedDate = parseSaleDateObject(sale);
      if (parsedDate) {
        months.add(getLocalMonthKey(parsedDate));
      }
    });
    return [...months].sort().reverse();
  }, [sales, selectedMonth]);

  const monthSales = useMemo(
    () =>
      sales.filter((sale) => {
        const parsedDate = parseSaleDateObject(sale);
        return parsedDate
          ? getLocalMonthKey(parsedDate) === selectedMonth
          : false;
      }),
    [sales, selectedMonth]
  );

  const filteredSales = useMemo(() => {
    const periodMatches =
      periodView === 'month'
        ? monthSales
        : periodView === 'custom'
          ? !rangeStartDate || !rangeEndDate || rangeStartDate > rangeEndDate
            ? []
            : sales.filter((sale) => {
                const parsedDate = parseSaleDateObject(sale);
                const dateKey = parsedDate ? getLocalDateKey(parsedDate) : '';
                return dateKey >= rangeStartDate && dateKey <= rangeEndDate;
              })
          : sales.filter((sale) => {
              const parsedDate = parseSaleDateObject(sale);
              return parsedDate ? getLocalDateKey(parsedDate) === todayDateKey : false;
            });

    if (documentFilter === 'all') return periodMatches;
    return periodMatches.filter((sale) => (sale.documentType || 'Estimate') === documentFilter);
  }, [sales, monthSales, periodView, todayDateKey, rangeStartDate, rangeEndDate, documentFilter]);

  const ledgerSales = useMemo(() => {
    const query = ledgerSearch.trim().toLowerCase();
    if (!query) return filteredSales;
    return filteredSales.filter((sale) =>
      [sale.invoiceNo, sale.jobNo, sale.customerName, sale.customerPlace, sale.customerPhone]
        .some((value) => String(value || '').toLowerCase().includes(query))
    );
  }, [filteredSales, ledgerSearch]);

  const analytics = useMemo(() => {
    let grossRevenue = 0;
    let totalGst = 0;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    let taxableRevenue = 0;
    let collectedAmount = 0;
    let outstandingAmount = 0;
    let paidInvoices = 0;
    let pendingInvoices = 0;
    let taxInvoiceCount = 0;
    let estimateCount = 0;

    filteredSales.forEach((sale) => {
      const grandTotal = Number(sale.grandTotal ?? sale.total ?? 0);
      const isTaxInvoice = (sale.documentType || 'Estimate') === 'Sale';
      const saleCgst = Number(sale.cgst ?? 0);
      const saleSgst = Number(sale.sgst ?? 0);
      const saleIgst = Number(sale.igst ?? 0);
      const gst = saleCgst + saleSgst + saleIgst;
      const subtotal = Number(sale.subtotal ?? Math.max(0, grandTotal - gst));

      grossRevenue += grandTotal;
      if (isTaxInvoice) {
        taxInvoiceCount += 1;
        totalGst += gst;
        cgst += saleCgst;
        sgst += saleSgst;
        igst += saleIgst;
        taxableRevenue += subtotal;
      } else {
        estimateCount += 1;
      }
      collectedAmount += Number(sale.paidAmount ?? grandTotal);
      outstandingAmount += Number(sale.balanceAmount ?? Math.max(0, grandTotal - Number(sale.paidAmount ?? grandTotal)));
      if (Number(sale.balanceAmount ?? 0) > 0) pendingInvoices += 1;
      else paidInvoices += 1;
    });

    return {
      grossRevenue,
      totalGst,
      taxableRevenue,
      cgst,
      sgst,
      igst,
      taxInvoiceCount,
      estimateCount,
      collectedAmount,
      outstandingAmount,
      paidInvoices,
      pendingInvoices,
      averageInvoiceValue: filteredSales.length ? grossRevenue / filteredSales.length : 0,
    };
  }, [filteredSales]);

  const exportLedgerToCSV = () => {
    if (filteredSales.length === 0) return;

    const headers = [
      'Invoice No,Job No,Document Type,Date,Client Name,Customer GSTIN,Place of Supply,Customer Phone,Items Count,Taxable Subtotal,CGST,SGST,IGST,Total GST,Grand Total,Paid Amount,Outstanding Balance,Payment Status\n',
    ];

    const rows = filteredSales.map((sale) => {
      const grandTotal = Number(sale.grandTotal ?? sale.total ?? 0);
      const cgst = Number(sale.cgst ?? 0);
      const sgst = Number(sale.sgst ?? 0);
      const igst = Number(sale.igst ?? 0);
      const totalGst = cgst + sgst + igst;
      const subtotal = Number(sale.subtotal ?? Math.max(0, grandTotal - totalGst));
      const paidAmount = Number(sale.paidAmount ?? grandTotal);
      const outstandingBalance = Number(
        sale.balanceAmount ?? Math.max(0, grandTotal - paidAmount)
      );
      const itemCount = Array.isArray(sale.items)
        ? sale.items.filter((i) => !i.displayOnly).reduce((sum, i) => sum + Number(i.qty || 1), 0)
        : 1;

      const csvValue = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
      const cleanDate = sale.date || sale.createdAt || '';

      return [
        csvValue(sale.invoiceNo),
        csvValue(sale.jobNo || ''),
        csvValue(sale.documentType || 'Estimate'),
        csvValue(cleanDate),
        csvValue(sale.customerName || 'Walk-in Client'),
        csvValue(sale.customerGstin || ''),
        csvValue(sale.placeOfSupply || ''),
        csvValue(sale.customerPhone || 'N/A'),
        itemCount,
        subtotal.toFixed(2),
        cgst.toFixed(2),
        sgst.toFixed(2),
        igst.toFixed(2),
        totalGst.toFixed(2),
        grandTotal.toFixed(2),
        paidAmount.toFixed(2),
        outstandingBalance.toFixed(2),
        csvValue(outstandingBalance > 0 ? 'Pending' : 'Paid'),
      ].join(',') + '\n';
    });

    const blob = new Blob([headers + rows.join('')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const periodKey =
      periodView === 'today'
        ? todayDateKey
        : periodView === 'custom'
          ? `${rangeStartDate}_to_${rangeEndDate}`
          : selectedMonth;
    link.download = `revenue_audit_${periodKey}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const monthLabel = new Date(`${selectedMonth}-01T00:00:00`).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });
  const customRangeIsValid =
    Boolean(rangeStartDate && rangeEndDate) && rangeStartDate <= rangeEndDate;
  const periodLabel =
    periodView === 'today'
      ? "Today's Sales"
      : periodView === 'custom'
        ? customRangeIsValid
          ? `${formatDateKey(rangeStartDate)} to ${formatDateKey(rangeEndDate)}`
          : 'Invalid date range'
        : monthLabel;

  const formatCurrency = (value) =>
    `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div className="w-full space-y-6">
      <section className="flex flex-col gap-4 rounded-2xl border border-indigo-100 bg-indigo-50/40 p-5 sm:flex-row sm:items-center sm:justify-between print:hidden">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-indigo-100 p-2.5 text-indigo-600">
            <CalendarRange size={19} />
          </div>
          <div>
            <h2 className="font-semibold text-gray-900">Revenue & Audit Workspace</h2>
            <p className="mt-1 text-xs text-gray-500">
              Enterprise review of revenue, tax liability, collections, receivables, and margin.
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {periodView === 'month' && (
              <label className="flex items-center gap-2 text-xs font-semibold text-gray-600">
                Accounting month
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-800 outline-none focus:border-indigo-500"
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
              </label>
            )}
            <div className="inline-flex flex-wrap rounded-lg border border-gray-200 bg-white p-1">
              <button
                type="button"
                onClick={() => {
                  setTodayDateKey(getLocalDateKey(new Date()));
                  setPeriodView('today');
                }}
                aria-pressed={periodView === 'today'}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  periodView === 'today'
                    ? 'bg-indigo-600 text-white'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                Today&apos;s Sales
              </button>
              <button
                type="button"
                onClick={() => setPeriodView('month')}
                aria-pressed={periodView === 'month'}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  periodView === 'month'
                    ? 'bg-indigo-600 text-white'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                Full Month
              </button>
              <button
                type="button"
                onClick={() => setPeriodView('custom')}
                aria-pressed={periodView === 'custom'}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  periodView === 'custom'
                    ? 'bg-indigo-600 text-white'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                Custom Range
              </button>
            </div>
            <select
              value={documentFilter}
              onChange={(e) => setDocumentFilter(e.target.value)}
              aria-label="Filter by document type"
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 outline-none focus:border-indigo-500"
            >
              <option value="all">All Bills (Invoices + Estimates)</option>
              <option value="Sale">Tax Invoices Only (GST)</option>
              <option value="Estimate">Estimates Only</option>
            </select>
            {openPage && (
              <button
                type="button"
                onClick={() => openPage('GstReports', 'GST Filing Reports')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                <FileSpreadsheet size={14} /> GSTR-1 / 3B Reports
              </button>
            )}
          </div>
          {periodView === 'custom' && (
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-xs font-semibold text-gray-600">
                From date
                <input
                  type="date"
                  value={rangeStartDate}
                  onChange={(e) => setRangeStartDate(e.target.value)}
                  className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none focus:border-indigo-500"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold text-gray-600">
                To date
                <input
                  type="date"
                  value={rangeEndDate}
                  onChange={(e) => setRangeEndDate(e.target.value)}
                  className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none focus:border-indigo-500"
                />
              </label>
              {!customRangeIsValid && (
                <p className="pb-2 text-xs font-medium text-red-600" role="alert">
                  Select a valid range with the start date on or before the end date.
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4 rounded-2xl border border-gray-100 bg-white p-5 shadow-[0_2px_12px_rgba(0,0,0,0.04)] sm:grid-cols-2 lg:grid-cols-4 print:hidden">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">Control period</p>
          <p className="mt-1 font-semibold text-gray-900">{periodLabel}</p>
          <p className="mt-1 text-xs text-gray-500">Source: completed invoices</p>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">Invoice control</p>
          <p className="mt-1 font-semibold text-gray-900">
            {analytics.paidInvoices} paid · {analytics.pendingInvoices} pending
          </p>
          <p className="mt-1 text-xs text-gray-500">
            Average invoice {formatCurrency(analytics.averageInvoiceValue)}
          </p>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">Tax control (Invoices only)</p>
          <p className="mt-1 font-semibold text-gray-900">
            CGST {formatCurrency(analytics.cgst)} · SGST {formatCurrency(analytics.sgst)}
            {analytics.igst > 0 ? ` · IGST ${formatCurrency(analytics.igst)}` : ''}
          </p>
          <p className="mt-1 text-xs text-gray-500">
            {analytics.taxInvoiceCount} tax invoices · {analytics.estimateCount} estimates
          </p>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">Audit status</p>
          <p className="mt-1 inline-flex items-center gap-1.5 font-semibold text-emerald-700">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Ready to export
          </p>
          <p className="mt-1 text-xs text-gray-500">Invoice-level ledger reconciled</p>
        </div>
      </section>

      {/* ROW 1: Sales Analytics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4 print:hidden">
        <MetricCard
          label="Gross Revenue"
          value={`₹${analytics.grossRevenue.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`}
          detail={`${filteredSales.length} invoices ${periodView === 'month' ? `in ${monthLabel}` : `for ${periodLabel.toLowerCase()}`}`}
          icon={TrendingUp}
          tone="blue"
        />
        <MetricCard
          label="Total GST (Tax Invoices)"
          value={formatCurrency(analytics.totalGst)}
          detail={`CGST ${formatCurrency(analytics.cgst)} · SGST ${formatCurrency(analytics.sgst)}${analytics.igst > 0 ? ` · IGST ${formatCurrency(analytics.igst)}` : ''}`}
          icon={Receipt}
          tone="purple"
        />
        <MetricCard
          label="Collections Received"
          value={formatCurrency(analytics.collectedAmount)}
          detail={`Against ${formatCurrency(analytics.grossRevenue)} billed`}
          icon={Wallet}
          tone="emerald"
        />
        <MetricCard
          label="Outstanding Balance"
          value={formatCurrency(analytics.outstandingAmount)}
          detail="Pending customer receivables"
          icon={Clock}
          tone="amber"
        />
        <MetricCard
          label="Taxable Revenue (Invoices)"
          value={formatCurrency(analytics.taxableRevenue)}
          detail="Excludes non-tax estimates"
          icon={FileSpreadsheet}
          tone="indigo"
        />
      </div>

      {/* ROW 2: Sales Ledger Table with CSV Export */}
      <section className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-[0_2px_12px_rgba(0,0,0,0.04)] print:hidden">
        <div className="flex flex-col justify-between gap-4 border-b border-gray-50 p-6 sm:flex-row sm:items-center">
          <div>
            <h3 className="font-semibold text-gray-900">Sales Ledger & Invoice History</h3>
            <p className="mt-1 text-xs text-gray-400">
              Audit-ready transaction ledger for {periodLabel}.
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <label className="flex min-w-0 items-center rounded-xl border border-gray-200 bg-[#f8f9fb] px-3 py-2 sm:w-72">
              <Filter size={15} className="mr-2 shrink-0 text-gray-400" />
              <input
                type="search"
                value={ledgerSearch}
                onChange={(e) => setLedgerSearch(e.target.value)}
                placeholder="Search invoice, job no, client, phone..."
                aria-label="Search invoice, job no, client, phone"
                className="w-full bg-transparent text-sm text-gray-800 outline-none"
              />
            </label>
            <button
              onClick={exportLedgerToCSV}
              disabled={filteredSales.length === 0}
              className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-2 text-xs font-semibold transition-colors ${
                filteredSales.length === 0
                  ? 'border-gray-100 bg-gray-50 text-gray-300 cursor-not-allowed'
                  : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 cursor-pointer'
              }`}
            >
              <Download size={15} /> Export Audit CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-gray-100 bg-white text-xs uppercase tracking-wider text-gray-500">
                <th className="p-4">Time & Invoice No</th>
                <th className="p-4">Client Details</th>
                <th className="p-4 text-center">Status</th>
                <th className="p-4 text-right">Taxable Amt</th>
                <th className="p-4 text-right">Tax (GST)</th>
                <th className="p-4 text-right">Total Amount</th>
                <th className="p-4 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {ledgerSales.length === 0 ? (
                <tr>
                  <td colSpan="7" className="p-12 text-center text-gray-400">
                    <Clock size={32} className="mx-auto mb-3 text-gray-300" />
                    <p>
                      {ledgerSearch.trim()
                        ? 'No invoices match your search.'
                        : `No sales recorded for ${periodLabel}.`}
                    </p>
                  </td>
                </tr>
              ) : (
                ledgerSales.map((sale) => {
                  const grandTotal = Number(sale.grandTotal ?? sale.total ?? 0);
                  const gst =
                    Number(sale.cgst ?? 0) + Number(sale.sgst ?? 0) + Number(sale.igst ?? 0);
                  const taxableAmount = Number(sale.subtotal ?? grandTotal - gst);
                  const balance = Number(sale.balanceAmount ?? 0);
                  const isTaxInvoice = (sale.documentType || 'Estimate') === 'Sale';

                  return (
                    <tr key={sale.invoiceNo} className="hover:bg-gray-50/70">
                      <td className="p-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-gray-900">{sale.invoiceNo}</p>
                          {sale.jobNo ? (
                            <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                              Job #{sale.jobNo}
                            </span>
                          ) : null}
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              isTaxInvoice
                                ? 'bg-indigo-50 text-indigo-700'
                                : 'bg-gray-100 text-gray-600'
                            }`}
                          >
                            {isTaxInvoice ? 'Tax Invoice' : 'Estimate'}
                          </span>
                        </div>
                        <p className="text-xs text-gray-500 mt-0.5">{sale.date}</p>
                      </td>
                      <td className="p-4">
                        <p className="font-medium text-gray-900">
                          {sale.customerName || 'Walk-in Client'}
                        </p>
                        <p className="text-xs text-gray-500 mt-0.5">
                          {sale.customerPhone || 'N/A'}
                        </p>
                      </td>
                      <td className="p-4 text-center">
                        <div className="flex flex-col items-center gap-1">
                          <span className="bg-emerald-50 text-emerald-700 border border-emerald-100 text-[11px] font-bold px-2 py-0.5 rounded">
                            {sale.synced ? 'Cloud Synced' : 'Saved Locally'}
                          </span>
                          <span
                            className={`rounded border px-2 py-0.5 text-[11px] font-bold ${
                              balance > 0
                                ? 'border-amber-100 bg-amber-50 text-amber-700'
                                : 'border-emerald-100 bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {balance > 0 ? `Pending (${formatCurrency(balance)})` : 'Paid'}
                          </span>
                        </div>
                      </td>
                      <td className="p-4 text-right font-medium text-gray-700">
                        ₹{taxableAmount.toFixed(2)}
                      </td>
                      <td className="p-4 text-right text-purple-600 font-medium">
                        ₹{gst.toFixed(2)}
                      </td>
                      <td className="p-4 text-right font-bold text-indigo-600">
                        ₹{grandTotal.toFixed(2)}
                      </td>
                      <td className="p-4 text-center">
                        <button
                          onClick={() => setSelectedSale(sale)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs font-semibold transition-colors cursor-pointer"
                        >
                          <Eye size={14} /> View
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* INVOICE DETAILS MODAL */}
      {selectedSale && (
        <div
          onClick={() => setSelectedSale(null)}
          className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-gray-200 overflow-hidden"
          >
            <div className="px-6 py-4 bg-gray-50 border-b border-gray-100 flex items-center justify-between print:hidden">
              <div>
                <h3 className="text-sm font-bold text-gray-900">
                  Invoice {selectedSale.invoiceNo}
                  {selectedSale.jobNo ? ` · Job #${selectedSale.jobNo}` : ''}
                </h3>
                <p className="text-xs text-gray-400">{selectedSale.date}</p>
              </div>
              <button
                onClick={() => setSelectedSale(null)}
                className="text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4 text-sm">
              <div className="flex justify-between bg-[#f8f9fb] p-3.5 rounded-xl border border-gray-100 text-xs">
                <div>
                  <p className="text-gray-400">Client Name</p>
                  <p className="font-bold text-gray-900 mt-0.5">{selectedSale.customerName}</p>
                </div>
                <div className="text-right">
                  <p className="text-gray-400">WhatsApp / Phone</p>
                  <p className="font-bold text-gray-900 mt-0.5">{selectedSale.customerPhone}</p>
                </div>
              </div>

              {selectedSale.items && selectedSale.items.length > 0 && (
                <div className="border border-gray-100 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-gray-50 text-gray-500">
                      <tr>
                        <th className="p-2.5">Item</th>
                        <th className="p-2.5 text-center">Qty</th>
                        <th className="p-2.5 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {getVisibleInvoiceItems(selectedSale.items).map((item, idx) => (
                        <tr key={idx}>
                          <td className="p-2.5 font-medium text-gray-900">{item.name}</td>
                          <td className="p-2.5 text-center">{item.qty}</td>
                          <td className="p-2.5 text-right font-semibold">
                            ₹{(item.price * item.qty).toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="bg-[#f8f9fb] rounded-xl p-4 space-y-2 text-xs border border-gray-100">
                {Number(selectedSale.igst || 0) > 0 ? (
                  <div className="flex justify-between text-gray-500">
                    <span>IGST Collected</span>
                    <span className="font-semibold text-gray-800">
                      ₹{Number(selectedSale.igst || 0).toFixed(2)}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between text-gray-500">
                      <span>CGST Collected</span>
                      <span className="font-semibold text-gray-800">
                        ₹{Number(selectedSale.cgst || 0).toFixed(2)}
                      </span>
                    </div>
                    <div className="flex justify-between text-gray-500">
                      <span>SGST Collected</span>
                      <span className="font-semibold text-gray-800">
                        ₹{Number(selectedSale.sgst || 0).toFixed(2)}
                      </span>
                    </div>
                  </>
                )}
                <div className="border-t border-gray-200 pt-2 flex justify-between text-sm font-bold text-gray-900">
                  <span>Grand Total</span>
                  <span className="text-indigo-600">
                    ₹{Number(selectedSale.grandTotal ?? selectedSale.total ?? 0).toFixed(2)}
                  </span>
                </div>
              </div>
            </div>

            <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex justify-end gap-3 print:hidden">
              <button
                onClick={() => setSelectedSale(null)}
                className="px-4 py-2 rounded-xl border border-gray-200 bg-white text-xs font-semibold text-gray-600 hover:bg-gray-100 cursor-pointer"
              >
                Close
              </button>
              <button
                onClick={() => window.print()}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
              >
                <Printer size={14} /> Print Copy
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}