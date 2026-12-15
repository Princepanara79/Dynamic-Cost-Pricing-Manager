const fs = require('fs');
const path = require('path');
const { Decimal } = require('decimal.js');
const PDFDocument = require(path.resolve(__dirname, '../../node_modules/pdfkit/js/pdfkit.standalone.js'));
const prisma = require('../lib/prisma');
const CostCalculationService = require('../lib/CostCalculationService');
const { toDecimal } = require('../utils/decimalUtils');
const { ValidationError } = require('../utils/validation');

const UNION_TERRITORIES = new Set([
  'chandigarh', 'delhi', 'puducherry', 'lakshadweep',
  'andaman and nicobar islands', 'dadra and nagar haveli and daman and diu',
  'jammu and kashmir', 'ladakh'
]);

class QuotationTaxAndTierService {
  /**
   * Resolve authoritative unit selling price for a client + product + quantity.
   * Precedence:
   * 1. Valid client-specific quantity pricing tier
   * 2. Valid client-specific fixed price (ClientProductPrice)
   * 3. Valid product-level quantity pricing tier
   * 4. Product's configured givenSellingPrice (> 0)
   * 5. Product's recommendedSellingPrice
   */
  static async resolveUnitPriceForOrder(tx, { manufacturerId, product, clientId = null, quantity, asOfDate = new Date() }) {
    const qty = toDecimal(quantity);
    if (qty.lte(0)) throw new ValidationError('Quantity must be positive');

    const baseProductPrice = product.givenSellingPrice && toDecimal(product.givenSellingPrice).gt(0)
      ? toDecimal(product.givenSellingPrice)
      : toDecimal(product.recommendedSellingPrice);

    const tiers = await tx.pricingTier.findMany({
      where: {
        manufacturerId,
        productId: product.id,
        isActive: true,
        OR: [{ clientId: clientId || null }, { clientId: null }]
      },
      orderBy: [{ minQuantity: 'desc' }]
    });

    const isTierValid = (tier) => {
      if (tier.effectiveDate && new Date(tier.effectiveDate) > asOfDate) return false;
      if (tier.expiryDate && new Date(tier.expiryDate) < asOfDate) return false;
      const minQ = toDecimal(tier.minQuantity);
      if (qty.lt(minQ)) return false;
      if (tier.maxQuantity !== null && qty.gt(toDecimal(tier.maxQuantity))) return false;
      return true;
    };

    const computeTierPrice = (tier, fallbackBase) => {
      if (tier.unitPrice !== null && tier.unitPrice !== undefined) {
        return toDecimal(tier.unitPrice);
      }
      if (tier.discountPct !== null && tier.discountPct !== undefined) {
        return fallbackBase.times(toDecimal(1).minus(toDecimal(tier.discountPct).dividedBy(100)));
      }
      return fallbackBase;
    };

    // 1. Client-specific quantity tier
    if (clientId) {
      const clientTier = tiers.find((t) => t.clientId === clientId && isTierValid(t));
      if (clientTier) {
        return {
          unitPrice: computeTierPrice(clientTier, baseProductPrice),
          appliedTierId: clientTier.id,
          source: 'client_quantity_tier'
        };
      }

      // 2. Client-specific fixed price
      const clientFixed = await tx.clientProductPrice.findFirst({
        where: { manufacturerId, clientId, productId: product.id, isActive: true }
      });
      if (clientFixed) {
        return {
          unitPrice: toDecimal(clientFixed.sellingPrice),
          appliedTierId: null,
          source: 'client_fixed_price'
        };
      }
    }

    // 3. Product-level quantity tier
    const prodTier = tiers.find((t) => t.clientId === null && isTierValid(t));
    if (prodTier) {
      return {
        unitPrice: computeTierPrice(prodTier, baseProductPrice),
        appliedTierId: prodTier.id,
        source: 'product_quantity_tier'
      };
    }

    // 4 & 5. Product configured / recommended selling price
    return {
      unitPrice: baseProductPrice,
      appliedTierId: null,
      source: product.givenSellingPrice && toDecimal(product.givenSellingPrice).gt(0)
        ? 'product_given_price'
        : 'product_recommended_price'
    };
  }

  /**
   * Calculate line-item taxable value, discounts, and GST split (CGST+SGST/UTGST or IGST).
   * Supports both tax-exclusive and tax-inclusive pricing.
   */
  static calculateLineTax({
    quantity,
    unitPrice,
    discountPct = 0,
    taxRate = 0,
    isTaxExempt = false,
    isTaxInclusive = false,
    manufacturerState = '',
    placeOfSupply = ''
  }) {
    const qty = toDecimal(quantity);
    const price = toDecimal(unitPrice);
    const discPct = toDecimal(discountPct || 0);
    const rate = isTaxExempt ? new Decimal(0) : toDecimal(taxRate || 0);

    if (qty.lte(0)) throw new ValidationError('Quantity must be positive');
    if (price.lt(0)) throw new ValidationError('Unit price cannot be negative');
    if (discPct.lt(0) || discPct.gt(100)) throw new ValidationError('Discount % must be between 0 and 100');
    if (rate.lt(0) || rate.gt(100)) throw new ValidationError('Tax rate % must be between 0 and 100');

    const gross = qty.times(price);
    const discountAmount = gross.times(discPct).dividedBy(100);
    const afterDiscount = gross.minus(discountAmount);

    let taxableAmount;
    let taxAmount;
    let lineTotal;

    if (isTaxInclusive && rate.gt(0)) {
      const divisor = toDecimal(1).plus(rate.dividedBy(100));
      taxableAmount = afterDiscount.dividedBy(divisor);
      taxAmount = afterDiscount.minus(taxableAmount);
      lineTotal = afterDiscount;
    } else {
      taxableAmount = afterDiscount;
      taxAmount = taxableAmount.times(rate).dividedBy(100);
      lineTotal = taxableAmount.plus(taxAmount);
    }

    const mfgSt = (manufacturerState || '').trim().toLowerCase();
    const posSt = (placeOfSupply || mfgSt).trim().toLowerCase();
    const isIntraState = !mfgSt || !posSt || mfgSt === posSt;

    let cgstAmount = new Decimal(0);
    let sgstAmount = new Decimal(0);
    let utgstAmount = new Decimal(0);
    let igstAmount = new Decimal(0);

    if (taxAmount.gt(0)) {
      if (isIntraState) {
        cgstAmount = taxAmount.dividedBy(2);
        if (UNION_TERRITORIES.has(posSt)) {
          utgstAmount = taxAmount.minus(cgstAmount);
        } else {
          sgstAmount = taxAmount.minus(cgstAmount);
        }
      } else {
        igstAmount = taxAmount;
      }
    }

    return {
      gross: Number(gross.toFixed(2)),
      discountAmount: Number(discountAmount.toFixed(2)),
      taxableAmount: Number(taxableAmount.toFixed(2)),
      taxRate: Number(rate.toFixed(2)),
      cgstAmount: Number(cgstAmount.toFixed(2)),
      sgstAmount: Number(sgstAmount.toFixed(2)),
      utgstAmount: Number(utgstAmount.toFixed(2)),
      igstAmount: Number(igstAmount.toFixed(2)),
      taxAmount: Number(taxAmount.toFixed(2)),
      lineTotal: Number(lineTotal.toFixed(2))
    };
  }

  /**
   * Generate a professional A4 customer-facing PDF quotation.
   * Strictly omits internal manufacturing costs, profit margins, and supplier data.
   */
  static async generateQuotationPdfBuffer(quotation) {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      // Register portable SIL OFL Noto fonts first (Linux/Docker/macOS/Windows), fallback to system fonts
      const bundledGujPath = path.resolve(__dirname, '../../assets/fonts/NotoSansGujarati.ttf');
      const bundledBodyPath = path.resolve(__dirname, '../../assets/fonts/NotoSans.ttf');
      const gujPath = [process.env.GUJARATI_FONT_PATH, bundledGujPath, 'C:/Windows/Fonts/shruti.ttf'].find((p) => p && fs.existsSync(p));
      const gujBoldPath = fs.existsSync(bundledGujPath) ? bundledGujPath : 'C:/Windows/Fonts/shrutib.ttf';
      const bodyPath = [process.env.BODY_FONT_PATH, bundledBodyPath, 'C:/Windows/Fonts/arial.ttf'].find((p) => p && fs.existsSync(p));
      const bodyBoldPath = [bundledBodyPath, 'C:/Windows/Fonts/arialbd.ttf'].find((p) => p && fs.existsSync(p));

      const hasArial = Boolean(bodyPath && bodyBoldPath);
      const hasGujarati = Boolean(gujPath);
      if (hasArial) {
        doc.registerFont('Body', fs.readFileSync(bodyPath));
        doc.registerFont('BodyBold', fs.readFileSync(bodyBoldPath));
      }
      if (hasGujarati) {
        doc.registerFont('Gujarati', fs.readFileSync(gujPath));
        doc.registerFont('GujaratiBold', fs.existsSync(gujBoldPath) ? fs.readFileSync(gujBoldPath) : fs.readFileSync(gujPath));
      }

      const pickFont = (text, bold = false) => {
        if (hasGujarati && /[\u0A80-\u0AFF]/.test(String(text || ''))) {
          return bold ? 'GujaratiBold' : 'Gujarati';
        }
        if (hasArial) return bold ? 'BodyBold' : 'Body';
        return bold ? 'Helvetica-Bold' : 'Helvetica';
      };

      const curSym = hasArial ? '₹' : 'INR ';
      const fmtMoney = (n) => `${curSym}${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

      const mfg = quotation.manufacturer || {};
      const client = quotation.client || {};

      // Optional manufacturer logo (supports base64 data URI or local file path)
      let headerLeftX = 40;
      if (mfg.logoUrl && typeof mfg.logoUrl === 'string') {
        try {
          if (mfg.logoUrl.startsWith('data:image/')) {
            const b64 = mfg.logoUrl.split(',')[1];
            doc.image(Buffer.from(b64, 'base64'), 40, 38, { fit: [48, 48] });
            headerLeftX = 96;
          } else if (fs.existsSync(mfg.logoUrl)) {
            doc.image(mfg.logoUrl, 40, 38, { fit: [48, 48] });
            headerLeftX = 96;
          }
        } catch {
          // Ignore invalid logo data safely
        }
      }

      // Header: Manufacturer Info (left) & Quotation Metadata (right)
      const mfgName = mfg.name || 'Manufacturer';
      doc.font(pickFont(mfgName, true)).fontSize(15).fillColor('#0f172a')
        .text(mfgName, headerLeftX, 40, { width: 350 - headerLeftX });
      let leftY = doc.y + 2;

      const mfgDetails = [
        mfg.address,
        mfg.state ? `State: ${mfg.state}${mfg.stateCode ? ` (${mfg.stateCode})` : ''}` : null,
        mfg.gstin ? `GSTIN: ${mfg.gstin}` : null,
        [mfg.phone ? `Ph: ${mfg.phone}` : null, mfg.email ? `Email: ${mfg.email}` : null].filter(Boolean).join(' | ')
      ].filter(Boolean);

      doc.fontSize(8.5).fillColor('#475569');
      for (const line of mfgDetails) {
        doc.font(pickFont(line, false)).text(line, headerLeftX, leftY, { width: 350 - headerLeftX });
        leftY = doc.y + 1;
      }

      doc.font(pickFont('QUOTATION', true)).fontSize(18).fillColor('#1e293b')
        .text('QUOTATION', 370, 40, { width: 185, align: 'right' });
      doc.font(pickFont('', false)).fontSize(8.5).fillColor('#334155')
        .text(`Ref: ${quotation.quotationNumber} (Rev ${quotation.revision})`, 370, 64, { width: 185, align: 'right' })
        .text(`Date: ${new Date(quotation.quotationDate).toISOString().slice(0, 10)}`, 370, 77, { width: 185, align: 'right' })
        .text(`Valid Until: ${new Date(quotation.validUntil).toISOString().slice(0, 10)}`, 370, 90, { width: 185, align: 'right' })
        .text(`Status: ${String(quotation.status || 'draft').toUpperCase()}`, 370, 103, { width: 185, align: 'right' });

      const dividerY = Math.max(leftY + 8, 122);
      doc.moveTo(40, dividerY).lineTo(555, dividerY).strokeColor('#cbd5e1').stroke();

      // Customer Block
      let custY = dividerY + 10;
      doc.font(pickFont('Bill To:', true)).fontSize(9.5).fillColor('#0f172a').text('Bill To:', 40, custY);
      custY = doc.y + 2;

      const custLines = [
        client.name,
        client.contact ? `Attn: ${client.contact}` : null,
        client.address,
        [client.phone ? `Ph: ${client.phone}` : null, client.email ? `Email: ${client.email}` : null].filter(Boolean).join(' | '),
        [client.gstin ? `GSTIN: ${client.gstin}` : null, quotation.placeOfSupply ? `Place of Supply: ${quotation.placeOfSupply}` : null].filter(Boolean).join(' | ')
      ].filter(Boolean);

      doc.fontSize(8.5).fillColor('#334155');
      for (const line of custLines) {
        doc.font(pickFont(line, false)).text(line, 40, custY, { width: 320 });
        custY = doc.y + 1;
      }

      // Column layout (total width = 515: x from 40 to 555)
      const cols = {
        idx: { x: 42, w: 18 },
        desc: { x: 62, w: 158 },
        qty: { x: 222, w: 48 },
        rate: { x: 272, w: 54 },
        disc: { x: 328, w: 34 },
        taxable: { x: 364, w: 62 },
        gst: { x: 428, w: 58 },
        total: { x: 488, w: 65 }
      };

      const drawTableHeader = (yPos) => {
        doc.rect(40, yPos, 515, 20).fill('#f1f5f9');
        doc.fillColor('#0f172a').font(pickFont('Header', true)).fontSize(7.5);
        doc.text('#', cols.idx.x, yPos + 6, { width: cols.idx.w });
        doc.text('Product / Description', cols.desc.x, yPos + 6, { width: cols.desc.w });
        doc.text('Qty', cols.qty.x, yPos + 6, { width: cols.qty.w, align: 'right' });
        doc.text('Unit Rate', cols.rate.x, yPos + 6, { width: cols.rate.w, align: 'right' });
        doc.text('Disc%', cols.disc.x, yPos + 6, { width: cols.disc.w, align: 'right' });
        doc.text('Taxable', cols.taxable.x, yPos + 6, { width: cols.taxable.w, align: 'right' });
        doc.text('GST', cols.gst.x, yPos + 6, { width: cols.gst.w, align: 'right' });
        doc.text('Line Total', cols.total.x, yPos + 6, { width: cols.total.w, align: 'right' });
        doc.fillColor('#000000');
        return yPos + 24;
      };

      let y = drawTableHeader(custY + 10);
      const items = quotation.items || [];
      items.forEach((item, idx) => {
        const titleText = `${item.productName} (${item.sku})${item.hsnCode ? ` [HSN: ${item.hsnCode}]` : ''}`;
        const descText = item.description ? `${titleText}\n${item.description}` : titleText;
        doc.font(pickFont(descText, false)).fontSize(7.5);
        const textH = doc.heightOfString(descText, { width: cols.desc.w });
        const rowH = Math.max(18, textH + 6);

        if (y + rowH > 745) {
          doc.addPage();
          y = drawTableHeader(40);
        }

        doc.fillColor('#1e293b').font(pickFont(descText, false)).fontSize(7.5);
        doc.text(String(idx + 1), cols.idx.x, y, { width: cols.idx.w });
        doc.text(descText, cols.desc.x, y, { width: cols.desc.w });

        const qtyText = `${Number(item.quantity).toFixed(2)} ${item.unit || ''}`.trim();
        doc.font(pickFont(qtyText, false)).fontSize(7.5);
        doc.text(qtyText, cols.qty.x, y, { width: cols.qty.w, align: 'right' });
        doc.font(pickFont('', false)).fontSize(7.5);
        doc.text(fmtMoney(item.unitPrice), cols.rate.x, y, { width: cols.rate.w, align: 'right' });
        doc.text(`${Number(item.discountPct || 0).toFixed(1)}%`, cols.disc.x, y, { width: cols.disc.w, align: 'right' });
        doc.text(fmtMoney(item.taxableAmount), cols.taxable.x, y, { width: cols.taxable.w, align: 'right' });
        doc.text(`${fmtMoney(item.taxAmount)}\n(${Number(item.taxRate || 0).toFixed(0)}%)`, cols.gst.x, y, { width: cols.gst.w, align: 'right' });
        doc.text(fmtMoney(item.lineTotal), cols.total.x, y, { width: cols.total.w, align: 'right' });

        y += rowH;
        doc.moveTo(40, y - 2).lineTo(555, y - 2).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      });

      if (y > 620) {
        doc.addPage();
        y = 40;
      }

      doc.moveTo(40, y + 6).lineTo(555, y + 6).strokeColor('#cbd5e1').lineWidth(1).stroke();
      y += 14;

      const addTotalRow = (label, val, bold = false) => {
        doc.font(pickFont(label, bold)).fontSize(bold ? 10 : 8.5).fillColor('#0f172a');
        doc.text(label, 330, y, { width: 120, align: 'right' });
        doc.text(fmtMoney(val), 455, y, { width: 100, align: 'right' });
        y += bold ? 17 : 14;
      };

      if (Number(quotation.discountTotal) > 0) addTotalRow('Discount Total:', quotation.discountTotal);
      addTotalRow('Taxable Value:', quotation.taxableTotal);
      if (Number(quotation.cgstTotal) > 0) addTotalRow('CGST:', quotation.cgstTotal);
      if (Number(quotation.sgstTotal) > 0) addTotalRow('SGST:', quotation.sgstTotal);
      if (Number(quotation.utgstTotal) > 0) addTotalRow('UTGST:', quotation.utgstTotal);
      if (Number(quotation.igstTotal) > 0) addTotalRow('IGST:', quotation.igstTotal);
      addTotalRow('Grand Total:', quotation.grandTotal, true);

      // Terms, Notes & Signature (render only non-empty fields)
      const metaBlocks = [
        quotation.paymentTerms ? `Payment Terms: ${quotation.paymentTerms}` : null,
        quotation.deliveryTerms ? `Delivery Terms: ${quotation.deliveryTerms}` : null,
        quotation.termsAndConditions ? `Terms & Conditions: ${quotation.termsAndConditions}` : null,
        quotation.notes ? `Notes: ${quotation.notes}` : null
      ].filter(Boolean);

      if (metaBlocks.length > 0) {
        y += 8;
        doc.font(pickFont('Terms & Notes:', true)).fontSize(8.5).fillColor('#0f172a').text('Terms & Notes:', 40, y);
        y = doc.y + 3;
        doc.fontSize(8).fillColor('#475569');
        for (const blk of metaBlocks) {
          doc.font(pickFont(blk, false)).text(blk, 40, y, { width: 515 });
          y = doc.y + 2;
        }
      }

      y += 14;
      if (y > 740) {
        doc.addPage();
        y = 40;
      }
      doc.font(pickFont('', false)).fontSize(7.5).fillColor('#64748b')
        .text('Disclaimer: This is a commercial quotation for estimation and order confirmation, not a statutory GST tax invoice.', 40, y, { width: 340 });
      doc.font(pickFont('Authorized Signatory', true)).fontSize(8.5).fillColor('#0f172a')
        .text('Authorized Signatory', 400, y + 18, { width: 155, align: 'right' });

      // Page numbering footer on all pages (lineBreak: false prevents overflow blank pages)
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        doc.font(pickFont('', false)).fontSize(7.5).fillColor('#94a3b8')
          .text(`Page ${i + 1} of ${range.count}`, 40, 785, { width: 515, align: 'center', lineBreak: false });
      }

      doc.end();
    });
  }
}

module.exports = QuotationTaxAndTierService;
