// src/components/Dashboard.jsx
import { useState } from 'react';
import {
  CheckCircle2,
  ChartNoAxesCombined,
  ReceiptText,
  BadgeIndianRupee,
  Clock,
  BookOpen,
  Edit3,
  Mail,
  Phone,
  ShieldCheck,
  MapPin,
  TrendingUp,
  Receipt,
  Building2,
  X,
  FileSpreadsheet,
  AlertTriangle,
  RefreshCw,
  CloudUpload,
} from 'lucide-react';
import {
  INDIAN_GST_STATES,
  COMMON_GST_RATES,
  extractStateFromGstin,
  formatStateLabel,
  isValidGstin,
  normalizeGstin,
  normalizeGstRate,
} from '../utils/gst';

const tracksStock = (item) => item.stockTracked !== false && item.stockTracked !== 0;

function MetricCard({ label, value, detail, icon: Icon, tone }) {
  const tones = {
    indigo: 'bg-indigo-50 text-indigo-600',
    blue: 'bg-blue-50 text-blue-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    purple: 'bg-purple-50 text-purple-600',
    red: 'bg-red-50 text-red-600',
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

export default function Dashboard({
  openPage,
  items = [],
  sales = [],
  businessInfo = {},
  setBusinessInfo,
  onSaveBusinessInfo,
  backupStatus = null,
  isBackingUp = false,
  onBackupNow,
}) {
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [draftStateCode, setDraftStateCode] = useState(businessInfo.stateCode || '33');
  const [draftDefaultGstRate, setDraftDefaultGstRate] = useState(
    String(businessInfo.defaultGstRate ?? 18)
  );

  const cardStyle =
    'rounded-2xl border border-gray-100 bg-white p-6 shadow-[0_2px_12px_rgba(0,0,0,0.04)]';

  // --- Dynamic Calculations ---
  const taxInvoices = sales.filter((sale) => (sale.documentType || 'Estimate') === 'Sale');
  const todayRevenue = sales.reduce((sum, sale) => sum + (sale.grandTotal || sale.total || 0), 0);
  const totalSalesCount = sales.length;

  const cgstCollected = taxInvoices.reduce((sum, sale) => sum + Number(sale.cgst || 0), 0);
  const sgstCollected = taxInvoices.reduce((sum, sale) => sum + Number(sale.sgst || 0), 0);
  const igstCollected = taxInvoices.reduce((sum, sale) => sum + Number(sale.igst || 0), 0);
  const totalGst = cgstCollected + sgstCollected + igstCollected;

  const lowStockAlerts = items.filter(
    (item) => tracksStock(item) && item.stock <= item.minStock
  );
  const recentSales = sales.slice(0, 3);

  const [fiscalYear] = useState(() => {
    const now = new Date();
    const fyStart = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    return `April ${fyStart} - March ${fyStart + 1}`;
  });

  const openProfileEditor = () => {
    setProfileError('');
    setDraftStateCode(String(businessInfo.stateCode || '33').padStart(2, '0'));
    setDraftDefaultGstRate(String(businessInfo.defaultGstRate ?? 18));
    setIsEditingProfile(true);
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setProfileError('');
    const form = new FormData(e.currentTarget);
    const gstin = normalizeGstin(form.get('gstin'));
    if (!isValidGstin(gstin)) {
      setProfileError('Enter a valid 15-character GSTIN (e.g. 33ABEFP8960D1Z7).');
      return;
    }

    const stateCode = String(form.get('stateCode') || draftStateCode || '33').padStart(2, '0');
    const matchedState = INDIAN_GST_STATES.find((state) => state.code === stateCode);
    const nextProfile = {
      businessName: String(form.get('businessName')).trim(),
      email: String(form.get('email')).trim(),
      phone: String(form.get('phone')).trim(),
      supportPhone: String(form.get('supportPhone')).trim(),
      gstin,
      stateCode,
      stateName: matchedState?.name || businessInfo.stateName || 'Tamil Nadu',
      address: String(form.get('address')).trim(),
      upiId: String(form.get('upiId')).trim(),
      terminalId: String(form.get('terminalId')).trim().toUpperCase(),
      defaultGstRate: normalizeGstRate(draftDefaultGstRate, 18),
      bankName: String(form.get('bankName') || '').trim(),
      bankAccountNo: String(form.get('bankAccountNo') || '').trim(),
      bankIfsc: String(form.get('bankIfsc') || '').trim().toUpperCase(),
      invoiceTerms: String(form.get('invoiceTerms') || '').trim(),
    };

    setIsSavingProfile(true);
    try {
      if (onSaveBusinessInfo) {
        await onSaveBusinessInfo(nextProfile);
      } else if (setBusinessInfo) {
        setBusinessInfo(nextProfile);
      }
      setIsEditingProfile(false);
      setSavedBanner(true);
      setTimeout(() => setSavedBanner(false), 3000);
    } catch (err) {
      setProfileError(err.message || 'Unable to save Business & GST settings.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  return (
    <div className="w-full space-y-6">
      {savedBanner && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-6 py-3.5 text-xs font-semibold text-emerald-700 flex items-center gap-2">
          <CheckCircle2 size={16} /> Business & GST Details updated! All new invoices will use this information.
        </div>
      )}

      {backupStatus?.hasWarning && (
        <div
          role="alert"
          className={`rounded-2xl border px-5 py-3.5 text-xs font-semibold flex flex-wrap items-center justify-between gap-3 ${
            backupStatus.lastError
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle size={16} className="shrink-0" />
            <span>
              {backupStatus.lastError
                ? `Last Google Drive backup failed: ${backupStatus.lastError}`
                : backupStatus.pendingPdfCount > 0
                  ? `${backupStatus.pendingPdfCount} bill PDF(s) are saved locally and waiting to upload to Google Drive.`
                  : 'Last Google Drive database backup is over 24 hours old (or has not run yet).'}
            </span>
          </div>
          {onBackupNow && (
            <button
              type="button"
              disabled={isBackingUp}
              onClick={onBackupNow}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-current/20 px-3 py-1.5 text-xs font-bold hover:bg-white/80 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw size={13} className={isBackingUp ? 'animate-spin' : ''} />
              {isBackingUp ? 'Backing Up...' : 'Backup Now'}
            </button>
          )}
        </div>
      )}

      {/* ROW 1: Metric Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <MetricCard
          label="Today's Revenue"
          value={`₹${todayRevenue.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`}
          detail="Live daily gross"
          icon={ChartNoAxesCombined}
          tone="emerald"
        />
        <MetricCard
          label="Total Sales Count"
          value={totalSalesCount}
          detail="Invoices generated today"
          icon={ReceiptText}
          tone="blue"
        />
        <MetricCard
          label="GST Collected (Tax Invoices)"
          value={`₹${totalGst.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`}
          detail={`${taxInvoices.length} tax invoices · Default ${businessInfo.defaultGstRate ?? 18}%`}
          icon={BadgeIndianRupee}
          tone="purple"
        />
      </div>

      {/* ROW 2: Today's GST Invoices + Pending Restock */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className={`lg:col-span-2 ${cardStyle}`}>
          <div className="mb-5 flex items-center justify-between border-b border-gray-50 pb-4">
            <div>
              <h3 className="flex items-center gap-2 font-semibold text-gray-900">
                <ReceiptText size={18} className="text-indigo-600" /> Today&apos;s GST Invoices
              </h3>
              <p className="mt-1 text-xs text-gray-400">Recent transactions processed today</p>
            </div>
            <button
              onClick={() => openPage('TodaySales', 'Revenue & Audit')}
              className="text-xs font-medium text-indigo-600 hover:underline cursor-pointer"
            >
              View all →
            </button>
          </div>

          {recentSales.length === 0 ? (
            <div className="bg-[#f8f9fa] rounded-xl py-9 px-4 flex items-center justify-center gap-2.5 text-sm text-gray-400">
              <Clock size={16} className="text-gray-400" />
              <span>No invoices generated yet today.</span>
            </div>
          ) : (
            <div className="space-y-3">
              {recentSales.map((sale) => (
                <div
                  key={sale.invoiceNo}
                  className="bg-[#f8f9fa] rounded-xl p-4 flex items-center justify-between border border-gray-50"
                >
                  <div className="flex items-center gap-3">
                    <div className="bg-blue-50 p-2 rounded-lg text-blue-600">
                      <Receipt size={16} />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-gray-900">{sale.invoiceNo}</p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {sale.customerName} • {sale.items?.length || 1} items
                      </p>
                    </div>
                  </div>
                  <span className="font-bold text-gray-900">
                    ₹{(sale.grandTotal || sale.total || 0).toFixed(2)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className={cardStyle}>
          <div className="mb-5 flex items-center justify-between border-b border-gray-50 pb-4">
            <div>
              <h3 className="flex items-center gap-2 font-semibold text-gray-900">
                <TrendingUp size={18} className="text-red-500" /> Pending Restock
              </h3>
              <p className="mt-1 text-xs text-gray-400">Raw materials below minimum levels</p>
            </div>
            <button
              onClick={() => openPage('PendingActions', 'Pending Actions')}
              className="text-xs font-medium text-indigo-600 hover:underline cursor-pointer"
            >
              All alerts →
            </button>
          </div>

          <div className="space-y-3 overflow-y-auto max-h-[220px] pr-1">
            {lowStockAlerts.length === 0 ? (
              <div className="bg-[#f8f9fa] rounded-xl py-8 px-4 flex items-center justify-center gap-2.5 text-sm text-gray-400 text-center border border-gray-50">
                <span>
                  Inventory is healthy.
                  <br />
                  No items below minimum stock.
                </span>
              </div>
            ) : (
              lowStockAlerts.map((item) => (
                <div
                  key={item.id}
                  className="bg-[#f8f9fa] border border-gray-50 rounded-xl p-4 flex items-center gap-3.5"
                >
                  <span className="w-2 h-2 rounded-full bg-red-500 shrink-0"></span>
                  <div>
                    <p className="text-sm font-medium text-gray-900 line-clamp-1">{item.name}</p>
                    <p className="text-xs text-red-500 mt-0.5 font-medium">
                      {item.stock} {item.baseUnit || 'Pieces'} remaining (Min: {item.minStock})
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* ROW 3: Fast Moving Stock + Database Sync Progress */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className={cardStyle}>
          <div className="mb-5 flex items-center justify-between border-b border-gray-50 pb-4">
            <div>
              <h3 className="flex items-center gap-2 font-semibold text-gray-900">
                <BookOpen size={18} className="text-indigo-600" /> Studio Material Breakdown
              </h3>
              <p className="mt-1 text-xs text-gray-400">Active raw material categories</p>
            </div>
            <button
              onClick={() => openPage('Inventory', 'Inventory')}
              className="text-xs font-medium text-indigo-600 hover:underline cursor-pointer"
            >
              Catalog →
            </button>
          </div>
          <div className="bg-[#f8f9fa] rounded-xl py-8 px-4 flex items-center justify-center gap-2.5 text-sm text-gray-400 border border-gray-50">
            <BookOpen size={16} />
            <span>
              Tracking {items.length} studio raw materials across Paper, Gum, Tapes, Ink & Pads
            </span>
          </div>
        </section>

        <section className={`${cardStyle} flex flex-col justify-between gap-4`}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-50 pb-4">
            <div>
              <h3 className="flex items-center gap-2 font-semibold text-gray-900">
                <ShieldCheck size={18} className={backupStatus?.hasWarning ? 'text-amber-600' : 'text-emerald-600'} />
                Google Drive Backup &amp; Sync
              </h3>
              <p className="mt-1 text-xs text-gray-400">
                Auto-retries missed bill PDFs &amp; backs up at 6 PM and on app close
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`text-xs font-bold px-2.5 py-1 rounded-md ${
                  backupStatus?.lastError
                    ? 'text-red-700 bg-red-50 border border-red-200'
                    : backupStatus?.hasWarning
                      ? 'text-amber-700 bg-amber-50 border border-amber-200'
                      : backupStatus?.lastSuccessAt
                        ? 'text-emerald-700 bg-emerald-50 border border-emerald-200'
                        : 'text-gray-600 bg-gray-100'
                }`}
              >
                {backupStatus?.lastError
                  ? 'Backup Failed'
                  : backupStatus?.pendingPdfCount > 0
                    ? `${backupStatus.pendingPdfCount} PDF Pending`
                    : backupStatus?.isOverdue
                      ? 'Backup Overdue (>24h)'
                      : backupStatus?.lastSuccessAt
                        ? 'Backed Up'
                        : 'Ready'}
              </span>
              {onBackupNow && (
                <button
                  type="button"
                  disabled={isBackingUp}
                  onClick={onBackupNow}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  <CloudUpload size={14} />
                  {isBackingUp ? 'Backing up...' : 'Backup Now'}
                </button>
              )}
            </div>
          </div>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
              <span>
                Last backup:{' '}
                <strong className="text-gray-800">
                  {backupStatus?.lastSuccessAt
                    ? new Date(backupStatus.lastSuccessAt).toLocaleString('en-IN')
                    : 'Not backed up yet'}
                </strong>
                {backupStatus?.lastTrigger ? ` (${backupStatus.lastTrigger})` : ''}
              </span>
              <span>
                Pending PDFs:{' '}
                <strong className={backupStatus?.pendingPdfCount > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                  {backupStatus?.pendingPdfCount ?? 0}
                </strong>
              </span>
            </div>
            {backupStatus?.lastError && (
              <p className="text-[11px] font-medium text-red-600">
                Error: {backupStatus.lastError}
              </p>
            )}
            <div className="w-full h-2.5 bg-gray-100 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  backupStatus?.lastError
                    ? 'bg-red-500 w-1/3'
                    : backupStatus?.hasWarning
                      ? 'bg-amber-500 w-2/3'
                      : 'bg-emerald-500 w-full'
                }`}
              />
            </div>
          </div>
        </section>
      </div>

      {/* ROW 4: Store & System Environment */}
      <section className={cardStyle}>
        <div className="mb-5 flex items-center justify-between border-b border-gray-50 pb-4">
          <div>
            <h3 className="font-semibold text-gray-900">Store & System Environment</h3>
            <p className="mt-1 text-xs text-gray-400">Active terminal and connection details</p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-[#f8f9fa] border border-gray-50 rounded-xl p-5 min-h-[92px] flex flex-col justify-between">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wider">Terminal ID</p>
            <p className="text-[15px] font-semibold text-gray-900 mt-2">
              {businessInfo.terminalId || 'POS-MAIN-01'}
            </p>
          </div>
          <div className="bg-[#f8f9fa] border border-gray-50 rounded-xl p-5 min-h-[92px] flex flex-col justify-between">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wider">
              Local Database
            </p>
            <p className="text-[15px] font-semibold text-gray-900 mt-2">SQLite (Active)</p>
          </div>
          <div className="bg-[#f8f9fa] border border-gray-50 rounded-xl p-5 min-h-[92px] flex flex-col justify-between">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wider">
              WhatsApp API
            </p>
            <p className="text-[15px] font-semibold text-emerald-600 mt-2 flex items-center gap-1.5">
              <CheckCircle2 size={14} /> Connected
            </p>
          </div>
          <div className="bg-[#f8f9fa] border border-gray-50 rounded-xl p-5 min-h-[92px] flex flex-col justify-between">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wider">
              Pending Sync
            </p>
            <p className="text-[15px] font-semibold text-gray-900 mt-2">
              {backupStatus?.pendingPdfCount > 0
                ? `${backupStatus.pendingPdfCount} bill(s) queued`
                : 'None'}
            </p>
          </div>
        </div>
      </section>

      {/* ROW 5: Business Details & Tax Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className={`lg:col-span-2 ${cardStyle}`}>
          <div className="mb-5 flex items-center justify-between border-b border-gray-50 pb-4">
            <div>
              <h3 className="font-semibold text-gray-900">Business & GST Details</h3>
              <p className="mt-1 text-xs text-gray-400">
                Printed automatically on all GST invoices & WhatsApp bills
              </p>
            </div>
            <button
              onClick={openProfileEditor}
              className="text-xs font-semibold text-indigo-600 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 transition-colors cursor-pointer"
            >
              <Edit3 size={14} /> Edit Details
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-6 gap-x-8">
            <div>
              <p className="text-xs text-gray-400 uppercase tracking-wider flex items-center gap-1.5 mb-1.5">
                <Building2 size={13} /> Studio / Business Name
              </p>
              <p className="text-sm font-semibold text-gray-900">{businessInfo.businessName}</p>
            </div>

            <div>
              <p className="text-xs text-gray-400 uppercase tracking-wider flex items-center gap-1.5 mb-1.5">
                <Mail size={13} /> Order & Billing Email
              </p>
              <p className="text-sm font-medium text-gray-900">{businessInfo.email}</p>
            </div>

            <div>
              <p className="text-xs text-gray-400 uppercase tracking-wider flex items-center gap-1.5 mb-1.5">
                <Phone size={13} /> Primary Phone
              </p>
              <p className="text-sm font-medium text-gray-900">{businessInfo.phone}</p>
            </div>

            <div>
              <p className="text-xs text-gray-400 uppercase tracking-wider flex items-center gap-1.5 mb-1.5">
                <ShieldCheck size={13} /> Emergency / Support
              </p>
              <p className="text-sm font-medium text-gray-900">{businessInfo.supportPhone}</p>
            </div>

            <div>
              <p className="text-xs text-gray-400 uppercase tracking-wider mb-1.5">
                GSTIN & State
              </p>
              <p className="text-sm font-semibold text-indigo-600">
                {businessInfo.gstin} ({formatStateLabel(businessInfo.stateCode, businessInfo.stateName)})
              </p>
            </div>

            <div>
              <p className="text-xs text-gray-400 uppercase tracking-wider mb-1.5">
                Default GST Rate
              </p>
              <p className="text-sm font-semibold text-gray-900">
                {businessInfo.defaultGstRate ?? 18}% (Customizable per item & bill)
              </p>
            </div>

            <div className="sm:col-span-2">
              <p className="text-xs text-gray-400 uppercase tracking-wider flex items-center gap-1.5 mb-1.5">
                <MapPin size={13} /> Registered Address
              </p>
              <p className="text-sm font-medium text-gray-900">{businessInfo.address}</p>
            </div>
          </div>
        </section>

        <section className={cardStyle}>
          <div className="mb-5 flex items-center justify-between border-b border-gray-50 pb-4">
            <div>
              <h3 className="font-semibold text-gray-900 flex items-center gap-2">
                <TrendingUp size={16} className="text-indigo-500" /> Tax & Filing Summary
              </h3>
              <p className="mt-1 text-xs text-gray-400">Tax invoices only (excludes estimates)</p>
            </div>
            <button
              type="button"
              onClick={() => openPage('GstReports', 'GST Filing Reports')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
            >
              <FileSpreadsheet size={14} /> GSTR-1 / 3B →
            </button>
          </div>

          <div className="space-y-3 text-sm bg-[#f8f9fa] border border-gray-50 rounded-xl p-5">
            <div className="flex justify-between items-center">
              <span className="text-gray-500">CGST Collected</span>
              <span className="font-semibold text-gray-900">
                ₹
                {cgstCollected.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-gray-500">SGST Collected</span>
              <span className="font-semibold text-gray-900">
                ₹
                {sgstCollected.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-gray-500">IGST Collected</span>
              <span className="font-semibold text-gray-900">
                ₹
                {igstCollected.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </span>
            </div>
            <div className="flex justify-between items-center border-t border-gray-200 pt-3 mt-1">
              <span className="text-gray-500 font-medium">Fiscal Year</span>
              <span className="font-bold text-gray-900 text-xs bg-white border border-gray-200 px-2 py-1 rounded">
                {fiscalYear}
              </span>
            </div>
          </div>
        </section>
      </div>

      {/* EDIT BUSINESS & GST DETAILS MODAL */}
      {isEditingProfile && (
        <div
          onClick={() => !isSavingProfile && setIsEditingProfile(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 overflow-y-auto"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveProfile}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl border border-gray-100 space-y-4 my-4"
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-gray-900">Edit Business & GST Profile</h3>
                <p className="text-xs text-gray-400 mt-0.5">
                  Saved in the database and applied to GST invoices, PDFs, and GSTR-1/3B exports.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsEditingProfile(false)}
                className="text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {profileError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                {profileError}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-xs font-semibold uppercase text-gray-500 sm:col-span-2">
                Studio / Business Name
                <input
                  name="businessName"
                  required
                  defaultValue={businessInfo.businessName}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500">
                GSTIN Number
                <input
                  name="gstin"
                  required
                  maxLength={15}
                  defaultValue={businessInfo.gstin}
                  onChange={(e) => {
                    const matched = extractStateFromGstin(e.target.value);
                    if (matched) setDraftStateCode(matched.code);
                  }}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal uppercase text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500">
                Registered State (Place of Origin)
                <select
                  name="stateCode"
                  value={draftStateCode}
                  onChange={(e) => setDraftStateCode(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none bg-white"
                >
                  {INDIAN_GST_STATES.map((state) => (
                    <option key={state.code} value={state.code}>
                      {state.code} - {state.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="sm:col-span-2 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase text-gray-700">
                    Default GST Rate (%)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {COMMON_GST_RATES.map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => setDraftDefaultGstRate(String(rate))}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                          Number(draftDefaultGstRate) === rate
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        {rate}%
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  name="defaultGstRate"
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  required
                  value={draftDefaultGstRate}
                  onChange={(e) => setDraftDefaultGstRate(e.target.value)}
                  className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-900 outline-none"
                />
                <p className="text-[11px] text-gray-500">
                  Used as the default GST slab for new items and imports. Every item and cart line can still use a different rate.
                </p>
              </div>

              <label className="text-xs font-semibold uppercase text-gray-500">
                Terminal ID
                <input
                  name="terminalId"
                  required
                  defaultValue={businessInfo.terminalId || 'POS-MAIN-01'}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal uppercase text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500">
                Order & Billing Email
                <input
                  name="email"
                  type="email"
                  required
                  defaultValue={businessInfo.email}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500">
                Primary Phone
                <input
                  name="phone"
                  required
                  defaultValue={businessInfo.phone}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500">
                Support / Secondary Phone
                <input
                  name="supportPhone"
                  defaultValue={businessInfo.supportPhone}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500 sm:col-span-2">
                Registered Store Address
                <input
                  name="address"
                  required
                  defaultValue={businessInfo.address}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500 sm:col-span-2">
                UPI ID
                <input
                  name="upiId"
                  required
                  defaultValue={businessInfo.upiId}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500 sm:col-span-2">
                Bank Name & Branch
                <input
                  name="bankName"
                  defaultValue={businessInfo.bankName}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500">
                Bank Account No.
                <input
                  name="bankAccountNo"
                  defaultValue={businessInfo.bankAccountNo}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500">
                IFSC Code
                <input
                  name="bankIfsc"
                  defaultValue={businessInfo.bankIfsc}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-normal uppercase text-gray-900 outline-none"
                />
              </label>

              <label className="text-xs font-semibold uppercase text-gray-500 sm:col-span-2">
                Invoice Terms & Conditions
                <textarea
                  name="invoiceTerms"
                  rows={3}
                  defaultValue={businessInfo.invoiceTerms}
                  className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2 text-xs font-normal text-gray-900 outline-none"
                />
              </label>
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t border-gray-100">
              <button
                type="button"
                disabled={isSavingProfile}
                onClick={() => setIsEditingProfile(false)}
                className="rounded-xl px-4 py-2 text-xs font-semibold text-gray-500 hover:bg-gray-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingProfile}
                className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
              >
                {isSavingProfile ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}