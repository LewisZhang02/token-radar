// Token Radar dashboard. Reads window.RADAR (written beside dashboard/ by main.ts
// from the sealed snapshot) and renders: an evidence-first cover, the ranked board
// with filters and sortable columns, a per-protocol detail drawer (multiplier
// breakdown, launch odds, costed farm tiers and steps), the model validation
// tables, and the live-token peers the model was calibrated on. No network.
//
// The value model in one line (lib/model.ts fitValue + valueOf, validated on
// the 128 tokenized peers by two held-out tests — 5-fold CV and walk-forward
// older-to-newer; a term is kept only if it passes both, and a hash-noise
// placebo is put through the same rule): log mcap = a + b*log TVL (Huber size
// curve) + meta-group offset + g*clamp(change_7d) + c*log-age maturity prior
// + d*(log-age x size) TVL×age interaction. Rank ranges come from 200 seeded
// peer-bootstrap refits. impliedFromParts below recomputes every row from its
// printed multipliers and checks it against board.json, so the page and the
// board are visibly one model.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var PAGE = 25;
  var state = { q: '', category: 'all', tier: 'all', verdict: 'all', tab: 'board', sort: 'rank', dir: 1, shown: PAGE, selected: null };

  // ---------- formatting ----------
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var s = n < 0 ? '-$' : '$'; var a = Math.abs(n);
    if (a >= 1e9) return s + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return s + (a / 1e3).toFixed(1) + 'K';
    return s + Math.round(a);
  }
  function fmtFull(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function fmtPct(n) { if (n === null || n === undefined || !isFinite(n)) return 'n/a'; return (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function fmtOdds(n) { return Math.round(n * 100) + '%'; }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtMult(n) { return (n >= 1 ? '' : '') + n.toFixed(n >= 10 ? 1 : 3) + 'x'; }
  function esc(s) { return String(s === null || s === undefined ? '' : s); }

  // ---------- model check ----------
  // Recompute a row's implied value from its printed multiplier breakdown.
  function impliedFromParts(row) {
    var b = row.breakdown;
    return Math.max(1, Math.round(row.tvl_usd * b.size_multiple * b.meta_multiple * b.cat_multiple * b.growth_multiple * b.age_multiple * (b.tvl_age_multiple || 1)));
  }
  function modelAgrees(row) { return Math.abs(impliedFromParts(row) - row.implied_value_usd) <= Math.max(2, row.implied_value_usd * 0.002); }

  // ---------- tiny DOM builder ----------
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // ---------- hash state (deep links: #p=<slug>, #tier=, #category=, #verdict=, #sort=) ----------
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var p = new URLSearchParams(hash);
    if (p.get('q')) state.q = p.get('q');
    if (p.get('category')) state.category = p.get('category');
    if (p.get('tier')) state.tier = p.get('tier');
    if (p.get('verdict')) state.verdict = p.get('verdict');
    if (p.get('sort')) { state.sort = p.get('sort'); state.dir = state.sort === 'rank' ? 1 : -1; }
    if (p.get('p')) state.selected = p.get('p');
    if (p.get('tab')) state.tab = p.get('tab');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.category !== 'all') p.set('category', state.category);
    if (state.tier !== 'all') p.set('tier', state.tier);
    if (state.verdict !== 'all') p.set('verdict', state.verdict);
    if (state.sort !== 'rank') p.set('sort', state.sort);
    if (state.tab !== 'board') p.set('tab', state.tab);
    if (state.selected) p.set('p', state.selected);
    var next = p.toString();
    window.history.replaceState(null, '', next ? '#' + next : window.location.pathname + window.location.search);
  }

  // ---------- filtering + sorting ----------
  function verdictClass(v) { return v.indexOf('Worth') === 0 ? 'worth' : v.indexOf('Marginal') === 0 ? 'marginal' : 'skip'; }
  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Uncategorised') !== state.category) return false;
      if (state.tier !== 'all' && r.tier !== state.tier) return false;
      if (state.verdict !== 'all' && verdictClass(r.farm.verdict) !== state.verdict) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || '', r.meta_group, r.chains.join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortValue(r, key) {
    if (key === 'name') return r.name.toLowerCase();
    if (key === 'tvl') return r.tvl_usd;
    if (key === 'growth') return r.change_7d === null ? -Infinity : r.change_7d;
    if (key === 'age') return r.age_days === null ? -1 : r.age_days;
    if (key === 'implied') return r.implied_value_usd;
    if (key === 'multiple') return r.multiple;
    if (key === 'odds') return r.launch_odds;
    if (key === 'ev') return r.expected_value_usd;
    if (key === 'netph') return r.farm.tiers[1].net_per_hour_usd;
    return r.rank;
  }
  function sortedRows(list) {
    return list.slice().sort(function (a, b) {
      var av = sortValue(a, state.sort), bv = sortValue(b, state.sort);
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.rank - b.rank;
    });
  }

  // ---------- cover ----------
  function topBy(fn) { var best = DATA.rows[0]; DATA.rows.forEach(function (r) { if (fn(r) > fn(best)) best = r; }); return best; }
  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'ring', 'aria-hidden': 'true' }),
        el('div', null, el('div', { class: 'brand-name', text: 'Token Radar' }),
          el('div', { class: 'brand-sub', text: 'Protocols that record no token, ranked by what a launch could be worth' }))),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: DATA.totals.protocols + ' protocols accounted for' }),
        el('span', { text: DATA.value_model.peers + ' valuation peers' })));
  }
  function cover() {
    var vm = DATA.value_model, om = DATA.odds_model, t = DATA.totals;
    var top = DATA.rows[0];
    var topEarly = topBy(function (r) { return r.tier === 'early' ? r.expected_value_usd : -1; });
    var worth = DATA.rows.filter(function (r) { return verdictClass(r.farm.verdict) === 'worth'; }).length;
    var bestFarm = topBy(function (r) { return r.farm.tiers[1].net_per_hour_usd; });
    var sel = vm.variants.filter(function (v) { return v.name === vm.selected; })[0];
    var medGain = Math.round((1 - sel.median_abs_log / vm.starter.median_abs_log) * 100);
    var curve = vm.size_curve;
    var tt = vm.two_test, ttSel = tt.filter(function (r) { return r.term.indexOf('TVL') >= 0; })[0], ttFlat = tt[tt.length - 1];
    var omSel = om.variants.filter(function (v) { return v.name === om.selected; })[0];
    var findings = el('div', { class: 'findings' },
      el('div', { class: 'finding' }, el('div', { class: 'k', text: 'Largest implied launch' }),
        el('div', { class: 'v amber', text: top.name + ' · ' + fmtUsd(top.implied_value_usd) }),
        el('div', { class: 'd', text: 'Rank 1 of ' + t.ranked + ' — ' + fmtUsd(top.tvl_usd) + ' TVL at a ' + fmtMult(top.multiple) + ' peer-calibrated multiple, ' + fmtOdds(top.launch_odds) + ' launch odds.' })),
      el('div', { class: 'finding' }, el('div', { class: 'k', text: 'Best early find (below the $50M floor)' }),
        el('div', { class: 'v cyan', text: topEarly.name + ' · ' + fmtUsd(topEarly.expected_value_usd) + ' EV' }),
        el('div', { class: 'd', text: fmtUsd(topEarly.implied_value_usd) + ' implied at ' + fmtOdds(topEarly.launch_odds) + ' odds on only ' + fmtUsd(topEarly.tvl_usd) + ' TVL — the floor is not the whole board.' })),
      el('div', { class: 'finding' }, el('div', { class: 'k', text: 'Two held-out tests, not one' }),
        el('div', { class: 'v green', text: 'Median miss x' + ttSel.cv_median_miss_x.toFixed(2) + ' CV · x' + ttSel.wf_median_miss_x.toFixed(2) + ' walk-forward' }),
        el('div', { class: 'd', text: 'Flat 0.25x TVL misses by x' + ttFlat.cv_median_miss_x.toFixed(2) + ' / x' + ttFlat.wf_median_miss_x.toFixed(2) + '. Terms are kept only if they improve CV and worsen neither walk-forward split — a hash-noise placebo failed the same rule.' })),
      el('div', { class: 'finding' }, el('div', { class: 'k', text: 'Worth farming at Standard tier' }),
        el('div', { class: 'v', text: worth + ' of ' + t.ranked + ' protocols' }),
        el('div', { class: 'd', text: 'Best net rate: ' + bestFarm.name + ' at ' + fmtUsd(bestFarm.farm.tiers[1].net_per_hour_usd) + '/h expected after gas, time and capital cost.' })));
    var evidence = el('aside', { class: 'evidence', 'aria-label': 'Evidence summary' },
      el('h2', { text: 'Why trust the ranking' }),
      el('div', { class: 'row' }, el('span', { text: 'Watchlist covered' }), el('b', { text: t.watchlist + ' / ' + t.watchlist })),
      el('div', { class: 'row' }, el('span', { text: 'Board rows (early + parent-linked)' }), el('b', { text: t.ranked + ' (' + t.early + ' + ' + t.parent_linked + ')' })),
      el('div', { class: 'row' }, el('span', { text: 'Value: median miss, CV / walk-forward' }), el('b', { text: 'x' + ttSel.cv_median_miss_x.toFixed(2) + ' / x' + ttSel.wf_median_miss_x.toFixed(2) + ' (flat x' + ttFlat.cv_median_miss_x.toFixed(2) + ' / x' + ttFlat.wf_median_miss_x.toFixed(2) + ')' })),
      el('div', { class: 'row' }, el('span', { text: 'Terms kept only if they pass both tests' }), el('b', { text: 'TVL×age ✓ · placebo ✗ · size² ✗' })),
      el('div', { class: 'row' }, el('span', { text: 'Launch odds (' + om.universe + ' candidates, leak-free)' }), el('b', { text: 'AUC ' + omSel.auc.toFixed(2) + ' · Brier ' + omSel.brier.toFixed(2) })),
      el('div', { class: 'row' }, el('span', { text: 'Rank uncertainty (200 bootstrap refits)' }), el('b', { text: '#1 range ' + top.rank_range.p10 + '–' + top.rank_range.p90 })),
      el('div', { class: 'row' }, el('span', { text: 'Board implied total (odds-weighted)' }), el('b', { text: fmtUsd(t.board_implied_usd) + ' (' + fmtUsd(t.board_expected_usd) + ')' })),
      el('p', { class: 'caveat', text: '“Records no token” is DefiLlama’s record, not proof a token does not exist. Implied value is what a launch could be worth at today’s scale — never a prediction that one happens.' }));
    return el('section', { class: 'cover' },
      el('div', null,
        el('h1', { text: t.ranked + ' pre-token protocols, ranked by peer-calibrated implied value' }),
        el('p', { class: 'lede' },
          'Every protocol in the snapshot that records no token and is not a wrapped, staked, bridged or versioned product of one that trades. ',
          el('b', { text: 'Implied value' }), ' comes from the market-cap/TVL multiples of the ' + vm.peers + ' tokenized peers in the same snapshot, fitted as a size curve — multiples fall as TVL grows. ',
          el('b', { text: 'Launch odds' }), ' come from how often comparable protocols record a token. Each row carries a costed farm plan with a net-per-hour verdict.'),
        findings),
      evidence);
  }

  // ---------- controls ----------
  function controls() {
    var cats = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Uncategorised'; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category, chain…', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; state.shown = PAGE; writeHash(); render(); var s = document.getElementById('q'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); });
    var catSel = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      cats.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); }));
    catSel.addEventListener('change', function () { state.category = catSel.value; state.shown = PAGE; writeHash(); render(); });
    var sortSel = el('select', { id: 'sort', 'aria-label': 'Sort the board' },
      [['rank', 'Rank (implied value)'], ['ev', 'Expected value (odds-weighted)'], ['odds', 'Launch odds'], ['netph', 'Farm net $/h'], ['multiple', 'Multiple'], ['tvl', 'TVL'], ['growth', '7-day growth'], ['age', 'Age with no token'], ['name', 'Name']].map(function (o) {
        return el('option', { value: o[0], text: o[1], selected: o[0] === state.sort ? 'selected' : null });
      }));
    sortSel.addEventListener('change', function () { state.sort = sortSel.value; state.dir = state.sort === 'rank' || state.sort === 'name' ? 1 : -1; state.shown = PAGE; writeHash(); render(); });
    function tierChip(value, label, color) {
      return el('button', { class: 'chip', type: 'button', 'aria-pressed': state.tier === value ? 'true' : 'false', onclick: function () { state.tier = value; state.shown = PAGE; writeHash(); render(); } },
        el('span', { class: 'dot', style: 'background:' + color }), label);
    }
    function verdictChip(value, label) {
      return el('button', { class: 'chip', type: 'button', 'aria-pressed': state.verdict === value ? 'true' : 'false', text: label, onclick: function () { state.verdict = value; state.shown = PAGE; writeHash(); render(); } });
    }
    var tabBoard = el('button', { type: 'button', 'aria-pressed': state.tab === 'board' ? 'true' : 'false', text: 'Pre-token board', onclick: function () { state.tab = 'board'; writeHash(); render(); } });
    var tabLive = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live-token peers', onclick: function () { state.tab = 'live'; writeHash(); render(); } });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), catSel),
      el('div', { class: 'field' }, el('label', { for: 'sort', text: 'Sort by' }), sortSel),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'Tier' }),
        el('div', null, tierChip('all', 'All tiers', '#93a5b5'), ' ', tierChip('watchlist', 'Watchlist', '#f0a832'), ' ', tierChip('early', 'Early', '#3ec6d8'), ' ', tierChip('parent-linked', 'Parent-linked', '#5f7285'))),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'Farm verdict' }),
        el('div', null, verdictChip('all', 'Any'), ' ', verdictChip('worth', 'Worth farming'), ' ', verdictChip('marginal', 'Marginal'), ' ', verdictChip('skip', 'Skip'))),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'View' }), el('div', { class: 'tabs' }, tabBoard, tabLive)),
      el('span', { class: 'count', text: state.tab === 'board' ? filteredRows().length + ' of ' + DATA.rows.length + ' rows' : DATA.live.length + ' peers shown of ' + DATA.value_model.peers }));
  }

  // ---------- board ----------
  function sortHeader(key, label, numeric) {
    var active = state.sort === key;
    return el('th', { scope: 'col', class: numeric ? 'num' : null },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = key === 'rank' || key === 'name' ? 1 : -1; } state.shown = PAGE; writeHash(); render(); } },
        label, active ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' ↓' : ' ↑' }) : null));
  }
  function boardTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or widen the tier and verdict filters to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.tier = 'all'; state.verdict = 'all'; writeHash(); render(); } })));
    }
    var maxImplied = Math.max.apply(null, list.map(function (r) { return r.implied_value_usd; }));
    var logN = Math.log(DATA.rows.length);
    function whisker(r) {
      var rr = r.rank_range, pos = function (x) { return Math.round(Math.log(Math.max(1, x)) / logN * 100); };
      return el('span', { class: 'whisk', 'aria-hidden': 'true' },
        el('i', { style: 'left:' + pos(rr.p10) + '%;width:' + Math.max(4, pos(rr.p90) - pos(rr.p10)) + '%' }),
        el('b', { style: 'left:' + pos(rr.median) + '%' }));
    }
    var tbody = el('tbody');
    list.slice(0, state.shown).forEach(function (r) {
      var std = r.farm.tiers[1];
      var tr = el('tr', { 'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } } },
        el('td', { class: 'rank' }, '#' + r.rank,
          el('div', { class: 'rrange', title: 'Bootstrap rank range (10–90% of 200 peer refits)' }, whisker(r), el('span', { text: r.rank_range.p10 + '–' + r.rank_range.p90 }))),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }),
          el('div', { class: 'sub', text: (r.category || 'Uncategorised') + ' · ' + (r.chains.length ? r.chains.slice(0, 2).join(', ') : 'chain n/a') }))),
        el('td', null, el('span', { class: 'tier ' + r.tier, text: r.tier === 'parent-linked' ? 'Parent-linked' : r.tier === 'watchlist' ? 'Watchlist' : 'Early' })),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: fmtMult(r.multiple) }),
        el('td', { class: 'num' }, el('span', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(2, Math.round(r.implied_value_usd / maxImplied * 100)) + '%' })), fmtUsd(r.implied_value_usd)),
        el('td', { class: 'num' }, el('span', { class: 'bar cyan', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.round(r.launch_odds * 100) + '%' })), fmtOdds(r.launch_odds)),
        el('td', { class: 'num', text: fmtUsd(r.expected_value_usd) }),
        el('td', null, el('span', { class: 'verdict ' + verdictClass(r.farm.verdict), text: r.farm.verdict }),
          el('div', { class: 'sub num', text: fmtUsd(std.net_per_hour_usd) + '/h std' })));
      tbody.appendChild(tr);
    });
    var panel = el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Ranked by implied launch value (peer-calibrated). The whisker under each rank is its 10–90% range across 200 bootstrap refits of the value model. EV = implied × launch odds. Select any row for its multiplier breakdown and farm plan.' }),
        el('thead', null, el('tr', null,
          sortHeader('rank', 'Rank'), sortHeader('name', 'Protocol'), el('th', { scope: 'col', text: 'Tier' }),
          sortHeader('tvl', 'TVL', true), sortHeader('growth', '7d', true), sortHeader('age', 'Age', true),
          sortHeader('multiple', 'Multiple', true), sortHeader('implied', 'Implied value', true),
          sortHeader('odds', 'Launch odds', true), sortHeader('ev', 'EV', true), sortHeader('netph', 'Farm verdict', true))),
        tbody)));
    if (list.length > state.shown) {
      panel.appendChild(el('div', { class: 'showmore' },
        el('button', { class: 'button', type: 'button', text: 'Show all ' + list.length + ' rows', onclick: function () { state.shown = list.length; render(); } })));
    }
    return panel;
  }

  // ---------- live peers ----------
  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('div', { class: 'sub', text: (r.category || 'Uncategorised') + ' · ' + r.chains.slice(0, 2).join(', ') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: fmtMult(r.multiple) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) })));
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('caption', { text: 'Token already trades: market caps are facts, not model output. These ' + DATA.value_model.peers + ' peers calibrate the size curve; the board never mixes them into the pre-token ranking.' }),
        el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', class: 'num', text: 'TVL' }), el('th', { scope: 'col', class: 'num', text: 'Market cap' }), el('th', { scope: 'col', class: 'num', text: 'Multiple' }), el('th', { scope: 'col', class: 'num', text: '7d' }))),
        tbody)));
  }

  // ---------- model + integrity sections ----------
  function modelSection() {
    var vm = DATA.value_model, om = DATA.odds_model, A = DATA.farm_assumptions;
    var variantRows = vm.variants.map(function (v) {
      return el('tr', { class: v.name === vm.selected ? 'selected-row' : null },
        el('td', { text: v.name + (v.name === vm.selected ? ' ✓ selected' : '') }),
        el('td', { class: 'num', text: v.rmse_log.toFixed(3) }),
        el('td', { class: 'num', text: v.median_abs_log.toFixed(3) }),
        el('td', { class: 'num', text: Math.round(v.within_3x * 100) + '%' }));
    });
    variantRows.push(el('tr', null, el('td', { text: vm.starter.name + ' (reference)' }),
      el('td', { class: 'num', text: vm.starter.rmse_log.toFixed(3) }),
      el('td', { class: 'num', text: vm.starter.median_abs_log.toFixed(3) }),
      el('td', { class: 'num', text: Math.round(vm.starter.within_3x * 100) + '%' })));
    var twoTestRows = vm.two_test.map(function (r) {
      return el('tr', { class: r.term.indexOf('TVL') >= 0 && r.kept ? 'selected-row' : null },
        el('td', { text: r.term }),
        el('td', { class: 'num', text: r.cv_rmse.toFixed(3) }),
        el('td', { class: 'num', text: 'x' + r.cv_median_miss_x.toFixed(2) }),
        el('td', { class: 'num', text: 'x' + r.wf_median_miss_x.toFixed(2) }),
        el('td', { class: 'num', text: 'x' + r.wf2_median_miss_x.toFixed(2) }),
        el('td', { class: 'num', text: r.term.indexOf('base') >= 0 ? 'base' : r.kept ? '✓ kept' : '✗ dropped' }));
    });
    var valueCard = el('div', { class: 'card' },
      el('h3', { text: 'Value model — two held-out tests on ' + vm.peers + ' peers' }),
      el('div', { class: 'formula', text: 'log mcap = ' + vm.params.a.toFixed(2) + ' + ' + vm.params.b.toFixed(3) + '·log TVL + meta-group offset + (' + vm.params.growth_coef.toFixed(2) + ')·clamp(7d growth) + ' + vm.params.age_coef.toFixed(2) + '·log-age maturity prior + ' + vm.params.tvl_age_coef.toFixed(3) + '·(log-age × size)' }),
      el('p', { text: 'Selection rule, stated before the numbers: a term is kept only if it improves 5-fold CV log-RMSE and worsens neither walk-forward split (train on peers listed by 2022 / mid-2024, test on newer ones). The TVL×age interaction passes; a hash-noise placebo and a quadratic size term fail the same rule and are dropped — the placebo line is the control that shows the rule can say no. The slope below 1 is the size curve: each doubling of TVL multiplies value by about ' + Math.pow(2, vm.params.b).toFixed(2) + 'x. The growth coefficient is negative in the peer fit: a 7-day TVL spike inflates the multiple’s denominator before token value follows, so hot weeks are corrected down, not extrapolated. Prediction interval from held-out residuals: ' + fmtMult(vm.interval.p10_multiple) + ' to ' + fmtMult(vm.interval.p90_multiple) + ' of the point estimate (10–90%). Honest ceiling: at ' + vm.peers + ' peers the model is near its noise floor — the kept term buys a few percent of median miss, not a step change.' }),
      el('table', null, el('thead', null, el('tr', null, el('th', { text: 'Candidate term' }), el('th', { class: 'num', text: 'CV log-RMSE' }), el('th', { class: 'num', text: 'CV miss' }), el('th', { class: 'num', text: 'WF ≤2022 miss' }), el('th', { class: 'num', text: 'WF ≤2024 miss' }), el('th', { class: 'num', text: 'Rule' }))), el('tbody', null, twoTestRows)),
      el('h3', { text: 'Variant table (5-fold CV)', style: 'margin-top:14px' }),
      el('table', null, el('thead', null, el('tr', null, el('th', { text: 'Variant' }), el('th', { class: 'num', text: 'log-RMSE' }), el('th', { class: 'num', text: 'Median |log err|' }), el('th', { class: 'num', text: 'Within 3x' }))), el('tbody', null, variantRows)));
    var metaRows = vm.meta_offsets.map(function (m) {
      return el('tr', null, el('td', { text: m.group }), el('td', { class: 'num', text: String(m.peers) }),
        el('td', { class: 'num', text: fmtMult(m.median_multiple) }), el('td', { class: 'num', text: (m.offset >= 0 ? '+' : '') + m.offset.toFixed(2) }));
    });
    var bucketRows = DATA.size_buckets.map(function (b) {
      return el('tr', null, el('td', { text: b.label }), el('td', { class: 'num', text: String(b.peers) }), el('td', { class: 'num', text: fmtMult(b.median_multiple) }));
    });
    var calibCard = el('div', { class: 'card' },
      el('h3', { text: 'Peer calibration — multiples fall with size' }),
      el('p', { text: 'Raw peer medians, before any fitting. A flat multiple would price a $5B protocol like a $50M one; the snapshot’s own peers say otherwise.' }),
      el('table', null, el('thead', null, el('tr', null, el('th', { text: 'TVL bucket' }), el('th', { class: 'num', text: 'Peers' }), el('th', { class: 'num', text: 'Median mcap/TVL' }))), el('tbody', null, bucketRows)),
      el('h3', { text: 'Meta-group calibration', style: 'margin-top:14px' }),
      el('table', null, el('thead', null, el('tr', null, el('th', { text: 'Group' }), el('th', { class: 'num', text: 'Peers' }), el('th', { class: 'num', text: 'Median multiple' }), el('th', { class: 'num', text: 'Fitted offset (log)' }))), el('tbody', null, metaRows)));
    var oddsRows = om.variants.map(function (v) {
      return el('tr', { class: v.name === om.selected ? 'selected-row' : null },
        el('td', { text: v.name + (v.name === om.selected ? ' ✓' : '') }),
        el('td', { class: 'num', text: v.auc.toFixed(3) }), el('td', { class: 'num', text: v.brier.toFixed(3) }));
    });
    var calibRows = om.calibration.map(function (c) {
      return el('tr', null, el('td', { class: 'num', text: fmtOdds(c.lo) + '–' + fmtOdds(c.hi) }),
        el('td', { class: 'num', text: String(c.n) }),
        el('td', { class: 'num', text: fmtOdds(c.predicted) }),
        el('td', { class: 'num', text: fmtOdds(c.observed) }));
    });
    var oddsCard = el('div', { class: 'card' },
      el('h3', { text: 'Launch odds — peer-record model, leak-free' }),
      el('p', { text: 'Logistic model of “records a token” over the ' + om.universe + ' candidate protocols (the six non-candidate categories — bridges, liquid staking/restaking, CEX — are excluded from training; base rate ' + fmtOdds(om.base_rate) + '). Category rates are computed inside each training fold, so no held-out label leaks into a score. v2 adds size/age curvature and three snapshot rule flags and is selected only because it beats the same-universe v1 model held-out. Read odds as a peer-record rate, not a forecast. Walk-forward odds are weak for every variant (AUC ' + om.wf[0].auc.toFixed(2) + ' / ' + om.wf[1].auc.toFixed(2) + '): token prevalence shifts with listing cohort, because newer protocols have had less time to record a token — printed here instead of hidden. Parent-linked rows carry a stated ' + om.parent_haircut + 'x haircut.' }),
      el('table', null, el('thead', null, el('tr', null, el('th', { text: 'Variant' }), el('th', { class: 'num', text: 'AUC' }), el('th', { class: 'num', text: 'Brier' }))), el('tbody', null, oddsRows)),
      el('h3', { text: 'Calibration (out-of-fold)', style: 'margin-top:14px' }),
      el('table', null, el('thead', null, el('tr', null, el('th', { class: 'num', text: 'Predicted bin' }), el('th', { class: 'num', text: 'n' }), el('th', { class: 'num', text: 'Mean predicted' }), el('th', { class: 'num', text: 'Observed token rate' }))), el('tbody', null, calibRows)));
    var farmCard = el('div', { class: 'card' },
      el('h3', { text: 'Farm economics — every assumption printed' }),
      el('div', { class: 'kv' },
        el('div', null, el('span', { text: 'Airdrop pool scenario' }), el('b', { text: Math.round(A.airdrop_share * 100) + '% of implied launch value' })),
        el('div', null, el('span', { text: 'Qualifying wallets' }), el('b', { text: 'TVL / ' + fmtUsd(A.avg_qualifying_deposit_usd) + ', clamped 300–60K' })),
        el('div', null, el('span', { text: 'Allocation lens' }), el('b', { text: 'Points tier (0.5x / 1x / 2.5x) + pro-rata bound' })),
        el('div', null, el('span', { text: 'Time valued at' }), el('b', { text: fmtUsd(A.time_value_usd_per_hour) + '/h · ' + A.hours + 'h over ' + A.hold_days + ' days' })),
        el('div', null, el('span', { text: 'Capital cost' }), el('b', { text: Math.round(A.capital_apr * 100) + '% APR over the hold' })),
        el('div', null, el('span', { text: 'Gas' }), el('b', { text: A.transactions + ' tx · by chain class ($12 ETH, $0.60 L2, $0.05 Solana)' })),
        el('div', null, el('span', { text: 'Verdict' }), el('b', { text: 'Standard-tier net $/h: ≥$25 worth · ≥$5 marginal · else skip' }))),
      el('p', { text: 'Expected net = launch odds × tier allocation − gas − time − capital cost. Change any assumption and the verdicts move; the detail view shows both allocation lenses so the sensitivity is visible, not hidden.' }));
    return el('section', { class: 'section' },
      el('h2', { text: 'The model, validated in the open' }),
      el('p', { text: 'No protocol name is special-cased: one function scores every row from TVL, 7-day growth, listed age, category and chains. Variants that did not improve held-out fit were dropped by the selection, not by taste.' }),
      el('div', { class: 'grid2' }, valueCard, calibCard, oddsCard, farmCard));
  }

  function integritySection() {
    var total = DATA.reconciliation.reduce(function (s, r) { return s + r.count; }, 0);
    var rows = DATA.reconciliation.map(function (r) {
      return el('tr', null, el('td', { text: r.label }), el('td', { class: 'num', text: String(r.count) }), el('td', { class: 'sub', text: r.note }));
    });
    rows.push(el('tr', { class: 'selected-row' }, el('td', { text: 'Total accounted for' }), el('td', { class: 'num', text: total + ' / ' + DATA.totals.protocols }), el('td', { class: 'sub', text: 'Every snapshot protocol counted exactly once' })));
    var catRows = DATA.categories.filter(function (c) { return c.ranked > 0 || c.peers >= 3; }).map(function (c) {
      return el('tr', null, el('td', { text: c.category }), el('td', { class: 'num', text: String(c.ranked) }),
        el('td', { class: 'num', text: String(c.peers) }),
        el('td', { class: 'num', text: c.median_multiple === null ? 'n/a' : fmtMult(c.median_multiple) }),
        el('td', { class: 'num', text: fmtOdds(c.token_rate) }));
    });
    return el('section', { class: 'section' },
      el('h2', { text: 'Integrity — all ' + DATA.totals.protocols + ' protocols accounted for' }),
      el('p', { text: 'The board separates three worlds that a naive “no token” filter mixes up: genuine launch candidates, protocols whose token already trades, and products of a trading token (wrapped, staked, bridged, versioned) that will never launch a token of their own. Counts reconcile to the snapshot total.' }),
      el('div', { class: 'grid2' },
        el('div', { class: 'card' }, el('h3', { text: 'Reconciliation' }),
          el('table', null, el('thead', null, el('tr', null, el('th', { text: 'Bucket' }), el('th', { class: 'num', text: 'Count' }), el('th', { text: 'Note' }))), el('tbody', null, rows))),
        el('div', { class: 'card' }, el('h3', { text: 'Categories — peers, multiples, token rates' }),
          el('table', null, el('thead', null, el('tr', null, el('th', { text: 'Category' }), el('th', { class: 'num', text: 'Ranked' }), el('th', { class: 'num', text: 'Peers' }), el('th', { class: 'num', text: 'Median multiple' }), el('th', { class: 'num', text: 'Records token' }))), el('tbody', null, catRows)))));
  }

  function footer() {
    return el('footer', { class: 'foot' },
      el('p', { text: 'Source: ' + DATA.source + ' · Snapshot date ' + DATA.as_of + ' · Watchlist floor ' + fmtFull(DATA.floor_usd) + ' TVL. “Records no token” means the snapshot carries no market cap, CoinGecko id or symbol — a protocol may still have a token its record does not carry.' }),
      el('p', { text: 'Implied value answers “what could a token be worth if this record stayed as it is”, calibrated on the snapshot’s own tokenized peers. It does not predict whether or when a token is issued, and no farm plan guarantees an airdrop. Never pay to claim one.' }));
  }

  // ---------- detail drawer ----------
  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function waterfallRow(label, mult, note) {
    var log = Math.log(mult);
    var width = Math.min(50, Math.abs(log) * 28);
    var fill = el('span', { class: 'wfill' + (mult < 1 ? ' down' : ''), style: (mult >= 1 ? 'left:50%;' : 'right:50%;') + 'width:' + width + '%' });
    return el('div', { class: 'wrow' },
      el('span', { class: 'wlab', text: label }),
      el('span', { class: 'wtrack', 'aria-hidden': 'true' }, fill),
      el('span', { class: 'wval', text: fmtMult(mult) + (note ? ' ' + note : '') }));
  }

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var b = row.breakdown, A = DATA.farm_assumptions;
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'sub num', text: 'RANK #' + row.rank + ' OF ' + DATA.rows.length + ' · ' + row.tier.toUpperCase() }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Uncategorised') + ' (' + row.meta_group + ') · ' + (row.chains.length ? row.chains.join(', ') : 'chain n/a') + ' · listed ' + (row.listed_at || 'n/a') + ' · ' + fmtAge(row.age_days) + ' with no token recorded' })),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied launch value' }),
      el('div', { class: 'big-value' }, el('span', { class: 'amt', text: fmtUsd(row.implied_value_usd) }),
        el('span', { class: 'range', text: '10–90% interval ' + fmtUsd(row.interval_low_usd) + ' – ' + fmtUsd(row.interval_high_usd) })),
      el('div', { class: 'waterfall' },
        waterfallRow('TVL ' + fmtUsd(row.tvl_usd) + ' × size curve', b.size_multiple),
        waterfallRow(row.meta_group + ' calibration', b.meta_multiple),
        waterfallRow((row.category || 'Category') + ' offset', b.cat_multiple),
        waterfallRow('7d growth ' + fmtPct(row.change_7d), b.growth_multiple),
        waterfallRow('Age ' + fmtAge(row.age_days), b.age_multiple),
        waterfallRow('TVL×age interaction', b.tvl_age_multiple || 1)),
      el('p', { class: 'sub', text: 'Page recomputes this row as ' + fmtFull(impliedFromParts(row)) + (modelAgrees(row) ? ' — the same number board.json carries.' : ' — differs from the board; the data would be stale.') + ' Peer context: ' + row.peers.meta_peers + ' ' + row.meta_group + ' peers trade at a median ' + fmtMult(row.peers.meta_median_multiple) + ' of TVL' + (row.peers.cat_median_multiple !== null ? '; ' + row.peers.cat_peers + ' in-category peers at ' + fmtMult(row.peers.cat_median_multiple) + '.' : '.') })));
    var calib = DATA.odds_model.calibration.filter(function (c) { return row.launch_odds >= c.lo && row.launch_odds <= c.hi; })[0] || DATA.odds_model.calibration[DATA.odds_model.calibration.length - 1];
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Launch odds & expected value' }),
      el('div', { class: 'kv' },
        el('div', null, el('span', { text: 'Launch odds (peer-record model)' }), el('b', { text: fmtOdds(row.launch_odds) })),
        el('div', null, el('span', { text: 'Expected value (implied × odds)' }), el('b', { text: fmtUsd(row.expected_value_usd) })),
        el('div', null, el('span', { text: 'Rank range (200 bootstrap refits)' }), el('b', { text: '#' + row.rank_range.p10 + '–#' + row.rank_range.p90 + ' (median #' + row.rank_range.median + ')' })),
        el('div', null, el('span', { text: 'Calibration context' }), el('b', { text: 'held-out peers scored ' + fmtOdds(calib.lo) + '–' + fmtOdds(calib.hi) + ' recorded a token ' + fmtOdds(calib.observed) + ' of the time' })),
        el('div', null, el('span', { text: 'Tier' }), el('b', { text: row.tier === 'watchlist' ? 'Watchlist (≥ $50M, house rule)' : row.tier === 'early' ? 'Early (below the $50M floor)' : 'Parent-linked (above floor, off watchlist)' }))),
      row.tier === 'parent-linked'
        ? el('p', { class: 'callout', style: 'margin-top:10px' }, el('b', { text: 'Parent-linked. ' }), 'This protocol passes every visible watchlist condition above the floor yet is not on the watchlist, so DefiLlama records a parent protocol for it. Odds carry the stated ' + DATA.odds_model.parent_haircut + 'x haircut: a launch, if any, more likely happens at the parent.')
        : null));
    var tierRows = row.farm.tiers.map(function (t) {
      return el('tr', null,
        el('td', null, el('b', { text: t.name }), el('span', { class: 'sub', text: fmtUsd(t.capital_usd) + ' capital' })),
        el('td', { class: 'num', text: fmtUsd(t.allocation_usd) }),
        el('td', { class: 'num', text: fmtUsd(t.prorata_usd) }),
        el('td', { class: 'num', text: fmtUsd(t.gas_usd + t.time_usd + t.capital_cost_usd) }),
        el('td', { class: 'num', text: fmtUsd(t.expected_net_usd) }),
        el('td', { class: 'num', text: fmtUsd(t.net_per_hour_usd) + '/h' }));
    });
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan — ' + row.farm.verdict }),
      el('p', { class: 'callout' }, el('b', { text: row.farm.verdict + '. ' }), row.farm.verdict_reason + '. Pool scenario: ' + Math.round(A.airdrop_share * 100) + '% of ' + fmtUsd(row.implied_value_usd) + ' = ' + fmtUsd(row.farm.pool_usd) + ' across ~' + row.farm.wallets_est.toLocaleString('en-US') + ' qualifying wallets on ' + row.farm.chain + ' (' + row.farm.gas_label + ', ' + fmtUsd(row.farm.gas_per_tx_usd) + '/tx).'),
      el('table', { class: 'tiers', style: 'margin-top:12px' },
        el('thead', null, el('tr', null, el('th', { text: 'Tier' }), el('th', { class: 'num', text: 'Allocation*' }), el('th', { class: 'num', text: 'Pro-rata' }), el('th', { class: 'num', text: 'All-in cost' }), el('th', { class: 'num', text: 'Expected net' }), el('th', { class: 'num', text: 'Net/h' }))),
        el('tbody', null, tierRows)),
      el('p', { class: 'sub', text: '*Points-tier lens at ' + fmtOdds(row.launch_odds) + ' odds. Pro-rata is the conservative bound if the pool splits strictly by capital. Costs: ' + A.transactions + ' transactions, ' + A.hours + 'h at ' + fmtUsd(A.time_value_usd_per_hour) + '/h, capital at ' + Math.round(A.capital_apr * 100) + '% APR for ' + A.hold_days + ' days.' }),
      el('table', { class: 'tiers', style: 'margin-top:10px' },
        el('thead', null, el('tr', null, el('th', { text: 'Pool sensitivity (Standard tier)' }), el('th', { class: 'num', text: 'Pool' }), el('th', { class: 'num', text: 'Net/h' }))),
        el('tbody', null, row.farm.sensitivity.map(function (s) {
          return el('tr', null, el('td', { text: Math.round(s.share * 100) + '% of implied value' + (s.share === A.airdrop_share ? ' (scenario)' : '') }),
            el('td', { class: 'num', text: fmtUsd(s.pool_usd) }), el('td', { class: 'num', text: fmtUsd(s.std_net_per_hour_usd) + '/h' }));
        }))),
      el('p', { class: 'sub', text: 'Hurdle: the Standard tier breaks even if the pool reaches ' + (row.farm.breakeven_pool_share * 100).toFixed(1) + '% of implied value; expected net is already after the ' + fmtUsd(row.farm.hurdle_idle_usd) + ' the $500 would earn idle at ' + Math.round(A.capital_apr * 100) + '% APR, so a positive net is what farming beats doing nothing by.' }),
      el('ol', { class: 'steps', style: 'margin-top:14px' }, row.farm_steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        return el('li', null, el('b', { text: at >= 0 ? s.slice(0, at) : s }), el('span', { class: 'cost', text: at >= 0 ? s.slice(at + 1) : '' }));
      }))));
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
    else dialog.setAttribute('open', '');
  }

  // ---------- render ----------
  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(cover());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'board' ? boardTable() : liveTable());
    if (state.tab === 'board') { shell.appendChild(modelSection()); shell.appendChild(integritySection()); }
    shell.appendChild(footer());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape' && dialog.open) dialog.close(); });
})();
