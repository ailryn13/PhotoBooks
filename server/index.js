// server/index.js
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import pino from 'pino';
import * as baileys from '@whiskeysockets/baileys';
import * as XLSX from 'xlsx';

process.on('uncaughtException', (err) => {
  console.error('Unhandled Exception trapped:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection trapped:', reason);
});

const makeWASocket = baileys.default?.default || baileys.default || baileys.makeWASocket;
const {
  useMultiFileAuthState: getMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = baileys;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '../.env') });
const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules');

// 1. Database & Persistent Storage Setup
const dataDir =
  process.env.DATA_DIR || (isPackaged ? process.resourcesPath : path.join(__dirname, '../prisma'));
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// 2. Permanent PDF Invoice Archive Folder
const archiveDir = process.env.INVOICE_ARCHIVE_DIR || path.join(dataDir, 'invoices_archive');
if (!fs.existsSync(archiveDir)) {
  fs.mkdirSync(archiveDir, { recursive: true });
}

const googleDriveDateFolder = (date = new Date()) => {
  const parsedDate = String(date).match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (parsedDate) {
    return `${parsedDate[1].padStart(2, '0')}-${parsedDate[2].padStart(2, '0')}-${parsedDate[3]}`;
  }

  const currentDate = date instanceof Date ? date : new Date();
  return `${String(currentDate.getDate()).padStart(2, '0')}-${String(
    currentDate.getMonth() + 1
  ).padStart(2, '0')}-${currentDate.getFullYear()}`;
};

const googleDriveDateParts = (date = new Date()) => {
  const parsedDate = String(date).match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  const currentDate = parsedDate
    ? new Date(Number(parsedDate[3]), Number(parsedDate[2]) - 1, Number(parsedDate[1]))
    : date instanceof Date
      ? date
      : new Date();

  return {
    year: String(currentDate.getFullYear()),
    month: currentDate.toLocaleString('en-US', { month: 'long' }),
    day: googleDriveDateFolder(currentDate),
  };
};

const GOOGLE_SCRIPT_WEBHOOK_URL =
  process.env.GOOGLE_SCRIPT_WEBHOOK_URL ??
  'https://script.google.com/macros/s/AKfycbzTemvT2csrH67aTZwW1jifGhEaJa5Vko8Z_A1WKDbDvcP93AhWaVBAzaHUq9J4-4MWPQ/exec';

const GOOGLE_DRIVE_ROOT_FOLDER = process.env.GOOGLE_DRIVE_ROOT_FOLDER || 'PhotoBooks_POS';

const postFileToGoogleScriptWebhook = async ({
  fileName,
  mimeType,
  buffer,
  dateInput = new Date(),
  overwrite = false,
}) => {
  if (!GOOGLE_SCRIPT_WEBHOOK_URL) {
    console.warn('Google Drive upload skipped: GOOGLE_SCRIPT_WEBHOOK_URL is not configured.');
    return null;
  }

  const { year, month, day } = googleDriveDateParts(dateInput);
  const fileBuffer = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);

  const response = await fetch(GOOGLE_SCRIPT_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      rootFolder: GOOGLE_DRIVE_ROOT_FOLDER,
      year,
      month,
      date: day,
      fileName,
      mimeType,
      base64Data: fileBuffer.toString('base64'),
      overwrite,
    }),
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
  });

  const rawText = await response.text();
  let result;
  try {
    result = JSON.parse(rawText);
  } catch {
    throw new Error(`Unexpected response from Google Drive webhook: ${rawText.slice(0, 200)}`);
  }

  if (!result || !result.success) {
    throw new Error(result?.error || 'Google Drive webhook upload failed.');
  }

  return result; // { success: true, fileId, fileUrl, folderPath }
};

const uploadPdfToGoogleDrive = async (pdfPath, invoiceNo, billDate) => {
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`Local PDF file not found at ${pdfPath}`);
  }

  const safeFileName = `${String(invoiceNo).replace(/[/\\:]/g, '-')}.pdf`;
  const pdfBuffer = fs.readFileSync(pdfPath);

  const result = await postFileToGoogleScriptWebhook({
    fileName: safeFileName,
    mimeType: 'application/pdf',
    buffer: pdfBuffer,
    dateInput: billDate,
    overwrite: true,
  });

  return result?.fileUrl || result?.fileId || null;
};

const uploadDatabaseBackupToGoogleDrive = async (billDate) => {
  const { day } = googleDriveDateParts(billDate);
  const backupPath = path.join(dataDir, `database-backup-${day}-${Date.now()}.db`);

  try {
    await db.backup(backupPath);
    const dbBuffer = fs.readFileSync(backupPath);

    const result = await postFileToGoogleScriptWebhook({
      fileName: 'database-backup.db',
      mimeType: 'application/x-sqlite3',
      buffer: dbBuffer,
      dateInput: billDate,
      overwrite: true,
    });

    return result?.fileId || result?.fileUrl || null;
  } finally {
    if (fs.existsSync(backupPath)) {
      try {
        fs.unlinkSync(backupPath);
      } catch {}
    }
  }
};

const uploadCustomerBalancesToGoogleDrive = async (snapshotDate = new Date()) => {
  const customers = db
    .prepare(
      `SELECT name, place, phone, totalBilled, totalPaid, balance, lastInvoiceNo, updatedAt
       FROM Customer
       ORDER BY balance DESC, name ASC`
    )
    .all();

  const rows = customers.map((customer) => ({
    'Customer Name': customer.name,
    Place: customer.place || '',
    Phone: customer.phone,
    'Total Billed': Number(customer.totalBilled || 0),
    'Total Paid': Number(customer.totalPaid || 0),
    Balance: Number(customer.balance || 0),
    'Last Invoice No': customer.lastInvoiceNo || '',
    'Updated At': customer.updatedAt || '',
  }));

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Customer Balances');

  // Use type: 'buffer' so it converts cleanly to base64 without stream.pipe errors
  const xlsxBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

  const result = await postFileToGoogleScriptWebhook({
    fileName: 'customer-balances.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsxBuffer,
    dateInput: snapshotDate,
    overwrite: true,
  });

  return result?.fileUrl || result?.fileId || null;
};

const sendInvoicePdfToWhatsApp = async (invoiceNo) => {
  if (!sock || !isWaConnected) {
    throw new Error('WhatsApp is not connected.');
  }

  const sale = db.prepare('SELECT * FROM Sale WHERE invoiceNo = ?').get(invoiceNo);
  if (!sale) throw new Error(`Invoice ${invoiceNo} was not found.`);

  const cleanPhone = String(sale.customerPhone || '').replace(/\D/g, '');
  if (!cleanPhone || cleanPhone.length < 10) {
    throw new Error('A valid customer WhatsApp number is required.');
  }

  const [waCheck] = await sock.onWhatsApp(cleanPhone);
  if (!waCheck || !waCheck.exists) {
    throw new Error(`The number +${cleanPhone} is not registered on WhatsApp.`);
  }

  const pdfPath = path.join(archiveDir, `${invoiceNo}.pdf`);
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`Archived PDF for invoice ${invoiceNo} was not found.`);
  }

  const displayCustomer = sale.customerPlace
    ? `${sale.customerName} (${sale.customerPlace})`
    : sale.customerName;
  await sock.sendMessage(waCheck.jid, {
    document: fs.readFileSync(pdfPath),
    mimetype: 'application/pdf',
    fileName: `${invoiceNo}.pdf`,
    caption: `Hello *${displayCustomer}*,\n\nAttached is your ${sale.documentType} (*#${invoiceNo}*) for *₹${Number(sale.total).toFixed(2)}* (GST included in item prices).\n\nThank you`,
  });
};

const dbPath = process.env.DB_PATH || path.join(dataDir, 'dev.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

// Ensure Item, Sale, Customer, and AppSettings tables exist
db.exec(`
  CREATE TABLE IF NOT EXISTS Item (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sku TEXT UNIQUE NOT NULL,
    category TEXT DEFAULT 'General',
    hsnCode TEXT DEFAULT '',
    price REAL NOT NULL,
    gstRate REAL DEFAULT 18,
    baseUnit TEXT DEFAULT 'Pieces',
    stock INTEGER NOT NULL,
    minStock INTEGER DEFAULT 5,
    stockTracked INTEGER NOT NULL DEFAULT 1,
    isPackage INTEGER NOT NULL DEFAULT 0,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS ItemMaterial (
    id TEXT PRIMARY KEY,
    finishedItemId TEXT NOT NULL,
    materialItemId TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 1,
    FOREIGN KEY (finishedItemId) REFERENCES Item(id) ON DELETE CASCADE,
    FOREIGN KEY (materialItemId) REFERENCES Item(id) ON DELETE RESTRICT
  );

  CREATE TABLE IF NOT EXISTS Sale (
    id TEXT PRIMARY KEY,
    invoiceNo TEXT UNIQUE NOT NULL,
    jobNo TEXT DEFAULT '',
    customerName TEXT DEFAULT 'Walk-in',
    customerPlace TEXT DEFAULT '',
    customerPhone TEXT NOT NULL,
    customerGstin TEXT DEFAULT '',
    placeOfSupply TEXT DEFAULT '',
    supplyType TEXT DEFAULT 'INTRA_STATE',
    subtotal REAL DEFAULT 0,
    total REAL NOT NULL,
    paidAmount REAL DEFAULT 0,
    balanceAmount REAL DEFAULT 0,
    cgst REAL NOT NULL,
    sgst REAL NOT NULL,
    igst REAL DEFAULT 0,
    taxBreakdownJson TEXT DEFAULT '[]',
    itemsJson TEXT DEFAULT '[]',
    pdfPath TEXT DEFAULT '',
    documentType TEXT DEFAULT 'Estimate',
    synced BOOLEAN DEFAULT 0,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS Customer (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    place TEXT DEFAULT '',
    phone TEXT UNIQUE NOT NULL,
    gstin TEXT DEFAULT '',
    stateCode TEXT DEFAULT '',
    totalBilled REAL DEFAULT 0,
    totalPaid REAL DEFAULT 0,
    balance REAL DEFAULT 0,
    lastInvoiceNo TEXT DEFAULT '',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS CustomerPayment (
    id TEXT PRIMARY KEY,
    customerId TEXT NOT NULL,
    amount REAL NOT NULL,
    paidAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS AppSettings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

const ensureColumn = (tableName, columnName, columnDef) => {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!columns.some((column) => column.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
  }
};

ensureColumn('Item', 'stockTracked', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('Item', 'gstRate', 'REAL DEFAULT 18');
ensureColumn('Item', 'isPackage', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('Item', 'baseUnit', "TEXT DEFAULT 'Pieces'");
ensureColumn('Item', 'hsnCode', "TEXT DEFAULT ''");
db.exec(`
  UPDATE Item
  SET baseUnit = CASE
    WHEN isPackage = 1 THEN 'Package'
    WHEN stockTracked = 0 AND (baseUnit IS NULL OR TRIM(baseUnit) = '' OR baseUnit = 'Pieces') THEN 'Other'
    WHEN baseUnit IS NULL OR TRIM(baseUnit) = '' THEN 'Pieces'
    ELSE baseUnit
  END
`);
ensureColumn('Sale', 'customerPlace', "TEXT DEFAULT ''");
ensureColumn('Sale', 'jobNo', "TEXT DEFAULT ''");
ensureColumn('Sale', 'customerGstin', "TEXT DEFAULT ''");
ensureColumn('Sale', 'placeOfSupply', "TEXT DEFAULT ''");
ensureColumn('Sale', 'supplyType', "TEXT DEFAULT 'INTRA_STATE'");
ensureColumn('Sale', 'subtotal', 'REAL DEFAULT 0');
ensureColumn('Sale', 'paidAmount', 'REAL DEFAULT 0');
ensureColumn('Sale', 'balanceAmount', 'REAL DEFAULT 0');
ensureColumn('Sale', 'igst', 'REAL DEFAULT 0');
ensureColumn('Sale', 'taxBreakdownJson', "TEXT DEFAULT '[]'");
ensureColumn('Sale', 'itemsJson', "TEXT DEFAULT '[]'");
ensureColumn('Sale', 'pdfPath', "TEXT DEFAULT ''");
ensureColumn('Sale', 'documentType', "TEXT DEFAULT 'Estimate'");
ensureColumn('Customer', 'place', "TEXT DEFAULT ''");
ensureColumn('Customer', 'gstin', "TEXT DEFAULT ''");
ensureColumn('Customer', 'stateCode', "TEXT DEFAULT ''");

const INDIAN_GST_STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
  '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan',
  '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh',
  '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura',
  '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand',
  '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu',
  '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana',
  '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const normalizeGstin = (val) => String(val || '').trim().toUpperCase().replace(/\s+/g, '');
const parseGstRate = (val, fallback = 18) => {
  if (val === '' || val === null || val === undefined) return fallback;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.min(100, Math.round(num * 100) / 100);
};
const roundCurrency = (val) => Math.round((Number(val) || 0) * 100) / 100;

const DEFAULT_BUSINESS_SETTINGS = {
  businessName: 'PHOTO BOOKS',
  email: 'billing@photobooks.in',
  phone: '8754540404',
  supportPhone: '8754540404',
  gstin: '33ABEFP8960D1Z7',
  stateCode: '33',
  stateName: 'Tamil Nadu',
  address: '10/1.11/1 Parasakthi building upstairs Madrai road, Tirunelveli junction Tirunelveli',
  upiId: 'eazypay.ntb1100092027@icici',
  terminalId: 'POS-MAIN-01',
  defaultGstRate: 18,
  bankName: 'ICICI BANK LIMITED, TIRUNELVELI JUNCTION',
  bankAccountNo: '613505500805',
  bankIfsc: 'ICIC0006135',
  invoiceTerms:
    '1. Prices include applicable GST unless stated otherwise.\n2. Verify product details, quantity, spelling, photographs, and layout before approval/printing.\n3. Confirmed orders are non-refundable once production begins; any balance is payable before delivery.',
};

const getBusinessSettings = () => {
  try {
    const row = db.prepare("SELECT value FROM AppSettings WHERE key = 'businessProfile'").get();
    if (!row) return { ...DEFAULT_BUSINESS_SETTINGS };
    const parsed = JSON.parse(row.value);
    const merged = { ...DEFAULT_BUSINESS_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    merged.defaultGstRate = parseGstRate(merged.defaultGstRate, 18);
    merged.gstin = normalizeGstin(merged.gstin) || DEFAULT_BUSINESS_SETTINGS.gstin;
    const derivedCode = merged.gstin.slice(0, 2);
    const stateCode = String(merged.stateCode || derivedCode || '33').padStart(2, '0');
    merged.stateCode = stateCode;
    merged.stateName = merged.stateName || INDIAN_GST_STATES[stateCode] || 'Tamil Nadu';
    return merged;
  } catch {
    return { ...DEFAULT_BUSINESS_SETTINGS };
  }
};

db.exec('UPDATE Item SET stock = 0, minStock = 0, stockTracked = 0 WHERE isPackage = 1');

// Remove old hardcoded demo items if they were seeded earlier
try {
  db.exec(`
    DELETE FROM Item
    WHERE sku IN ('PPR-A3G', 'SHT-1236', 'TPE-RED50', 'GUM-SYN05', 'INK-6C01', 'PAD-ACR01');
  `);
} catch {}

const isPieceUnit = (unit) => /^pieces?$/i.test(String(unit || '').trim());
const isStockTrackedItem = (item) =>
  Number(item?.stockTracked) === 1 &&
  isPieceUnit(item?.baseUnit) &&
  Number(item?.isPackage) !== 1;

const getItemsWithMaterials = () => {
  const items = db.prepare(`
    SELECT i.id, i.name, i.sku, i.category, i.hsnCode, i.price, i.gstRate, i.baseUnit, i.stock, i.minStock,
           i.stockTracked, i.isPackage, i.createdAt, m.materialItemId,
           m.quantity AS materialQuantity, material.name AS materialName
    FROM Item i
    LEFT JOIN ItemMaterial m ON m.finishedItemId = i.id
    LEFT JOIN Item material ON material.id = m.materialItemId
    ORDER BY i.createdAt DESC
  `).all();
  const grouped = new Map();
  for (const row of items) {
    const { materialItemId, materialQuantity, materialName, ...item } = row;
    if (!grouped.has(item.id)) grouped.set(item.id, { ...item, linkedMaterials: [] });
    if (materialItemId) {
      grouped.get(item.id).linkedMaterials.push({
        id: materialItemId,
        name: materialName,
        quantity: materialQuantity,
      });
    }
  }
  return [...grouped.values()].map((item) => ({
    ...item,
    stockTracked: isStockTrackedItem(item) ? 1 : 0,
    linkedMaterial: item.linkedMaterials[0] || null,
  }));
};

// Helper to recalculate & sync a customer's totals from the Sale table
function syncCustomerRecord(customerName, customerPlace = '', customerPhone = '', lastInvoiceNo = '') {
  let cleanPhone = String(customerPhone || '').replace(/\D/g, '');
  if (cleanPhone.length === 10) cleanPhone = `91${cleanPhone}`;
  if (!cleanPhone) cleanPhone = 'N/A';

  const lookupKey =
    cleanPhone !== 'N/A' ? cleanPhone : `NAME:${customerName.trim().toLowerCase()}`;

  const totals = db
    .prepare(
      `
    SELECT
      COALESCE(SUM(total), 0) as totalBilled,
      COALESCE(SUM(paidAmount), 0) as totalPaid,
      COALESCE(SUM(balanceAmount), 0) as balance
    FROM Sale
    WHERE customerPhone = ? OR (customerPhone = 'N/A' AND LOWER(customerName) = LOWER(?))
  `
    )
    .get(cleanPhone, customerName.trim());

  const existing = db.prepare(`SELECT * FROM Customer WHERE phone = ?`).get(lookupKey);

  if (existing) {
    db.prepare(
      `
      UPDATE Customer
      SET name = ?,
          place = CASE WHEN ? != '' THEN ? ELSE place END,
          totalBilled = ?,
          totalPaid = ?,
          balance = ?,
          lastInvoiceNo = CASE WHEN ? != '' THEN ? ELSE lastInvoiceNo END,
          updatedAt = CURRENT_TIMESTAMP
      WHERE id = ?
    `
    ).run(
      customerName.trim() || existing.name,
      customerPlace.trim(),
      customerPlace.trim(),
      totals.totalBilled,
      totals.totalPaid,
      totals.balance,
      lastInvoiceNo,
      lastInvoiceNo,
      existing.id
    );
  } else {
    db.prepare(
      `
      INSERT INTO Customer (id, name, place, phone, totalBilled, totalPaid, balance, lastInvoiceNo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `
    ).run(
      randomUUID(),
      customerName.trim() || 'Walk-in Customer',
      customerPlace.trim(),
      lookupKey,
      totals.totalBilled,
      totals.totalPaid,
      totals.balance,
      lastInvoiceNo
    );
  }
}

// --- WHATSAPP AUTOMATION ENGINE (BAILEYS) ---
let sock = null;
let isWaConnected = false;
let latestWaQr = null;
let isWaConnecting = false;
let isWaUnlinking = false;
let reconnectTimer = null;
const waAuthDir = path.join(dataDir, 'whatsapp_auth_session');

function scheduleWhatsAppReconnect(delayMs = 3000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (isWaConnecting) {
      scheduleWhatsAppReconnect(1000);
      return;
    }
    connectToWhatsApp();
  }, delayMs);
}

async function connectToWhatsApp() {
  if (isWaConnecting || (sock && isWaConnected)) return;
  isWaConnecting = true;

  try {
    const { state, saveCreds } = await getMultiFileAuthState(waAuthDir);
    const { version } = await fetchLatestBaileysVersion();

    const nextSock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
    });
    sock = nextSock;

    nextSock.ev.on('creds.update', saveCreds);

    nextSock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        latestWaQr = await QRCode.toDataURL(qr);
        isWaConnected = false;
      }

      if (connection === 'open') {
        if (sock !== nextSock) return;
        isWaConnected = true;
        latestWaQr = null;
        console.log('WhatsApp connected and ready for automatic PDF dispatch!');
      }

      if (connection === 'close') {
        if (sock !== nextSock) return;
        isWaConnected = false;
        sock = null;
        if (isWaUnlinking) return;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        console.warn(`WhatsApp connection closed (status ${statusCode ?? 'unknown'}).`);

        if (statusCode === DisconnectReason.connectionReplaced) {
          console.error(
            'WhatsApp replaced this linked session. Remove the saved WhatsApp session, restart the app, and scan the QR code to link it again.'
          );
          return;
        }

        if (statusCode === DisconnectReason.loggedOut) {
          try {
            fs.rmSync(waAuthDir, { recursive: true, force: true });
          } catch (err) {
            console.error('Unable to clear logged-out WhatsApp session:', err.message);
          }
        }

        scheduleWhatsAppReconnect(statusCode === DisconnectReason.loggedOut ? 2000 : 3000);
      }
    });
  } catch (err) {
    console.error('WhatsApp init error:', err.message);
    scheduleWhatsAppReconnect();
  } finally {
    isWaConnecting = false;
  }
}
if (process.env.RUN_SCHEDULED_DRIVE_EXPORTS !== '1') {
  connectToWhatsApp();
}

// Convert Number to Indian Rupees Words
function numToWords(price) {
  const sglDigit = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
  const dblDigit = [
    'Ten',
    'Eleven',
    'Twelve',
    'Thirteen',
    'Fourteen',
    'Fifteen',
    'Sixteen',
    'Seventeen',
    'Eighteen',
    'Nineteen',
  ];
  const tensPlace = [
    '',
    'Ten',
    'Twenty',
    'Thirty',
    'Forty',
    'Fifty',
    'Sixty',
    'Seventy',
    'Eighty',
    'Ninety',
  ];
  const handleTens = (d, n) =>
    d !== 0 ? (d === 1 ? dblDigit[n] : tensPlace[d] + (n !== 0 ? ' ' + sglDigit[n] : '')) : n !== 0 ? sglDigit[n] : '';

  let num = Math.round(Number(price) || 0);
  if (num === 0) return 'Zero Rupees only';
  let word = '';
  if (Math.floor(num / 10000000) > 0) {
    word +=
      handleTens(Math.floor(num / 100000000), Math.floor((num % 100000000) / 10000000)) + ' Crore ';
    num %= 10000000;
  }
  if (Math.floor(num / 100000) > 0) {
    word += handleTens(Math.floor(num / 1000000), Math.floor((num % 1000000) / 100000)) + ' Lakh ';
    num %= 100000;
  }
  if (Math.floor(num / 1000) > 0) {
    word += handleTens(Math.floor(num / 10000), Math.floor((num % 10000) / 1000)) + ' Thousand ';
    num %= 1000;
  }
  if (Math.floor(num / 100) > 0) {
    word += sglDigit[Math.floor(num / 100)] + ' Hundred ';
    num %= 100;
  }
  if (num > 0) {
    word += handleTens(Math.floor(num / 10), num % 10);
  }
  return word.trim() + ' Rupees only';
}

// Helper: Draw invoice PDF with dynamic item-specific GST rates, HSN, IGST/CGST+SGST & multi-page pagination
function buildInvoicePdfBuffer(bill, qrBuffer) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 30 });
      const signatureCandidates = isPackaged
        ? [
            path.join(process.resourcesPath, 'public', 'signature1.png'),
            path.join(process.resourcesPath, 'public', 'signature.png'),
          ]
        : [
            path.join(__dirname, '../public/signature1.png'),
            path.join(__dirname, '../public/signature.png'),
          ];
      const signaturePath = signatureCandidates.find((candidate) => fs.existsSync(candidate)) || '';
      const buffers = [];
      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', reject);

      const isSale = bill.documentType === 'Sale';
      const documentTitle = isSale ? 'Tax Invoice' : 'Estimate invoice';
      const stateCode = String(bill.storeStateCode || (bill.storeGstin || '').slice(0, 2) || '33').padStart(2, '0');
      const stateName = bill.storeStateName || INDIAN_GST_STATES[stateCode] || 'Tamil Nadu';
      const supplyType = bill.supplyType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE';
      const defaultGstRate = parseGstRate(bill.defaultGstRate, 18);

      const drawHeaderAndBoxes = () => {
        const possibleLogos = [
          path.join(__dirname, 'logo.png'),
          path.join(__dirname, 'logo.jpg'),
          path.join(__dirname, '../public/logo.png'),
          path.join(__dirname, '../public/logo.jpg'),
        ];
        let logoRendered = false;
        for (const p of possibleLogos) {
          if (fs.existsSync(p)) {
            try {
              doc.image(p, 30, 28, { width: 65 });
              logoRendered = true;
              break;
            } catch (err) {
              console.warn('Skipping incompatible logo file:', p, err.message);
            }
          }
        }
        if (!logoRendered) {
          doc.font('Helvetica-Bold').fontSize(14).text(bill.storeName, 30, 35);
        }

        doc.fillColor('#000').font('Helvetica-Bold').fontSize(14).text(documentTitle, 0, 35, { align: 'center' });

        doc
          .font('Helvetica-Bold')
          .fontSize(13)
          .text(bill.storeName, 300, 30, { align: 'right', width: 265 });
        doc
          .font('Helvetica')
          .fontSize(8)
          .text(bill.storeAddress, 300, 48, { align: 'right', width: 265 });
        doc.text(`Phone no: ${bill.storePhone}`, 300, 70, { align: 'right', width: 265 });
        doc.text(`GSTIN: ${bill.storeGstin}, State: ${stateCode}-${stateName}`, 300, 82, {
          align: 'right',
          width: 265,
        });

        const boxY = 105;
        doc.lineWidth(0.5).strokeColor('#000');
        const displayCustomerTitle = bill.customerPlace
          ? `${bill.customerName} (${bill.customerPlace})`
          : bill.customerName;

        doc.rect(30, boxY, 267, 14).fillAndStroke('#e5e7eb', '#000');
        doc.fillColor('#000').font('Helvetica-Bold').fontSize(8).text(`${documentTitle} For`, 35, boxY + 4);
        doc.rect(30, boxY, 267, 56).stroke();
        doc.font('Helvetica-Bold').fontSize(9).text(displayCustomerTitle, 35, boxY + 18, { width: 257 });
        let custY = boxY + 31;
        if (bill.customerPhone && bill.customerPhone !== 'N/A') {
          doc.font('Helvetica').fontSize(8).text(`+${bill.customerPhone}`, 35, custY);
          custY += 10;
        }
        if (bill.customerGstin) {
          doc.font('Helvetica').fontSize(7.5).text(`GSTIN: ${bill.customerGstin}`, 35, custY);
        }

        doc.rect(297, boxY, 268, 14).fillAndStroke('#e5e7eb', '#000');
        doc
          .fillColor('#000')
          .font('Helvetica-Bold')
          .fontSize(8)
          .text(`${documentTitle} Details`, 302, boxY + 4);
        doc.rect(297, boxY, 268, 56).stroke();
        doc.font('Helvetica').fontSize(8.5).text(`${isSale ? 'Invoice' : 'Estimate'} No: ${bill.invoiceNo}`, 302, boxY + 18);
        doc.text(`Date: ${bill.date}`, 302, boxY + 30);
        if (bill.placeOfSupply) {
          doc.fontSize(7.5).text(`Place of Supply: ${bill.placeOfSupply}`, 302, boxY + 42, { width: 258 });
        }
      };

      const cols = [
        { x: 30, w: 22, label: '#' },
        { x: 52, w: 168, label: 'Name of the product' },
        { x: 220, w: 48, label: 'HSN' },
        { x: 268, w: 34, label: 'Qty' },
        { x: 302, w: 85, label: isSale ? 'Price (Incl. GST)' : 'Price' },
        { x: 387, w: 48, label: isSale ? 'GST %' : '' },
        { x: 435, w: 130, label: 'Final Amount' },
      ];

      const drawTableHeader = (yPos) => {
        doc.rect(30, yPos, 535, 18).fillAndStroke('#6b7280', '#000');
        doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(7.5);
        cols.forEach((col) => {
          if (!col.label) return;
          const align =
            col.label === 'Qty' || col.label === 'HSN' || col.label === 'GST %'
              ? 'center'
              : col.x >= 302
                ? 'right'
                : 'left';
          doc.text(col.label, col.x + 3, yPos + 5, { width: col.w - 6, align });
        });
      };

      const closeTableGrid = (startY, endY) => {
        doc.strokeColor('#000');
        cols.forEach((col) => {
          doc.moveTo(col.x, startY).lineTo(col.x, endY).stroke();
        });
        doc.moveTo(565, startY).lineTo(565, endY).stroke();
      };

      drawHeaderAndBoxes();
      let pageTableStartY = 168;
      drawTableHeader(pageTableStartY);

      let trY = pageTableStartY + 18;
      let totalQty = 0;
      let sumGstAmount = 0;
      let sumAmountPlusGst = 0;
      const rateBuckets = new Map();

      bill.items.forEach((item, idx) => {
        if (trY > 690) {
          closeTableGrid(pageTableStartY, trY);
          doc.moveTo(30, trY).lineTo(565, trY).stroke();
          doc.addPage();
          pageTableStartY = 30;
          drawTableHeader(pageTableStartY);
          trY = pageTableStartY + 18;
        }

        const qty = Number(item.qty) || 1;
        const unitPrice = Number(item.price) || 0;
        const amountPlusGst = unitPrice * qty;
        const gstRate = parseGstRate(item.gstRate, defaultGstRate);
        const productAmount = gstRate > 0 ? amountPlusGst / (1 + gstRate / 100) : amountPlusGst;
        const gstAmount = amountPlusGst - productAmount;

        if (!item.displayOnly) {
          totalQty += qty;
          sumGstAmount += gstAmount;
          sumAmountPlusGst += amountPlusGst;
          const bucket = rateBuckets.get(gstRate) || { rate: gstRate, tax: 0 };
          bucket.tax += gstAmount;
          rateBuckets.set(gstRate, bucket);
        }

        doc.fillColor('#000').fontSize(8);
        doc.font('Helvetica-Bold').text(String(idx + 1), cols[0].x + 3, trY + 5);
        doc.text(item.name, cols[1].x + 3, trY + 5, { width: cols[1].w - 6, ellipsis: true });
        doc.font('Helvetica').text(item.hsnCode || '-', cols[2].x + 3, trY + 5, {
          width: cols[2].w - 6,
          align: 'center',
        });
        doc.font('Helvetica-Bold').text(String(qty), cols[3].x + 3, trY + 5, {
          width: cols[3].w - 6,
          align: 'center',
        });
        doc.text(`Rs. ${unitPrice.toFixed(2)}`, cols[4].x + 3, trY + 5, {
          width: cols[4].w - 6,
          align: 'right',
        });
        doc.font('Helvetica').text(isSale && !item.displayOnly ? `${gstRate}%` : '-', cols[5].x + 3, trY + 5, {
          width: cols[5].w - 6,
          align: 'center',
        });
        doc.font('Helvetica-Bold').text(item.displayOnly ? 'Included' : `Rs. ${amountPlusGst.toFixed(2)}`, cols[6].x + 3, trY + 5, {
          width: cols[6].w - 6,
          align: 'right',
        });

        trY += 18;
        doc.moveTo(30, trY).lineTo(565, trY).strokeColor('#d1d5db').stroke();
      });

      const minTableHeight = 110;
      if (pageTableStartY === 168 && trY - pageTableStartY < minTableHeight) {
        trY = pageTableStartY + minTableHeight;
      }

      closeTableGrid(pageTableStartY, trY + 18);

      // Total Row
      doc.moveTo(30, trY).lineTo(565, trY).stroke();
      doc.fillColor('#000').font('Helvetica-Bold').fontSize(8.5).text('Total', cols[1].x + 3, trY + 5);
      doc.text(String(totalQty), cols[3].x + 3, trY + 5, {
        width: cols[3].w - 6,
        align: 'center',
      });
      doc.text('-', cols[4].x + 3, trY + 5, {
        width: cols[4].w - 6,
        align: 'right',
      });
      doc.text(`Rs. ${sumAmountPlusGst.toFixed(2)}`, cols[6].x + 3, trY + 5, {
        width: cols[6].w - 6,
        align: 'right',
      });

      trY += 18;
      doc.moveTo(30, trY).lineTo(565, trY).stroke();

      // --- BOTTOM SECTION ---
      let bY = trY + 8;
      if (bY > 590) {
        doc.addPage();
        bY = 30;
      }

      const sortedSlabs = [...rateBuckets.values()].sort((a, b) => a.rate - b.rate);
      const gstLines = [];
      for (const slab of sortedSlabs) {
        if (slab.rate === 0) {
          gstLines.push('GST (0% / Exempt) = Rs. 0.00');
        } else if (supplyType === 'INTER_STATE') {
          gstLines.push(`IGST (${slab.rate}%) = Rs. ${slab.tax.toFixed(2)}`);
        } else {
          const half = Number((slab.rate / 2).toFixed(2));
          gstLines.push(`CGST (${half}%) = Rs. ${(slab.tax / 2).toFixed(2)}`);
          gstLines.push(`SGST (${half}%) = Rs. ${(slab.tax / 2).toFixed(2)}`);
        }
      }
      const totalLabel =
        sortedSlabs.length === 1
          ? `Total GST (${sortedSlabs[0].rate}%) = Rs. ${sumGstAmount.toFixed(2)}`
          : `Total GST = Rs. ${sumGstAmount.toFixed(2)}`;

      const bottomBoxHeight = Math.max(105, isSale ? 44 + gstLines.length * 13 : 105);

      if (isSale) {
        doc.rect(30, bY, 270, 14).fillAndStroke('#6b7280', '#000');
        doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8).text('GST Details', 35, bY + 3);
        doc.rect(30, bY, 270, bottomBoxHeight).stroke();
        doc.fillColor('#000').font('Helvetica').fontSize(8);
        let lineY = bY + 20;
        gstLines.forEach((line) => {
          doc.text(line, 35, lineY);
          lineY += 13;
        });
        doc.font('Helvetica-Bold').text(totalLabel, 35, Math.max(lineY + 2, bY + bottomBoxHeight - 18));
      }

      // Right Column: Amounts Box
      doc.rect(300, bY, 265, 14).fillAndStroke('#6b7280', '#000');
      doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8).text('Amounts', 305, bY + 3);
      doc.rect(300, bY, 265, bottomBoxHeight).stroke();

      doc.fillColor('#000').font('Helvetica-Bold').fontSize(8.5);
      doc.text('Final amount =', 305, bY + 21);
      doc.text(`Rs. ${sumAmountPlusGst.toFixed(2)}`, 460, bY + 21, {
        width: 100,
        align: 'right',
      });
      const wordsHeaderY = bY + bottomBoxHeight - 37;
      doc.rect(300, wordsHeaderY, 265, 14).fillAndStroke('#6b7280', '#000');
      doc
        .fillColor('#fff')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text('Amount In Words', 305, wordsHeaderY + 3);
      doc.rect(300, wordsHeaderY + 14, 265, 23).fillAndStroke('#f3f4f6', '#000');
      doc
        .font('Helvetica-Bold')
        .fontSize(7.3)
        .fillColor('#000')
        .text(numToWords(sumAmountPlusGst), 305, wordsHeaderY + 17, { width: 250 });

      const lowY = bY + bottomBoxHeight;

      doc.rect(30, lowY, 195, 14).fillAndStroke('#6b7280', '#000');
      doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8).text('Bank Details', 35, lowY + 3);
      doc.rect(30, lowY, 195, 95).stroke();

      if (qrBuffer) {
        doc.image(qrBuffer, 35, lowY + 20, { width: 60 });
        doc.fillColor('#000').font('Helvetica-Bold').fontSize(6).text('UPI SCAN TO PAY', 37, lowY + 82);
      }

      const bankName = bill.bankName || DEFAULT_BUSINESS_SETTINGS.bankName;
      const bankAccountNo = bill.bankAccountNo || DEFAULT_BUSINESS_SETTINGS.bankAccountNo;
      const bankIfsc = bill.bankIfsc || DEFAULT_BUSINESS_SETTINGS.bankIfsc;
      const invoiceTerms = bill.invoiceTerms || DEFAULT_BUSINESS_SETTINGS.invoiceTerms;

      doc.fillColor('#000').font('Helvetica-Bold').fontSize(6.8);
      doc.text(`Name : ${bankName}`, 100, lowY + 20, { width: 120 });
      doc.text(`Account No. : ${bankAccountNo}`, 100, lowY + 42, { width: 120 });
      doc.text(`IFSC code : ${bankIfsc}`, 100, lowY + 54, { width: 120 });
      doc.text(`Account holder's name : ${bill.storeName}`, 100, lowY + 66, { width: 120 });

      doc.rect(225, lowY, 170, 14).fillAndStroke('#6b7280', '#000');
      doc
        .fillColor('#fff')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text('Terms and Conditions', 230, lowY + 3);
      doc.rect(225, lowY, 170, 95).stroke();
      doc
        .fillColor('#000')
        .font('Helvetica-Bold')
        .fontSize(6.3)
        .text(invoiceTerms, 230, lowY + 20, { width: 155, lineGap: 1.5 });

      const sigBoxX = 395;
      const sigBoxY = lowY;
      doc.rect(sigBoxX, sigBoxY, 170, 95).stroke();
      doc
        .fillColor('#000')
        .font('Helvetica')
        .fontSize(8)
        .text(`For : ${bill.storeName}`, sigBoxX + 5, sigBoxY + 10, {
          width: 160,
          align: 'center',
        });
      if (signaturePath && fs.existsSync(signaturePath)) {
        doc.save();
        doc.rect(sigBoxX + 10, sigBoxY + 18, 150, 42).clip();
        doc.image(signaturePath, sigBoxX + 10, sigBoxY + 18, {
          cover: [150, 42],
          align: 'center',
          valign: 'center',
        });
        doc.restore();
      }
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .text('Authorized Signatory', sigBoxX + 5, sigBoxY + 78, {
          width: 160,
          align: 'center',
        });

      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use('/archives', express.static(archiveDir));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, db: 'connected', whatsapp: isWaConnected });
});

app.get('/api/backup-status', (req, res) => {
  try {
    res.json(getBackupStatusSummary());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/backup-now', async (req, res) => {
  try {
    const trigger = req.body?.trigger === 'close' ? 'close' : 'manual';
    const succeeded = await runDailyGoogleDriveExports(new Date(), trigger);
    const backupStatus = getBackupStatusSummary();
    const sales = db.prepare('SELECT * FROM Sale ORDER BY createdAt DESC').all().map(formatSaleResponse);
    res.status(succeeded ? 200 : 502).json({
      success: succeeded,
      backupStatus,
      sales,
      error: succeeded ? '' : backupStatus.lastError || 'Google Drive backup failed.',
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, backupStatus: getBackupStatusSummary() });
  }
});

app.get('/api/settings', (req, res) => {
  try {
    res.json(getBusinessSettings());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/settings', (req, res) => {
  try {
    const current = getBusinessSettings();
    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    const gstin = payload.gstin === undefined ? current.gstin : normalizeGstin(payload.gstin);
    if (gstin && !GSTIN_REGEX.test(gstin)) {
      return res.status(400).json({ error: 'Invalid GSTIN format. Expected 15-character GSTIN (e.g. 33ABEFP8960D1Z7).' });
    }
    const derivedStateCode = gstin ? gstin.slice(0, 2) : current.stateCode;
    const stateCode = String(payload.stateCode || derivedStateCode || '33').trim().padStart(2, '0');
    const stateName = String(payload.stateName || INDIAN_GST_STATES[stateCode] || current.stateName || '').trim();
    const nextSettings = {
      ...current,
      businessName: String(payload.businessName ?? current.businessName).trim() || current.businessName,
      email: String(payload.email ?? current.email).trim(),
      phone: String(payload.phone ?? current.phone).trim(),
      supportPhone: String(payload.supportPhone ?? current.supportPhone).trim(),
      gstin: gstin || current.gstin,
      stateCode,
      stateName,
      address: String(payload.address ?? current.address).trim(),
      upiId: String(payload.upiId ?? current.upiId).trim(),
      terminalId: String(payload.terminalId ?? current.terminalId).trim().toUpperCase() || current.terminalId,
      defaultGstRate: parseGstRate(payload.defaultGstRate, current.defaultGstRate),
      bankName: String(payload.bankName ?? current.bankName).trim(),
      bankAccountNo: String(payload.bankAccountNo ?? current.bankAccountNo).trim(),
      bankIfsc: String(payload.bankIfsc ?? current.bankIfsc).trim().toUpperCase(),
      invoiceTerms: String(payload.invoiceTerms ?? current.invoiceTerms).trim(),
    };

    db.prepare(`
      INSERT INTO AppSettings (key, value, updatedAt)
      VALUES ('businessProfile', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = CURRENT_TIMESTAMP
    `).run(JSON.stringify(nextSettings));

    res.json({ success: true, settings: nextSettings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/whatsapp-status', (req, res) => {
  res.json({ connected: isWaConnected, qrDataUrl: latestWaQr });
});

app.post('/api/whatsapp-unlink', async (req, res) => {
  isWaUnlinking = true;
  try {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (sock) {
      try {
        await sock.logout();
      } catch (err) {
        console.warn('WhatsApp logout notification failed:', err.message);
      }
    }
    sock = null;
    isWaConnected = false;
    latestWaQr = null;
    fs.rmSync(waAuthDir, { recursive: true, force: true });
    isWaUnlinking = false;
    scheduleWhatsAppReconnect(500);
    res.json({ success: true });
  } catch (err) {
    isWaUnlinking = false;
    console.error('Unable to unlink WhatsApp:', err);
    res.status(500).json({ error: 'Unable to unlink WhatsApp. Please try again.' });
  }
});

// --- INVENTORY API ---
app.get('/api/items', (req, res) => {
  try {
    res.json(getItemsWithMaterials());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/items', (req, res) => {
  try {
    const settings = getBusinessSettings();
    const {
      name,
      sku,
      category = 'General',
      hsnCode = '',
      price,
      gstRate,
      baseUnit,
      stock = 0,
      minStock = 5,
      stockTracked = true,
      isPackage = false,
      materialItemId = null,
      materials = [],
      consumptionQuantity = 1,
    } = req.body;
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'Item name is required.' });
    }
    const id = randomUUID();
    const packageItem = isPackage === true || isPackage === 1;
    const resolvedBaseUnit = packageItem
      ? 'Package'
      : String(baseUnit || (stockTracked === false || stockTracked === 0 ? 'Other' : 'Pieces')).trim() ||
        'Other';
    const shouldTrackStock =
      !packageItem &&
      isPieceUnit(resolvedBaseUnit) &&
      stockTracked !== false &&
      stockTracked !== 0;
    const materialRows = Array.isArray(materials) && materials.length
      ? materials
      : materialItemId
        ? [{ materialItemId, quantity: consumptionQuantity }]
        : [];
    if (packageItem && materialRows.length === 0) {
      return res.status(400).json({ error: 'A package must contain at least one linked item.' });
    }
    const resolvedGstRate = parseGstRate(gstRate, settings.defaultGstRate);
    db.prepare(
      `
      INSERT INTO Item (id, name, sku, category, hsnCode, price, gstRate, baseUnit, stock, minStock, stockTracked, isPackage)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
    ).run(
      id,
      cleanName,
      sku?.trim().toUpperCase() || `SKU-${randomUUID().slice(0, 8).toUpperCase()}`,
      String(category || 'General').trim() || 'General',
      String(hsnCode || '').trim().toUpperCase(),
      Number(price) || 0,
      resolvedGstRate,
      resolvedBaseUnit,
      shouldTrackStock ? Math.max(0, Number(stock) || 0) : 0,
      shouldTrackStock ? Math.max(0, Number(minStock) || 0) : 0,
      shouldTrackStock ? 1 : 0,
      packageItem ? 1 : 0
    );
    const addMaterial = db.prepare(
      'INSERT INTO ItemMaterial (id, finishedItemId, materialItemId, quantity) VALUES (?, ?, ?, ?)'
    );
    for (const material of materialRows) {
      if (material.materialItemId && material.materialItemId !== id) {
        const materialItem = db.prepare('SELECT id FROM Item WHERE id = ?').get(material.materialItemId);
        if (!materialItem) throw new Error('A linked inventory item does not exist.');
        addMaterial.run(randomUUID(), id, material.materialItemId, Math.max(0.001, Number(material.quantity) || 1));
      }
    }
    const newItem = getItemsWithMaterials().find((item) => item.id === id);
    res.json(newItem);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/items/import', (req, res) => {
  try {
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    const existingAction = ['add', 'ignore', 'overwrite'].includes(req.body.existingAction)
      ? req.body.existingAction
      : 'add';
    if (items.length === 0) {
      return res.status(400).json({ error: 'No inventory items were provided.' });
    }

    const normalizedItems = items.map((item, index) => ({
      source: item,
      index,
      name: String(item.name || '').trim(),
      sku: String(item.sku || `IMPORT-${Date.now()}-${index}`).trim().toUpperCase(),
    }));
    const validItems = normalizedItems.filter((item) => item.name);
    const existingSkus = new Set();
    const skuList = [...new Set(validItems.map((item) => item.sku))];
    for (let offset = 0; offset < skuList.length; offset += 900) {
      const chunk = skuList.slice(offset, offset + 900);
      const placeholders = chunk.map(() => '?').join(', ');
      db.prepare(`SELECT sku FROM Item WHERE sku IN (${placeholders})`).all(...chunk)
        .forEach((item) => existingSkus.add(item.sku));
    }

    let importedNewItems = 0;
    let updatedExistingItems = 0;
    let ignoredItems = normalizedItems.length - validItems.length;
    let failedItems = 0;
    const affectedSkus = new Set();

    const defaultGstRate = getBusinessSettings().defaultGstRate;
    const importItems = db.transaction(() => {
      const insert = db.prepare(`
        INSERT INTO Item (id, name, sku, category, hsnCode, price, gstRate, baseUnit, stock, minStock, stockTracked)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const update = db.prepare(`
        UPDATE Item
        SET name = ?, category = ?, hsnCode = ?, price = ?, gstRate = ?, baseUnit = ?, stock = ?, minStock = ?, stockTracked = ?
        WHERE sku = ?
      `);
      const addStock = db.prepare(
        'UPDATE Item SET stock = stock + ? WHERE sku = ?'
      );

      for (const item of validItems) {
        try {
          const data = item.source;
          const category = String(data.category || 'General').trim() || 'General';
          const hsnCode = String(data.hsnCode || '').trim().toUpperCase();
          const price = Number(data.price) || 0;
          const gstRate = parseGstRate(data.gstRate, defaultGstRate);
          const baseUnit =
            String(data.baseUnit || (data.stockTracked === false || data.stockTracked === 0 ? 'Other' : 'Pieces')).trim() ||
            'Other';
          const stockTracked =
            isPieceUnit(baseUnit) && data.stockTracked !== false && data.stockTracked !== 0 ? 1 : 0;
          const stock = stockTracked ? Math.max(0, Number(data.stock) || 0) : 0;
          const minStock = stockTracked ? Math.max(0, Number(data.minStock) || 0) : 0;
          if (existingSkus.has(item.sku)) {
            affectedSkus.add(item.sku);
            if (existingAction === 'ignore') {
              ignoredItems += 1;
            } else if (existingAction === 'add') {
              addStock.run(stock, item.sku);
              updatedExistingItems += 1;
            } else {
              update.run(
                item.name,
                category,
                hsnCode,
                price,
                gstRate,
                baseUnit,
                stock,
                minStock,
                stockTracked,
                item.sku
              );
              updatedExistingItems += 1;
            }
          } else {
            insert.run(
              randomUUID(),
              item.name,
              item.sku,
              category,
              hsnCode,
              price,
              gstRate,
              baseUnit,
              stock,
              minStock,
              stockTracked
            );
            existingSkus.add(item.sku);
            affectedSkus.add(item.sku);
            importedNewItems += 1;
          }
        } catch (error) {
          failedItems += 1;
          console.error(`Inventory import row ${item.index + 1} failed:`, error);
        }
      }
    });

    importItems();
    const affectedItems = [];
    for (let offset = 0; offset < [...affectedSkus].length; offset += 900) {
      const chunk = [...affectedSkus].slice(offset, offset + 900);
      const placeholders = chunk.map(() => '?').join(', ');
      affectedItems.push(...db.prepare(`SELECT id FROM Item WHERE sku IN (${placeholders})`).all(...chunk));
    }
    const affectedIds = new Set(affectedItems.map((item) => item.id));
    const importedItems = getItemsWithMaterials().filter((item) => affectedIds.has(item.id));
    res.json({
      success: true,
      items: importedItems,
      importedNewItems,
      updatedExistingItems,
      ignoredItems,
      failedItems,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/items/:id', (req, res) => {
  try {
    const { id } = req.params;
    const currentItem = db.prepare('SELECT * FROM Item WHERE id = ?').get(id);
    if (!currentItem) return res.status(404).json({ error: 'Inventory item not found.' });
    const {
      name, sku, category, hsnCode, price, gstRate, baseUnit, stock, minStock, stockTracked, isPackage,
      materialItemId = null, consumptionQuantity = 1, materials = [],
    } = req.body;
    const relationshipChanged =
      Object.prototype.hasOwnProperty.call(req.body, 'materialItemId') ||
      Object.prototype.hasOwnProperty.call(req.body, 'materials') ||
      Object.prototype.hasOwnProperty.call(req.body, 'isPackage');
    const packageItem =
      isPackage === undefined
        ? currentItem.isPackage === 1
        : isPackage === true || isPackage === 1;
    const resolvedBaseUnit = packageItem
      ? 'Package'
      : baseUnit === undefined
        ? currentItem.baseUnit || (currentItem.stockTracked ? 'Pieces' : 'Other')
        : String(baseUnit).trim() || 'Other';
    const shouldTrackStock =
      !packageItem &&
      isPieceUnit(resolvedBaseUnit) &&
      (stockTracked === undefined
        ? currentItem.stockTracked !== 0
        : stockTracked !== false && stockTracked !== 0);
    const updateItem = db.transaction(() => {
      db.prepare(`
        UPDATE Item SET name = ?, sku = ?, category = ?, hsnCode = ?, price = ?, gstRate = ?,
          baseUnit = ?, stock = ?, minStock = ?, stockTracked = ?, isPackage = ?
        WHERE id = ?
      `).run(
        name ?? currentItem.name,
        sku ?? currentItem.sku,
        category ?? currentItem.category,
        hsnCode === undefined ? currentItem.hsnCode || '' : String(hsnCode || '').trim().toUpperCase(),
        price === undefined ? currentItem.price : Number(price) || 0,
        gstRate === undefined ? currentItem.gstRate : parseGstRate(gstRate, currentItem.gstRate ?? 18),
        resolvedBaseUnit,
        shouldTrackStock ? Math.max(0, stock === undefined ? currentItem.stock : Number(stock) || 0) : 0,
        shouldTrackStock ? Math.max(0, minStock === undefined ? currentItem.minStock : Number(minStock) || 0) : 0,
        shouldTrackStock ? 1 : 0,
        packageItem ? 1 : 0,
        id
      );
      if (!relationshipChanged) return;
      db.prepare('DELETE FROM ItemMaterial WHERE finishedItemId = ?').run(id);
      const materialRows = Array.isArray(materials) && materials.length
        ? materials
        : materialItemId
          ? [{ materialItemId, quantity: consumptionQuantity }]
          : [];
      if (packageItem && materialRows.length === 0) {
          throw new Error('A package must contain at least one linked item.');
      }
      const addMaterial = db.prepare(
        'INSERT INTO ItemMaterial (id, finishedItemId, materialItemId, quantity) VALUES (?, ?, ?, ?)'
      );
      for (const material of materialRows) {
        if (material.materialItemId && material.materialItemId !== id) {
          const materialItem = db.prepare('SELECT id FROM Item WHERE id = ?').get(material.materialItemId);
          if (!materialItem) throw new Error('A linked inventory item does not exist.');
          addMaterial.run(randomUUID(), id, material.materialItemId, Math.max(0.001, Number(material.quantity) || 1));
        }
      }
    });
    updateItem();
    const updatedItem = getItemsWithMaterials().find((item) => item.id === id);
    res.json(updatedItem);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/items/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM ItemMaterial WHERE finishedItemId = ? OR materialItemId = ?').run(req.params.id, req.params.id);
    db.prepare('DELETE FROM Item WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- CUSTOMERS TABLE API ---
app.get('/api/customers', (req, res) => {
  try {
    const customers = db
      .prepare('SELECT * FROM Customer ORDER BY balance DESC, updatedAt DESC')
      .all();
    res.json(customers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/customers', (req, res) => {
  try {
    const { name, place = '', phone = '', gstin = '', stateCode = '' } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Customer name is required.' });
    }
    const cleanGstin = normalizeGstin(gstin);
    if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
      return res.status(400).json({ error: 'Invalid customer GSTIN format. Expected 15 characters.' });
    }
    const resolvedStateCode = String(
      stateCode || (cleanGstin ? cleanGstin.slice(0, 2) : '')
    ).trim();

    let cleanPhone = String(phone || '').replace(/\D/g, '');
    if (cleanPhone.length === 10) cleanPhone = `91${cleanPhone}`;
    const lookupKey =
      cleanPhone.length >= 10 ? cleanPhone : `NAME:${name.trim().toLowerCase()}`;

    const existing = db.prepare('SELECT * FROM Customer WHERE phone = ?').get(lookupKey);
    if (existing) {
      if (existing.name.trim().toLowerCase() !== name.trim().toLowerCase()) {
        return res.status(409).json({
          error: 'Customer already exists.',
        });
      }

      db.prepare(
        `UPDATE Customer SET name = ?, place = ?, gstin = ?, stateCode = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ?`
      ).run(
        name.trim(),
        place.trim(),
        cleanGstin || existing.gstin || '',
        resolvedStateCode || existing.stateCode || '',
        existing.id
      );
      const updated = db.prepare('SELECT * FROM Customer WHERE id = ?').get(existing.id);
      const allCustomers = db
        .prepare('SELECT * FROM Customer ORDER BY balance DESC, updatedAt DESC')
        .all();
      return res.json({ success: true, customer: updated, customers: allCustomers });
    }

    const id = randomUUID();
    db.prepare(
      `INSERT INTO Customer (id, name, place, phone, gstin, stateCode, totalBilled, totalPaid, balance)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0)`
    ).run(id, name.trim(), place.trim(), lookupKey, cleanGstin, resolvedStateCode);

    const created = db.prepare('SELECT * FROM Customer WHERE id = ?').get(id);
    const allCustomers = db
      .prepare('SELECT * FROM Customer ORDER BY balance DESC, updatedAt DESC')
      .all();
    res.json({ success: true, customer: created, customers: allCustomers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/customers/import', (req, res) => {
  try {
    const { customers = [], action = 'skip' } = req.body;
    if (!Array.isArray(customers)) {
      return res.status(400).json({ error: 'Customer import rows must be an array.' });
    }
    if (!['skip', 'update'].includes(action)) {
      return res.status(400).json({ error: 'Invalid existing customer action.' });
    }

    const normalizePhone = (phone) => {
      let cleanPhone = String(phone || '').replace(/\D/g, '');
      if (cleanPhone.length === 10) cleanPhone = `91${cleanPhone}`;
      return cleanPhone;
    };
    const findExisting = (name, phone) => {
      const cleanPhone = normalizePhone(phone);
      if (cleanPhone) {
        return db.prepare('SELECT * FROM Customer WHERE phone = ?').get(cleanPhone);
      }
      return db
        .prepare('SELECT * FROM Customer WHERE LOWER(name) = LOWER(?)')
        .get(name.trim());
    };

    const summary = {
      importedCustomers: 0,
      updatedCustomers: 0,
      skippedCustomers: 0,
      failedRows: 0,
    };

    const importCustomers = db.transaction(() => {
      for (const row of customers) {
        const name = String(row?.name || '').trim();
        const place = String(row?.place || '').trim();
        const cleanPhone = normalizePhone(row?.phone);
        const cleanGstin = normalizeGstin(row?.gstin);
        const validGstin = !cleanGstin || GSTIN_REGEX.test(cleanGstin) ? cleanGstin : '';
        const stateCode = String(row?.stateCode || (validGstin ? validGstin.slice(0, 2) : '')).trim();

        if (!name) {
          summary.failedRows += 1;
          continue;
        }

        const existing = findExisting(name, cleanPhone);
        if (existing) {
          if (action === 'skip') {
            summary.skippedCustomers += 1;
            continue;
          }

          const targetPhone = cleanPhone || existing.phone;
          const conflictingCustomer = db
            .prepare('SELECT id FROM Customer WHERE phone = ? AND id != ?')
            .get(targetPhone, existing.id);
          if (conflictingCustomer) {
            summary.failedRows += 1;
            continue;
          }

          db.prepare(
            `UPDATE Customer
             SET name = ?, place = ?, phone = ?, gstin = ?, stateCode = ?, updatedAt = CURRENT_TIMESTAMP
             WHERE id = ?`
          ).run(
            name,
            place,
            targetPhone,
            validGstin || existing.gstin || '',
            stateCode || existing.stateCode || '',
            existing.id
          );
          summary.updatedCustomers += 1;
          continue;
        }

        const phoneKey = cleanPhone || `NAME:${name.toLowerCase()}`;
        const phoneConflict = db.prepare('SELECT id FROM Customer WHERE phone = ?').get(phoneKey);
        if (phoneConflict) {
          summary.failedRows += 1;
          continue;
        }

        db.prepare(
          `INSERT INTO Customer
           (id, name, place, phone, gstin, stateCode, totalBilled, totalPaid, balance, lastInvoiceNo)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, '')`
        ).run(randomUUID(), name, place, phoneKey, validGstin, stateCode);
        summary.importedCustomers += 1;
      }
    });

    importCustomers();
    const allCustomers = db
      .prepare('SELECT * FROM Customer ORDER BY balance DESC, updatedAt DESC')
      .all();
    res.json({ success: true, ...summary, customers: allCustomers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/customers/:id/place', (req, res) => {
  try {
    const customer = db.prepare('SELECT * FROM Customer WHERE id = ?').get(req.params.id);
    if (!customer) return res.status(404).json({ error: 'Customer not found.' });

    const place = req.body?.place === undefined ? customer.place || '' : String(req.body.place || '').trim();
    const cleanGstin =
      req.body?.gstin === undefined ? customer.gstin || '' : normalizeGstin(req.body.gstin);
    if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
      return res.status(400).json({ error: 'Invalid customer GSTIN format.' });
    }
    const stateCode =
      req.body?.stateCode === undefined
        ? (cleanGstin ? cleanGstin.slice(0, 2) : customer.stateCode || '')
        : String(req.body.stateCode || '').trim();

    db.prepare(
      'UPDATE Customer SET place = ?, gstin = ?, stateCode = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ?'
    ).run(place, cleanGstin, stateCode, req.params.id);

    const updated = db.prepare('SELECT * FROM Customer WHERE id = ?').get(req.params.id);
    res.json({ success: true, customer: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- PAY CUSTOMER PENDING AMOUNT ---
app.post('/api/pay-customer-balance', async (req, res) => {
  try {
    const { customerId, amountPaid } = req.body;
    const payment = Number(amountPaid);

    if (!customerId || isNaN(payment) || payment <= 0) {
      return res
        .status(400)
        .json({ error: 'Please enter a valid payment amount greater than 0.' });
    }

    const customer = db.prepare('SELECT * FROM Customer WHERE id = ?').get(customerId);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found.' });
    }

    const currentBalance = Number(customer.balance || 0);
    if (currentBalance <= 0) {
      return res.status(400).json({ error: 'This customer has no pending balance.' });
    }

    const appliedPayment = Math.min(currentBalance, payment);

    const executeCustomerPayment = db.transaction(() => {
      let remainingToApply = appliedPayment;
      const unpaidSales = db
        .prepare(
          `SELECT * FROM Sale
           WHERE (customerPhone = ? OR LOWER(customerName) = LOWER(?))
             AND balanceAmount > 0
           ORDER BY createdAt ASC`
        )
        .all(customer.phone, customer.name);

      for (const sale of unpaidSales) {
        if (remainingToApply <= 0) break;
        const saleBal = Number(sale.balanceAmount || 0);
        const deduct = Math.min(saleBal, remainingToApply);
        const nextPaid = Number(sale.paidAmount || 0) + deduct;
        const nextBal = Math.max(0, Number((saleBal - deduct).toFixed(2)));

        db.prepare(`UPDATE Sale SET paidAmount = ?, balanceAmount = ? WHERE id = ?`).run(
          nextPaid,
          nextBal,
          sale.id
        );
        remainingToApply = Number((remainingToApply - deduct).toFixed(2));
      }

      const newTotalPaid = Number((Number(customer.totalPaid || 0) + appliedPayment).toFixed(2));
      const newBalance = Math.max(0, Number((currentBalance - appliedPayment).toFixed(2)));

      db.prepare(
        `UPDATE Customer
         SET totalPaid = ?, balance = ?, updatedAt = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(newTotalPaid, newBalance, customer.id);

      db.prepare(
        `INSERT INTO CustomerPayment (id, customerId, amount) VALUES (?, ?, ?)`
      ).run(randomUUID(), customer.id, appliedPayment);
    });

    executeCustomerPayment();

    const allCustomers = db
      .prepare('SELECT * FROM Customer ORDER BY balance DESC, updatedAt DESC')
      .all();
    const formatSaleRecord = (s) => {
      let parsedItems = [];
      let parsedTaxBreakdown = [];
      try { parsedItems = JSON.parse(s.itemsJson || '[]'); } catch {}
      try { parsedTaxBreakdown = JSON.parse(s.taxBreakdownJson || '[]'); } catch {}
      return {
        ...s,
        jobNo: s.jobNo || '',
        grandTotal: s.total,
        paidAmount: s.paidAmount ?? 0,
        balanceAmount: s.balanceAmount ?? s.total,
        igst: Number(s.igst ?? 0),
        supplyType: s.supplyType || 'INTRA_STATE',
        placeOfSupply: s.placeOfSupply || '',
        customerGstin: s.customerGstin || '',
        date: new Date(s.createdAt).toLocaleString('en-IN'),
        items: parsedItems,
        taxBreakdown: parsedTaxBreakdown,
      };
    };

    const allSales = db
      .prepare('SELECT * FROM Sale ORDER BY createdAt DESC')
      .all()
      .map(formatSaleRecord);

    const updatedCustomer = db.prepare('SELECT * FROM Customer WHERE id = ?').get(customerId);

    res.json({
      success: true,
      customers: allCustomers,
      sales: allSales,
      message: `Received ₹${appliedPayment.toFixed(2)} from ${updatedCustomer.name}${
        updatedCustomer.place ? ` (${updatedCustomer.place})` : ''
      }. Remaining pending amount: ₹${Number(updatedCustomer.balance).toFixed(2)}`,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/customers/:id/ledger', (req, res) => {
  try {
    const customer = db.prepare('SELECT * FROM Customer WHERE id = ?').get(req.params.id);
    if (!customer) return res.status(404).json({ error: 'Customer not found.' });

    const billed = db
      .prepare(
        `SELECT invoiceNo, jobNo, total AS amount, createdAt AS occurredAt
         FROM Sale
         WHERE customerPhone = ? OR LOWER(customerName) = LOWER(?)
         ORDER BY createdAt DESC`
      )
      .all(customer.phone, customer.name)
      .map((entry) => ({
        id: `sale-${entry.invoiceNo}`,
        type: 'billed',
        reference: entry.invoiceNo,
        jobNo: entry.jobNo || '',
        amount: -Math.abs(Number(entry.amount || 0)),
        occurredAt: entry.occurredAt,
      }));

    const received = db
      .prepare(
        `SELECT id, amount, paidAt AS occurredAt
         FROM CustomerPayment
         WHERE customerId = ?
         ORDER BY paidAt DESC`
      )
      .all(customer.id)
      .map((entry) => ({
        id: entry.id,
        type: 'received',
        reference: 'Payment received',
        amount: Math.abs(Number(entry.amount || 0)),
        occurredAt: entry.occurredAt,
      }));

    res.json([...billed, ...received].sort(
      (a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime()
    ));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SALES & BILLING API ---
app.get('/api/sales', (req, res) => {
  try {
    const sales = db.prepare('SELECT * FROM Sale ORDER BY createdAt DESC').all();
    res.json(
      sales.map((s) => {
        let parsedItems = [];
        let parsedTaxBreakdown = [];
        try {
          parsedItems = JSON.parse(s.itemsJson || '[]');
        } catch {}
        try {
          parsedTaxBreakdown = JSON.parse(s.taxBreakdownJson || '[]');
        } catch {}
        return {
          ...s,
          jobNo: s.jobNo || '',
          grandTotal: s.total,
          paidAmount: s.paidAmount ?? 0,
          balanceAmount: s.balanceAmount ?? s.total,
          igst: Number(s.igst ?? 0),
          supplyType: s.supplyType || 'INTRA_STATE',
          placeOfSupply: s.placeOfSupply || '',
          customerGstin: s.customerGstin || '',
          date: new Date(s.createdAt).toLocaleString('en-IN'),
          items: parsedItems,
          taxBreakdown: parsedTaxBreakdown,
        };
      })
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/next-invoice-number', (req, res) => {
  try {
    const now = new Date();
    const dateKey = `${String(now.getDate()).padStart(2, '0')}${String(
      now.getMonth() + 1
    ).padStart(2, '0')}${now.getFullYear()}`;
    const prefix = `${dateKey}/`;
    const existing = db
      .prepare('SELECT invoiceNo FROM Sale WHERE invoiceNo LIKE ?')
      .all(`${prefix}%`);
    const highestSequence = existing.reduce((highest, sale) => {
      const match = String(sale.invoiceNo).match(new RegExp(`^${prefix}(\\d+)$`));
      return match ? Math.max(highest, Number(match[1])) : highest;
    }, 0);

    res.json({
      invoiceNo: `${prefix}${String(highestSequence + 1).padStart(3, '0')}`,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function expandBillItems(items) {
  const expanded = [];
  const recipeByItem = new Map();
  const getRecipe = (itemId) => {
    if (!recipeByItem.has(itemId)) {
      recipeByItem.set(
        itemId,
        db
          .prepare(
          `SELECT m.materialItemId, m.quantity, i.name, i.hsnCode, i.price, i.gstRate, i.isPackage
             FROM ItemMaterial m
             JOIN Item i ON i.id = m.materialItemId
             WHERE m.finishedItemId = ?`
          )
          .all(itemId)
      );
    }
    return recipeByItem.get(itemId);
  };

  const appendChildren = (parent, quantity, packageName, ancestors, packageItemId) => {
    if (parent?.isPackage !== true && Number(parent?.isPackage) !== 1) return;
    if (ancestors.has(parent.id)) {
      throw new Error(`Circular package relationship detected at "${parent.name}".`);
    }
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(parent.id);
    for (const material of getRecipe(parent.id)) {
      const child = {
        id: material.materialItemId,
        name: `${material.name} (${packageName})`,
        hsnCode: material.hsnCode || '',
        price: Number(material.price) || 0,
        gstRate: parseGstRate(material.gstRate, getBusinessSettings().defaultGstRate),
        isPackage: material.isPackage,
        qty: quantity * Number(material.quantity),
        displayOnly: true,
        packageName,
        packageItemId,
      };
      expanded.push(child);
      appendChildren(
        { id: material.materialItemId, name: material.name, isPackage: material.isPackage },
        child.qty,
        packageName,
        nextAncestors,
        packageItemId
      );
    }
  };

  for (const rawItem of items.filter((item) => !item.displayOnly)) {
    const item = { ...rawItem, qty: Math.max(1, Number(rawItem.qty) || 1) };
    expanded.push(item);
    if (item.id && (item.isPackage === true || Number(item.isPackage) === 1)) {
      const dbItem = db.prepare('SELECT id, name, isPackage FROM Item WHERE id = ?').get(item.id);
      if (dbItem) appendChildren(dbItem, item.qty, dbItem.name, new Set(), dbItem.id);
    }
  }
  return expanded;
}

function getStockRequirements(items) {
  const requirements = new Map();
  const recipeCache = new Map();
  const stockItemCache = new Map();
  const getRecipe = (itemId) => {
    if (!recipeCache.has(itemId)) {
      recipeCache.set(
        itemId,
        db.prepare('SELECT materialItemId, quantity FROM ItemMaterial WHERE finishedItemId = ?').all(itemId)
      );
    }
    return recipeCache.get(itemId);
  };
  const getStockItem = (itemId) => {
    if (!stockItemCache.has(itemId)) {
      stockItemCache.set(
        itemId,
        db.prepare('SELECT stockTracked, baseUnit, isPackage FROM Item WHERE id = ?').get(itemId)
      );
    }
    return stockItemCache.get(itemId);
  };
  const addRequirement = (itemId, quantity, path = []) => {
    if (path.includes(itemId)) {
      throw new Error('Circular package relationship detected. Fix the linked items before billing.');
    }
    const recipe = getRecipe(itemId);
    if (recipe.length === 0) {
      const stockItem = getStockItem(itemId);
      if (!stockItem) {
        throw new Error('A linked inventory item no longer exists.');
      }
      if (isStockTrackedItem(stockItem)) {
        requirements.set(itemId, (requirements.get(itemId) || 0) + quantity);
      }
      return;
    }
    for (const material of recipe) {
      addRequirement(material.materialItemId, quantity * Number(material.quantity), [...path, itemId]);
    }
  };
  for (const item of items.filter((entry) => !entry.displayOnly)) {
    if (item.id) addRequirement(item.id, Math.max(1, Number(item.qty) || 1));
  }
  return requirements;
}

const formatSaleResponse = (s) => {
  let parsedItems = [];
  let parsedTaxBreakdown = [];
  try {
    parsedItems = JSON.parse(s.itemsJson || '[]');
  } catch {}
  try {
    parsedTaxBreakdown = JSON.parse(s.taxBreakdownJson || '[]');
  } catch {}
  return {
    ...s,
    jobNo: s.jobNo || '',
    grandTotal: s.total,
    paidAmount: s.paidAmount ?? 0,
    balanceAmount: s.balanceAmount ?? s.total,
    igst: Number(s.igst ?? 0),
    supplyType: s.supplyType || 'INTRA_STATE',
    placeOfSupply: s.placeOfSupply || '',
    customerGstin: s.customerGstin || '',
    date: new Date(s.createdAt).toLocaleString('en-IN'),
    items: parsedItems,
    taxBreakdown: parsedTaxBreakdown,
  };
};

function prepareBillPayload(body, businessSettings) {
  const {
    jobNo: rawJobNo = '',
    date,
    customerName = 'Walk-in Customer',
    customerPlace = '',
    customerPhone = '',
    customerGstin: rawCustomerGstin = '',
    customerStateCode = '',
    placeOfSupply: rawPlaceOfSupply = '',
    supplyType: rawSupplyType = '',
    items = [],
    sendWhatsApp = true,
    storeName = businessSettings.businessName,
    storeGstin = businessSettings.gstin,
    storeStateCode = businessSettings.stateCode,
    storeStateName = businessSettings.stateName,
    storeAddress = businessSettings.address,
    storePhone = businessSettings.phone,
    upiId = businessSettings.upiId,
    bankName = businessSettings.bankName,
    bankAccountNo = businessSettings.bankAccountNo,
    bankIfsc = businessSettings.bankIfsc,
    invoiceTerms = businessSettings.invoiceTerms,
  } = body;

  if (!items || items.length === 0) {
    const err = new Error('Cannot complete an empty bill.');
    err.status = 400;
    throw err;
  }

  const cleanCustomerGstin = normalizeGstin(rawCustomerGstin);
  if (cleanCustomerGstin && !GSTIN_REGEX.test(cleanCustomerGstin)) {
    const err = new Error('Invalid customer GSTIN format.');
    err.status = 400;
    throw err;
  }

  const resolvedStoreStateCode = String(
    storeStateCode || normalizeGstin(storeGstin).slice(0, 2) || '33'
  ).padStart(2, '0');
  const resolvedStoreStateName =
    storeStateName || INDIAN_GST_STATES[resolvedStoreStateCode] || 'Tamil Nadu';
  const resolvedCustomerStateCode = String(
    (cleanCustomerGstin ? cleanCustomerGstin.slice(0, 2) : '') ||
      customerStateCode ||
      resolvedStoreStateCode
  ).padStart(2, '0');
  const supplyType =
    rawSupplyType === 'INTER_STATE' || rawSupplyType === 'INTRA_STATE'
      ? rawSupplyType
      : resolvedCustomerStateCode !== resolvedStoreStateCode
        ? 'INTER_STATE'
        : 'INTRA_STATE';
  const placeOfSupply =
    String(rawPlaceOfSupply || '').trim() ||
    `${resolvedCustomerStateCode}-${INDIAN_GST_STATES[resolvedCustomerStateCode] || resolvedStoreStateName}`;

  const defaultGstRate = parseGstRate(businessSettings.defaultGstRate, 18);
  const billItems = items
    .filter((item) => !item.displayOnly)
    .map((item) => ({
      ...item,
      gstRate: parseGstRate(item.gstRate, defaultGstRate),
      hsnCode: String(item.hsnCode || '').trim().toUpperCase(),
    }));

  if (billItems.length === 0) {
    const err = new Error('Cannot complete an empty bill.');
    err.status = 400;
    throw err;
  }

  let calcGrandTotal = 0;
  let calcSubtotal = 0;
  let calcCgst = 0;
  let calcSgst = 0;
  let calcIgst = 0;
  const rateBuckets = new Map();

  for (const item of billItems) {
    const lineTotal = (Number(item.price) || 0) * (Number(item.qty) || 1);
    const rate = item.gstRate;
    const lineTaxable = rate > 0 ? lineTotal / (1 + rate / 100) : lineTotal;
    const lineGst = lineTotal - lineTaxable;
    const lineIgst = supplyType === 'INTER_STATE' ? lineGst : 0;
    const lineCgst = supplyType === 'INTER_STATE' ? 0 : lineGst / 2;
    const lineSgst = supplyType === 'INTER_STATE' ? 0 : lineGst / 2;

    calcGrandTotal += lineTotal;
    calcSubtotal += lineTaxable;
    calcCgst += lineCgst;
    calcSgst += lineSgst;
    calcIgst += lineIgst;

    const bucket = rateBuckets.get(rate) || {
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
    rateBuckets.set(rate, bucket);
  }

  calcGrandTotal = roundCurrency(calcGrandTotal);
  calcSubtotal = roundCurrency(calcSubtotal);
  calcCgst = roundCurrency(calcCgst);
  calcSgst = roundCurrency(calcSgst);
  calcIgst = roundCurrency(calcIgst);
  const taxBreakdown = [...rateBuckets.values()]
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

  let cleanPhone = String(customerPhone || '').replace(/\D/g, '');
  if (sendWhatsApp) {
    if (!cleanPhone || cleanPhone.length < 10) {
      const err = new Error('Please enter a valid 10-digit WhatsApp number, or uncheck WhatsApp sending.');
      err.status = 400;
      throw err;
    }
    if (!sock || !isWaConnected) {
      const err = new Error('WhatsApp is not linked! Please link your studio WhatsApp QR first. Bill was NOT marked as completed.');
      err.status = 503;
      throw err;
    }
  }
  if (cleanPhone.length === 10) cleanPhone = `91${cleanPhone}`;

  return {
    jobNo: String(rawJobNo || '').trim(),
    date: date || new Date().toLocaleDateString('en-IN'),
    customerName: String(customerName || 'Walk-in Customer').trim() || 'Walk-in Customer',
    customerPlace: String(customerPlace || '').trim(),
    cleanPhone: cleanPhone || 'N/A',
    cleanCustomerGstin,
    placeOfSupply,
    supplyType,
    defaultGstRate,
    billItems,
    calcGrandTotal,
    calcSubtotal,
    calcCgst,
    calcSgst,
    calcIgst,
    taxBreakdown,
    sendWhatsApp: Boolean(sendWhatsApp),
    documentType: body.documentType === 'Sale' ? 'Sale' : 'Estimate',
    storeName,
    storeGstin,
    resolvedStoreStateCode,
    resolvedStoreStateName,
    storeAddress,
    storePhone,
    upiId,
    bankName,
    bankAccountNo,
    bankIfsc,
    invoiceTerms,
  };
}

function deductStockRequirements(stockRequirements) {
  for (const [itemId, required] of stockRequirements) {
    const deduction = db.prepare(
      `UPDATE Item
       SET stock = stock - ?
       WHERE id = ? AND stockTracked = 1
         AND LOWER(TRIM(baseUnit)) IN ('piece', 'pieces')
         AND isPackage = 0 AND stock >= ?`
    ).run(required, itemId, required);
    if (deduction.changes === 0) {
      const unavailable = db
        .prepare('SELECT name, stock, stockTracked, baseUnit, isPackage FROM Item WHERE id = ?')
        .get(itemId);
      if (!unavailable) {
        throw new Error('A linked inventory item no longer exists.');
      }
      if (isStockTrackedItem(unavailable)) {
        throw new Error(
          `Insufficient stock for "${unavailable.name}". Required: ${required}, Available: ${unavailable.stock}.`
        );
      }
    }
  }
}

function restoreStockRequirements(stockRequirements) {
  for (const [itemId, quantity] of stockRequirements) {
    db.prepare(
      `UPDATE Item
       SET stock = stock + ?
       WHERE id = ? AND stockTracked = 1
         AND LOWER(TRIM(baseUnit)) IN ('piece', 'pieces')
         AND isPackage = 0`
    ).run(quantity, itemId);
  }
}

// --- COMPLETE BILL (GST INCLUDED IN ITEM PRICES) ---
app.post('/api/complete-bill', async (req, res) => {
  try {
    const businessSettings = getBusinessSettings();
    const invoiceNo = String(req.body?.invoiceNo || '').trim();
    if (!invoiceNo || invoiceNo.includes('..') || path.isAbsolute(invoiceNo)) {
      return res.status(400).json({ error: 'A valid invoice number is required.' });
    }

    let prepared;
    try {
      prepared = prepareBillPayload(req.body || {}, businessSettings);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }

    const existing = db.prepare('SELECT * FROM Sale WHERE invoiceNo = ?').get(invoiceNo);
    if (existing) {
      const sameBill =
        Math.abs(Number(existing.total || 0) - prepared.calcGrandTotal) < 0.01 &&
        String(existing.customerName || '').trim().toLowerCase() ===
          prepared.customerName.toLowerCase();
      if (!sameBill) {
        return res.status(409).json({
          error: `Invoice number ${invoiceNo} is already used by another bill. Refresh the preview to get the next invoice number.`,
        });
      }
    }

    let stockRequirements;
    let savedItems;
    try {
      stockRequirements = getStockRequirements(prepared.billItems);
      savedItems = expandBillItems(prepared.billItems);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    if (!existing) {
      for (const [itemId, required] of stockRequirements) {
        const material = db.prepare(
          'SELECT id, name, stock, stockTracked, baseUnit, isPackage FROM Item WHERE id = ?'
        ).get(itemId);
        if (!material) {
          return res.status(400).json({ error: 'A linked inventory item no longer exists.' });
        }
        if (isStockTrackedItem(material) && material.stock < required) {
          return res.status(400).json({
            error: `Insufficient stock for "${material.name}". Required: ${required}, Available: ${material.stock}.`,
          });
        }
      }
    }

    const upiUri = `upi://pay?pa=${encodeURIComponent(String(prepared.upiId).trim())}&pn=${encodeURIComponent(prepared.storeName)}&am=${prepared.calcGrandTotal.toFixed(2)}&cu=INR`;
    const qrBuffer = await QRCode.toBuffer(upiUri, { width: 300, margin: 1 });

    const pdfBuffer = await buildInvoicePdfBuffer(
      {
        invoiceNo,
        jobNo: prepared.jobNo,
        documentType: prepared.documentType,
        date: prepared.date,
        customerName: prepared.customerName,
        customerPlace: prepared.customerPlace,
        customerPhone: prepared.cleanPhone,
        customerGstin: prepared.cleanCustomerGstin,
        placeOfSupply: prepared.placeOfSupply,
        supplyType: prepared.supplyType,
        defaultGstRate: prepared.defaultGstRate,
        items: savedItems,
        subtotal: prepared.calcSubtotal,
        cgst: prepared.calcCgst,
        sgst: prepared.calcSgst,
        igst: prepared.calcIgst,
        total: prepared.calcGrandTotal,
        storeName: prepared.storeName,
        storeGstin: prepared.storeGstin,
        storeStateCode: prepared.resolvedStoreStateCode,
        storeStateName: prepared.resolvedStoreStateName,
        storeAddress: prepared.storeAddress,
        storePhone: prepared.storePhone,
        upiId: prepared.upiId,
        bankName: prepared.bankName,
        bankAccountNo: prepared.bankAccountNo,
        bankIfsc: prepared.bankIfsc,
        invoiceTerms: prepared.invoiceTerms,
      },
      qrBuffer
    );

    const pdfFileName = `${invoiceNo}.pdf`;
    const fullPdfPath = path.resolve(archiveDir, pdfFileName);
    const resolvedArchiveDir = path.resolve(archiveDir);
    if (!fullPdfPath.startsWith(resolvedArchiveDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid invoice path.' });
    }
    fs.mkdirSync(path.dirname(fullPdfPath), { recursive: true });
    fs.writeFileSync(fullPdfPath, pdfBuffer);
    const publicPdfUrl = `/archives/${pdfFileName}`;

    let savedSale = existing;
    let billingCompleted = Boolean(existing);

    if (!existing) {
      const saleId = randomUUID();
      const executeCheckout = db.transaction(() => {
        db.prepare(
          `
          INSERT INTO Sale (
            id, invoiceNo, jobNo, customerName, customerPlace, customerPhone,
            customerGstin, placeOfSupply, supplyType,
            subtotal, total, paidAmount, balanceAmount,
            cgst, sgst, igst, taxBreakdownJson, itemsJson, pdfPath, documentType, synced
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        `
        ).run(
          saleId,
          invoiceNo,
          prepared.jobNo,
          prepared.customerName,
          prepared.customerPlace,
          prepared.cleanPhone,
          prepared.cleanCustomerGstin,
          prepared.placeOfSupply,
          prepared.supplyType,
          prepared.calcSubtotal,
          prepared.calcGrandTotal,
          prepared.calcGrandTotal,
          prepared.calcCgst,
          prepared.calcSgst,
          prepared.calcIgst,
          JSON.stringify(prepared.taxBreakdown),
          JSON.stringify(savedItems),
          publicPdfUrl,
          prepared.documentType
        );

        deductStockRequirements(stockRequirements);
        syncCustomerRecord(
          prepared.customerName,
          prepared.customerPlace,
          prepared.cleanPhone,
          invoiceNo
        );
      });

      executeCheckout();
      savedSale = db.prepare('SELECT * FROM Sale WHERE id = ?').get(saleId);
      billingCompleted = Boolean(savedSale);
    }

    if (!billingCompleted) {
      throw new Error(`Bill ${invoiceNo} was not committed; Google Drive upload was skipped.`);
    }

    const allCustomers = db
      .prepare('SELECT * FROM Customer ORDER BY balance DESC, updatedAt DESC')
      .all();

    const updatedItems = getItemsWithMaterials();
    res.json({
      success: true,
      sale: formatSaleResponse(savedSale),
      customers: allCustomers,
      items: updatedItems,
      deductedMaterialIds: [...stockRequirements.keys()],
      pdfUrl: publicPdfUrl,
      googleDrivePending: true,
      whatsappPending: prepared.sendWhatsApp,
      message: prepared.sendWhatsApp
        ? `${prepared.documentType === 'Sale' ? 'Sale bill' : 'Estimate'} #${invoiceNo} saved and will be sent to WhatsApp after printing, and added to ${prepared.customerName}'s pending balance!`
        : `${prepared.documentType === 'Sale' ? 'Sale bill' : 'Estimate'} #${invoiceNo} confirmed and added to ${prepared.customerName}'s pending balance!`,
    });

    setImmediate(async () => {
      try {
        const driveUrl = await uploadPdfToGoogleDrive(fullPdfPath, invoiceNo, prepared.date);
        if (driveUrl) {
          try {
            db.prepare('UPDATE Sale SET synced = 1 WHERE invoiceNo = ?').run(invoiceNo);
          } catch {}
          console.log(`PDF uploaded for ${invoiceNo}: ${driveUrl}`);
        } else {
          console.warn(`Google Drive PDF upload skipped for ${invoiceNo}.`);
        }
      } catch (driveError) {
        console.error(`Google Drive upload failed for ${invoiceNo}:`, driveError);
      }
    });
  } catch (err) {
    console.error('Complete bill error:', err);
    res.status(500).json({
      error: `Process failed: ${err.message}. Nothing was deducted or saved to the database.`,
    });
  }
});

// --- EDIT AN EXISTING BILL (ATOMIC STOCK DELTA, LEDGER & PDF UPDATE) ---
app.put('/api/sales/:id', async (req, res) => {
  try {
    const existingSale = db.prepare('SELECT * FROM Sale WHERE id = ?').get(req.params.id);
    if (!existingSale) {
      return res.status(404).json({ error: 'Bill not found.' });
    }

    const businessSettings = getBusinessSettings();
    let prepared;
    try {
      prepared = prepareBillPayload(req.body || {}, businessSettings);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }

    const invoiceNo = existingSale.invoiceNo;
    let oldItems = [];
    try {
      oldItems = JSON.parse(existingSale.itemsJson || '[]').filter((item) => !item.displayOnly);
    } catch {}

    let oldStockRequirements;
    let newStockRequirements;
    let savedItems;
    try {
      oldStockRequirements = getStockRequirements(oldItems);
      newStockRequirements = getStockRequirements(prepared.billItems);
      savedItems = expandBillItems(prepared.billItems);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const existingPaid = Number(existingSale.paidAmount || 0);
    const nextBalance = Math.max(0, roundCurrency(prepared.calcGrandTotal - existingPaid));

    const upiUri = `upi://pay?pa=${encodeURIComponent(String(prepared.upiId).trim())}&pn=${encodeURIComponent(prepared.storeName)}&am=${prepared.calcGrandTotal.toFixed(2)}&cu=INR`;
    const qrBuffer = await QRCode.toBuffer(upiUri, { width: 300, margin: 1 });
    const billDisplayDate =
      req.body?.date || new Date(existingSale.createdAt).toLocaleDateString('en-IN');

    const pdfBuffer = await buildInvoicePdfBuffer(
      {
        invoiceNo,
        jobNo: prepared.jobNo,
        documentType: prepared.documentType,
        date: billDisplayDate,
        customerName: prepared.customerName,
        customerPlace: prepared.customerPlace,
        customerPhone: prepared.cleanPhone,
        customerGstin: prepared.cleanCustomerGstin,
        placeOfSupply: prepared.placeOfSupply,
        supplyType: prepared.supplyType,
        defaultGstRate: prepared.defaultGstRate,
        items: savedItems,
        subtotal: prepared.calcSubtotal,
        cgst: prepared.calcCgst,
        sgst: prepared.calcSgst,
        igst: prepared.calcIgst,
        total: prepared.calcGrandTotal,
        storeName: prepared.storeName,
        storeGstin: prepared.storeGstin,
        storeStateCode: prepared.resolvedStoreStateCode,
        storeStateName: prepared.resolvedStoreStateName,
        storeAddress: prepared.storeAddress,
        storePhone: prepared.storePhone,
        upiId: prepared.upiId,
        bankName: prepared.bankName,
        bankAccountNo: prepared.bankAccountNo,
        bankIfsc: prepared.bankIfsc,
        invoiceTerms: prepared.invoiceTerms,
      },
      qrBuffer
    );

    const pdfFileName = `${invoiceNo}.pdf`;
    const fullPdfPath = path.resolve(archiveDir, pdfFileName);
    const resolvedArchiveDir = path.resolve(archiveDir);
    if (!fullPdfPath.startsWith(resolvedArchiveDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid invoice path.' });
    }
    fs.mkdirSync(path.dirname(fullPdfPath), { recursive: true });
    fs.writeFileSync(fullPdfPath, pdfBuffer);
    const publicPdfUrl = `/archives/${pdfFileName}`;

    const executeUpdate = db.transaction(() => {
      restoreStockRequirements(oldStockRequirements);
      deductStockRequirements(newStockRequirements);

      db.prepare(
        `
        UPDATE Sale
        SET jobNo = ?,
            customerName = ?,
            customerPlace = ?,
            customerPhone = ?,
            customerGstin = ?,
            placeOfSupply = ?,
            supplyType = ?,
            subtotal = ?,
            total = ?,
            balanceAmount = ?,
            cgst = ?,
            sgst = ?,
            igst = ?,
            taxBreakdownJson = ?,
            itemsJson = ?,
            pdfPath = ?,
            documentType = ?,
            synced = 0
        WHERE id = ?
      `
      ).run(
        prepared.jobNo,
        prepared.customerName,
        prepared.customerPlace,
        prepared.cleanPhone,
        prepared.cleanCustomerGstin,
        prepared.placeOfSupply,
        prepared.supplyType,
        prepared.calcSubtotal,
        prepared.calcGrandTotal,
        nextBalance,
        prepared.calcCgst,
        prepared.calcSgst,
        prepared.calcIgst,
        JSON.stringify(prepared.taxBreakdown),
        JSON.stringify(savedItems),
        publicPdfUrl,
        prepared.documentType,
        existingSale.id
      );

      syncCustomerRecord(
        existingSale.customerName,
        existingSale.customerPlace || '',
        existingSale.customerPhone || 'N/A',
        ''
      );
      syncCustomerRecord(
        prepared.customerName,
        prepared.customerPlace,
        prepared.cleanPhone,
        invoiceNo
      );
    });

    executeUpdate();
    const updatedSale = db.prepare('SELECT * FROM Sale WHERE id = ?').get(existingSale.id);
    const allCustomers = db
      .prepare('SELECT * FROM Customer ORDER BY balance DESC, updatedAt DESC')
      .all();
    const updatedItems = getItemsWithMaterials();

    res.json({
      success: true,
      sale: formatSaleResponse(updatedSale),
      customers: allCustomers,
      items: updatedItems,
      deductedMaterialIds: [...newStockRequirements.keys()],
      pdfUrl: publicPdfUrl,
      googleDrivePending: true,
      whatsappPending: prepared.sendWhatsApp,
      message: `${prepared.documentType === 'Sale' ? 'Sale bill' : 'Estimate'} #${invoiceNo} updated cleanly.`,
    });

    setImmediate(async () => {
      try {
        const driveUrl = await uploadPdfToGoogleDrive(fullPdfPath, invoiceNo, billDisplayDate);
        if (driveUrl) {
          try {
            db.prepare('UPDATE Sale SET synced = 1 WHERE id = ?').run(existingSale.id);
          } catch {}
          console.log(`Updated PDF uploaded for ${invoiceNo}: ${driveUrl}`);
        }
      } catch (driveError) {
        console.error(`Google Drive PDF re-upload failed for ${invoiceNo}:`, driveError);
      }
    });
  } catch (err) {
    console.error('Update bill error:', err);
    res.status(500).json({
      error: `Update failed: ${err.message}. Existing bill and stock were left unchanged.`,
    });
  }
});

app.post('/api/send-invoice-whatsapp', async (req, res) => {
  try {
    const invoiceNo = String(req.body?.invoiceNo || '').trim();
    if (!invoiceNo) return res.status(400).json({ error: 'Invoice number is required.' });
    await sendInvoicePdfToWhatsApp(invoiceNo);
    res.json({ success: true });
  } catch (err) {
    console.error(`WhatsApp invoice dispatch failed:`, err);
    res.status(500).json({ error: err.message });
  }
});

app.use((err, req, res, _next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'The uploaded data is too large. Split the spreadsheet into smaller files and try again.',
    });
  }
  console.error('Unhandled API error:', err);
  return res.status(500).json({ error: 'Unexpected server error.' });
});

app.use(express.static(path.join(__dirname, '../dist')));
app.get(/.*/, (req, res) => res.sendFile(path.join(__dirname, '../dist/index.html')));

const logDailyExport = (message) => {
  const entry = `${new Date().toISOString()} ${message}\n`;
  console.log(message);
  try {
    fs.appendFileSync(path.join(dataDir, 'scheduled-drive-exports.log'), entry);
  } catch (error) {
    console.error('Unable to write the scheduled export log:', error);
  }
};

const getStoredBackupStatus = () => {
  try {
    const row = db.prepare("SELECT value FROM AppSettings WHERE key = 'backupStatus'").get();
    if (!row) return {};
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const saveStoredBackupStatus = (patch) => {
  const next = { ...getStoredBackupStatus(), ...patch };
  try {
    db.prepare(`
      INSERT INTO AppSettings (key, value, updatedAt)
      VALUES ('backupStatus', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = CURRENT_TIMESTAMP
    `).run(JSON.stringify(next));
  } catch (err) {
    console.error('Unable to persist backup status:', err.message);
  }
  return next;
};

const getBackupStatusSummary = () => {
  const stored = getStoredBackupStatus();
  const pendingPdfCount = Number(
    db.prepare('SELECT COUNT(*) AS count FROM Sale WHERE synced = 0').get()?.count || 0
  );
  const totalSalesCount = Number(
    db.prepare('SELECT COUNT(*) AS count FROM Sale').get()?.count || 0
  );
  const lastSuccessMs = stored.lastSuccessAt ? Date.parse(stored.lastSuccessAt) : NaN;
  const ageHours = Number.isFinite(lastSuccessMs)
    ? (Date.now() - lastSuccessMs) / (1000 * 60 * 60)
    : null;
  const isOverdue =
    totalSalesCount > 0 && (!Number.isFinite(lastSuccessMs) || ageHours > 24);
  const hasError = Boolean(stored.lastError);
  const hasWarning = hasError || pendingPdfCount > 0 || isOverdue;

  return {
    lastSuccessAt: stored.lastSuccessAt || null,
    lastAttemptAt: stored.lastAttemptAt || null,
    lastError: stored.lastError || '',
    lastTrigger: stored.lastTrigger || '',
    pendingPdfCount,
    totalSalesCount,
    isOverdue,
    hasWarning,
    webhookConfigured: Boolean(GOOGLE_SCRIPT_WEBHOOK_URL),
  };
};

let activePdfSyncPromise = null;
const syncPendingDrivePdfs = async () => {
  if (!GOOGLE_SCRIPT_WEBHOOK_URL) return { synced: 0, failed: 0 };
  if (activePdfSyncPromise) return activePdfSyncPromise;

  activePdfSyncPromise = (async () => {
    let synced = 0;
    let failed = 0;
    let lastSyncError = '';

    try {
      const unsyncedSales = db
        .prepare('SELECT * FROM Sale WHERE synced = 0 ORDER BY createdAt ASC')
        .all();
      if (unsyncedSales.length === 0) return { synced: 0, failed: 0 };

      const businessSettings = getBusinessSettings();
      for (const sale of unsyncedSales) {
        try {
          const pdfFileName = `${sale.invoiceNo}.pdf`;
          const fullPdfPath = path.resolve(archiveDir, pdfFileName);
          const resolvedArchiveDir = path.resolve(archiveDir);
          if (!fullPdfPath.startsWith(resolvedArchiveDir + path.sep)) {
            continue;
          }

          const billDate = sale.createdAt
            ? new Date(sale.createdAt).toLocaleDateString('en-IN')
            : new Date().toLocaleDateString('en-IN');

          if (!fs.existsSync(fullPdfPath)) {
            let parsedItems = [];
            try {
              parsedItems = JSON.parse(sale.itemsJson || '[]');
            } catch {}
            const upiUri = `upi://pay?pa=${encodeURIComponent(String(businessSettings.upiId).trim())}&pn=${encodeURIComponent(businessSettings.businessName)}&am=${Number(sale.total || 0).toFixed(2)}&cu=INR`;
            const qrBuffer = await QRCode.toBuffer(upiUri, { width: 300, margin: 1 });
            const pdfBuffer = await buildInvoicePdfBuffer(
              {
                invoiceNo: sale.invoiceNo,
                jobNo: sale.jobNo || '',
                documentType: sale.documentType || 'Estimate',
                date: billDate,
                customerName: sale.customerName || 'Walk-in Customer',
                customerPlace: sale.customerPlace || '',
                customerPhone: sale.customerPhone || 'N/A',
                customerGstin: sale.customerGstin || '',
                placeOfSupply: sale.placeOfSupply || '',
                supplyType: sale.supplyType || 'INTRA_STATE',
                defaultGstRate: businessSettings.defaultGstRate,
                items: parsedItems,
                subtotal: Number(sale.subtotal || 0),
                cgst: Number(sale.cgst || 0),
                sgst: Number(sale.sgst || 0),
                igst: Number(sale.igst || 0),
                total: Number(sale.total || 0),
                storeName: businessSettings.businessName,
                storeGstin: businessSettings.gstin,
                storeStateCode: businessSettings.stateCode,
                storeStateName: businessSettings.stateName,
                storeAddress: businessSettings.address,
                storePhone: businessSettings.phone,
                upiId: businessSettings.upiId,
                bankName: businessSettings.bankName,
                bankAccountNo: businessSettings.bankAccountNo,
                bankIfsc: businessSettings.bankIfsc,
                invoiceTerms: businessSettings.invoiceTerms,
              },
              qrBuffer
            );
            fs.mkdirSync(path.dirname(fullPdfPath), { recursive: true });
            fs.writeFileSync(fullPdfPath, pdfBuffer);
          }

          const driveUrl = await uploadPdfToGoogleDrive(fullPdfPath, sale.invoiceNo, billDate);
          if (driveUrl) {
            db.prepare('UPDATE Sale SET synced = 1 WHERE id = ?').run(sale.id);
            synced += 1;
            console.log(`Synced pending PDF for ${sale.invoiceNo} to Google Drive.`);
          } else {
            failed += 1;
          }
        } catch (err) {
          failed += 1;
          lastSyncError = err.message;
          console.warn(`Retry PDF sync failed for ${sale.invoiceNo}:`, err.message);
        }
      }
    } finally {
      activePdfSyncPromise = null;
    }

    return { synced, failed, lastSyncError };
  })();

  return activePdfSyncPromise;
};

let activeBackupPromise = null;
const runDailyGoogleDriveExports = async (snapshotDate = new Date(), trigger = 'scheduled') => {
  if (activeBackupPromise) return activeBackupPromise;

  activeBackupPromise = (async () => {
    const attemptAt = new Date().toISOString();
    let succeeded = true;
    const errors = [];

    const pdfSyncResult = await syncPendingDrivePdfs();
    if (pdfSyncResult.failed > 0 && pdfSyncResult.lastSyncError) {
      errors.push(`Pending PDF sync (${pdfSyncResult.failed} failed): ${pdfSyncResult.lastSyncError}`);
    }

    try {
      const balanceFileId = await uploadCustomerBalancesToGoogleDrive(snapshotDate);
      if (balanceFileId) {
        logDailyExport(`Customer balance snapshot (${trigger}) uploaded to Google Drive.`);
      } else {
        succeeded = false;
        errors.push('Customer balance snapshot was not uploaded.');
        logDailyExport(`Customer balance snapshot (${trigger}) was not uploaded.`);
      }
    } catch (balanceError) {
      succeeded = false;
      errors.push(`Balances: ${balanceError.message}`);
      logDailyExport(`Google Drive customer balance export (${trigger}) failed: ${balanceError.message}`);
    }

    try {
      const backupId = await uploadDatabaseBackupToGoogleDrive(snapshotDate);
      if (backupId) {
        logDailyExport(`Database backup (${trigger}) uploaded to Google Drive.`);
      } else {
        succeeded = false;
        errors.push('Database backup was not uploaded.');
        logDailyExport(`Database backup (${trigger}) was not uploaded.`);
      }
    } catch (backupError) {
      succeeded = false;
      errors.push(`Database: ${backupError.message}`);
      logDailyExport(`Google Drive database backup (${trigger}) failed: ${backupError.message}`);
    }

    saveStoredBackupStatus({
      lastAttemptAt: attemptAt,
      lastTrigger: trigger,
      ...(succeeded
        ? { lastSuccessAt: new Date().toISOString(), lastError: '' }
        : { lastError: errors.join(' | ') }),
    });

    return succeeded;
  })().finally(() => {
    activeBackupPromise = null;
  });

  return activeBackupPromise;
};

const scheduleDailyGoogleDriveExports = () => {
  const now = new Date();
  const nextRun = new Date(now);
  nextRun.setHours(18, 0, 0, 0);
  if (nextRun <= now) nextRun.setDate(nextRun.getDate() + 1);

  setTimeout(async () => {
    await runDailyGoogleDriveExports(new Date(), 'scheduled');
    scheduleDailyGoogleDriveExports();
  }, nextRun.getTime() - now.getTime());
};

if (process.env.RUN_SCHEDULED_DRIVE_EXPORTS === '1') {
  try {
    const succeeded = await runDailyGoogleDriveExports(new Date(), 'scheduled');
    if (!succeeded) process.exitCode = 1;
  } catch (error) {
    logDailyExport(`6 PM Google Drive export failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
} else {
  const PORT = Number(process.env.PORT) || 5000;
  const server = app.listen(PORT, () => console.log('Backend running on port ' + PORT));
  if (process.env.EXTERNAL_DAILY_EXPORT_SCHEDULER !== '1') {
    scheduleDailyGoogleDriveExports();
  }
  if (process.env.DISABLE_BACKGROUND_SYNC !== '1') {
    setTimeout(() => {
      syncPendingDrivePdfs().catch((err) => console.warn('Initial PDF sync error:', err.message));
    }, 5000);
    setInterval(() => {
      syncPendingDrivePdfs().catch((err) => console.warn('Periodic PDF sync error:', err.message));
    }, 3 * 60 * 1000);
  }
  server.on('error', (err) => console.error('Server error:', err));
}