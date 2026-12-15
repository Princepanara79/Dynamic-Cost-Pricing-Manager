const readXlsxFile = require('read-excel-file/node');
const writeXlsxFile = require('write-excel-file/universal');
const { Decimal } = require('decimal.js');
const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const BulkPricingAndControlService = require('./BulkPricingAndControlService');
const { toDecimal } = require('../utils/decimalUtils');
const { ValidationError, parseDecimalInput } = require('../utils/validation');
const { UNIT_GROUPS, normalizeUnit, convertQuantity } = require('../utils/unitConversion');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_UNCOMPRESSED_ZIP_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 100;
const MAX_COMPRESSION_RATIO = 100;
const MAX_IMPORT_ROWS = 2000;
const MAX_IMPORT_COLS = 50;
const MAX_WORKSHEETS = 5;
const MAX_CELL_LENGTH = 1000;
const MAX_TOTAL_CHARS = 5_000_000;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/**
 * Inspect ZIP Central Directory (PK\x05\x06 + PK\x01\x02) BEFORE any decompression
 * to block ZIP bombs, excessive entry counts, and path-traversal entries.
 */
function inspectZipCentralDirectory(buffer) {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer[i] === 0x50 && buffer[i + 1] === 0x4b && buffer[i + 2] === 0x05 && buffer[i + 3] === 0x06) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new ValidationError('Malformed XLSX file: missing ZIP end-of-central-directory');
  }
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (totalEntries === 0 || totalEntries > MAX_ZIP_ENTRIES) {
    throw new ValidationError(`XLSX archive entry count (${totalEntries}) outside safe bounds (1-${MAX_ZIP_ENTRIES})`);
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new ValidationError('Malformed XLSX file: invalid central directory bounds');
  }

  let ptr = cdOffset;
  let totalUncompressed = 0;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new ValidationError('Malformed XLSX file: corrupt central directory entry');
    }
    const compSize = buffer.readUInt32LE(ptr + 20);
    const uncompSize = buffer.readUInt32LE(ptr + 24);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);
    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new ValidationError('Malformed XLSX file: inconsistent central directory and local file header');
    }
    const entryName = buffer.slice(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    if (entryName.includes('..') || entryName.startsWith('/') || entryName.startsWith('\\')) {
      throw new ValidationError('Unsafe archive entry path detected');
    }
    if (uncompSize > 10240 && (compSize === 0 || uncompSize / compSize > MAX_COMPRESSION_RATIO)) {
      throw new ValidationError('Suspicious ZIP compression ratio detected');
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_ZIP_BYTES) {
      throw new ValidationError('Expanded XLSX archive exceeds 20 MB safety limit');
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }
}

const MODULE_TEMPLATES = {
  raw_materials: {
    headers: ['name', 'code', 'category', 'unit', 'currentPrice', 'minStockLevel', 'reorderLevel', 'description'],
    sample: ['Cold Rolled Steel', 'RM-CRS-01', 'Metal', 'kg', '120.50', '100', '200', 'Standard grade CRCA sheet']
  },
  raw_material_prices: {
    headers: ['materialNameOrCode', 'newPrice', 'reason'],
    sample: ['Cold Rolled Steel', '132.00', 'Supplier quarterly revision']
  },
  suppliers: {
    headers: ['code', 'name', 'companyName', 'contactPerson', 'phone', 'email', 'city', 'state', 'gstin', 'paymentTerms', 'leadTimeDays'],
    sample: ['SUP-001', 'Apex Metals', 'Apex Metals Pvt Ltd', 'Rajesh Patel', '9876543210', 'sales@apexmetals.example', 'Ahmedabad', 'Gujarat', '24ABCDE1234F1Z5', 'Net 30', '7']
  },
  supplier_materials: {
    headers: ['supplierCode', 'materialNameOrCode', 'unit', 'quotedPrice', 'moq', 'orderIncrement', 'transportCost', 'discountPct', 'leadTimeDays', 'isPreferred'],
    sample: ['SUP-001', 'Cold Rolled Steel', 'kg', '118.00', '50', '10', '500', '0', '5', 'true']
  },
  components_bom: {
    headers: ['componentName', 'materialNameOrCode', 'quantity', 'unit', 'additionalCost', 'description'],
    sample: ['Steel Frame', 'Cold Rolled Steel', '2.5', 'kg', '15.00', 'Main structural frame']
  },
  products_bom: {
    headers: ['sku', 'name', 'category', 'componentName', 'componentQuantity', 'labourCost', 'machineCost', 'overheadCost', 'wastagePct', 'profitType', 'profitPercentage', 'hsnCode', 'taxRate'],
    sample: ['PROD-001', 'Industrial Chair', 'Seating', 'Steel Frame', '1', '50', '20', '10', '2', 'markup', '25', '9401', '18']
  },
  packaging_hierarchy: {
    headers: ['productSku', 'name', 'parentName', 'level', 'unitCost', 'unitsPerParent', 'productsPerUnit'],
    sample: ['PROD-001', 'Outer Carton', '', '0', '100', '1', '50']
  },
  clients: {
    headers: ['code', 'name', 'contact', 'email', 'phone', 'billingState', 'shippingState', 'gstin', 'notes'],
    sample: ['CLI-001', 'Metro Engineering', 'Amit Shah', 'procurement@metro.example', '9825012345', 'Gujarat', 'Gujarat', '24FGHIJ5678K1Z2', 'Key industrial buyer']
  },
  client_prices: {
    headers: ['clientCode', 'productSku', 'sellingPrice'],
    sample: ['CLI-001', 'PROD-001', '450.00']
  },
  pricing_tiers: {
    headers: ['productSku', 'clientCode', 'minQuantity', 'maxQuantity', 'unitPrice', 'discountPct'],
    sample: ['PROD-001', '', '100', '499', '140.00', '']
  },
  inventory_opening: {
    headers: ['materialNameOrCode', 'quantity', 'unitCost', 'notes'],
    sample: ['Cold Rolled Steel', '100', '120.00', 'Opening stock balance']
  }
};

function sanitizeCellForExport(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (FORMULA_PREFIX_RE.test(str)) {
    return `'${str}`;
  }
  return str;
}

function extractSafeCellText(cellValue) {
  if (cellValue === null || cellValue === undefined) return '';
  if (cellValue instanceof Date) return cellValue.toISOString().slice(0, 10);
  const str = String(cellValue).trim();
  if (str.length > MAX_CELL_LENGTH) {
    throw new ValidationError(`Cell value exceeds maximum length of ${MAX_CELL_LENGTH} characters`);
  }
  return str;
}

function parseCsvBuffer(buffer) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (text.length > MAX_TOTAL_CHARS) {
    throw new ValidationError('CSV content exceeds maximum allowed character limit');
  }
  const lines = [];
  let current = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      if (field.length > MAX_CELL_LENGTH) throw new ValidationError(`Cell exceeds ${MAX_CELL_LENGTH} characters`);
      current.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (field.length > MAX_CELL_LENGTH) throw new ValidationError(`Cell exceeds ${MAX_CELL_LENGTH} characters`);
      current.push(field.trim());
      if (current.some((c) => c !== '')) lines.push(current);
      if (lines.length > MAX_IMPORT_ROWS + 1) {
        throw new ValidationError(`Maximum ${MAX_IMPORT_ROWS} rows allowed per import`);
      }
      current = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || current.length > 0) {
    current.push(field.trim());
    if (current.some((c) => c !== '')) lines.push(current);
  }
  return lines;
}

function toWriteExcelRows(headers, rows) {
  const headerRow = headers.map((h) => ({ value: String(h), fontWeight: 'bold' }));
  const dataRows = rows.map((r) => r.map((v) => ({ value: sanitizeCellForExport(v), type: String })));
  return [headerRow, ...dataRows];
}

class ImportExportService {
  static async generateTemplate(moduleName, format = 'csv') {
    const tpl = MODULE_TEMPLATES[moduleName];
    if (!tpl) {
      throw new ValidationError(`Unsupported import module: ${moduleName}`);
    }

    if (format === 'xlsx') {
      const sheetData = toWriteExcelRows(tpl.headers, [tpl.sample]);
      const ab = await writeXlsxFile(sheetData).toArrayBuffer();
      return {
        buffer: Buffer.from(ab),
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: `${moduleName}_template.xlsx`
      };
    }

    const csv = [
      tpl.headers.join(','),
      tpl.sample.map((v) => `"${sanitizeCellForExport(v).replace(/"/g, '""')}"`).join(',')
    ].join('\r\n');
    return {
      buffer: Buffer.from(csv, 'utf8'),
      contentType: 'text/csv; charset=utf-8',
      fileName: `${moduleName}_template.csv`
    };
  }

  static async parseUploadedRows(buffer, fileName) {
    if (!buffer || buffer.length === 0) {
      throw new ValidationError('Empty upload file');
    }
    if (buffer.length > MAX_FILE_BYTES) {
      throw new ValidationError('File exceeds maximum allowed size of 2 MB');
    }

    const lowerName = (fileName || '').toLowerCase();
    if (!lowerName.endsWith('.xlsx') && !lowerName.endsWith('.csv')) {
      throw new ValidationError('Unsupported file type: only .csv and .xlsx files are allowed');
    }

    const ext = lowerName.endsWith('.xlsx') ? 'xlsx' : 'csv';
    let rows = [];

    if (ext === 'xlsx') {
      // Verify ZIP magic bytes (PK\x03\x04) and inspect Central Directory BEFORE decompressing
      if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
        throw new ValidationError('Malformed XLSX file: invalid archive signature');
      }
      inspectZipCentralDirectory(buffer);
      let allSheets;
      try {
        allSheets = await readXlsxFile(buffer);
      } catch {
        throw new ValidationError('Malformed or corrupted XLSX file');
      }
      if (!Array.isArray(allSheets) || allSheets.length === 0) {
        throw new ValidationError('Empty XLSX workbook');
      }
      if (allSheets.length > MAX_WORKSHEETS) {
        throw new ValidationError(`XLSX workbook exceeds maximum ${MAX_WORKSHEETS} worksheets`);
      }

      const rawRows = allSheets[0].data || [];
      if (rawRows.length > MAX_IMPORT_ROWS + 1) {
        throw new ValidationError(`Maximum ${MAX_IMPORT_ROWS} rows allowed per import`);
      }
      let totalChars = 0;
      for (const r of rawRows) {
        if (r.length > MAX_IMPORT_COLS) {
          throw new ValidationError(`Row exceeds maximum ${MAX_IMPORT_COLS} columns`);
        }
        const vals = r.map(extractSafeCellText);
        totalChars += vals.reduce((acc, v) => acc + v.length, 0);
        if (totalChars > MAX_TOTAL_CHARS) {
          throw new ValidationError('Decompressed spreadsheet content exceeds safety limit');
        }
        if (vals.some((v) => v !== '')) rows.push(vals);
      }
    } else {
      rows = parseCsvBuffer(buffer);
    }

    if (rows.length < 2) {
      throw new ValidationError('File must contain a header row and at least one data row');
    }
    if (rows.length - 1 > MAX_IMPORT_ROWS) {
      throw new ValidationError(`Maximum ${MAX_IMPORT_ROWS} rows allowed per import`);
    }

    const headers = rows[0].map((h) => h.trim());
    if (headers.length > MAX_IMPORT_COLS) {
      throw new ValidationError(`Maximum ${MAX_IMPORT_COLS} columns allowed`);
    }

    const dataRows = rows.slice(1).map((vals, idx) => {
      const obj = { _rowNumber: idx + 2 };
      headers.forEach((h, i) => {
        obj[h] = vals[i] !== undefined ? vals[i] : '';
      });
      return obj;
    });

    return { format: ext, headers, dataRows };
  }

  static async previewImport({ manufacturerId, userId, moduleName, mode = 'create_or_update', buffer, fileName }) {
    const tpl = MODULE_TEMPLATES[moduleName];
    if (!tpl) throw new ValidationError(`Unsupported import module: ${moduleName}`);

    const { format, headers, dataRows } = await this.parseUploadedRows(buffer, fileName);

    const unknownCols = headers.filter((h) => !tpl.headers.includes(h));
    if (unknownCols.length > 0) {
      throw new ValidationError(`Unsupported columns: ${unknownCols.join(', ')}`);
    }

    const [materials, suppliers, clients, components, products] = await Promise.all([
      prisma.rawMaterial.findMany({ where: { manufacturerId, isArchived: false } }),
      prisma.supplier.findMany({ where: { manufacturerId, isArchived: false } }),
      prisma.client.findMany({ where: { manufacturerId, isArchived: false } }),
      prisma.component.findMany({ where: { manufacturerId, isArchived: false } }),
      prisma.product.findMany({ where: { manufacturerId, isArchived: false } })
    ]);

    const matByName = new Map(materials.map((m) => [m.name.toLowerCase(), m]));
    const matByCode = new Map(materials.filter((m) => m.code).map((m) => [m.code.toLowerCase(), m]));
    const supByCode = new Map(suppliers.map((s) => [s.code.toLowerCase(), s]));
    const clientByCode = new Map(clients.map((c) => [c.code.toLowerCase(), c]));
    const compByName = new Map(components.map((c) => [c.name.toLowerCase(), c]));
    const prodBySku = new Map(products.map((p) => [p.sku.toLowerCase(), p]));

    const validItems = [];
    const errors = [];
    const seenKeys = new Set();

    const findMat = (val) => {
      const k = (val || '').toLowerCase();
      return matByCode.get(k) || matByName.get(k);
    };

    if (moduleName === 'components_bom') {
      const grouped = new Map();
      for (const r of dataRows) {
        try {
          if (!r.componentName || !r.materialNameOrCode) throw new Error('componentName and materialNameOrCode are required');
          const mat = findMat(r.materialNameOrCode);
          if (!mat) throw new Error(`Raw material not found: ${r.materialNameOrCode}`);
          const qty = parseDecimalInput(r.quantity, 'quantity', { required: true, min: 0.0001 });
          const unit = r.unit ? String(r.unit).trim() : mat.unit;
          convertQuantity(qty, unit, mat.unit);
          const addCost = r.additionalCost !== '' ? parseDecimalInput(r.additionalCost, 'additionalCost', { min: 0 }) : toDecimal(0);

          const cKey = r.componentName.toLowerCase();
          if (!grouped.has(cKey)) {
            const existing = compByName.get(cKey);
            if (mode === 'create_only' && existing) throw new Error(`Component already exists: ${r.componentName}`);
            if (mode === 'update_only' && !existing) throw new Error(`Component not found for update: ${r.componentName}`);
            grouped.set(cKey, {
              _rowNumber: r._rowNumber,
              action: existing ? 'update' : 'create',
              existingId: existing ? existing.id : null,
              data: {
                name: r.componentName,
                description: r.description || null,
                additionalCost: Number(addCost.toFixed(4)),
                materials: []
              }
            });
          }
          grouped.get(cKey).data.materials.push({
            rawMaterialId: mat.id,
            quantity: Number(qty.toFixed(4)),
            unit
          });
        } catch (err) {
          errors.push({ rowNumber: r._rowNumber, error: err.message });
        }
      }
      for (const item of grouped.values()) validItems.push(item);
    } else if (moduleName === 'products_bom') {
      const grouped = new Map();
      for (const r of dataRows) {
        try {
          if (!r.sku || !r.name || !r.componentName) throw new Error('sku, name, and componentName are required');
          const comp = compByName.get(r.componentName.toLowerCase());
          if (!comp) throw new Error(`Component not found: ${r.componentName}`);
          const compQty = parseDecimalInput(r.componentQuantity || 1, 'componentQuantity', { required: true, min: 0.0001 });

          const sKey = r.sku.toLowerCase();
          if (!grouped.has(sKey)) {
            const existing = prodBySku.get(sKey);
            if (mode === 'create_only' && existing) throw new Error(`Product SKU already exists: ${r.sku}`);
            if (mode === 'update_only' && !existing) throw new Error(`Product SKU not found for update: ${r.sku}`);
            const labourCost = r.labourCost !== '' ? parseDecimalInput(r.labourCost, 'labourCost', { min: 0 }) : toDecimal(0);
            const machineCost = r.machineCost !== '' ? parseDecimalInput(r.machineCost, 'machineCost', { min: 0 }) : toDecimal(0);
            const overheadCost = r.overheadCost !== '' ? parseDecimalInput(r.overheadCost, 'overheadCost', { min: 0 }) : toDecimal(0);
            const wastagePct = r.wastagePct !== '' ? parseDecimalInput(r.wastagePct, 'wastagePct', { min: 0, max: 99.99 }) : toDecimal(0);
            const profitPct = r.profitPercentage !== '' ? parseDecimalInput(r.profitPercentage, 'profitPercentage', { min: 0, max: 99.99 }) : toDecimal(0);
            const taxRate = r.taxRate !== '' ? parseDecimalInput(r.taxRate, 'taxRate', { min: 0, max: 100 }) : null;
            grouped.set(sKey, {
              _rowNumber: r._rowNumber,
              action: existing ? 'update' : 'create',
              existingId: existing ? existing.id : null,
              data: {
                sku: r.sku,
                name: r.name,
                category: r.category || null,
                labourCost: Number(labourCost.toFixed(4)),
                machineCost: Number(machineCost.toFixed(4)),
                manufacturingOverhead: Number(overheadCost.toFixed(4)),
                wastagePct: Number(wastagePct.toFixed(4)),
                profitType: r.profitType === 'margin' ? 'margin' : 'markup',
                profitPercentage: Number(profitPct.toFixed(4)),
                hsnCode: r.hsnCode || null,
                taxRate: taxRate !== null ? Number(taxRate.toFixed(2)) : null,
                components: []
              }
            });
          }
          grouped.get(sKey).data.components.push({
            componentId: comp.id,
            quantity: Number(compQty.toFixed(4))
          });
        } catch (err) {
          errors.push({ rowNumber: r._rowNumber, error: err.message });
        }
      }
      for (const item of grouped.values()) validItems.push(item);
    } else if (moduleName === 'packaging_hierarchy') {
      const grouped = new Map();
      for (const r of dataRows) {
        try {
          if (!r.productSku || !r.name) throw new Error('productSku and name are required');
          const prod = prodBySku.get(r.productSku.toLowerCase());
          if (!prod) throw new Error(`Product SKU not found: ${r.productSku}`);
          const unitCost = parseDecimalInput(r.unitCost, 'unitCost', { required: true, min: 0 });
          const unitsPerParent = parseInt(r.unitsPerParent || '1', 10);
          const productsPerUnit = parseInt(r.productsPerUnit || '1', 10);
          if (!Number.isInteger(unitsPerParent) || unitsPerParent <= 0) throw new Error('unitsPerParent must be a positive integer');
          if (!Number.isInteger(productsPerUnit) || productsPerUnit <= 0) throw new Error('productsPerUnit must be a positive integer');

          const pKey = r.productSku.toLowerCase();
          if (!grouped.has(pKey)) {
            grouped.set(pKey, {
              _rowNumber: r._rowNumber,
              action: 'update',
              existingId: prod.id,
              data: { productId: prod.id, sku: prod.sku, rows: [] }
            });
          }
          grouped.get(pKey).data.rows.push({
            name: r.name,
            parentName: r.parentName || null,
            level: parseInt(r.level || '0', 10) || 0,
            unitCost: Number(unitCost.toFixed(4)),
            unitsPerParent,
            productsPerUnit
          });
        } catch (err) {
          errors.push({ rowNumber: r._rowNumber, error: err.message });
        }
      }
      // Validate parentName -> parentIndex and hierarchy consistency
      for (const item of grouped.values()) {
        try {
          const nameToIdx = new Map();
          item.data.rows.forEach((row, idx) => nameToIdx.set(row.name.toLowerCase(), idx));
          const configs = item.data.rows.map((row) => {
            let parentIndex = null;
            if (row.parentName) {
              if (!nameToIdx.has(row.parentName.toLowerCase())) {
                throw new Error(`Parent packaging '${row.parentName}' not found in SKU ${item.data.sku}`);
              }
              parentIndex = nameToIdx.get(row.parentName.toLowerCase());
            }
            return {
              name: row.name,
              parentIndex,
              level: row.level,
              unitCost: row.unitCost,
              unitsPerParent: row.unitsPerParent,
              productsPerUnit: row.productsPerUnit
            };
          });
          CostCalculationService.validateAndOrderPackagingHierarchy(configs);
          item.data.packagingConfigs = configs;
          delete item.data.rows;
          validItems.push(item);
        } catch (err) {
          errors.push({ rowNumber: item._rowNumber, error: err.message });
        }
      }
    } else {
      for (const r of dataRows) {
        try {
          if (moduleName === 'raw_materials') {
            if (!r.name || !r.category || !r.unit) throw new Error('name, category, and unit are required');
            if (!UNIT_GROUPS[normalizeUnit(r.unit)]) throw new Error(`Unsupported unit: ${r.unit}`);
            const price = parseDecimalInput(r.currentPrice, 'currentPrice', { required: true, min: 0 });
            const minStock = r.minStockLevel !== '' ? parseDecimalInput(r.minStockLevel, 'minStockLevel', { min: 0 }) : toDecimal(0);
            const reorder = r.reorderLevel !== '' ? parseDecimalInput(r.reorderLevel, 'reorderLevel', { min: 0 }) : toDecimal(0);
            const key = r.name.toLowerCase();
            if (seenKeys.has(key)) throw new Error(`Duplicate material in file: ${r.name}`);
            seenKeys.add(key);

            const exists = matByName.has(key);
            if (mode === 'create_only' && exists) throw new Error(`Material already exists: ${r.name}`);
            if (mode === 'update_only' && !exists) throw new Error(`Material not found for update: ${r.name}`);

            validItems.push({
              _rowNumber: r._rowNumber,
              action: exists ? 'update' : 'create',
              existingId: exists ? matByName.get(key).id : null,
              data: {
                name: r.name,
                code: r.code || null,
                category: r.category,
                unit: r.unit,
                currentPrice: Number(price.toFixed(4)),
                minStockLevel: Number(minStock.toFixed(4)),
                reorderLevel: Number(reorder.toFixed(4)),
                description: r.description || null
              }
            });
          } else if (moduleName === 'raw_material_prices') {
            const mat = findMat(r.materialNameOrCode);
            if (!mat) throw new Error(`Raw material not found: ${r.materialNameOrCode}`);
            if (seenKeys.has(mat.id)) throw new Error(`Duplicate material in file: ${r.materialNameOrCode}`);
            seenKeys.add(mat.id);
            const newPrice = parseDecimalInput(r.newPrice, 'newPrice', { required: true, min: 0 });
            validItems.push({
              _rowNumber: r._rowNumber,
              action: 'update',
              data: {
                rawMaterialId: mat.id,
                name: mat.name,
                currentPrice: Number(toDecimal(mat.currentPrice).toFixed(4)),
                newPrice: Number(newPrice.toFixed(4)),
                reason: r.reason || 'Bulk spreadsheet import'
              }
            });
          } else if (moduleName === 'suppliers') {
            if (!r.code || !r.name) throw new Error('code and name are required');
            const key = r.code.toLowerCase();
            if (seenKeys.has(key)) throw new Error(`Duplicate supplier code in file: ${r.code}`);
            seenKeys.add(key);
            const exists = supByCode.has(key);
            if (mode === 'create_only' && exists) throw new Error(`Supplier code already exists: ${r.code}`);
            if (mode === 'update_only' && !exists) throw new Error(`Supplier code not found: ${r.code}`);
            const leadTime = r.leadTimeDays !== '' ? Number(r.leadTimeDays) : 0;
            if (!Number.isInteger(leadTime) || leadTime < 0) throw new Error('Invalid leadTimeDays');
            validItems.push({
              _rowNumber: r._rowNumber,
              action: exists ? 'update' : 'create',
              existingId: exists ? supByCode.get(key).id : null,
              data: {
                code: r.code, name: r.name, companyName: r.companyName || null, contactPerson: r.contactPerson || null,
                phone: r.phone || null, email: r.email || null, city: r.city || null, state: r.state || null,
                gstin: r.gstin || null, paymentTerms: r.paymentTerms || null, leadTimeDays: leadTime
              }
            });
          } else if (moduleName === 'supplier_materials') {
            const sup = supByCode.get((r.supplierCode || '').toLowerCase());
            const mat = findMat(r.materialNameOrCode);
            if (!sup) throw new Error(`Supplier not found: ${r.supplierCode}`);
            if (!mat) throw new Error(`Raw material not found: ${r.materialNameOrCode}`);
            const unit = r.unit ? String(r.unit).trim() : mat.unit;
            convertQuantity(1, unit, mat.unit);
            const quotedPrice = parseDecimalInput(r.quotedPrice, 'quotedPrice', { required: true, min: 0 });
            const moq = r.moq !== '' ? parseDecimalInput(r.moq, 'moq', { min: 0.0001 }) : toDecimal(1);
            const orderIncrement = r.orderIncrement !== '' ? parseDecimalInput(r.orderIncrement, 'orderIncrement', { min: 0.0001 }) : toDecimal(1);
            const transportCost = r.transportCost !== '' ? parseDecimalInput(r.transportCost, 'transportCost', { min: 0 }) : toDecimal(0);
            const discountPct = r.discountPct !== '' ? parseDecimalInput(r.discountPct, 'discountPct', { min: 0, max: 100 }) : toDecimal(0);
            const leadTimeDays = r.leadTimeDays !== '' ? Number(r.leadTimeDays) : 0;
            const key = `${sup.id}:${mat.id}`;
            if (seenKeys.has(key)) throw new Error('Duplicate supplier+material in file');
            seenKeys.add(key);
            validItems.push({
              _rowNumber: r._rowNumber,
              action: 'upsert',
              data: {
                supplierId: sup.id,
                rawMaterialId: mat.id,
                unit,
                quotedPrice: Number(quotedPrice.toFixed(4)),
                moq: Number(moq.toFixed(4)),
                orderIncrement: Number(orderIncrement.toFixed(4)),
                transportCost: Number(transportCost.toFixed(2)),
                discountPct: Number(discountPct.toFixed(2)),
                leadTimeDays: Number.isInteger(leadTimeDays) && leadTimeDays >= 0 ? leadTimeDays : 0,
                isPreferred: String(r.isPreferred).toLowerCase() === 'true'
              }
            });
          } else if (moduleName === 'clients') {
            if (!r.code || !r.name) throw new Error('code and name are required');
            const key = r.code.toLowerCase();
            if (seenKeys.has(key)) throw new Error(`Duplicate client code in file: ${r.code}`);
            seenKeys.add(key);
            const exists = clientByCode.has(key);
            if (mode === 'create_only' && exists) throw new Error(`Client code already exists: ${r.code}`);
            if (mode === 'update_only' && !exists) throw new Error(`Client code not found: ${r.code}`);
            validItems.push({
              _rowNumber: r._rowNumber,
              action: exists ? 'update' : 'create',
              existingId: exists ? clientByCode.get(key).id : null,
              data: {
                code: r.code, name: r.name, contact: r.contact || null, email: r.email || null,
                phone: r.phone || null, billingState: r.billingState || null, shippingState: r.shippingState || null,
                gstin: r.gstin || null, notes: r.notes || null
              }
            });
          } else if (moduleName === 'client_prices') {
            const client = clientByCode.get((r.clientCode || '').toLowerCase());
            const prod = prodBySku.get((r.productSku || '').toLowerCase());
            if (!client) throw new Error(`Client not found: ${r.clientCode}`);
            if (!prod) throw new Error(`Product SKU not found: ${r.productSku}`);
            const sellingPrice = parseDecimalInput(r.sellingPrice, 'sellingPrice', { required: true, min: 0 });
            const key = `${client.id}:${prod.id}`;
            if (seenKeys.has(key)) throw new Error('Duplicate client+product in file');
            seenKeys.add(key);
            validItems.push({
              _rowNumber: r._rowNumber,
              action: 'upsert',
              data: { clientId: client.id, productId: prod.id, sellingPrice: Number(sellingPrice.toFixed(4)) }
            });
          } else if (moduleName === 'pricing_tiers') {
            const prod = prodBySku.get((r.productSku || '').toLowerCase());
            if (!prod) throw new Error(`Product SKU not found: ${r.productSku}`);
            let clientId = null;
            if (r.clientCode) {
              const client = clientByCode.get(r.clientCode.toLowerCase());
              if (!client) throw new Error(`Client not found: ${r.clientCode}`);
              clientId = client.id;
            }
            const minQty = parseDecimalInput(r.minQuantity, 'minQuantity', { required: true, min: 0.0001 });
            const maxQty = r.maxQuantity !== '' ? parseDecimalInput(r.maxQuantity, 'maxQuantity', { min: 0.0001 }) : null;
            if (maxQty && maxQty.lt(minQty)) throw new Error('maxQuantity cannot be less than minQuantity');
            const unitPrice = r.unitPrice !== '' ? parseDecimalInput(r.unitPrice, 'unitPrice', { min: 0 }) : null;
            const discountPct = r.discountPct !== '' ? parseDecimalInput(r.discountPct, 'discountPct', { min: 0, max: 100 }) : null;
            if (!unitPrice && !discountPct) throw new Error('Either unitPrice or discountPct is required');
            validItems.push({
              _rowNumber: r._rowNumber,
              action: 'create',
              data: {
                productId: prod.id, clientId,
                minQuantity: Number(minQty.toFixed(4)),
                maxQuantity: maxQty ? Number(maxQty.toFixed(4)) : null,
                unitPrice: unitPrice ? Number(unitPrice.toFixed(4)) : null,
                discountPct: discountPct ? Number(discountPct.toFixed(4)) : null
              }
            });
          } else if (moduleName === 'inventory_opening') {
            const mat = findMat(r.materialNameOrCode);
            if (!mat) throw new Error(`Raw material not found: ${r.materialNameOrCode}`);
            const qty = parseDecimalInput(r.quantity, 'quantity', { required: true, min: 0.0001 });
            const unitCost = parseDecimalInput(r.unitCost, 'unitCost', { required: true, min: 0 });
            validItems.push({
              _rowNumber: r._rowNumber,
              action: 'create',
              data: {
                rawMaterialId: mat.id, unit: mat.unit,
                quantity: Number(qty.toFixed(4)), unitCost: Number(unitCost.toFixed(4)),
                notes: r.notes || 'Imported opening balance'
              }
            });
          }
        } catch (err) {
          errors.push({ rowNumber: r._rowNumber, error: err.message });
        }
      }
    }

    const job = await prisma.importJob.create({
      data: {
        manufacturerId,
        module: moduleName,
        fileName: fileName || `import.${format}`,
        format,
        mode,
        status: 'previewed',
        totalRows: dataRows.length,
        validRows: validItems.length,
        invalidRows: errors.length,
        payloadJson: validItems,
        errorsJson: errors,
        createdByUserId: userId
      }
    });

    return {
      importJobId: job.id,
      module: moduleName,
      fileName: job.fileName,
      totalRows: job.totalRows,
      validRows: job.validRows,
      invalidRows: job.invalidRows,
      previewRows: validItems.slice(0, 50),
      errors
    };
  }

  static async confirmImport({ manufacturerId, userId, importJobId }) {
    const job = await prisma.importJob.findFirst({
      where: { id: importJobId, manufacturerId }
    });
    if (!job) throw new ValidationError('Import job not found');
    if (job.status !== 'previewed') {
      throw new ValidationError(`Import job already ${job.status}; duplicate confirmation rejected`);
    }

    const items = Array.isArray(job.payloadJson) ? job.payloadJson : [];
    let createdCount = 0;
    let updatedCount = 0;
    const skippedCount = 0;

    if (job.module === 'raw_material_prices' && items.length > 0) {
      const policy = await prisma.approvalPolicy.findUnique({
        where: { manufacturerId_operationType: { manufacturerId, operationType: 'bulk_material_price' } }
      });
      if (policy?.requiresApproval) {
        const updates = items.map((i) => ({ rawMaterialId: i.data.rawMaterialId, newPrice: i.data.newPrice }));
        const preview = await BulkPricingAndControlService.previewBulkPriceUpdates(manufacturerId, updates);
        const reqRow = await prisma.priceChangeRequest.create({
          data: {
            manufacturerId,
            requestType: 'bulk_material_price',
            status: 'pending',
            reason: `Bulk import job #${job.id} (${job.fileName})`,
            payloadJson: { updates },
            baselineSnapshotJson: preview.baselineSnapshot,
            impactPreviewJson: preview,
            requestedByUserId: userId
          }
        });
        await prisma.importJob.update({
          where: { id: job.id },
          data: { status: 'completed', confirmedAt: new Date(), updatedCount: 0 }
        });
        return { importJobId: job.id, requiresApproval: true, priceChangeRequest: reqRow };
      }

      const result = await BulkPricingAndControlService.applyBulkMaterialPriceUpdates(
        manufacturerId,
        userId,
        items.map((i) => ({ rawMaterialId: i.data.rawMaterialId, newPrice: i.data.newPrice })),
        `Bulk import job #${job.id} (${job.fileName})`
      );
      updatedCount = result.updatedMaterialsCount;
    } else {
      await prisma.$transaction(async (tx) => {
        await CostCalculationService.acquireTenantCostLock(tx, manufacturerId);

        for (const item of items) {
          if (job.module === 'raw_materials') {
            if (item.action === 'create') {
              await tx.rawMaterial.create({ data: { manufacturerId, ...item.data } });
              createdCount++;
            } else {
              await tx.rawMaterial.update({
                where: { id: item.existingId },
                data: {
                  code: item.data.code,
                  category: item.data.category,
                  minStockLevel: item.data.minStockLevel,
                  reorderLevel: item.data.reorderLevel,
                  description: item.data.description
                }
              });
              updatedCount++;
            }
          } else if (job.module === 'suppliers') {
            if (item.action === 'create') {
              await tx.supplier.create({ data: { manufacturerId, ...item.data } });
              createdCount++;
            } else {
              await tx.supplier.update({ where: { id: item.existingId }, data: item.data });
              updatedCount++;
            }
          } else if (job.module === 'supplier_materials') {
            const existingSm = await tx.supplierMaterial.findUnique({
              where: { supplierId_rawMaterialId: { supplierId: item.data.supplierId, rawMaterialId: item.data.rawMaterialId } }
            });
            const sm = await tx.supplierMaterial.upsert({
              where: { supplierId_rawMaterialId: { supplierId: item.data.supplierId, rawMaterialId: item.data.rawMaterialId } },
              create: { manufacturerId, ...item.data },
              update: { ...item.data }
            });
            if (!existingSm || !toDecimal(existingSm.quotedPrice).equals(item.data.quotedPrice)) {
              await tx.supplierPriceHistory.create({
                data: {
                  manufacturerId,
                  supplierId: item.data.supplierId,
                  rawMaterialId: item.data.rawMaterialId,
                  supplierMaterialId: sm.id,
                  previousPrice: existingSm ? existingSm.quotedPrice : 0,
                  newPrice: item.data.quotedPrice,
                  changedByUserId: userId,
                  reason: `Imported via job #${job.id}`
                }
              });
            }
            if (existingSm) updatedCount++;
            else createdCount++;
          } else if (job.module === 'components_bom') {
            const rmIds = [...new Set(item.data.materials.map((m) => m.rawMaterialId))];
            const rms = await tx.rawMaterial.findMany({ where: { id: { in: rmIds }, manufacturerId } });
            const rmMap = new Map(rms.map((r) => [r.id, r]));
            const { calculatedMaterials, totalMaterialCost } = CostCalculationService.buildComponentMaterialsData(item.data.materials, rmMap);
            const currentCost = totalMaterialCost.plus(toDecimal(item.data.additionalCost));

            if (item.action === 'create') {
              await tx.component.create({
                data: {
                  manufacturerId,
                  name: item.data.name,
                  description: item.data.description,
                  additionalCost: item.data.additionalCost,
                  currentCost,
                  materials: { create: calculatedMaterials }
                }
              });
              createdCount++;
            } else {
              await tx.componentMaterial.deleteMany({ where: { componentId: item.existingId } });
              await tx.component.update({
                where: { id: item.existingId },
                data: {
                  description: item.data.description,
                  additionalCost: item.data.additionalCost,
                  currentCost,
                  materials: { create: calculatedMaterials }
                }
              });
              updatedCount++;
            }
          } else if (job.module === 'products_bom') {
            const compIds = [...new Set(item.data.components.map((c) => c.componentId))];
            const comps = await tx.component.findMany({ where: { id: { in: compIds }, manufacturerId } });
            const compMap = new Map(comps.map((c) => [c.id, c]));
            const costing = CostCalculationService.buildProductCostingData({
              components: item.data.components,
              compMap,
              packagingConfigs: [],
              labourCost: item.data.labourCost,
              machineCost: item.data.machineCost,
              manufacturingOverhead: item.data.manufacturingOverhead,
              wastagePct: item.data.wastagePct,
              profitType: item.data.profitType,
              profitPercentage: item.data.profitPercentage
            });

            if (item.action === 'create') {
              await tx.product.create({
                data: {
                  manufacturerId,
                  sku: item.data.sku,
                  name: item.data.name,
                  category: item.data.category,
                  labourCost: item.data.labourCost,
                  machineCost: item.data.machineCost,
                  manufacturingOverhead: item.data.manufacturingOverhead,
                  wastagePct: item.data.wastagePct,
                  profitType: item.data.profitType,
                  profitPercentage: item.data.profitPercentage,
                  hsnCode: item.data.hsnCode,
                  taxRate: item.data.taxRate,
                  materialCost: costing.mfgResult.materialCost,
                  wastageCost: costing.mfgResult.wastageCost,
                  manufacturingCost: costing.mfgResult.totalManufacturingCost,
                  recommendedSellingPrice: costing.pricing.sellingPrice,
                  components: { create: costing.calculatedComponents }
                }
              });
              createdCount++;
            } else {
              await tx.productComponent.deleteMany({ where: { productId: item.existingId } });
              await tx.product.update({
                where: { id: item.existingId },
                data: {
                  name: item.data.name,
                  category: item.data.category,
                  labourCost: item.data.labourCost,
                  machineCost: item.data.machineCost,
                  manufacturingOverhead: item.data.manufacturingOverhead,
                  wastagePct: item.data.wastagePct,
                  profitType: item.data.profitType,
                  profitPercentage: item.data.profitPercentage,
                  hsnCode: item.data.hsnCode,
                  taxRate: item.data.taxRate,
                  materialCost: costing.mfgResult.materialCost,
                  wastageCost: costing.mfgResult.wastageCost,
                  manufacturingCost: costing.mfgResult.totalManufacturingCost,
                  recommendedSellingPrice: costing.pricing.sellingPrice,
                  components: { create: costing.calculatedComponents }
                }
              });
              updatedCount++;
            }
          } else if (job.module === 'packaging_hierarchy') {
            const prod = await tx.product.findFirst({ where: { id: item.data.productId, manufacturerId } });
            if (prod) {
              const pkgCost = CostCalculationService.calculatePackagingCostPerProduct(item.data.packagingConfigs);
              await tx.packagingConfig.deleteMany({ where: { productId: prod.id } });
              await CostCalculationService.persistPackagingHierarchyInsideTx(tx, prod.id, item.data.packagingConfigs);
              const mfgCalc = CostCalculationService.calculateManufacturingCost({
                materialCost: prod.materialCost,
                labourCost: prod.labourCost,
                machineCost: prod.machineCost,
                manufacturingOverhead: prod.manufacturingOverhead,
                otherCost: prod.otherCost,
                packagingCost: pkgCost,
                transportationCost: prod.transportationCost,
                wastagePct: prod.wastagePct
              });
              const priceCalc = CostCalculationService.calculatePricing({
                manufacturingCost: mfgCalc.totalManufacturingCost,
                profitType: prod.profitType,
                profitPercentage: prod.profitPercentage,
                givenSellingPrice: prod.givenSellingPrice
              });
              await tx.product.update({
                where: { id: prod.id },
                data: {
                  packagingCost: pkgCost,
                  wastageCost: mfgCalc.wastageCost,
                  manufacturingCost: mfgCalc.totalManufacturingCost,
                  recommendedSellingPrice: priceCalc.recommendedSellingPrice
                }
              });
              updatedCount++;
            }
          } else if (job.module === 'clients') {
            if (item.action === 'create') {
              await tx.client.create({ data: { manufacturerId, ...item.data } });
              createdCount++;
            } else {
              await tx.client.update({ where: { id: item.existingId }, data: item.data });
              updatedCount++;
            }
          } else if (job.module === 'client_prices') {
            const prod = await tx.product.findFirst({ where: { id: item.data.productId, manufacturerId } });
            const cost = toDecimal(prod.manufacturingCost);
            const selling = toDecimal(item.data.sellingPrice);
            const profit = selling.minus(cost);
            const markup = cost.gt(0) ? profit.dividedBy(cost).times(100) : toDecimal(0);
            const margin = selling.gt(0) ? profit.dividedBy(selling).times(100) : toDecimal(0);
            await tx.clientProductPrice.upsert({
              where: { clientId_productId: { clientId: item.data.clientId, productId: item.data.productId } },
              create: {
                manufacturerId, clientId: item.data.clientId, productId: item.data.productId,
                sellingPrice: selling, profit, markup, profitMargin: margin
              },
              update: { sellingPrice: selling, profit, markup, profitMargin: margin, isActive: true }
            });
            updatedCount++;
          } else if (job.module === 'pricing_tiers') {
            await tx.pricingTier.create({ data: { manufacturerId, ...item.data } });
            createdCount++;
          } else if (job.module === 'inventory_opening') {
            const mat = await tx.rawMaterial.findFirst({ where: { id: item.data.rawMaterialId, manufacturerId } });
            const curQty = toDecimal(mat.onHandQty);
            const curVal = curQty.times(toDecimal(mat.weightedAvgCost));
            const addQty = toDecimal(item.data.quantity);
            const addVal = addQty.times(toDecimal(item.data.unitCost));
            const newQty = curQty.plus(addQty);
            const newVal = curVal.plus(addVal);
            const newAvg = newQty.gt(0) ? newVal.dividedBy(newQty) : toDecimal(0);

            await tx.rawMaterial.update({ where: { id: mat.id }, data: { onHandQty: newQty, weightedAvgCost: newAvg } });
            await tx.inventoryTransaction.create({
              data: {
                manufacturerId, rawMaterialId: mat.id, movementType: 'opening_balance', direction: 'IN',
                quantity: addQty, unit: mat.unit, unitCost: item.data.unitCost, totalValue: addVal,
                balanceAfterQty: newQty, balanceAfterValue: newVal, avgCostAfter: newAvg,
                notes: item.data.notes, recordedByUserId: userId
              }
            });
            createdCount++;
          }
        }
      });
    }

    const updatedJob = await prisma.importJob.update({
      where: { id: job.id },
      data: { status: 'completed', createdCount, updatedCount, skippedCount, confirmedAt: new Date() }
    });

    await prisma.auditLog.create({
      data: {
        manufacturerId,
        userId,
        action: 'IMPORT_CONFIRM',
        entity: 'ImportJob',
        entityId: job.id,
        details: `Confirmed ${job.module} import: ${createdCount} created, ${updatedCount} updated`
      }
    });

    return {
      importJobId: updatedJob.id,
      module: updatedJob.module,
      status: updatedJob.status,
      totalRows: updatedJob.totalRows,
      validRows: updatedJob.validRows,
      invalidRows: updatedJob.invalidRows,
      createdCount,
      updatedCount,
      skippedCount
    };
  }

  static async exportModule({ manufacturerId, moduleName, format = 'csv', search = '' }) {
    let headers = [];
    let rows = [];

    if (moduleName === 'raw_materials') {
      headers = ['ID', 'Name', 'Code', 'Category', 'Unit', 'CurrentPrice', 'OnHandQty', 'WeightedAvgCost', 'Status'];
      const data = await prisma.rawMaterial.findMany({
        where: { manufacturerId, isArchived: false, ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}) },
        orderBy: { name: 'asc' }
      });
      rows = data.map((r) => [
        r.id, r.name, r.code || '', r.category, r.unit,
        Number(toDecimal(r.currentPrice).toFixed(4)),
        Number(toDecimal(r.onHandQty).toFixed(4)),
        Number(toDecimal(r.weightedAvgCost).toFixed(4)), r.status
      ]);
    } else if (moduleName === 'products') {
      headers = ['SKU', 'Name', 'Category', 'MaterialCost', 'LabourCost', 'PackagingCost', 'ManufacturingCost', 'RecommendedSellingPrice', 'HSN'];
      const data = await prisma.product.findMany({
        where: { manufacturerId, isArchived: false, ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}) },
        orderBy: { name: 'asc' }
      });
      rows = data.map((p) => [
        p.sku, p.name, p.category || '',
        Number(toDecimal(p.materialCost).toFixed(2)), Number(toDecimal(p.labourCost).toFixed(2)),
        Number(toDecimal(p.packagingCost).toFixed(2)), Number(toDecimal(p.manufacturingCost).toFixed(2)),
        Number(toDecimal(p.recommendedSellingPrice).toFixed(2)), p.hsnCode || ''
      ]);
    } else if (moduleName === 'components') {
      headers = ['Name', 'AdditionalCost', 'CurrentCost', 'Description'];
      const data = await prisma.component.findMany({
        where: { manufacturerId, isArchived: false, ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}) },
        orderBy: { name: 'asc' }
      });
      rows = data.map((c) => [c.name, Number(toDecimal(c.additionalCost).toFixed(2)), Number(toDecimal(c.currentCost).toFixed(2)), c.description || '']);
    } else if (moduleName === 'suppliers') {
      headers = ['Code', 'Name', 'Company', 'Contact', 'Phone', 'Email', 'City', 'State', 'GSTIN', 'LeadTimeDays'];
      const data = await prisma.supplier.findMany({ where: { manufacturerId, isArchived: false }, orderBy: { name: 'asc' } });
      rows = data.map((s) => [s.code, s.name, s.companyName || '', s.contactPerson || '', s.phone || '', s.email || '', s.city || '', s.state || '', s.gstin || '', s.leadTimeDays || 0]);
    } else if (moduleName === 'supplier_materials') {
      headers = ['SupplierCode', 'MaterialName', 'Unit', 'QuotedPrice', 'MOQ', 'TransportCost', 'LeadTimeDays'];
      const data = await prisma.supplierMaterial.findMany({
        where: { manufacturerId },
        include: { supplier: { select: { code: true } }, rawMaterial: { select: { name: true } } }
      });
      rows = data.map((sm) => [sm.supplier.code, sm.rawMaterial.name, sm.unit, Number(toDecimal(sm.quotedPrice).toFixed(4)), Number(toDecimal(sm.moq).toFixed(4)), Number(toDecimal(sm.transportCost).toFixed(2)), sm.leadTimeDays]);
    } else if (moduleName === 'clients') {
      headers = ['Code', 'Name', 'Contact', 'Phone', 'Email', 'BillingState', 'ShippingState', 'GSTIN'];
      const data = await prisma.client.findMany({ where: { manufacturerId, isArchived: false }, orderBy: { name: 'asc' } });
      rows = data.map((c) => [c.code, c.name, c.contact || '', c.phone || '', c.email || '', c.billingState || '', c.shippingState || '', c.gstin || '']);
    } else {
      throw new ValidationError(`Unsupported export module: ${moduleName}`);
    }

    if (format === 'xlsx') {
      const sheetData = toWriteExcelRows(headers, rows);
      const ab = await writeXlsxFile(sheetData).toArrayBuffer();
      return {
        buffer: Buffer.from(ab),
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: `${moduleName}_export.xlsx`
      };
    }

    const csvLines = [
      headers.join(','),
      ...rows.map((r) => r.map((v) => `"${sanitizeCellForExport(v).replace(/"/g, '""')}"`).join(','))
    ];
    return {
      buffer: Buffer.from(csvLines.join('\r\n'), 'utf8'),
      contentType: 'text/csv; charset=utf-8',
      fileName: `${moduleName}_export.csv`
    };
  }
}

module.exports = ImportExportService;
