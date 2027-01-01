/** A QR code as SVG with the standard quiet zone, for another device's camera. */
import { encodeQr, qrPath } from '/lib/packages/core/qr.js';

const SVG = 'http://www.w3.org/2000/svg';

/**
 * @param {string} text what the code holds
 * @param {string} label for screen readers
 */
export function qrImage(text, label) {
  const qr = encodeQr(text);
  const side = qr.size + 8;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${side} ${side}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  const back = document.createElementNS(SVG, 'rect');
  for (const [k, v] of Object.entries({ width: side, height: side, fill: '#fff' })) back.setAttribute(k, String(v));
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', qrPath(qr));
  path.setAttribute('fill', '#000');
  svg.append(back, path);
  return svg;
}
