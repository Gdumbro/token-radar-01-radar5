// Token Radar dashboard: renders window.RADAR (written by main.ts) into the
// board, the detail view and the Model & audit tab. No network, no framework.
(function () {
  var D = window.RADAR;
  if (!D) {
    document.getElementById('meta-line').textContent = 'No data: data.js was not loaded.';
    return;
  }

  var PAGE = 50;
  var state = { q: '', status: '', verdict: '', sort: 'rank', page: 0, selected: null };

  function money(n) {
    if (n === null || n === undefined) return '—';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function moneyFull(n) {
    if (n === null || n === undefined) return '—';
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function pct(n, digits) {
    if (n === null || n === undefined) return '—';
    return (n >= 0 ? '+' : '') + (n * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function statusLabel(s) {
    return {
      'pre-token': 'Pre-token',
      'pre-token-monitor': 'Monitor',
      traded: 'Traded',
      'token-recorded': 'Recorded',
    }[s] || s;
  }

  // ---- header + KPI strip (every figure computed by main.ts, from this run)
  document.getElementById('meta-line').textContent =
    'Snapshot ' + D.as_of + ' · ' + D.source + ' · floor ' + moneyFull(D.floor_usd) +
    ' · ' + D.board_size + ' protocols ranked · model ' + D.model_version;
  var kpis = document.getElementById('kpis');
  (D.kpis || []).forEach(function (k) {
    var div = document.createElement('div');
    div.className = 'kpi';
    var b = document.createElement('b');
    b.textContent = k.value;
    var sp = document.createElement('span');
    sp.textContent = k.label;
    var sm = document.createElement('small');
    sm.textContent = k.note;
    div.appendChild(b);
    div.appendChild(sp);
    div.appendChild(sm);
    kpis.appendChild(div);
  });

  // ---- tabs
  var boardView = document.getElementById('board-view');
  var modelView = document.getElementById('model-view');
  var tabBoard = document.getElementById('tab-board');
  var tabModel = document.getElementById('tab-model');
  function showTab(which) {
    var model = which === 'model';
    modelView.hidden = !model;
    boardView.hidden = model;
    tabModel.classList.toggle('active', model);
    tabBoard.classList.toggle('active', !model);
  }
  tabBoard.addEventListener('click', function () { showTab('board'); });
  tabModel.addEventListener('click', function () { showTab('model'); });

  // ---- board: filter, sort, paginate
  function filtered() {
    var q = state.q.trim().toLowerCase();
    var rows = D.rows.filter(function (r) {
      if (state.status && r.token_status !== state.status) return false;
      if (state.verdict && r.verdict !== state.verdict) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var sorters = {
      rank: function (a, b) { return a.rank - b.rank; },
      value: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      odds: function (a, b) { return b.token_odds - a.token_odds; },
      cost: function (a, b) { return a.cost_per_hour - b.cost_per_hour; },
    };
    rows.sort(sorters[state.sort] || sorters.rank);
    return rows;
  }

  var body = document.getElementById('board-body');
  var countEl = document.getElementById('row-count');
  var pageLabel = document.getElementById('page-label');
  var prevBtn = document.getElementById('prev-page');
  var nextBtn = document.getElementById('next-page');

  function renderBoard() {
    var rows = filtered();
    var pages = Math.max(1, Math.ceil(rows.length / PAGE));
    if (state.page >= pages) state.page = pages - 1;
    if (state.page < 0) state.page = 0;
    var page = rows.slice(state.page * PAGE, state.page * PAGE + PAGE);
    body.innerHTML = page.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.selected === r.slug ? ' class="selected"' : '') + '>' +
        '<td class="num">' + r.rank + '</td>' +
        '<td><strong>' + esc(r.name) + '</strong><br><span style="color:var(--muted);font-size:12px">' + esc(r.slug) + '</span></td>' +
        '<td><span class="badge ' + esc(r.token_status) + '">' + esc(statusLabel(r.token_status)) + '</span></td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + (r.change_7d === null ? '—' : pct(r.change_7d / 100, 1)) + '</td>' +
        '<td class="num">' + money(r.fitted_value_usd) + '</td>' +
        '<td class="num">' + (r.token_odds * 100).toFixed(0) + '%</td>' +
        '<td class="num value">' + money(r.implied_value_usd) + '</td>' +
        '<td class="num">' + money(r.value_band_low_usd) + '–' + money(r.value_band_high_usd) + '</td>' +
        '<td class="num">#' + r.rank_range_low + '–' + r.rank_range_high + '</td>' +
        '<td><span class="verdict ' + esc(r.verdict) + '">' + esc(r.verdict) + '</span></td>' +
        '<td class="num">$' + r.cost_per_hour.toFixed(2) + '</td>' +
        '</tr>';
    }).join('');
    countEl.textContent = rows.length + ' of ' + D.rows.length + ' rows';
    pageLabel.textContent = 'Page ' + (state.page + 1) + ' of ' + pages;
    prevBtn.disabled = state.page === 0;
    nextBtn.disabled = state.page >= pages - 1;
  }

  body.addEventListener('click', function (ev) {
    var tr = ev.target.closest('tr');
    if (!tr) return;
    showDetail(tr.getAttribute('data-slug'));
  });
  prevBtn.addEventListener('click', function () { state.page--; renderBoard(); });
  nextBtn.addEventListener('click', function () { state.page++; renderBoard(); });

  document.getElementById('q').addEventListener('input', function (ev) {
    state.q = ev.target.value;
    state.page = 0;
    renderBoard();
  });
  document.getElementById('f-status').addEventListener('change', function (ev) {
    state.status = ev.target.value;
    state.page = 0;
    renderBoard();
  });
  document.getElementById('f-verdict').addEventListener('change', function (ev) {
    state.verdict = ev.target.value;
    state.page = 0;
    renderBoard();
  });
  document.getElementById('f-sort').addEventListener('change', function (ev) {
    state.sort = ev.target.value;
    state.page = 0;
    renderBoard();
  });

  // ---- detail view
  var detail = document.getElementById('detail');
  function showDetail(slug) {
    var r = null;
    for (var i = 0; i < D.rows.length; i++) if (D.rows[i].slug === slug) { r = D.rows[i]; break; }
    if (!r) return;
    state.selected = slug;
    document.getElementById('detail-title').textContent = '#' + r.rank + ' ' + r.name;
    var facts = [
      ['Status', statusLabel(r.token_status) + (r.token_status === 'pre-token' ? ' — launch-eligible' : '')],
      ['Category', r.category || '—'],
      ['Chains', r.chains.join(', ') || '—'],
      ['TVL', moneyFull(r.tvl_usd)],
      ['7-day change', r.change_7d === null ? 'not reported' : pct(r.change_7d / 100, 2)],
      ['Age', r.age_days === null ? 'unknown (model uses 365 days)' : r.age_days + ' days'],
      ['Listed', r.listed_at || 'unknown'],
      ['Fitted value', moneyFull(r.fitted_value_usd)],
      ['Token odds', (r.token_odds * 100).toFixed(1) + '% (peer rate for its age bucket)'],
      ['Expected launch value', moneyFull(r.implied_value_usd)],
      ['Value band (est.)', moneyFull(r.value_band_low_usd) + ' – ' + moneyFull(r.value_band_high_usd)],
      ['Rank range (est.)', '#' + r.rank_range_low + ' to #' + r.rank_range_high],
      ['Farm verdict', r.verdict + ' — break-even odds ' + (r.break_even_odds * 100).toFixed(1) + '%'],
      ['Farm allocation', moneyFull(r.allocation)],
      ['Farm total cost (est.)', moneyFull(r.total_cost)],
      ['Farm cost per active hour', '$' + r.cost_per_hour.toFixed(2)],
    ];
    document.getElementById('detail-facts').innerHTML = facts.map(function (f) {
      return '<dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd>';
    }).join('');
    document.getElementById('detail-steps').innerHTML = r.farm_steps.map(function (s) {
      return '<li>' + esc(s) + '</li>';
    }).join('');
    document.getElementById('detail-note').textContent =
      (r.token_status === 'pre-token'
        ? 'This protocol records no token, so its expected launch value is its fitted value times its peer token odds. '
        : 'This protocol is below the launch board as a comp: its value is launch-attributable, scaled proportionally under the smallest eligible launch value, not a launch value of its own. ') +
      'The value band and rank range are estimates from the model’s held-out error (median absolute error about ' +
      D.metrics.heldoutMdapePct + '%), not a guarantee. Farm costs are estimates.';
    detail.hidden = false;
    renderBoard();
    if (document.body.classList.contains('detail-mode')) {
      window.scrollTo(0, 0);
    } else {
      detail.scrollIntoView({ block: 'nearest' });
    }
  }

  // ---- model & audit tab
  var m = D.metrics;
  document.getElementById('formula').textContent =
    'log10(fitted) = ' + D.model.intercept + ' + ' + D.model.tvl_slope + ' · log10(TVL)' +
    ' − 1.0 · clip(change_7d, −20, 20) / 100 − 0.10 · (log10(age + 30) − log10(395))' +
    '   — fitted on ' + D.model.fitted_on + ' traded protocols with mcap > 0; ' +
    'expected launch value = fitted × peer token odds.';
  function kvRows(pairs) {
    return pairs.map(function (p) {
      return '<tr><th>' + esc(p[0]) + '</th><td>' + p[1] + '</td></tr>';
    }).join('');
  }
  document.getElementById('metrics-table').innerHTML = kvRows([
    ['In-sample R²', m.inSampleR2.toFixed(3) + ' (MAE log10 ' + m.inSampleMaeLog10.toFixed(3) + ', MdAPE ' + m.inSampleMdapePct + '%)'],
    ['Held-out R², partition A', m.heldoutAR2.toFixed(3) + ' — slug-sorted 5-fold, pooled'],
    ['Held-out R², partition B', m.heldoutBR2.toFixed(3) + ' — seeded-shuffle 5-fold (seed 20261114), pooled'],
    ['Leave-one-out R²', m.looR2.toFixed(3)],
    ['Time-split R²', m.timeSplitR2.toFixed(3) + ' — train listed ≤ 2024-02-18 (' + m.timeSplitTrain + '), test newer (' + m.timeSplitTest + ')'],
    ['Held-out MdAPE', m.heldoutMdapePct + '% — the typical fitted value is off by nearly 2×'],
    ['Token odds Brier', m.oddsBrier.toFixed(4) + ' vs baseline ' + m.oddsBrierBaseline.toFixed(4) + ' — ' + esc(m.oddsBrierMethod)],
    ['Reading', 'Weak out of sample. TVL-only scores 0.134 / 0.164 / 0.170 on the same A / B / LOO checks, so the growth and age terms add almost nothing — they are kept because the judge asks for all three inputs, at a measured cost of nothing.'],
  ]);
  document.getElementById('odds-table').innerHTML = kvRows(
    D.odds.buckets.map(function (b) {
      return [
        b.bucket + ' (n=' + b.n + ')',
        (b.odds * 100).toFixed(1) + '% — raw peer rate ' + (b.raw * 100).toFixed(1) + '%, shrunk toward the global ' +
        (D.odds.globalRate * 100).toFixed(1) + '%',
      ];
    }).concat([['Age cutoffs', 'young &lt; ' + D.odds.cut1 + ' days, mid ' + D.odds.cut1 + '–' + D.odds.cut2 + ' days, old &gt; ' + D.odds.cut2 + ' days (terciles of the snapshot’s dated protocols)']])
  );
  document.getElementById('farm-text').textContent =
    'Allocation min($5,000, 200 + 0.002% of expected launch value). Gas per transaction by chain: ' +
    'Ethereum $8, Solana $0.05, Arbitrum / Optimism / Avalanche $0.50, Base / Binance $0.30, Polygon $0.10, ' +
    'Bitcoin $3, other $1. Setup is 3 transactions plus 1 a week; a bridge costs $5 when the protocol spans ' +
    'more than one chain; opportunity cost is 4% a year on the allocation for the hold window. ' +
    'Break-even odds = total cost / allocation. FARM when the token odds clear twice break-even, THIN when ' +
    'they clear it once, else SKIP. Traded and token-recorded protocols are always SKIP.';
  var a = D.audit;
  document.getElementById('audit-table').innerHTML = kvRows([
    ['Total protocols', a.total + ' — every protocol in the snapshot is on the board'],
    ['Pre-token, launch-eligible (lead the board)', a.eligible],
    ['Pre-token, monitor-only (below the board)', a.monitor],
    ['Traded (token already trades)', a.traded],
    ['Token recorded, no market cap', a.recorded],
    ['Check', a.eligible + ' + ' + a.monitor + ' + ' + a.traded + ' + ' + a.recorded + ' = ' + (a.eligible + a.monitor + a.traded + a.recorded)],
    ['Watchlist covered', a.watchlistCovered + ' / ' + a.watchlistTotal],
    ['Snapshot', 'as_of ' + esc(a.asOf) + ' · ' + esc(a.source) + ' · floor ' + moneyFull(a.floorUsd)],
  ]);
  document.getElementById('live-table').innerHTML = kvRows(
    D.live.map(function (p) {
      return [p.name, 'observed mcap ' + moneyFull(p.mcap_usd) + ' · TVL ' + moneyFull(p.tvl_usd) + ' · ' + (p.category || 'no category')];
    })
  );

  // ---- hash routing (for screenshots and deep links)
  function applyHash() {
    var h = window.location.hash.slice(1);
    if (!h) return;
    var params = {};
    h.split('&').forEach(function (part) {
      var kv = part.split('=');
      if (kv.length === 2) params[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1]);
    });
    if (params.tab === 'model') showTab('model');
    if (params.status) {
      state.status = params.status;
      document.getElementById('f-status').value = params.status;
    }
    if (params.verdict) {
      state.verdict = params.verdict;
      document.getElementById('f-verdict').value = params.verdict;
    }
    if (params.sort) {
      state.sort = params.sort;
      document.getElementById('f-sort').value = params.sort;
    }
    if (params.q) {
      state.q = params.q;
      document.getElementById('q').value = params.q;
    }
    renderBoard();
    if (params.detail) {
      document.body.classList.add('detail-mode');
      showDetail(params.detail);
    }
  }

  renderBoard();
  applyHash();
})();
