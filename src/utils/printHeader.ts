/**
 * En-têtes partagés des documents imprimés (reçu, bulletins, centralisation, PV)
 * et script d'auto-ajustement typographique avant impression.
 */
export interface SchoolSettingsLike {
  inspectionZone?: string | null
  schoolCode?: string | null
  departmentCode?: string | null
}

export interface SchoolPrintInfo {
  name?: string | null
  address?: string | null
  town?: string | null
  country?: string | null
  phone?: string | null
  email?: string | null
  settings?: SchoolSettingsLike | null
}

export interface CountryHeaderData {
  countryName: string
  motto: string
  ministry: string
  inspection: string
}

const COUNTRY_HEADERS: Record<string, { countryName: string; motto: string; ministry: string; inspection: string }> = {
  GIN: {
    countryName: 'REPUBLIQUE DE GUINEE',
    motto: 'Travail - Justice - Solidarité',
    ministry: "MINISTERE DE L'EDUCATION NATIONALE ET DE L'ALPHABETISATION",
    inspection: "INSPECTION REGIONALE DE L'EDUCATION",
  },
  SEN: {
    countryName: 'REPUBLIQUE DU SENEGAL',
    motto: 'Un Peuple - Un But - Une Foi',
    ministry: "MINISTERE DE L'EDUCATION NATIONALE ET DE L'ALPHABETISATION",
    inspection: "INSPECTION REGIONALE DE L'EDUCATION",
  },
  MAR: {
    countryName: 'ROYAUME DU MAROC',
    motto: 'Dieu, La Patrie, Le Roi',
    ministry: "MINISTERE DE L'EDUCATION NATIONALE, DU PRESCOLAIRE ET DES SPORTS",
    inspection: "DIRECTION PROVINCIALE DE L'EDUCATION",
  },
  CAF: {
    countryName: 'REPUBLIQUE CENTRAFRICAINE',
    motto: 'Unité - Dignité - Travail',
    ministry: "MINISTERE DE L'EDUCATION NATIONALE",
    inspection: "INSPECTION ACADEMIQUE",
  },
}

/** En-tête pays/ministère/inspection dynamique (settings école prioritaires). */
export function getCountryHeaderData(country: string | null | undefined, town?: string | null, school?: SchoolPrintInfo | null): CountryHeaderData {
  const code = String(country || 'GIN').toUpperCase()
  const data = COUNTRY_HEADERS[code] || COUNTRY_HEADERS.GIN
  const townTxt = String(town || school?.town || '').trim()
  const settings = school?.settings || null
  const inspectionZone = String(settings?.inspectionZone || '').trim()
  const inspection = inspectionZone
    ? inspectionZone.toUpperCase()
    : (townTxt ? data.inspection + ' DE ' + townTxt.toUpperCase() : data.inspection)
  return { ...data, inspection }
}

export function renderSharedDocumentHeaderHtml(opts: {
  school: SchoolPrintInfo | null | undefined
  logoUrl?: string
  title?: string
  subtitle?: string
}): string {
  const s = opts.school || {}
  const c = getCountryHeaderData(s.country, s.town, s)
  const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const contact: string[] = []
  if (s.address) contact.push(esc(s.address))
  if (s.town) contact.push(esc(s.town))
  if (s.phone) contact.push('Tél : ' + esc(s.phone))
  if (s.email) contact.push('Email : ' + esc(s.email))
  const logo = opts.logoUrl ? '<img src="' + esc(opts.logoUrl) + '" alt="Logo école" style="max-width:52px;max-height:52px;object-fit:contain;margin-bottom:4px;" />' : ''
  const titleHtml = opts.title
    ? '<div style="text-align:center;margin:6px 0 4px;"><h1 style="font-size:15px;margin:0;text-transform:uppercase;letter-spacing:.3px;">' + esc(opts.title) + '</h1>' + (opts.subtitle ? '<div style="font-size:9px;color:#555;margin-top:2px;">' + esc(opts.subtitle) + '</div>' : '') + '</div>'
    : ''
  return '<div class="shared-doc-header" style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;border-bottom:2px solid #111;padding-bottom:6px;margin-bottom:8px;">' +
    '<div style="flex:1;min-width:0;">' + logo +
    '<div style="font-size:11px;font-weight:800;text-transform:uppercase;line-height:1.25;">' + esc(s.name || '') + '</div>' +
    (contact.length ? '<div style="font-size:8px;color:#444;line-height:1.35;">' + contact.join(' · ') + '</div>' : '') +
    '</div>' +
    '<div style="text-align:right;font-size:7.5px;font-weight:700;line-height:1.45;text-transform:uppercase;flex:0 0 auto;">' +
    '<div>' + esc(c.countryName) + '</div><div style="font-weight:500;font-style:italic;text-transform:none;">' + esc(c.motto) + '</div>' +
    '<div>' + esc(c.ministry) + '</div><div>' + esc(c.inspection) + '</div></div></div>' + titleHtml
}

const AUTO_FIT_SCRIPT = [
  '(function () {',
  '  function applyFont(page, factor) {',
  '    page.querySelectorAll("*").forEach(function (el) {',
  '      if (!el.dataset || !el.dataset.autofitBase) {',
  '        var fs = parseFloat(window.getComputedStyle(el).fontSize);',
  '        if (fs > 0 && el.dataset) el.dataset.autofitBase = String(fs);',
  '      }',
  '      var base = parseFloat((el.dataset && el.dataset.autofitBase) || "0");',
  '      if (base > 0) el.style.fontSize = (base * factor) + "px";',
  '    });',
  '  }',
  '  function fitPage(page) {',
  '    if (!page || page.clientHeight <= 0) return;',
  '    var factor = 1;',
  '    var minFactor = 0.6;',
  '    while (page.scrollHeight > page.clientHeight + 2 && factor > minFactor) {',
  '      factor = Math.max(minFactor, factor - 0.03);',
  '      applyFont(page, factor);',
  '    }',
  '  }',
  '  function run() {',
  '    document.querySelectorAll(".bulletin-page, [data-autofit]").forEach(fitPage);',
  '  }',
  '  if (document.readyState === "complete") setTimeout(run, 60);',
  '  else window.addEventListener("load", function () { setTimeout(run, 60); });',
  '})();',
].join('\n')

export function getPrintAutoFitTag(): string {
  return '<scr' + 'ipt>' + AUTO_FIT_SCRIPT + '</scr' + 'ipt>'
}

export function withAutoFit(html: string): string {
  if (!html.includes('</body>')) return html + getPrintAutoFitTag()
  return html.replace('</body>', getPrintAutoFitTag() + '</body>')
}
