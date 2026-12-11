import { ScheduleProfile, WeekDayScheduleMapping } from '../types/bell';

const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;
// 200 DPI A4 canvas (crisp for print, fast generation, modest file size)
const CANVAS_W = 1654;
const CANVAS_H = 2339;

const DAY_LABELS: { key: number; name: string }[] = [
  { key: 1, name: 'Poniedziałek' },
  { key: 2, name: 'Wtorek' },
  { key: 3, name: 'Środa' },
  { key: 4, name: 'Czwartek' },
  { key: 5, name: 'Piątek' },
  { key: 6, name: 'Sobota' },
  { key: 0, name: 'Niedziela' },
];

function parseTimeToMinutes(hhmm: string): number {
  const [h, m] = (hhmm || '00:00').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

function calcMinutesDiff(fromHHMM: string, toHHMM: string): number {
  const diff = parseTimeToMinutes(toHHMM) - parseTimeToMinutes(fromHHMM);
  return diff >= 0 ? diff : 0;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

function encodeAscii(str: string): Uint8Array {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function buildPdfFromJpegPages(pages: { jpegBytes: Uint8Array; width: number; height: number }[]): Blob {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const offsets: number[] = [0]; // index 0 unused (free entry)

  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    offset += b.length;
  };
  const pushStr = (s: string) => pushBytes(encodeAscii(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Object 1: Catalog
  // Object 2: Pages
  // Then for each page i: [pageObj, imgObj, contentObj]
  const totalPages = pages.length;
  const pageObjIds: number[] = [];
  for (let i = 0; i < totalPages; i++) {
    pageObjIds.push(3 + i * 3);
  }

  offsets[1] = offset;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets[2] = offset;
  pushStr(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`
  );

  for (let i = 0; i < totalPages; i++) {
    const pageObjId = 3 + i * 3;
    const imgObjId = pageObjId + 1;
    const contentObjId = pageObjId + 2;
    const { jpegBytes, width, height } = pages[i];

    const contentStream = `q ${A4_WIDTH_PT.toFixed(2)} 0 0 ${A4_HEIGHT_PT.toFixed(2)} 0 0 cm /Im1 Do Q\n`;

    offsets[pageObjId] = offset;
    pushStr(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH_PT.toFixed(2)} ${A4_HEIGHT_PT.toFixed(
        2
      )}] /Resources << /XObject << /Im1 ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );

    offsets[imgObjId] = offset;
    pushStr(
      `${imgObjId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
    );
    pushBytes(jpegBytes);
    pushStr('\nendstream\nendobj\n');

    offsets[contentObjId] = offset;
    pushStr(
      `${contentObjId} 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`
    );
  }

  const xrefOffset = offset;
  const totalObjs = 3 + totalPages * 3;
  pushStr(`xref\n0 ${totalObjs}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id < totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }

  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const blobParts: BlobPart[] = chunks.map((chunk) => {
    const copy = new Uint8Array(chunk.length);
    copy.set(chunk);
    return copy.buffer;
  });
  return new Blob(blobParts, { type: 'application/pdf' });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

export interface SchedulePdfExportOptions {
  profile: ScheduleProfile;
  schoolName: string;
  schoolSubtitle?: string;
  weekMapping: WeekDayScheduleMapping;
}

export async function exportScheduleProfileToPdf({
  profile,
  schoolName,
  schoolSubtitle,
  weekMapping,
}: SchedulePdfExportOptions): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }

  const assignedDays = DAY_LABELS.filter((d) => weekMapping[d.key] === profile.id).map((d) => d.name);
  const daysSummary =
    assignedDays.length > 0
      ? `Dni obowiązywania: ${assignedDays.join(', ')}`
      : 'Profil pomocniczy (nieprzypisany do stałego dnia tygodnia)';

  const items = [...profile.items];
  const marginX = 96;
  const contentW = CANVAS_W - marginX * 2;

  const firstLesson = items[0];
  const lastLesson = items[items.length - 1];
  const spanText =
    firstLesson && lastLesson ? `${firstLesson.startTime} – ${lastLesson.endTime}` : '—';

  const longBreakThreshold = 15;

  // Paginate cleanly so up to 14 rows fit comfortably on page 1 (or 18 on subsequent pages)
  const firstPageMaxRows = 14;
  const nextPageMaxRows = 18;
  const pageSlices: { startIdx: number; endIdx: number }[] = [];
  if (items.length === 0) {
    pageSlices.push({ startIdx: 0, endIdx: 0 });
  } else {
    let cursor = 0;
    let isFirst = true;
    while (cursor < items.length) {
      const cap = isFirst ? firstPageMaxRows : nextPageMaxRows;
      const end = Math.min(items.length, cursor + cap);
      pageSlices.push({ startIdx: cursor, endIdx: end });
      cursor = end;
      isFirst = false;
    }
  }

  const nowStr = new Date().toLocaleString('pl-PL', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const jpegPages: { jpegBytes: Uint8Array; width: number; height: number }[] = [];
  const totalPages = pageSlices.length;

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const canvas = document.createElement('canvas');
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Nie udało się zainicjować generatora PDF.');
    }

    // Crisp white paper background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Top accent bar
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, CANVAS_W, 24);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(0, 24, CANVAS_W, 8);

    let y = 88;

    if (pageIdx === 0) {
      // School header
      ctx.fillStyle = '#475569';
      ctx.font = '600 26px "Plus Jakarta Sans", system-ui, sans-serif';
      const schoolHeader = schoolSubtitle ? `${schoolName} · ${schoolSubtitle}` : schoolName;
      ctx.fillText(fitText(ctx, schoolHeader.toUpperCase(), contentW), marginX, y);

      y += 66;
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 54px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText('HARMONOGRAM DZWONKÓW I LEKCJI', marginX, y);

      y += 46;
      // Profile highlight banner
      drawRoundedRect(ctx, marginX, y, contentW, 136, 16);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#cbd5e1';
      ctx.stroke();

      // Amber left stripe inside banner
      ctx.save();
      drawRoundedRect(ctx, marginX, y, 14, 136, 8);
      ctx.fillStyle = '#f59e0b';
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 34px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(
        fitText(ctx, `${profile.name} (${profile.lessonDurationMinutes} min)`, contentW - 280),
        marginX + 38,
        y + 54
      );

      ctx.fillStyle = '#334155';
      ctx.font = '500 23px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(fitText(ctx, daysSummary, contentW - 280), marginX + 38, y + 98);

      // Right pill with hours span
      drawRoundedRect(ctx, CANVAS_W - marginX - 245, y + 26, 220, 84, 12);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.fillStyle = '#fbbf24';
      ctx.font = '600 18px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('GODZINY ZAJĘĆ', CANVAS_W - marginX - 135, y + 54);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 26px "JetBrains Mono", monospace';
      ctx.fillText(spanText, CANVAS_W - marginX - 135, y + 90);
      ctx.textAlign = 'left';

      y += 176;
    } else {
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 32px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText(`HARMONOGRAM DZWONKÓW — ${profile.name} (cd.)`, marginX, y);
      y += 48;
    }

    // Table geometry
    const colNrW = 105;
    const colNameW = 365;
    const colHoursW = 350;
    const colDurW = 175;
    const colBreakW = contentW - (colNrW + colNameW + colHoursW + colDurW);

    const colX = {
      nr: marginX,
      name: marginX + colNrW,
      hours: marginX + colNrW + colNameW,
      dur: marginX + colNrW + colNameW + colHoursW,
      brk: marginX + colNrW + colNameW + colHoursW + colDurW,
    };

    const headerH = 66;
    drawRoundedRect(ctx, marginX, y, contentW, headerH, 10);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 21px "Plus Jakarta Sans", system-ui, sans-serif';
    const headerBaseline = y + 41;
    ctx.fillText('NR', colX.nr + 26, headerBaseline);
    ctx.fillText('LEKCJA', colX.name + 16, headerBaseline);
    ctx.fillText('GODZINY LEKCJI', colX.hours + 20, headerBaseline);
    ctx.fillText('CZAS', colX.dur + 24, headerBaseline);
    ctx.fillText('PRZERWA PO LEKCJI', colX.brk + 20, headerBaseline);

    y += headerH + 6;

    const slice = pageSlices[pageIdx];
    const pageItems = items.slice(slice.startIdx, slice.endIdx);
    const availableHeight = CANVAS_H - y - 165;
    const rowH = Math.min(108, Math.max(82, Math.floor(availableHeight / Math.max(1, pageItems.length))));

    if (pageItems.length === 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '500 28px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.fillText('Brak zdefiniowanych lekcji w tym profilu harmonogramu.', marginX + 20, y + 80);
    } else {
      for (let i = 0; i < pageItems.length; i++) {
        const globalIdx = slice.startIdx + i;
        const item = pageItems[i];
        const nextItem = items[globalIdx + 1];
        const breakMinutes = nextItem ? calcMinutesDiff(item.endTime, nextItem.startTime) : null;
        const isLongBreak = breakMinutes !== null && breakMinutes >= longBreakThreshold;
        const rowY = y + i * rowH;

        // Alternating row shading
        ctx.fillStyle = !item.enabled ? '#f1f5f9' : i % 2 === 0 ? '#ffffff' : '#f8fafc';
        ctx.fillRect(marginX, rowY, contentW, rowH);

        // Bottom row border
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(marginX, rowY + rowH);
        ctx.lineTo(marginX + contentW, rowY + rowH);
        ctx.stroke();

        // Subtle vertical column separators
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        for (const xPos of [colX.name, colX.hours, colX.dur, colX.brk]) {
          ctx.beginPath();
          ctx.moveTo(xPos, rowY);
          ctx.lineTo(xPos, rowY + rowH);
          ctx.stroke();
        }

        const midY = rowY + Math.round(rowH * 0.57);

        // Lesson number badge
        drawRoundedRect(ctx, colX.nr + 22, rowY + Math.round((rowH - 46) / 2), 54, 46, 10);
        ctx.fillStyle = item.enabled ? '#fef3c7' : '#e2e8f0';
        ctx.fill();
        ctx.strokeStyle = item.enabled ? '#f59e0b' : '#94a3b8';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = item.enabled ? '#92400e' : '#475569';
        ctx.font = '800 24px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(item.lessonNumber), colX.nr + 49, midY);
        ctx.textAlign = 'left';

        // Lesson name (+ disabled/warning tag)
        ctx.fillStyle = item.enabled ? '#0f172a' : '#64748b';
        ctx.font = '700 26px "Plus Jakarta Sans", system-ui, sans-serif';
        const titleStr = item.enabled ? item.name : `${item.name} (wył.)`;
        ctx.fillText(fitText(ctx, titleStr, colNameW - 32), colX.name + 16, midY);

        // Time range
        ctx.fillStyle = item.enabled ? '#0f172a' : '#64748b';
        ctx.font = '700 30px "JetBrains Mono", monospace';
        ctx.fillText(`${item.startTime} – ${item.endTime}`, colX.hours + 20, midY + 1);

        // Duration
        const lessonMin = calcMinutesDiff(item.startTime, item.endTime) || profile.lessonDurationMinutes;
        ctx.fillStyle = '#475569';
        ctx.font = '600 24px "Plus Jakarta Sans", system-ui, sans-serif';
        ctx.fillText(`${lessonMin} min`, colX.dur + 24, midY);

        // Break after lesson
        if (breakMinutes === null) {
          ctx.fillStyle = '#64748b';
          ctx.font = '500 22px "Plus Jakarta Sans", system-ui, sans-serif';
          ctx.fillText('Koniec zajęć', colX.brk + 20, midY);
        } else {
          if (isLongBreak) {
            drawRoundedRect(ctx, colX.brk + 14, rowY + Math.round((rowH - 46) / 2), colBreakW - 28, 46, 8);
            ctx.fillStyle = '#fffbeb';
            ctx.fill();
            ctx.strokeStyle = '#f59e0b';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }

          ctx.fillStyle = isLongBreak ? '#92400e' : '#0f172a';
          ctx.font = isLongBreak
            ? '700 23px "Plus Jakarta Sans", system-ui, sans-serif'
            : '600 23px "Plus Jakarta Sans", system-ui, sans-serif';
          const breakLabel = isLongBreak
            ? `Długa przerwa: ${breakMinutes} min`
            : `${breakMinutes} min`;
          ctx.fillText(
            fitText(ctx, `${breakLabel} (${item.endTime}–${nextItem.startTime})`, colBreakW - 44),
            colX.brk + 22,
            midY
          );
        }
      }

      // Outer border around table rows
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.strokeRect(marginX, y, contentW, pageItems.length * rowH);
    }

    // Footer bar on every page
    const footerY = CANVAS_H - 86;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(marginX, footerY - 26);
    ctx.lineTo(CANVAS_W - marginX, footerY - 26);
    ctx.stroke();

    ctx.fillStyle = '#475569';
    ctx.font = '500 20px "Plus Jakarta Sans", system-ui, sans-serif';
    const noteText =
      profile.description?.trim()
        ? `${profile.description.trim()} · Wygenerowano: ${nowStr}`
        : `Liczba lekcji: ${items.length} · Wygenerowano: ${nowStr}`;
    ctx.fillText(fitText(ctx, noteText, contentW - 220), marginX, footerY + 6);

    ctx.textAlign = 'right';
    ctx.font = '600 20px "JetBrains Mono", monospace';
    ctx.fillText(`Strona ${pageIdx + 1} / ${totalPages}`, CANVAS_W - marginX, footerY + 6);
    ctx.textAlign = 'left';

    const dataUrl = canvas.toDataURL('image/jpeg', 0.94);
    const base64 = dataUrl.split(',')[1] || '';
    jpegPages.push({
      jpegBytes: base64ToUint8Array(base64),
      width: CANVAS_W,
      height: CANVAS_H,
    });
  }

  const pdfBlob = buildPdfFromJpegPages(jpegPages);
  const safeSlug = profile.name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const filename = `harmonogram_dzwonkow_${safeSlug || 'profil'}.pdf`;

  const url = URL.createObjectURL(pdfBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
