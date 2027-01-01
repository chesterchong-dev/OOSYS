import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { config, noRealMoney } from './config.ts';

const wide = fileURLToPath(new URL('../assets/NotoSansSC_400Regular.ttf', import.meta.url));
export interface Receipt { no: string; paidOn: string; tenant: string; owner: string; property: string; payFor: string; due: string; caseNo: string; amount: string; method: string; ref: string }

export function receiptPdf(r: Receipt): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `Receipt ${r.no}`, Author: config.companyName } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
    // The normal PDF fonts have no Chinese characters.
    const font = (text: string, bold = false) => doc.font(/^[\x20-\x7e\xa0-\xff•–]*$/.test(text) ? (bold ? 'Helvetica-Bold' : 'Helvetica') : wide);
    const W = 595.28 - 112;
    font(config.companyName, true).fontSize(13).fillColor('#17181c').text(config.companyName, 56, 56);
    font('').fontSize(30).text('Receipt', 56, 92);
    font('').fontSize(11).fillColor('#6b6f78').text(`${r.no}   |   ${r.paidOn}`, 56, 130);
    doc.roundedRect(56, 164, W, 84, 12).fill('#f1f4f2');
    font('').fillColor('#6b6f78').fontSize(11).text('Amount paid', 76, 182);
    font('', true).fillColor('#17181c').fontSize(26).text(r.amount, 76, 202);
    let y = 276;
    for (const [label, value] of [['Received from', r.tenant], ['Paid to', r.owner], ['Property', r.property], ['Payment for', r.payFor],
      ['Due date', r.due], ['Case', r.caseNo], ['Paid with', r.method], ['Payment reference', r.ref]]) {
      font('').fontSize(11).fillColor('#6b6f78').text(label, 56, y, { width: 140 });
      font(value).fontSize(11).fillColor('#17181c').text(value, 206, y, { width: W - 150 });
      y = Math.max(doc.y, y + 14) + 10;
      doc.moveTo(56, y - 4).lineTo(56 + W, y - 4).lineWidth(0.5).strokeColor('#e2e4e8').stroke();
      y += 4;
    }
    const foot = `The payment went straight to ${r.owner}. This receipt was made by ${config.companyName} for the owner. No signature is needed.`;
    font(foot).fontSize(9.5).fillColor('#6b6f78').text(foot, 56, y + 14, { width: W });
    if (noRealMoney) font('', true).fontSize(12).fillColor('#b42318').text('PRACTICE RECEIPT. No real money was paid.', 56, y + 50, { width: W });
    doc.end();
  });
}
