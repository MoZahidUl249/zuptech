"""
UX evidence capture. Run by .github/workflows/ux-evidence.yml.

LIVE  (LIVE_URL, default https://zupplus.com) — strictly read-only:
  * GET only. Every non-GET request to the live host is aborted, except the
    display-only POST /api/pricing/quote the cart page makes.
  * No form is filled or submitted. Campaign pages (/lp/...) are skipped,
    because opening one adds to its view count.
  * Analytics hits (GA, Ads, Meta pixel) are blocked so these visits never
    show up in the shop's reports.
  Every public page at phone 390x844 and desktop 1440x900: screenshots, page
  text, axe-core, tap-target and small-text scans, load timings. Then a phone
  walk-through: menu, contact button, filters, search, product, add to cart,
  cart, checkout (stops before Place order).

LOCAL (BASE_URL, seeded throwaway database):
  Checkout to the order-confirmation page, account pages, a demo campaign page,
  payment-return pages, and every admin screen at desktop and phone, plus an
  order opened and the product editor.

Writes everything to OUT (default ux-evidence/). Never fails the job on a
single capture: failures are written to index.json instead.
"""
import json, os, re, time, traceback
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

LIVE = os.environ.get("LIVE_URL", "https://zupplus.com").rstrip("/")
BASE = os.environ.get("BASE_URL", "http://localhost:3001").rstrip("/")
OUT = os.environ.get("OUT", "ux-evidence")
AXE = open(os.environ["AXE_JS"]).read() if os.environ.get("AXE_JS") else None
STAFF = (os.environ.get("E2E_STAFF", "arif"), os.environ.get("E2E_PASSWORD", "zup123"))

PHONE = dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=1)
DESKTOP = dict(viewport={"width": 1440, "height": 900}, device_scale_factor=1)

ANALYTICS = re.compile(r"google-analytics\.com|analytics\.google\.com|doubleclick\.net|googleadservices\.com"
                       r"|/g/collect|/ccm/collect|facebook\.com/tr|clarity\.ms|hotjar")
INDEX: dict = {"live": LIVE, "local": BASE, "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
               "captures": [], "errors": [], "blocked_writes": []}

os.makedirs(OUT, exist_ok=True)


def slug(s: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")
    return s or "home"


def save_json(path: str, data) -> None:
    full = os.path.join(OUT, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)


def save_text(path: str, text: str) -> None:
    full = os.path.join(OUT, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as f:
        f.write(text)


def err(where: str, e: Exception) -> None:
    INDEX["errors"].append({"where": where, "error": f"{type(e).__name__}: {str(e)[:300]}"})
    print(f"ERR  {where}: {str(e)[:200]}")


# ---------------------------------------------------------------- page scans

SETTLE_JS = """async () => {
  // The site sets scroll-behavior: smooth on <html>; a smooth scroll back to
  // the top is still running when the screenshot is taken. Jump instead.
  document.documentElement.style.scrollBehavior = 'auto';
  const h = () => document.documentElement.scrollHeight;
  let y = 0;
  while (y < h() && y < 30000) { y += innerHeight * 0.8; window.scrollTo({ top: y, behavior: 'instant' }); await new Promise(r => setTimeout(r, 150)); }
  window.scrollTo({ top: 0, behavior: 'instant' }); await new Promise(r => setTimeout(r, 500));
}"""

SCAN_JS = """async () => {
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem]';
  const targets = [];
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') continue;
    const inline = el.tagName === 'A' && cs.display === 'inline' && !!el.closest('p,li,span');
    const name = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || el.getAttribute('placeholder') || el.tagName).replace(/\\s+/g, ' ').trim().slice(0, 50);
    targets.push({ name, w: Math.round(r.width), h: Math.round(r.height), inline, y: Math.round(r.top + scrollY) });
  }
  const real = targets.filter(t => !t.inline);
  const lt24 = real.filter(t => t.w < 24 || t.h < 24), lt44 = real.filter(t => t.w < 44 || t.h < 44);

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const chars = {}, small = []; let n;
  while ((n = walker.nextNode())) {
    const t = n.textContent.replace(/\\s+/g, ' ').trim(); if (t.length < 2) continue;
    const el = n.parentElement; if (!el) continue;
    const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
    const fs = Math.round(parseFloat(cs.fontSize) * 10) / 10;
    chars[fs] = (chars[fs] || 0) + t.length;
    if (fs < 12) small.push({ fs, t: t.slice(0, 60) });
  }

  const imgs = [...document.images].filter(i => i.getBoundingClientRect().width > 0);
  const nav = performance.getEntriesByType('navigation')[0];
  const res = performance.getEntriesByType('resource');
  const lcp = await new Promise(resolve => {
    let v = null;
    try {
      new PerformanceObserver(l => { const e = l.getEntries().at(-1);
        v = { t: Math.round(e.startTime), el: e.element ? e.element.tagName.toLowerCase() : null, url: (e.url || '').slice(-90) || null };
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    } catch (_) {}
    setTimeout(() => resolve(v), 250);
  });
  let cls = 0;
  try { for (const e of performance.getEntriesByType('layout-shift')) if (!e.hadRecentInput) cls += e.value; } catch (_) {}
  const h = sel => [...document.querySelectorAll(sel)].map(e => e.innerText.replace(/\\s+/g, ' ').trim()).filter(Boolean).slice(0, 12);
  return {
    title: document.title,
    description: document.querySelector('meta[name=description]')?.content || null,
    lang: document.documentElement.lang || null,
    h1: h('h1'), h2: h('h2'),
    width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, vw: innerWidth,
    targets: { total: targets.length, inline: targets.length - real.length, lt24: lt24.length, lt44: lt44.length,
               lt24_examples: lt24.slice(0, 15), lt44_examples: lt44.slice(0, 20) },
    text: { chars_by_px: chars, small_count: small.length, small_examples: small.slice(0, 15) },
    images: { shown: imgs.length, no_alt: imgs.filter(i => !i.hasAttribute('alt')).length,
              empty_alt: imgs.filter(i => i.getAttribute('alt') === '').length,
              broken: imgs.filter(i => i.complete && i.naturalWidth === 0).length },
    timing: nav ? { ttfb: Math.round(nav.responseStart), dcl: Math.round(nav.domContentLoadedEventEnd),
                    load: Math.round(nav.loadEventEnd), doc_kb: Math.round((nav.transferSize || 0) / 1024) } : null,
    resources: { count: res.length, kb: Math.round(res.reduce((a, r) => a + (r.transferSize || 0), 0) / 1024),
                 js_kb: Math.round(res.filter(r => r.initiatorType === 'script').reduce((a, r) => a + (r.transferSize || 0), 0) / 1024),
                 img_kb: Math.round(res.filter(r => r.initiatorType === 'img').reduce((a, r) => a + (r.transferSize || 0), 0) / 1024) },
    lcp, cls: Math.round(cls * 1000) / 1000,
    reduced_motion_css: [...document.styleSheets].some(s => { try { return [...s.cssRules].some(r => (r.conditionText || r.media?.mediaText || '').includes('prefers-reduced-motion')); } catch (_) { return false; } }),
  };
}"""

AXE_RUN = """async () => {
  const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice'] },
                                      resultTypes: ['violations'] });
  return r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, tags: v.tags.filter(t => t.startsWith('wcag')),
    count: v.nodes.length,
    nodes: v.nodes.slice(0, 6).map(n => ({ target: n.target.join(' '), html: n.html.slice(0, 220), why: (n.failureSummary || '').slice(0, 260) })) }));
}"""


def shoot(page, rel: str, full: bool) -> str | None:
    path = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        if full:
            h = page.evaluate("document.documentElement.scrollHeight")
            if h > 15000:
                w = page.evaluate("document.documentElement.scrollWidth")
                page.screenshot(path=path, type="jpeg", quality=62, full_page=True,
                                clip={"x": 0, "y": 0, "width": w, "height": 15000})
            else:
                page.screenshot(path=path, type="jpeg", quality=62, full_page=True)
        else:
            page.screenshot(path=path, type="jpeg", quality=70)
        return rel
    except Exception as e:  # noqa: BLE001
        err(f"screenshot {rel}", e)
        return None


def capture(page, scope: str, vp: str, name: str, url: str, *, goto=True, fold=True, full=True, scan=True, axe=True):
    """Load (optionally) and record one screen."""
    rec: dict = {"scope": scope, "vp": vp, "name": name, "url": url, "files": []}
    try:
        if goto:
            t0 = time.time()
            resp = go(page, url)
            rec["status"] = resp.status if resp else None
            rec["wall_ms"] = round((time.time() - t0) * 1000)
            page.wait_for_timeout(800)
        if scan:
            rec["scan"] = page.evaluate(SCAN_JS)
        page.evaluate(SETTLE_JS)
        base = f"{scope}/{vp}/{name}"
        if fold:
            f = shoot(page, f"{base}.jpg", full=False)
            f and rec["files"].append(f)
        if full:
            f = shoot(page, f"{base}.full.jpg", full=True)
            f and rec["files"].append(f)
        try:
            save_text(f"{base}.txt", page.inner_text("body"))
            rec["files"].append(f"{base}.txt")
        except Exception as e:  # noqa: BLE001
            err(f"text {base}", e)
        if axe and AXE:
            try:
                inject_axe(page)
                v = page.evaluate(AXE_RUN)
                save_json(f"axe/{scope}-{vp}-{name}.json", v)
                rec["axe"] = {"rules": len(v), "nodes": sum(x["count"] for x in v),
                              "serious_or_worse": sum(x["count"] for x in v if x["impact"] in ("serious", "critical")),
                              "ids": [f'{x["id"]}({x["impact"]}×{x["count"]})' for x in v]}
            except Exception as e:  # noqa: BLE001
                err(f"axe {base}", e)
        print(f"ok   {scope}/{vp}/{name}  {rec.get('status')}  axe={rec.get('axe', {}).get('nodes')}")
    except Exception as e:  # noqa: BLE001
        err(f"capture {scope}/{vp}/{name} {url}", e)
        rec["error"] = str(e)[:300]
    INDEX["captures"].append(rec)
    return rec


def step(page, scope: str, name: str, note: str = "", full=False):
    """A screenshot of the current state during a walk-through (no reload)."""
    rec = {"scope": scope, "vp": "flow", "name": name, "note": note, "url": page.url, "files": []}
    f = shoot(page, f"{scope}/flow/{name}.jpg", full=False)
    f and rec["files"].append(f)
    if full:
        f = shoot(page, f"{scope}/flow/{name}.full.jpg", full=True)
        f and rec["files"].append(f)
    INDEX["captures"].append(rec)
    print(f"ok   {scope}/flow/{name}")


def go(page, url: str):
    """Load a page; don't wait forever for a quiet network (carousels, video, polling)."""
    resp = page.goto(url, wait_until="load", timeout=60_000)
    try:
        page.wait_for_load_state("networkidle", timeout=10_000)
    except Exception:  # noqa: BLE001
        pass
    return resp


def inject_axe(page) -> None:
    if page.evaluate("typeof window.axe") == "object":
        return
    try:
        page.add_script_tag(content=AXE)
    except Exception:  # noqa: BLE001  (a strict CSP refuses inline scripts)
        page.evaluate(AXE)
    if page.evaluate("typeof window.axe") != "object":
        raise RuntimeError("axe-core could not be injected")


def attempt(where: str, fn) -> bool:
    try:
        fn()
        return True
    except Exception as e:  # noqa: BLE001
        err(where, e)
        return False


# ---------------------------------------------------------------- live (read-only)

def live_guard(route):
    req = route.request
    url = req.url
    if ANALYTICS.search(url):
        return route.abort()
    host = urlparse(url).hostname or ""
    if host.endswith(urlparse(LIVE).hostname or "zupplus.com"):
        if "/lp/" in urlparse(url).path or "/api/landing-pages/" in url:
            INDEX["blocked_writes"].append(f"{req.method} {url} (campaign view count)")
            return route.abort()
        if req.method not in ("GET", "HEAD", "OPTIONS") and "/api/pricing/quote" not in url:
            INDEX["blocked_writes"].append(f"{req.method} {url}")
            return route.abort()
    return route.continue_()


def live_pages(browser) -> list[tuple[str, str]]:
    pages = [("home", "/"), ("products", "/products"), ("cart-empty", "/cart"), ("checkout-empty", "/checkout"),
             ("account", "/account"), ("services", "/services"), ("industrial", "/industrial"),
             ("contact", "/contact"), ("not-found", "/this-page-does-not-exist")]
    ctx = browser.new_context(**DESKTOP)
    ctx.route("**/*", live_guard)
    try:
        r = ctx.request.get(LIVE + "/sitemap.xml", timeout=30_000)
        locs = re.findall(r"<loc>([^<]+)</loc>", r.text())
        INDEX["sitemap"] = {"count": len(locs), "sample": locs[:40]}
        prods = [urlparse(u).path for u in locs if "/products/" in u]
        for i, p in enumerate(prods[:2]):
            pages.insert(2 + i, (f"product-{i + 1}", p))
    except Exception as e:  # noqa: BLE001
        err("sitemap", e)
    ctx.close()
    return pages


def run_live(browser):
    pages = live_pages(browser)
    INDEX["live_pages"] = pages
    for vp, opts in (("phone", PHONE), ("desktop", DESKTOP)):
        ctx = browser.new_context(**opts)
        ctx.route("**/*", live_guard)
        page = ctx.new_page()
        for name, path in pages:
            capture(page, "live", vp, name, LIVE + path, fold=True, full=True)
        ctx.close()

    # Phone walk-through, nothing submitted.
    ctx = browser.new_context(**PHONE)
    ctx.route("**/*", live_guard)
    page = ctx.new_page()
    product = next((p for n, p in pages if n == "product-1"), None)

    def menu():
        go(page, LIVE + "/")
        page.get_by_role("button", name="Open menu").click()
        page.wait_for_timeout(600)
        step(page, "live", "01-menu-open", "Phone menu opened from the header")
        page.keyboard.press("Escape")

    def contact():
        go(page, LIVE + "/")
        page.get_by_role("button", name="Contact us").click()
        page.wait_for_timeout(600)
        step(page, "live", "02-contact-button-open", "Floating contact button opened")

    def filters():
        go(page, LIVE + "/products")
        btn = page.get_by_role("button", name=re.compile(r"^Filters")).first
        btn.scroll_into_view_if_needed()
        try:
            btn.click(timeout=8000)
        except Exception:  # noqa: BLE001  (something sits on top of it — worth knowing)
            INDEX["errors"].append({"where": "live flow filters", "error": "Filters button not clickable normally; forced"})
            btn.click(force=True)
        page.wait_for_timeout(700)
        step(page, "live", "03-filter-sheet", "Filter sheet on /products")
        page.keyboard.press("Escape")

    def search():
        go(page, LIVE + "/")
        box = page.get_by_role("searchbox").or_(page.get_by_placeholder("Search products…")).first
        if not box.is_visible():
            go(page, LIVE + "/products")
            box = page.get_by_placeholder(re.compile("Search", re.I)).first
        box.fill("ips")
        box.press("Enter")
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(800)
        step(page, "live", "04-search-ips", "Searched for 'ips'")
        go(page, LIVE + "/products?q=solr")
        page.wait_for_timeout(800)
        step(page, "live", "05-search-typo-solr", "Typo search 'solr'")

    def buy():
        if not product:
            raise RuntimeError("no product URL from the sitemap")
        go(page, LIVE + product)
        page.wait_for_timeout(600)
        page.mouse.wheel(0, 1400)
        page.wait_for_timeout(700)
        step(page, "live", "06-product-scrolled", "Product page after scrolling (sticky buy bar?)")
        page.evaluate("scrollTo(0,0)")
        btn = page.get_by_role("button", name=re.compile(r"^Add to Cart", re.I)).first
        btn.scroll_into_view_if_needed()
        btn.click()
        page.wait_for_timeout(900)
        step(page, "live", "07-added-to-cart", "Right after Add to Cart (feedback?)")
        go(page, LIVE + "/cart")
        page.wait_for_timeout(900)
        step(page, "live", "08-cart-with-item", "Cart with one item", full=True)
        capture(page, "live", "phone", "cart-with-item", page.url, goto=False, fold=False, full=False)
        go(page, LIVE + "/checkout")
        page.wait_for_timeout(900)
        step(page, "live", "09-checkout-with-item", "Checkout with one item — nothing typed or sent", full=True)
        capture(page, "live", "phone", "checkout-with-item", page.url, goto=False, fold=False, full=False)

    for n, fn in (("menu", menu), ("contact", contact), ("filters", filters), ("search", search), ("buy", buy)):
        attempt(f"live flow {n}", fn)
    ctx.close()


# ---------------------------------------------------------------- local (seeded, throwaway)

STORE_LOCAL = [("home", "/"), ("products", "/products"), ("product", "/products/1000va-ips-battery-combo"),
               ("campaign", "/lp/ips-1000va-offer"),
               ("pay-failed", "/checkout/payment/failed"), ("pay-cancelled", "/checkout/payment/cancelled")]

ADMIN = [("today", "/admin"), ("orders", "/admin/orders"), ("bills", "/admin/bills"),
         ("warranties", "/admin/warranties"), ("reports", "/admin/reports"), ("products", "/admin/products"),
         ("categories", "/admin/categories"), ("stock", "/admin/stock"), ("customers", "/admin/customers"),
         ("requests", "/admin/requests"), ("enquiries", "/admin/enquiries"),
         ("web-home", "/admin/website/home"), ("web-services", "/admin/website/services"),
         ("web-industrial", "/admin/website/industrial"), ("web-contact", "/admin/website/contact"),
         ("web-global", "/admin/website/global"), ("web-campaigns", "/admin/website/campaigns"),
         ("set-payments", "/admin/settings/payments"), ("set-delivery", "/admin/settings/shipping"),
         ("set-messages", "/admin/settings/messaging"), ("set-team", "/admin/settings/staff")]


def run_local_store(browser):
    for vp, opts in (("phone", PHONE), ("desktop", DESKTOP)):
        ctx = browser.new_context(**opts)
        page = ctx.new_page()
        for name, path in STORE_LOCAL:
            capture(page, "local", vp, name, BASE + path, fold=(vp == "phone"), full=True)
        ctx.close()

    ctx = browser.new_context(**PHONE)
    page = ctx.new_page()

    def order():
        go(page, BASE + "/products/1000va-ips-battery-combo")
        page.get_by_role("button", name=re.compile(r"^Add to Cart", re.I)).first.click()
        page.wait_for_timeout(600)
        go(page, BASE + "/cart")
        page.wait_for_timeout(600)
        step(page, "local", "01-cart", "Cart with one item", full=True)
        go(page, BASE + "/checkout")
        page.wait_for_timeout(600)
        page.get_by_role("button", name=re.compile(r"^Place order", re.I)).click()
        page.wait_for_timeout(900)
        step(page, "local", "02-checkout-empty-submit", "Place order pressed with nothing typed (errors?)", full=True)
        page.get_by_placeholder("e.g. Rakib Hasan").fill("UX Audit Buyer")
        page.get_by_placeholder("01XXXXXXXXX").fill("01719" + str(os.getpid() % 1000000).rjust(6, "0"))
        page.get_by_placeholder("House 4, Road 7, Dhanmondi").fill("House 9, Road 9, Mirpur, Dhaka")
        z = page.get_by_text("Inside Dhaka", exact=False).first
        z.is_visible() and z.click()
        c = page.get_by_text("Cash on Delivery", exact=False).first
        c.is_visible() and c.click()
        page.wait_for_timeout(500)
        step(page, "local", "03-checkout-filled", "Checkout filled in", full=True)
        page.get_by_role("button", name=re.compile(r"^Place order", re.I)).click()
        page.wait_for_timeout(3500)
        step(page, "local", "04-order-placed", "Order confirmation", full=True)
        capture(page, "local", "phone", "order-success", page.url, goto=False, fold=False, full=False)

    def account():
        go(page, BASE + "/account")
        step(page, "local", "05-sign-in", "Account page, signed out", full=True)
        page.get_by_role("button", name="Create an account").click()
        page.wait_for_timeout(500)
        step(page, "local", "06-register", "Create account form", full=True)
        page.get_by_role("button", name="Create account").click()
        page.wait_for_timeout(600)
        step(page, "local", "07-register-empty-submit", "Create account pressed with nothing typed", full=True)
        page.get_by_role("button", name="Sign in instead").click()
        page.wait_for_timeout(400)
        page.get_by_role("button", name="Forgot password?").click()
        page.wait_for_timeout(500)
        step(page, "local", "08-forgot", "Forgot password", full=True)

    attempt("local flow order", order)
    attempt("local flow account", account)
    ctx.close()


def sign_in(page) -> bool:
    go(page, BASE + "/admin")
    page.get_by_placeholder("username").fill(STAFF[0])
    page.get_by_placeholder("••••••").fill(STAFF[1])
    page.locator("button[type=submit]").click()
    page.wait_for_timeout(3000)
    still = page.get_by_placeholder("username")
    return not (still.count() > 0 and still.is_visible())


def run_admin(browser):
    # Sign-in screen itself
    ctx = browser.new_context(**DESKTOP)
    page = ctx.new_page()
    capture(page, "admin", "desktop", "sign-in", BASE + "/admin", fold=False, full=True)
    ctx.close()

    for vp, opts in (("desktop", {**DESKTOP, "viewport": {"width": 1440, "height": 900}}), ("phone", PHONE)):
        ctx = browser.new_context(**opts)
        page = ctx.new_page()
        if not sign_in(page):
            err(f"admin sign-in {vp}", RuntimeError("still on the sign-in form"))
            step(page, "admin", f"sign-in-failed-{vp}")
            ctx.close()
            continue
        for name, path in ADMIN:
            capture(page, "admin", vp, name, BASE + path, fold=(vp == "phone"), full=True, axe=(vp == "desktop"))

        def open_order():
            go(page, BASE + "/admin/orders")
            page.get_by_role("button", name="Open").first.click()
            page.wait_for_timeout(1200)
            capture(page, "admin", vp, "order-open", page.url, goto=False, fold=(vp == "phone"), full=True, axe=(vp == "desktop"))

        def edit_product():
            go(page, BASE + "/admin/products")
            page.get_by_role("button", name="Edit").first.click()
            page.wait_for_timeout(1000)
            capture(page, "admin", vp, "product-editor", page.url, goto=False, fold=(vp == "phone"), full=True, axe=(vp == "desktop"))

        def phone_nav():
            if vp != "phone":
                return
            go(page, BASE + "/admin")
            btn = page.get_by_role("button", name=re.compile(r"menu|navigation|sidebar", re.I)).first
            btn.click()
            page.wait_for_timeout(600)
            step(page, "admin", "phone-nav-open", "Admin menu on a phone")

        attempt(f"admin {vp} order", open_order)
        attempt(f"admin {vp} product editor", edit_product)
        attempt(f"admin {vp} phone nav", phone_nav)
        ctx.close()


with sync_playwright() as p:
    browser = p.chromium.launch()
    for label, fn in (("live", run_live), ("local store", run_local_store), ("admin", run_admin)):
        try:
            fn(browser)
        except Exception as e:  # noqa: BLE001
            err(f"section {label}", e)
            traceback.print_exc()
    browser.close()

INDEX["finished"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
save_json("index.json", INDEX)
print(f"captures={len(INDEX['captures'])} errors={len(INDEX['errors'])} blocked_writes={len(INDEX['blocked_writes'])}")
