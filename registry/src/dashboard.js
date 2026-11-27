/** A one-page view of this registry's live list, for operators and for the demo ("show the registry's service list"). */
export function dashboardHtml(role) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MockTrade ${role} registry</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { margin: 0; padding: 24px; background: Canvas; color: CanvasText; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { opacity: .7; margin-bottom: 16px; font-size: 14px; }
  table { border-collapse: collapse; width: 100%; max-width: 960px; font-size: 14px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid color-mix(in srgb, CanvasText 15%, transparent); }
  th { font-weight: 600; }
  code { font-size: 13px; }
  .empty { padding: 16px 10px; opacity: .7; }
  .role { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #84cc16; color: #111; font-size: 12px; font-weight: 600; text-transform: uppercase; }
</style>
</head>
<body>
<h1>MockTrade service registry <span class="role">${role}</span></h1>
<div class="meta" id="meta">Loading…</div>
<table>
  <thead><tr><th>Service</th><th>Description</th><th>URL</th><th>Last heartbeat</th></tr></thead>
  <tbody id="rows"></tbody>
</table>
<script>
  const rows = document.getElementById('rows');
  const meta = document.getElementById('meta');
  function cell(text, tag) { const td = document.createElement('td'); const el = tag ? document.createElement(tag) : td; el.textContent = text; if (tag) td.appendChild(el); return td; }
  async function refresh() {
    try {
      const res = await fetch('services');
      const data = await res.json();
      meta.textContent = 'Up ' + Math.round(data.uptimeMs / 1000) + ' s' + (data.warmingUp ? ' (warming up: list may still be refilling)' : '') + ' · ' + data.services.length + ' live service(s) · refreshes every 2 s';
      rows.replaceChildren();
      if (data.services.length === 0) {
        const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 4; td.className = 'empty'; td.textContent = 'No services registered.'; tr.appendChild(td); rows.appendChild(tr);
      }
      for (const s of data.services) {
        const tr = document.createElement('tr');
        tr.append(cell(s.name, 'strong'), cell(s.description), cell(s.url, 'code'), cell(s.secondsSinceHeartbeat + ' s ago'));
        rows.appendChild(tr);
      }
    } catch (err) {
      meta.textContent = 'Could not load the service list: ' + err.message;
    }
  }
  refresh();
  setInterval(refresh, 2000);
</script>
</body>
</html>`;
}
