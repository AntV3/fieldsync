/**
 * Progress Photo PDF Export
 * ─────────────────────────────────────────────────────────────────────────────
 * Generates a professional, modern PDF document presenting project progress
 * photos organized by date. Designed for owner reports, client presentations,
 * and project documentation.
 *
 * Design system matches the existing FieldSync export family.
 */

import { loadImagesAsBase64 } from './imageUtils'
import {
  resolvePrimaryColor,
  loadBrandLogo,
  drawDocumentHeader,
  drawContinuationAccent,
  applyDocumentFooters,
} from './pdfBranding'
import { getLocalDateString } from './utils'

const loadJsPDF = () => import('jspdf')

const PAGE_WIDTH = 210
const PAGE_HEIGHT = 297
const MARGIN = 18
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2

const COLORS = {
  dark: [17, 24, 39],
  text: [51, 65, 85],
  mid: [71, 85, 105],
  subtle: [148, 163, 184],
  surface: [248, 250, 252],
  border: [226, 232, 240],
  white: [255, 255, 255],
  accent: [30, 58, 95],
  blue: [59, 130, 246],
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const fmtDate = (dateStr) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr + 'T12:00:00')
  return d.toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
  })
}

const fmtDateShort = (dateStr) => {
  if (!dateStr) return '—'
  const d = new Date(dateStr + 'T12:00:00')
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

const fmtToday = () => {
  return new Date().toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric'
  })
}

function drawRule(doc, x1, y, x2, color = COLORS.border, weight = 0.3) {
  doc.setDrawColor(...color)
  doc.setLineWidth(weight)
  doc.line(x1, y, x2, y)
}

function checkPage(doc, y, needed) {
  if (y + needed > PAGE_HEIGHT - 20) {
    doc.addPage()
    return MARGIN + 5
  }
  return y
}

// ── Cover page ──────────────────────────────────────────────────────────────

function drawCoverPage(doc, ctx) {
  const {
    projectName, totalPhotos, dateRange, totalDates,
    primary, brandLogo, context,
  } = ctx

  let y = drawDocumentHeader(doc, {
    title: 'Progress Photos',
    subtitle: 'Project Documentation',
    context,
    brandLogo,
    primary,
  })

  // Project title — large, editorial
  doc.setFontSize(22)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...COLORS.dark)
  const projLines = doc.splitTextToSize(projectName, CONTENT_WIDTH)
  doc.text(projLines, MARGIN, y + 8)
  y += projLines.length * 9 + 4

  doc.setFontSize(9)
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(...COLORS.mid)
  doc.text(`Report generated ${fmtToday()}`, MARGIN, y + 2)
  y += 14

  // Stats cards — quiet, modern (no accent bars on cards, primary color is in
  // the value typography only).
  const cardW = CONTENT_WIDTH / 3 - 6
  const cardH = 30
  const cards = [
    { label: 'Total Photos', value: String(totalPhotos) },
    { label: 'Date Coverage', value: `${totalDates} date${totalDates !== 1 ? 's' : ''}` },
    { label: 'Date Range', value: dateRange },
  ]

  cards.forEach((card, i) => {
    const x = MARGIN + i * (cardW + 9)

    doc.setFillColor(...COLORS.surface)
    doc.setDrawColor(...COLORS.border)
    doc.setLineWidth(0.3)
    doc.roundedRect(x, y, cardW, cardH, 2.5, 2.5, 'FD')

    doc.setFontSize(7)
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(...COLORS.subtle)
    doc.text(card.label.toUpperCase(), x + 6, y + 8)

    doc.setFontSize(15)
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(...primary)
    doc.text(card.value, x + 6, y + 21)
  })
  y += cardH + 10

  drawRule(doc, MARGIN, y, MARGIN + CONTENT_WIDTH, COLORS.border, 0.3)
  y += 6
  doc.setFontSize(9)
  doc.setFont('helvetica', 'italic')
  doc.setTextColor(...COLORS.subtle)
  doc.text('Photos are organized chronologically by date, newest first.', MARGIN, y)
}

// ── Photo pages ─────────────────────────────────────────────────────────────

function drawDateHeader(doc, dateStr, photoCount, y) {
  // Date accent bar
  doc.setFillColor(...COLORS.accent)
  doc.rect(MARGIN, y, 3, 7, 'F')

  doc.setFontSize(13)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...COLORS.dark)
  doc.text(fmtDate(dateStr), MARGIN + 8, y + 5.5)

  // Photo count badge
  const countText = `${photoCount} photo${photoCount !== 1 ? 's' : ''}`
  doc.setFontSize(8)
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(...COLORS.mid)
  const dateTextWidth = doc.getTextWidth(fmtDate(dateStr))
  doc.text(countText, MARGIN + 8 + dateTextWidth + 6, y + 5.5)

  // Thin rule under the header
  drawRule(doc, MARGIN, y + 10, MARGIN + CONTENT_WIDTH, COLORS.border, 0.4)

  return y + 14
}

function drawPhotoWithCaption(doc, imageData, photo, x, y, w, h, getAreaName) {
  // Photo shadow
  doc.setFillColor(220, 220, 225)
  doc.roundedRect(x + 1, y + 1, w, h, 1.5, 1.5, 'F')

  if (imageData) {
    // Photo border
    doc.setDrawColor(...COLORS.border)
    doc.setLineWidth(0.4)
    doc.roundedRect(x, y, w, h, 1.5, 1.5, 'S')

    // Clip and draw image
    doc.addImage(imageData, 'JPEG', x + 0.5, y + 0.5, w - 1, h - 1)
  } else {
    doc.setFillColor(...COLORS.surface)
    doc.roundedRect(x, y, w, h, 1.5, 1.5, 'F')
    doc.setDrawColor(...COLORS.border)
    doc.setLineWidth(0.3)
    doc.roundedRect(x, y, w, h, 1.5, 1.5, 'S')
    doc.setFontSize(8)
    doc.setTextColor(...COLORS.subtle)
    doc.text('Photo unavailable', x + w / 2, y + h / 2, { align: 'center' })
  }

  // Caption below photo
  let captionY = y + h + 3

  // Source badge
  doc.setFontSize(6.5)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...COLORS.accent)
  doc.text(photo.source.toUpperCase(), x, captionY)
  captionY += 3

  // Area name
  const areaName = getAreaName(photo.areaId)
  if (areaName) {
    doc.setFontSize(6.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(...COLORS.mid)
    doc.text(areaName, x, captionY)
    captionY += 3
  }

  // Description (truncated)
  if (photo.description) {
    doc.setFontSize(6.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(...COLORS.text)
    const maxChars = Math.floor(w * 2.5)
    const desc = photo.description.length > maxChars
      ? photo.description.substring(0, maxChars) + '...'
      : photo.description
    const lines = doc.splitTextToSize(desc, w)
    doc.text(lines.slice(0, 2), x, captionY)
    captionY += lines.slice(0, 2).length * 3
  }

  return captionY + 2
}

function addPageFooters(doc, projectName, primary, context) {
  // Continuation accents on every page after the cover
  const totalPages = doc.internal.getNumberOfPages()
  for (let i = 2; i <= totalPages; i++) {
    doc.setPage(i)
    drawContinuationAccent(doc, { primary })
  }

  applyDocumentFooters(doc, {
    documentLabel: projectName
      ? `Progress Photos · ${projectName}`
      : 'Progress Photos',
    context,
    primary,
  })
}

// ── Main export function ────────────────────────────────────────────────────

export async function exportProgressPhotosPDF({
  photos,
  photosByDate,
  availableDates,
  projectName,
  areas: _areas,
  getAreaName,
  project,
  company,
  branding,
}) {
  const { default: jsPDF } = await loadJsPDF()

  // Pre-load all photo images as base64
  const urls = photos.map(p => p.url)
  const base64Images = await loadImagesAsBase64(urls, 10000, 0.85)
  const imageMap = {}
  photos.forEach((p, i) => { imageMap[p.id] = base64Images[i] })

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })

  const context = { project: project || { name: projectName }, company, branding }
  const primary = resolvePrimaryColor({ branding, company })
  const brandLogo = await loadBrandLogo({ branding, company })

  // Date range
  const newest = availableDates[0]
  const oldest = availableDates[availableDates.length - 1]
  const dateRange = newest === oldest
    ? fmtDateShort(newest)
    : `${fmtDateShort(oldest)} – ${fmtDateShort(newest)}`

  // ── Cover page
  drawCoverPage(doc, {
    projectName,
    totalPhotos: photos.length,
    dateRange,
    totalDates: availableDates.length,
    primary,
    brandLogo,
    context,
  })

  // ── Photo pages, grouped by date
  // Layout: 2 photos per row, large format for clarity
  const photoW = (CONTENT_WIDTH - 8) / 2  // ~83mm each
  const photoH = 62  // 4:3 aspect roughly
  const captionSpace = 14
  const rowHeight = photoH + captionSpace + 4

  for (const date of availableDates) {
    const datePhotos = photosByDate[date] || []
    if (datePhotos.length === 0) continue

    doc.addPage()
    let y = MARGIN

    // Date header
    y = drawDateHeader(doc, date, datePhotos.length, y)

    // Render photos in pairs
    for (let i = 0; i < datePhotos.length; i += 2) {
      y = checkPage(doc, y, rowHeight + 5)

      // If we just added a page, redraw the date header for continuity
      if (y < MARGIN + 10) {
        y = drawDateHeader(doc, date, datePhotos.length, y)
      }

      // Left photo
      const photo1 = datePhotos[i]
      const x1 = MARGIN
      const bottomY1 = drawPhotoWithCaption(
        doc, imageMap[photo1.id], photo1, x1, y, photoW, photoH, getAreaName
      )

      // Right photo (if exists)
      let bottomY2 = bottomY1
      if (i + 1 < datePhotos.length) {
        const photo2 = datePhotos[i + 1]
        const x2 = MARGIN + photoW + 8
        bottomY2 = drawPhotoWithCaption(
          doc, imageMap[photo2.id], photo2, x2, y, photoW, photoH, getAreaName
        )
      }

      y = Math.max(bottomY1, bottomY2) + 4
    }
  }

  // ── Summary page
  doc.addPage()
  let y = MARGIN

  // Summary header
  doc.setFillColor(...COLORS.accent)
  doc.rect(MARGIN, y, 3, 7, 'F')
  doc.setFontSize(13)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...COLORS.dark)
  doc.text('Photo Summary', MARGIN + 8, y + 5.5)
  y += 14

  drawRule(doc, MARGIN, y, MARGIN + CONTENT_WIDTH, COLORS.border, 0.4)
  y += 8

  // Summary table
  doc.setFontSize(9)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...COLORS.mid)
  doc.text('DATE', MARGIN, y)
  doc.text('SOURCE', MARGIN + 90, y)
  doc.text('PHOTOS', MARGIN + CONTENT_WIDTH, y, { align: 'right' })
  y += 3
  drawRule(doc, MARGIN, y, MARGIN + CONTENT_WIDTH, COLORS.border, 0.3)
  y += 5

  for (const date of availableDates) {
    const datePhotos = photosByDate[date] || []
    y = checkPage(doc, y, 8)

    // Alternate row background
    const rowIdx = availableDates.indexOf(date)
    if (rowIdx % 2 === 0) {
      doc.setFillColor(...COLORS.surface)
      doc.rect(MARGIN - 2, y - 4, CONTENT_WIDTH + 4, 7, 'F')
    }

    doc.setFontSize(8.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(...COLORS.text)
    doc.text(fmtDate(date), MARGIN, y)

    // Source breakdown
    const tmCount = datePhotos.filter(p => p.source === 'Time & Material').length
    const drCount = datePhotos.filter(p => p.source === 'Daily Report').length
    const sources = []
    if (tmCount > 0) sources.push(`Time and Material: ${tmCount}`)
    if (drCount > 0) sources.push(`Daily: ${drCount}`)
    doc.setTextColor(...COLORS.mid)
    doc.text(sources.join(', '), MARGIN + 90, y)

    doc.setFont('helvetica', 'bold')
    doc.setTextColor(...COLORS.dark)
    doc.text(String(datePhotos.length), MARGIN + CONTENT_WIDTH, y, { align: 'right' })

    y += 7
  }

  // Total row
  y += 2
  drawRule(doc, MARGIN, y, MARGIN + CONTENT_WIDTH, COLORS.accent, 0.5)
  y += 6
  doc.setFontSize(9)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...COLORS.dark)
  doc.text('TOTAL', MARGIN, y)
  doc.text(String(photos.length), MARGIN + CONTENT_WIDTH, y, { align: 'right' })

  // ── Add page footers
  addPageFooters(doc, projectName, primary, context)

  // ── Save
  const safeName = projectName.replace(/[^a-zA-Z0-9]/g, '_').substring(0, 40)
  // Local day: a PDF saved in the evening west of UTC otherwise gets
  // tomorrow's date in the filename.
  const today = getLocalDateString()
  doc.save(`${safeName}_Progress_Photos_${today}.pdf`)
}
