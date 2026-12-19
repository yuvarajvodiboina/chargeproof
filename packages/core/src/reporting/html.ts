import { createHash } from "node:crypto";
import type { AssertionResult, ScenarioRunResult } from "../assertions/types.js";
import { getScenarioDefinition } from "../chaos/registry.js";
import { getProviderAdapter } from "../providers/registry.js";
import { annotateIdsInValue } from "../recording/labels.js";
import { assertNoSecrets, redactValue } from "../recording/redact.js";
import type { TestSuiteResult } from "../runner/suite.js";
import { CHARGEPROOF_VERSION } from "../types.js";

function escapeHtml(value: unknown): string {
  const str = typeof value === "string" ? value : String(value ?? "");
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sha256Base64(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("base64");
}

function formatSignedTimestamp(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds)) {
    return "n/a";
  }
  const iso = new Date(unixSeconds * 1000).toISOString();
  return `${unixSeconds} (${iso})`;
}

const REPORT_CSS = `:root {
  --bg-light: #f8fafc;
  --bg-dark: #0b1120;
  --surface-light: #ffffff;
  --surface-dark: #111827;
  --subtle-light: #f1f5f9;
  --subtle-dark: #1e293b;
  --text-light: #0f172a;
  --text-dark: #f8fafc;
  --muted-light: #475569;
  --muted-dark: #94a3b8;
  --border-light: #cbd5e1;
  --border-dark: #334155;
  --pass-bg-light: #dcfce7;
  --pass-bg-dark: #052e16;
  --pass-fg-light: #166534;
  --pass-fg-dark: #86efac;
  --fail-bg-light: #fee2e2;
  --fail-bg-dark: #450a0a;
  --fail-fg-light: #991b1b;
  --fail-fg-dark: #fca5a5;
  --warn-bg-light: #fef3c7;
  --warn-bg-dark: #451a03;
  --warn-fg-light: #92400e;
  --warn-fg-dark: #fcd34d;
  --info-bg-light: #e0f2fe;
  --info-bg-dark: #0c4a6e;
  --info-fg-light: #075985;
  --info-fg-dark: #7dd3fc;
  --focus-light: #2563eb;
  --focus-dark: #60a5fa;

  --bg: var(--bg-light);
  --surface: var(--surface-light);
  --subtle: var(--subtle-light);
  --text: var(--text-light);
  --muted: var(--muted-light);
  --border: var(--border-light);
  --pass-bg: var(--pass-bg-light);
  --pass-fg: var(--pass-fg-light);
  --fail-bg: var(--fail-bg-light);
  --fail-fg: var(--fail-fg-light);
  --warn-bg: var(--warn-bg-light);
  --warn-fg: var(--warn-fg-light);
  --info-bg: var(--info-bg-light);
  --info-fg: var(--info-fg-light);
  --focus: var(--focus-light);

  color-scheme: light dark;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: var(--bg-dark);
    --surface: var(--surface-dark);
    --subtle: var(--subtle-dark);
    --text: var(--text-dark);
    --muted: var(--muted-dark);
    --border: var(--border-dark);
    --pass-bg: var(--pass-bg-dark);
    --pass-fg: var(--pass-fg-dark);
    --fail-bg: var(--fail-bg-dark);
    --fail-fg: var(--fail-fg-dark);
    --warn-bg: var(--warn-bg-dark);
    --warn-fg: var(--warn-fg-dark);
    --info-bg: var(--info-bg-dark);
    --info-fg: var(--info-fg-dark);
    --focus: var(--focus-dark);
  }
}

@supports (color: light-dark(white, black)) {
  :root {
    --bg: light-dark(var(--bg-light), var(--bg-dark));
    --surface: light-dark(var(--surface-light), var(--surface-dark));
    --subtle: light-dark(var(--subtle-light), var(--subtle-dark));
    --text: light-dark(var(--text-light), var(--text-dark));
    --muted: light-dark(var(--muted-light), var(--muted-dark));
    --border: light-dark(var(--border-light), var(--border-dark));
    --pass-bg: light-dark(var(--pass-bg-light), var(--pass-bg-dark));
    --pass-fg: light-dark(var(--pass-fg-light), var(--pass-fg-dark));
    --fail-bg: light-dark(var(--fail-bg-light), var(--fail-bg-dark));
    --fail-fg: light-dark(var(--fail-fg-light), var(--fail-fg-dark));
    --warn-bg: light-dark(var(--warn-bg-light), var(--warn-bg-dark));
    --warn-fg: light-dark(var(--warn-fg-light), var(--warn-fg-dark));
    --info-bg: light-dark(var(--info-bg-light), var(--info-bg-dark));
    --info-fg: light-dark(var(--info-fg-light), var(--info-fg-dark));
    --focus: light-dark(var(--focus-light), var(--focus-dark));
  }
}

* { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  line-height: 1.5;
}

main {
  max-inline-size: 72rem;
  margin-inline: auto;
  padding: 2rem 1.25rem 4rem;
}

header.report-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  margin-block-end: 1.5rem;
}

h1 {
  margin: 0 0 0.25rem;
  font-size: 1.75rem;
  line-height: 1.2;
}

h2 {
  margin: 1.75rem 0 0.75rem;
  font-size: 1.15rem;
}

h3 {
  margin: 1.1rem 0 0.5rem;
  font-size: 0.98rem;
}

.subtitle {
  margin: 0;
  color: var(--muted);
  font-size: 0.92rem;
}

:where(button, summary, [tabindex="0"]):focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 2px;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
  margin-block-end: 1.5rem;
}

.kpi-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.65rem;
  padding: 0.9rem 1rem;
}

.kpi-label {
  display: block;
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}

.kpi-value {
  display: block;
  font-size: 1.35rem;
  font-weight: 700;
  margin-top: 0.2rem;
  word-break: break-word;
}

.kpi-value-sm {
  font-size: 0.92rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  white-space: nowrap;
}

.badge-lg {
  font-size: 0.95rem;
  padding: 0.35rem 0.85rem;
}

.badge-pass { background: var(--pass-bg); color: var(--pass-fg); }
.badge-fail { background: var(--fail-bg); color: var(--fail-fg); }
.badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
.badge-info { background: var(--info-bg); color: var(--info-fg); }

.warnings-box {
  background: var(--warn-bg);
  color: var(--warn-fg);
  border: 1px solid var(--warn-fg);
  border-radius: 0.65rem;
  padding: 0.85rem 1rem;
  margin-block-end: 1.5rem;
}

.warnings-box ul {
  margin: 0.35rem 0 0;
  padding-inline-start: 1.25rem;
}

.table-wrapper {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.65rem;
  overflow: auto;
  max-inline-size: 100%;
  container-type: inline-size;
}

table {
  inline-size: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 0.88rem;
}

caption {
  text-align: start;
  padding: 0.75rem 1rem;
  font-weight: 700;
  font-size: 0.95rem;
  border-bottom: 1px solid var(--border);
  background: var(--subtle);
}

thead {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
}

th, td {
  text-align: start;
  padding: 0.6rem 0.85rem;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}

thead th {
  background: var(--subtle);
  color: var(--muted);
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

tbody tr:last-child td,
tbody tr:last-child th {
  border-bottom: 0;
}

.section-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-block: 1.75rem 0.75rem;
}

.section-bar h2 {
  margin: 0;
}

.btn {
  appearance: none;
  border: 1px solid var(--border);
  border-radius: 0.45rem;
  background: var(--surface);
  color: var(--text);
  font-size: 0.82rem;
  font-weight: 600;
  padding: 0.35rem 0.7rem;
  min-inline-size: 1.5rem;
  min-block-size: 1.75rem;
  cursor: pointer;
}

.btn:hover {
  background: var(--subtle);
}

details.scenario-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.65rem;
  margin-block-end: 0.85rem;
  overflow: hidden;
}

details.scenario-card.is-fail {
  border-color: var(--fail-fg);
}

details.scenario-card > summary {
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.85rem 1rem;
  cursor: pointer;
  background: var(--subtle);
  font-weight: 600;
}

details.scenario-card > summary::-webkit-details-marker {
  display: none;
}

.summary-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.summary-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.84rem;
  font-weight: 500;
  color: var(--muted);
}

.scenario-body {
  padding: 1rem;
}

.repro-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  background: var(--subtle);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0.55rem 0.8rem;
  margin-block-end: 1rem;
}

.copy-wrap {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
}

.copy-tip {
  font-size: 0.8rem;
  color: var(--muted);
  opacity: 0;
  transition: opacity 0.15s ease;
}

.copy-tip[data-visible="true"] {
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .copy-tip { transition: none; }
}

code, pre {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.82rem;
}

code {
  background: var(--subtle);
  padding: 0.1rem 0.32rem;
  border-radius: 0.25rem;
  word-break: break-word;
}

pre {
  background: var(--subtle);
  border: 1px solid var(--border);
  border-radius: 0.45rem;
  padding: 0.65rem 0.8rem;
  overflow-x: auto;
  margin: 0.35rem 0 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.assertion-card {
  border: 1px solid var(--border);
  border-radius: 0.55rem;
  padding: 0.8rem 0.9rem;
  margin-block-start: 0.65rem;
}

.assertion-card.is-fail {
  border-color: var(--fail-fg);
  background: var(--fail-bg);
}

.diff-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
  gap: 0.75rem;
  margin-block-start: 0.6rem;
}

.fix-hint {
  margin-block-start: 0.65rem;
  padding: 0.55rem 0.75rem;
  border-radius: 0.45rem;
  background: var(--surface);
  border: 1px solid var(--border);
  font-size: 0.86rem;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.8rem;
}

.muted { color: var(--muted); }

.resp-preview {
  max-inline-size: 20rem;
  display: inline-block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

footer.report-footer {
  margin-block-start: 2rem;
  color: var(--muted);
  font-size: 0.82rem;
  text-align: center;
}
`;

const REPORT_JS = `(function () {
  var toggleBtn = document.getElementById("toggle-all-btn");
  var container = document.getElementById("scenarios-accordion");

  function syncToggleLabel() {
    if (!toggleBtn || !container) return;
    var cards = container.querySelectorAll("details.scenario-card");
    var allOpen = cards.length > 0 && Array.prototype.every.call(cards, function (d) { return d.open; });
    toggleBtn.setAttribute("aria-expanded", String(allOpen));
    toggleBtn.textContent = allOpen ? "Collapse all" : "Expand all";
  }

  if (toggleBtn && container) {
    toggleBtn.addEventListener("click", function () {
      var expand = toggleBtn.getAttribute("aria-expanded") !== "true";
      var cards = container.querySelectorAll("details.scenario-card");
      for (var i = 0; i < cards.length; i++) {
        cards[i].open = expand;
      }
      syncToggleLabel();
    });
    container.addEventListener("toggle", syncToggleLabel, true);
    syncToggleLabel();
  }

  var lastCopyMessage = "";
  var timers = new WeakMap();

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var btn = target.closest("button[data-copy]");
    if (!btn) return;

    var text = btn.getAttribute("data-copy") || "";
    var tip = btn.nextElementSibling;
    if (!tip) return;

    clearTimeout(timers.get(btn));

    function announce(ok) {
      var msg = ok ? "Copied" : "Copy failed";
      if (msg === lastCopyMessage) msg += "\\u00A0";
      lastCopyMessage = msg;
      tip.setAttribute("data-visible", "true");
      tip.textContent = "";
      requestAnimationFrame(function () {
        tip.textContent = msg;
      });
      timers.set(btn, setTimeout(function () {
        tip.setAttribute("data-visible", "false");
        tip.textContent = "";
      }, 2000));
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(
        function () { announce(true); },
        function () { announce(false); }
      );
    } else {
      announce(false);
    }
  });
})();`;

function renderProvenanceBadges(scenario: ScenarioRunResult): string {
  const badges: string[] = [];
  const hasSynthetic = scenario.delivery.attempts.some((a) => a.synthetic === true);
  if (hasSynthetic) {
    badges.push('<span class="badge badge-warn">synthetic</span>');
  }
  if (scenario.synthesizedFields.length > 0) {
    badges.push(
      `<span class="badge badge-info">synthesized: ${escapeHtml(scenario.synthesizedFields.join(", "))}</span>`,
    );
  }
  if (badges.length === 0) {
    badges.push('<span class="badge badge-info">real events</span>');
  }
  return badges.join(" ");
}

function renderAssertionBlock(
  assertion: AssertionResult,
  idLabels?: Readonly<Record<string, string>>,
): string {
  const statusClass = assertion.passed ? "is-pass" : "is-fail";
  const badgeClass = assertion.passed ? "badge-pass" : "badge-fail";
  const badgeLabel = assertion.passed ? "PASS" : "FAIL";
  const labels = assertion.failure?.idLabels ?? idLabels;
  const annotatedParams = annotateIdsInValue(assertion.boundParams, labels);

  const failureDetails = assertion.failure
    ? `<p><strong>Reason:</strong> ${escapeHtml(assertion.failure.reason)}</p>
       <div class="diff-grid">
         <div>
           <strong>Expected</strong>
           <pre>${escapeHtml(JSON.stringify(annotateIdsInValue(assertion.failure.expected, labels), null, 2))}</pre>
         </div>
         <div>
           <strong>Actual</strong>
           <pre>${escapeHtml(JSON.stringify(annotateIdsInValue(assertion.failure.actual, labels), null, 2))}</pre>
         </div>
       </div>
       <div class="fix-hint"><strong>Suggested fix:</strong> ${escapeHtml(assertion.failure.suggestedFix)}</div>`
    : "";

  return `<div class="assertion-card ${statusClass}">
    <div class="summary-left">
      <span class="badge ${badgeClass}">${badgeLabel}</span>
      <strong>${escapeHtml(assertion.name)}</strong>
      <span class="muted">(${assertion.attempts} poll${assertion.attempts === 1 ? "" : "s"}, ${Math.round(assertion.elapsedMs)}ms, ${escapeHtml(assertion.mode)})</span>
    </div>
    <pre>${escapeHtml(assertion.query)}${assertion.boundParams.length > 0 ? `\n-- params: ${escapeHtml(JSON.stringify(annotatedParams))}` : ""}</pre>
    ${failureDetails}
  </div>`;
}

function renderScenarioCard(scenario: ScenarioRunResult, mode: "offline" | "live"): string {
  const def = getScenarioDefinition(scenario.scenario);
  const openAttr = scenario.passed ? "" : " open";
  const cardClass = scenario.passed ? "is-pass" : "is-fail";
  const badgeClass = scenario.passed ? "badge-pass" : "badge-fail";
  const badgeText = scenario.passed ? "PASS" : "FAIL";
  const reproCmd = `chargeproof run ${scenario.scenario} --seed ${scenario.seed}${mode === "offline" ? " --offline" : ""}`;

  const deliveryRows = scenario.delivery.attempts
    .map((attempt, index) => {
      const stepBadgeClass = attempt.passedExpectations ? "badge-pass" : "badge-fail";
      const statusText =
        attempt.status !== null
          ? `HTTP ${attempt.status}`
          : `ERR (${attempt.error ?? "request failed"})`;
      const synthTag = attempt.synthetic
        ? ' <span class="badge badge-warn">synthetic</span>'
        : "";
      const responseCell = attempt.responseBody
        ? `<code class="resp-preview" title="${escapeHtml(attempt.responseBody)}">${escapeHtml(attempt.responseBody)}</code>`
        : '<span class="muted">(empty)</span>';

      return `<tr>
        <td>${index + 1}</td>
        <td>${escapeHtml(attempt.label)}</td>
        <td><code>${escapeHtml(attempt.eventType)}</code>${synthTag}</td>
        <td class="mono">${escapeHtml(attempt.eventId)}</td>
        <td class="mono">${escapeHtml(formatSignedTimestamp(attempt.signedTimestamp))}</td>
        <td><span class="badge ${stepBadgeClass}">${escapeHtml(statusText)}</span></td>
        <td class="mono">${Math.round(attempt.latencyMs)}ms</td>
        <td>${responseCell}</td>
      </tr>`;
    })
    .join("\n");

  const deliveryFailuresHtml = scenario.failures
    .filter((f) => f.kind === "delivery")
    .map(
      (f) => `<div class="assertion-card is-fail">
        <strong>Delivery failure — ${escapeHtml(f.label)}</strong>
        <p><strong>Expected:</strong> ${escapeHtml(f.expected)}<br><strong>Actual:</strong> ${escapeHtml(f.actual)}</p>
        <div class="fix-hint"><strong>Suggested fix:</strong> ${escapeHtml(f.suggestedFix)}</div>
      </div>`,
    )
    .join("\n");

  const assertionsHtml =
    scenario.assertions.length > 0
      ? scenario.assertions.map((a) => renderAssertionBlock(a, scenario.idLabels)).join("\n")
      : '<p class="muted">No database assertions configured for this scenario.</p>';

  return `<details class="scenario-card ${cardClass}"${openAttr}>
    <summary>
      <span class="summary-left">
        <span class="badge ${badgeClass}">${badgeText}</span>
        <span>${escapeHtml(def.title)}</span>
        <code>${escapeHtml(scenario.scenario)}</code>
        ${renderProvenanceBadges(scenario)}
      </span>
      <span class="summary-meta">
        <span>${scenario.delivery.attempts.length} deliveries</span>
        <span>${scenario.assertions.filter((a) => a.passed).length}/${scenario.assertions.length} assertions</span>
        <span>seed <code>${escapeHtml(scenario.seed)}</code></span>
        <span>${Math.round(scenario.durationMs)}ms</span>
      </span>
    </summary>
    <div class="scenario-body">
      <div class="repro-bar">
        <span><strong>Reproduce:</strong> <code>${escapeHtml(reproCmd)}</code></span>
        <span class="copy-wrap">
          <button type="button" class="btn" data-copy="${escapeHtml(reproCmd)}" aria-label="Copy reproduce command for ${escapeHtml(scenario.scenario)}">Copy</button>
          <span class="copy-tip" role="status"></span>
        </span>
      </div>

      ${deliveryFailuresHtml}

      <h3>Delivery Timeline</h3>
      <div tabindex="0" role="region" aria-label="Delivery timeline for ${escapeHtml(scenario.scenario)}" class="table-wrapper">
        <table>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Step</th>
              <th scope="col">Event Type</th>
              <th scope="col">Event ID</th>
              <th scope="col">Signed Timestamp</th>
              <th scope="col">Status</th>
              <th scope="col">Latency</th>
              <th scope="col">Response Body</th>
            </tr>
          </thead>
          <tbody>
            ${deliveryRows}
          </tbody>
        </table>
      </div>

      <h3>Database Assertions</h3>
      ${assertionsHtml}
    </div>
  </details>`;
}

/**
 * Generates a self-contained static HTML report with inline CSS & JS, zero external requests,
 * a strict SHA-256 Content-Security-Policy meta tag, full HTML escaping, and secret redaction.
 */
export function formatHtmlReport(suite: TestSuiteResult): string {
  const safeSuite = redactValue(suite);
  const adapter = getProviderAdapter(safeSuite.provider);
  const providerLabel =
    adapter.status === "experimental"
      ? `${safeSuite.provider} [experimental]`
      : safeSuite.provider;

  const cssHash = sha256Base64(REPORT_CSS);
  const jsHash = sha256Base64(REPORT_JS);
  const cspContent = `default-src 'none'; script-src 'sha256-${jsHash}'; style-src 'sha256-${cssHash}'; img-src data:; base-uri 'none'; form-action 'none'`;

  const overallBadgeClass = safeSuite.passed ? "badge-pass" : "badge-fail";
  const overallBadgeText = safeSuite.passed ? "ALL PASSED" : "FAILED";

  const warningsHtml =
    safeSuite.warnings.length > 0
      ? `<section class="warnings-box" aria-label="Warnings">
          <strong>Warnings</strong>
          <ul>${safeSuite.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>
        </section>`
      : "";

  const matrixRows = safeSuite.scenarios
    .map((sc) => {
      const def = getScenarioDefinition(sc.scenario);
      const badgeClass = sc.passed ? "badge-pass" : "badge-fail";
      const badgeLabel = sc.passed ? "PASS" : "FAIL";
      const firstFailure = sc.failures[0];
      const failureSummary = firstFailure
        ? firstFailure.kind === "assertion"
          ? `${firstFailure.assertionName} (expected ${JSON.stringify(annotateIdsInValue(firstFailure.expected, firstFailure.idLabels ?? sc.idLabels))}, actual ${JSON.stringify(annotateIdsInValue(firstFailure.actual, firstFailure.idLabels ?? sc.idLabels))})`
          : `${firstFailure.label}: ${firstFailure.actual}`
        : "—";

      return `<tr>
        <th scope="row"><strong>${escapeHtml(def.title)}</strong> <code>${escapeHtml(sc.scenario)}</code></th>
        <td><span class="badge ${badgeClass}">${badgeLabel}</span></td>
        <td>${renderProvenanceBadges(sc)}</td>
        <td class="mono">${sc.delivery.attempts.length}</td>
        <td class="mono">${sc.assertions.filter((a) => a.passed).length}/${sc.assertions.length}</td>
        <td class="mono">${escapeHtml(sc.seed)}</td>
        <td class="mono">${Math.round(sc.durationMs)}ms</td>
        <td>${escapeHtml(failureSummary)}</td>
      </tr>`;
    })
    .join("\n");

  const scenarioCards = safeSuite.scenarios
    .map((sc) => renderScenarioCard(sc, safeSuite.mode))
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta http-equiv="Content-Security-Policy" content="${cspContent}">
  <title>Chargeproof Report — ${overallBadgeText} (${safeSuite.passedScenarios}/${safeSuite.totalScenarios})</title>
  <style>${REPORT_CSS}</style>
</head>
<body>
  <main>
    <header class="report-header">
      <div>
        <h1>Chargeproof Webhook Chaos Report</h1>
        <p class="subtitle">Provider: <code>${escapeHtml(providerLabel)}</code> · Mode: <code>${escapeHtml(safeSuite.mode)}</code> · Generated ${escapeHtml(safeSuite.finishedAt)}</p>
      </div>
      <span class="badge badge-lg ${overallBadgeClass}">${overallBadgeText}</span>
    </header>

    <section class="kpi-grid" aria-label="Summary metrics">
      <div class="kpi-card">
        <span class="kpi-label">Scenarios Passed</span>
        <span class="kpi-value">${safeSuite.passedScenarios} / ${safeSuite.totalScenarios}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Scenarios Failed</span>
        <span class="kpi-value">${safeSuite.failedScenarios}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Total Duration</span>
        <span class="kpi-value">${Math.round(safeSuite.durationMs)}ms</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Target Endpoint</span>
        <span class="kpi-value kpi-value-sm">${escapeHtml(safeSuite.endpoint)}</span>
      </div>
    </section>

    ${warningsHtml}

    <section aria-labelledby="matrix-caption">
      <div tabindex="0" role="region" aria-labelledby="matrix-caption" class="table-wrapper">
        <table>
          <caption id="matrix-caption">Scenario Pass/Fail Matrix</caption>
          <thead>
            <tr>
              <th scope="col">Scenario</th>
              <th scope="col">Status</th>
              <th scope="col">Event Provenance</th>
              <th scope="col">Deliveries</th>
              <th scope="col">Assertions</th>
              <th scope="col">Seed</th>
              <th scope="col">Duration</th>
              <th scope="col">Failure Detail</th>
            </tr>
          </thead>
          <tbody>
            ${matrixRows}
          </tbody>
        </table>
      </div>
    </section>

    <section id="scenarios-accordion" aria-labelledby="details-heading">
      <div class="section-bar">
        <h2 id="details-heading">Scenario Timelines &amp; Assertions</h2>
        <button type="button" id="toggle-all-btn" class="btn" aria-expanded="false">Expand all</button>
      </div>
      ${scenarioCards}
    </section>

    <footer class="report-footer">
      Generated by Chargeproof v${escapeHtml(CHARGEPROOF_VERSION)} · Self-contained offline report (zero external requests)
    </footer>
  </main>
  <script>${REPORT_JS}</script>
</body>
</html>
`;

  assertNoSecrets(html);
  return html;
}
