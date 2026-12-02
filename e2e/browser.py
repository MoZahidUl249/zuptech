"""
Browser tests against the running storefront + admin (real backend + DB).
Run by .github/workflows/e2e.yml:  python3 e2e/browser.py  (BASE_URL default http://localhost:3001)

1. Every storefront page loads on a phone (390px) and desktop (1280px) with no
   page errors, no hydration errors, no server errors on the API calls it
   makes, and no horizontal overflow on the phone.
2. A real checkout through the UI: product → Add to Cart → checkout → order.
3. Staff sign in, then every admin screen loads the same way.
Exits non-zero with a list of failures; screenshots of failing pages go to
e2e/artifacts/.
"""
import os, re, sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:3001")
OUT = os.path.join(os.path.dirname(__file__), "artifacts")
os.makedirs(OUT, exist_ok=True)
failures: list[str] = []

STORE = ["/", "/products", "/products?sort=priceLow", "/products/1000va-ips-battery-combo",
         "/cart", "/checkout", "/services", "/industrial", "/contact", "/account"]
ADMIN = ["/admin", "/admin/orders", "/admin/bills", "/admin/warranties", "/admin/reports",
         "/admin/products", "/admin/categories", "/admin/stock", "/admin/customers",
         "/admin/enquiries", "/admin/requests", "/admin/website/home", "/admin/website/contact",
         "/admin/website/global", "/admin/website/campaigns", "/admin/settings/payments",
         "/admin/settings/shipping", "/admin/settings/staff", "/admin/settings/messaging"]
ERROR_TEXT = re.compile(r"Application error|Something went wrong|Unhandled Runtime Error|This page could not be found", re.I)

def watch(page, bucket):
    page.on("pageerror", lambda e: bucket.append(f"page error: {str(e)[:200]}"))
    page.on("console", lambda m: bucket.append(f"console: {m.text[:200]}")
            if m.type == "error" and re.search(r"hydrat|did not match|Uncaught|Maximum update", m.text, re.I) else None)
    page.on("response", lambda r: bucket.append(f"{r.status} {r.request.method} {r.url[len(BASE):][:120]}")
            if r.status >= 500 and (("/api/" in r.url) or r.request.resource_type == "document") else None)

def check(page, path, label, phone=False):
    bucket: list[str] = []
    watch(page, bucket)
    try:
        resp = page.goto(BASE + path, wait_until="networkidle", timeout=60_000)
        page.wait_for_timeout(600)
        if resp and resp.status >= 400:
            bucket.append(f"document {resp.status}")
        body = page.inner_text("body")[:20000]
        if ERROR_TEXT.search(body):
            bucket.append("error text on page: " + ERROR_TEXT.search(body).group(0))
        if phone:
            sw = page.evaluate("document.documentElement.scrollWidth")
            if sw > 392:
                bucket.append(f"horizontal overflow on phone: page is {sw}px wide")
    except Exception as e:  # noqa: BLE001
        bucket.append(f"load failed: {str(e)[:200]}")
    if bucket:
        name = re.sub(r"[^a-z0-9]+", "_", f"{label}{path}".lower())
        page.screenshot(path=os.path.join(OUT, f"{name}.png"), full_page=True)
        failures.extend(f"[{label}] {path}: {b}" for b in dict.fromkeys(bucket))
    print(("FAIL " if bucket else "ok   ") + f"[{label}] {path}")

def checkout(page):
    bucket: list[str] = []
    watch(page, bucket)
    try:
        page.goto(BASE + "/products/1000va-ips-battery-combo", wait_until="networkidle")
        page.get_by_role("button", name=re.compile(r"^Add to Cart", re.I)).first.click()
        page.wait_for_timeout(500)
        page.goto(BASE + "/checkout", wait_until="networkidle")
        page.get_by_placeholder("e.g. Rakib Hasan").fill("E2E Browser Buyer")
        page.get_by_placeholder("01XXXXXXXXX").fill("01719" + str(os.getpid() % 1000000).rjust(6, "0"))
        page.get_by_placeholder("House 4, Road 7, Dhanmondi").fill("House 9, Road 9, Mirpur, Dhaka")
        zone = page.get_by_text("Inside Dhaka", exact=False).first
        if zone.is_visible():
            zone.click()
        cod = page.get_by_text("Cash on Delivery", exact=False).first
        if cod.is_visible():
            cod.click()
        page.get_by_role("button", name=re.compile(r"^Place order", re.I)).click()
        page.wait_for_timeout(3000)
        body = page.inner_text("body")
        if not re.search(r"ZT-\d+", body):
            bucket.append("no order number shown after Place order")
    except Exception as e:  # noqa: BLE001
        bucket.append(f"checkout failed: {str(e)[:300]}")
    if bucket:
        page.screenshot(path=os.path.join(OUT, "checkout.png"), full_page=True)
        failures.extend(f"[checkout] {b}" for b in dict.fromkeys(bucket))
    print(("FAIL " if bucket else "ok   ") + "[checkout] product → cart → order")

with sync_playwright() as p:
    b = p.chromium.launch()
    for label, vp, mobile in [("phone", {"width": 390, "height": 844}, True), ("desktop", {"width": 1280, "height": 860}, False)]:
        ctx = b.new_context(viewport=vp, is_mobile=mobile, has_touch=mobile)
        page = ctx.new_page()
        for path in STORE:
            check(page, path, label, phone=mobile)
        ctx.close()

    ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    checkout(ctx.new_page())
    ctx.close()

    ctx = b.new_context(viewport={"width": 1366, "height": 900})
    page = ctx.new_page()
    page.goto(BASE + "/admin", wait_until="networkidle")
    page.get_by_placeholder("username").fill(os.environ.get("E2E_STAFF", "arif"))
    page.get_by_placeholder("••••••").fill(os.environ.get("E2E_PASSWORD", "zup123"))
    page.locator("button[type=submit]").click()
    page.wait_for_timeout(3000)
    if page.get_by_placeholder("username").count() > 0 and page.get_by_placeholder("username").is_visible():
        failures.append("[admin] login did not get past the sign-in form")
        page.screenshot(path=os.path.join(OUT, "admin_login.png"))
    else:
        for path in ADMIN:
            check(page, path, "admin")
        # Pagination: the seeded catalog is more than one page of 25.
        try:
            page.goto(BASE + "/admin/products", wait_until="networkidle")
            nav = page.get_by_role("navigation", name="products pages")
            first = page.locator("table tbody tr").first.inner_text()
            if "1–25 of" not in nav.inner_text():
                failures.append("[admin] products pager missing or wrong: " + nav.inner_text()[:80])
            nav.get_by_role("button", name="Page 2").click()
            page.wait_for_timeout(300)
            if "26–" not in nav.inner_text() or page.locator("table tbody tr").first.inner_text() == first:
                failures.append("[admin] products page 2 did not show the next rows")
            print("ok   [admin] products pagination")
            # Orders: more than 500 in the E2E data — all of them must load.
            page.goto(BASE + "/admin/orders", wait_until="networkidle")
            onav = page.get_by_role("navigation", name="orders pages").inner_text()
            m = re.search(r"of (\d+) orders", onav)
            if not m or int(m.group(1)) <= 500:
                failures.append(f"[admin] orders list stops at 500 or pager missing: {onav[:80]!r}")
            else:
                print(f"ok   [admin] orders list loads all {m.group(1)} orders, paged")
        except Exception as e:  # noqa: BLE001
            failures.append(f"[admin] products pagination failed: {str(e)[:200]}")
            page.screenshot(path=os.path.join(OUT, "admin_pager.png"), full_page=True)
    ctx.close()
    b.close()

print()
if failures:
    print(f"{len(failures)} FAILURE(S):")
    for f in failures:
        print(" -", f)
    sys.exit(1)
print("All browser checks passed.")
