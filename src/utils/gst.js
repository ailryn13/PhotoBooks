// src/utils/gst.js
export const INDIAN_GST_STATES = [
  { code: '01', name: 'Jammu and Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman and Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
  { code: '97', name: 'Other Territory' },
];

export const COMMON_GST_RATES = [0, 3, 5, 12, 18, 28];

export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function normalizeGstin(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function isValidGstin(value) {
  const clean = normalizeGstin(value);
  return clean === '' || GSTIN_REGEX.test(clean);
}

export function getStateByCode(code) {
  const normalized = String(code || '')
    .trim()
    .padStart(2, '0');
  return INDIAN_GST_STATES.find((state) => state.code === normalized) || null;
}

export function extractStateFromGstin(gstin) {
  const clean = normalizeGstin(gstin);
  if (clean.length < 2 || !/^\d{2}/.test(clean)) return null;
  return getStateByCode(clean.slice(0, 2));
}

export function formatStateLabel(code, fallbackName = '') {
  const found = getStateByCode(code);
  if (found) return `${found.code}-${found.name}`;
  const cleanCode = String(code || '').trim();
  if (cleanCode && fallbackName) return `${cleanCode}-${fallbackName}`;
  return cleanCode || fallbackName || '33-Tamil Nadu';
}

export function normalizeGstRate(value, fallback = 18) {
  if (value === '' || value === null || value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(100, Math.round(parsed * 100) / 100);
}

export function roundCurrency(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function resolveSupplyType({ storeStateCode, customerStateCode, customerGstin, explicitSupplyType }) {
  if (explicitSupplyType === 'INTER_STATE' || explicitSupplyType === 'INTRA_STATE') {
    return explicitSupplyType;
  }
  const storeCode = String(storeStateCode || '33').padStart(2, '0');
  const gstinState = extractStateFromGstin(customerGstin)?.code;
  const targetCode = String(gstinState || customerStateCode || storeCode).padStart(2, '0');
  return targetCode !== storeCode ? 'INTER_STATE' : 'INTRA_STATE';
}

export function calculateBillTaxSummary(items = [], { defaultGstRate = 18, supplyType = 'INTRA_STATE' } = {}) {
  const activeItems = (Array.isArray(items) ? items : []).filter((item) => !item.displayOnly);
  const byRate = new Map();
  let grandTotal = 0;
  let subtotal = 0;
  let totalTax = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;

  for (const item of activeItems) {
    const qty = Math.max(0, Number(item.qty) || 0);
    const unitPrice = Math.max(0, Number(item.price) || 0);
    const lineTotal = unitPrice * qty;
    const rate = normalizeGstRate(item.gstRate, defaultGstRate);
    const lineTaxable = rate > 0 ? lineTotal / (1 + rate / 100) : lineTotal;
    const lineGst = lineTotal - lineTaxable;
    const lineIgst = supplyType === 'INTER_STATE' ? lineGst : 0;
    const lineCgst = supplyType === 'INTER_STATE' ? 0 : lineGst / 2;
    const lineSgst = supplyType === 'INTER_STATE' ? 0 : lineGst / 2;

    grandTotal += lineTotal;
    subtotal += lineTaxable;
    totalTax += lineGst;
    cgst += lineCgst;
    sgst += lineSgst;
    igst += lineIgst;

    const bucket = byRate.get(rate) || {
      rate,
      taxableAmount: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      totalTax: 0,
      grossAmount: 0,
    };
    bucket.taxableAmount += lineTaxable;
    bucket.cgst += lineCgst;
    bucket.sgst += lineSgst;
    bucket.igst += lineIgst;
    bucket.totalTax += lineGst;
    bucket.grossAmount += lineTotal;
    byRate.set(rate, bucket);
  }

  const rateBreakdown = [...byRate.values()]
    .sort((a, b) => a.rate - b.rate)
    .map((entry) => ({
      rate: entry.rate,
      taxableAmount: roundCurrency(entry.taxableAmount),
      cgst: roundCurrency(entry.cgst),
      sgst: roundCurrency(entry.sgst),
      igst: roundCurrency(entry.igst),
      totalTax: roundCurrency(entry.totalTax),
      grossAmount: roundCurrency(entry.grossAmount),
    }));

  return {
    supplyType,
    subtotal: roundCurrency(subtotal),
    cgst: roundCurrency(cgst),
    sgst: roundCurrency(sgst),
    igst: roundCurrency(igst),
    totalTax: roundCurrency(totalTax),
    grandTotal: roundCurrency(grandTotal),
    rateBreakdown,
  };
}

export function formatTaxSlabLines(rateBreakdown = [], supplyType = 'INTRA_STATE') {
  if (!Array.isArray(rateBreakdown) || rateBreakdown.length === 0) return [];
  const lines = [];
  for (const slab of rateBreakdown) {
    const rate = Number(slab.rate) || 0;
    if (rate === 0) {
      lines.push({
        label: 'GST Exempt / 0%',
        amount: 0,
        rate: 0,
      });
      continue;
    }
    if (supplyType === 'INTER_STATE') {
      lines.push({
        label: `IGST (${rate}%)`,
        amount: Number(slab.igst || slab.totalTax || 0),
        rate,
      });
    } else {
      const halfRate = Number((rate / 2).toFixed(2));
      lines.push({
        label: `CGST (${halfRate}%)`,
        amount: Number(slab.cgst || 0),
        rate: halfRate,
      });
      lines.push({
        label: `SGST (${halfRate}%)`,
        amount: Number(slab.sgst || 0),
        rate: halfRate,
      });
    }
  }
  return lines;
}

export function parseSaleDateObject(sale) {
  const dateText = String(sale?.date || '');
  const localizedMatch = dateText.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (localizedMatch) {
    const [, day, month, year] = localizedMatch;
    const localizedDate = new Date(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T00:00:00`);
    if (!Number.isNaN(localizedDate.getTime())) return localizedDate;
  }

  if (dateText) {
    const parsed = new Date(dateText);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  if (sale?.createdAt) {
    const createdAt = new Date(sale.createdAt);
    if (!Number.isNaN(createdAt.getTime())) return createdAt;
  }

  return null;
}

export function formatGstrDate(dateObj) {
  if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '';
  const dd = String(dateObj.getDate()).padStart(2, '0');
  const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
  const yyyy = dateObj.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

export function getLocalDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

export function getLocalMonthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}
