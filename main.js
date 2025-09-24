import { Actor, Dataset, KeyValueStore, log } from 'apify';
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const SEARCH_URL = 'https://www.bioladen.de/bio-haendler-suche';
const ZIP_INPUT_SEL = 'input[name="tx_biohandel_plg[searchplz]"]';
const RADIUS_SELECT_SEL = 'select[name="tx_biohandel_plg[distance]"]';
const FIND_BTN_SEL = 'button:has-text("BIO-HÄNDLER FINDEN"), button:has-text("BIO-H\\u00c4NDLER FINDEN")';
const DETAILS_TEXT = 'DETAILS';
const STEP_TIMEOUT = 15000;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const padZip = (z) => (''+z).padStart(5, '0');
const recKey = (r) => [ (r.name||'').toLowerCase().trim(), (r.strasse||'').toLowerCase().trim(), (r.plz||'').trim() ].join('||');

async function tryClick(page, selector, timeout=1500) {
  const el = page.locator(selector).first();
  if (await el.count()) { try { await el.click({ timeout }); return true; } catch {} }
  return false;
}

async function dismissCookieBanners(page) {
  const candidates = [
    '[data-testid="uc-accept-all-button"]',
    'button:has-text("Akzeptieren")',
    'button:has-text("Einverstanden")',
    'button:has-text("Zustimmen")',
    '#usercentrics-root button:has-text("Zustimmen")',
  ];
  for (const sel of candidates) if (await tryClick(page, sel)) { log.info(`Cookie-Banner akzeptiert.`); return; }
  log.info('Kein Cookie-Banner sichtbar (ok).');
}

async function setZipAndRadiusAndFetch(page, zip, radiusKm) {
  const zipStr = padZip(zip);
  const url = `${SEARCH_URL}?tx_biohandel_plg[searchplz]=${encodeURIComponent(zipStr)}&tx_biohandel_plg[distance]=${encodeURIComponent(String(radiusKm))}`;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT });
    await Promise.race([
      page.locator(`text=${DETAILS_TEXT}`).first().waitFor({ state: 'visible', timeout: 8000 }),
      page.locator('article, li, .store-list-item, .shop-list-item, .tx_biohandel_plg .row').first().waitFor({ state: 'visible', timeout: 8000 }),
      page.waitForLoadState('networkidle', { timeout: 8000 }),
    ]);
    return;
  } catch (e) {
    log.warning(`GET-Route für PLZ ${zipStr} griff nicht → Fallback Formular …`);
  }

  await page.goto(SEARCH_URL, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT });
  await dismissCookieBanners(page);
  await page.evaluate(({sel})=>{ const el=document.querySelector(sel); if(el){ el.value=''; el.dispatchEvent(new Event('input',{bubbles:true})); }}, { sel: ZIP_INPUT_SEL });
  try { await page.locator(ZIP_INPUT_SEL).first().click({ force: true }); await page.fill(ZIP_INPUT_SEL, zipStr, { force: true }); }
  catch { await page.evaluate(({sel,v})=>{ const el=document.querySelector(sel); if(el){ el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); }}, { sel: ZIP_INPUT_SEL, v: zipStr }); }
  try { await page.selectOption(RADIUS_SELECT_SEL, { value: String(radiusKm) }); } catch {}
  const btn = page.locator(FIND_BTN_SEL).first();
  if (await btn.count()) { await btn.click().catch(()=>{}); } else { await page.keyboard.press('Enter').catch(()=>{}); }
  await Promise.race([
    page.locator(`text=${DETAILS_TEXT}`).first().waitFor({ state: 'visible', timeout: 12000 }),
    page.locator('article, li, .store-list-item, .shop-list-item, .tx_biohandel_plg .row').first().waitFor({ state: 'visible', timeout: 12000 }),
    page.waitForLoadState('networkidle', { timeout: 12000 }),
  ]);
}

function parseDetailsFromHtml(html) {
  const pick = (re)=>{const m=html.match(re); return m? m[1].trim(): null;};
  const email = pick(/mailto:([^"'>\s]+)/i);
  const tel = pick(/(?:Telefon|Tel\.?)\s*[:\-]?\s*([+\d][\d\s\/\-\(\)]+)/i);
  const homepage = pick(/(?:href|HREF)="(https?:\/\/[^"]+)"/i);
  const plz = pick(/(\d{5})\s+[A-Za-zÄÖÜäöüß.\-\' ]+/);
  const ort = pick(/\d{5}\s+([A-Za-zÄÖÜäöüß.\-\' ]+)/);
  const strasse = pick(/>\s*([^<\n]+?\s+\d+[a-zA-Z]?)\s*<\//);
  const oeffn = pick(/Öffnungszeit[^<]+|Mo\.[^<]+/i);
  return { email, telefon: tel, homepage, strasse, plz, ort, oeffnungszeiten_raw: oeffn };
}

async function scrapeCurrentResults(page) {
  const items = await page.locator('article, li, .store-list-item, .shop-list-item, .tx_biohandel_plg .row').all();
  log.info(`Gefundene Karten: ${items.length}`);
  const out = [];
  for (const item of items) {
    const name = (await item.locator('h1,h2,h3,h4,strong').first().textContent().catch(()=>null))?.trim() || null;
    let opened = false;
    const detailBtn = item.locator(`text=${DETAILS_TEXT}`).first();
    if (await detailBtn.count()) { try { await detailBtn.click({ timeout: 800 }); opened = true; } catch {} }
    if (!opened) { try { await item.click({ timeout: 800 }); opened = true; } catch {} }

    let html = '';
    if (opened) {
      const modal = page.locator('.modal, [role="dialog"]').first();
      try { await modal.waitFor({ state: 'visible', timeout: 1200 }); } catch {}
      html = (await modal.innerHTML().catch(()=>'')) || '';
      const closeBtn = modal.locator('button:has-text("Schliessen"), button:has-text("Schließen"), button[aria-label*="close" i], .close').first();
      if (await closeBtn.count()) { try { await closeBtn.click({ timeout: 800 }); } catch {} } else { await page.keyboard.press('Escape').catch(()=>{}); }
      await sleep(100);
    } else {
      html = (await item.innerHTML().catch(()=>'')) || '';
    }

    const extra = parseDetailsFromHtml(html);
    const text = (await item.textContent().catch(()=>''))?.replace(/\s+/g,' ').trim() || '';
    const plzMatch = text.match(/(\d{5})\s+([A-Za-zÄÖÜäöüß.\-\' ]]+)/);
    const strMatch = text.match(/\b([A-Za-zÄÖÜäöüß.\-\' ]+\s+\d+[a-zA-Z]?)\b/);
    const telMatch = text.match(/(?:Tel\.?|Telefon)\s*[:\-]?\s*([+\d][\d \/\-\(\)]+)/i);
    out.push({
      name,
      strasse: extra.strasse || (strMatch? strMatch[1].trim(): null),
      plz: extra.plz || (plzMatch? plzMatch[1]: null),
      ort: extra.ort || (plzMatch? plzMatch[2].trim(): null),
      telefon: extra.telefon || (telMatch? telMatch[1].trim(): null),
      email: extra.email || null,
      webseite: extra.homepage || null,
      oeffnungszeiten_raw: extra.oeffnungszeiten_raw || null,
    });
  }
  return out.filter(r => r.name || r.plz);
}

await Actor.main(async () => {
  const input = await Actor.getInput() || {};
  const radiusKm = Number(input.radiusKm ?? 50);
  const delayMs = Number(input.delayMsBetweenZips ?? 30);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await context.route('**/*', route => {
    const t = route.request().resourceType();
    const u = route.request().url();
    if (['image','font','stylesheet','media','websocket'].includes(t)) return route.abort();
    if (!u.includes('bioladen.de')) return route.abort();
    route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);

  const plzPath = path.join(process.cwd(), 'plz_full.json');
  if (!fs.existsSync(plzPath)) throw new Error('plz_full.json fehlt.');
  const zips = JSON.parse(fs.readFileSync(plzPath, 'utf-8'));
  log.info(`PLZ in Lauf: ${zips.length}`);

  const kv = await KeyValueStore.open('seen-store');
  const seenKey = 'seen-map';
  let seen = await kv.getValue(seenKey) || {};

  for (let i = 0; i < zips.length; i++) {
    const zip = zips[i];
    log.info(`=== ${i+1}/${zips.length} | PLZ ${zip} ===`);
    try {
      await setZipAndRadiusAndFetch(page, zip, radiusKm);
      const results = await scrapeCurrentResults(page);
      log.info(`PLZ ${zip}: ${results.length} Treffer`);

      let added = 0;
      for (const rec of results) {
        const key = recKey(rec);
        if (seen[key]) continue;
        seen[key] = 1;
        await Dataset.pushData(rec);
        added++;
      }
      if (added > 0) await kv.setValue(seenKey, seen);
    } catch (e) {
      log.warning(`PLZ ${zip} Fehler: ${e.message}`);
    }
    if (delayMs > 0) await sleep(delayMs);
  }

  await page.close(); await context.close(); await browser.close();
  await Dataset.pushData({ __summary__: true, deduped_total: Object.keys(seen).length, plz_processed: zips.length });
});
