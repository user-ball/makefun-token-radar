// Token Radar dashboard (radar-2). Static page, zero frameworks, zero network requests.
// Reads window.RADAR written by main.ts to ../data.js and renders:
//   - Ranked pre-token board with watchlist/early tiers, category/chain/min-value/text filters & sorting
//   - Per-protocol detail drawer with data.js factor decomposition + 6-step farm plan
//   - Live-token comparables view with actual MCap / TVL multiples
//   - Plain-language radar-2 model card & leave-one-out backtest vs flat 0.25x baseline
(function () {
  'use strict';

  var DATA = window.RADAR;
  var app = document.getElementById('board');
  if (!app) return;

  if (!DATA || !Array.isArray(DATA.rows)) {
    app.textContent = '';
    var errBox = document.createElement('div');
    errBox.className = 'shell';
    errBox.textContent = 'Token Radar could not load window.RADAR from ../data.js.';
    app.appendChild(errBox);
    app.setAttribute('aria-busy', 'false');
    return;
  }

  var MIN_PRESETS = [
    { value: 0, label: 'Any value' },
    { value: 2e6, label: '$2M+' },
    { value: 5e6, label: '$5M+' },
    { value: 10e6, label: '$10M+' },
    { value: 20e6, label: '$20M+' },
    { value: 50e6, label: '$50M+' }
  ];

  var state = {
    tab: 'pre-token',
    tier: 'all', // 'all' | 'watchlist' | 'early'
    q: '',
    category: 'all',
    chain: 'all',
    minVal: 0,
    sort: 'implied',
    dir: -1,
    liveSort: 'mcap',
    liveDir: -1,
    selected: null
  };

  // --- Formatting helpers ---
  var usdInt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  var intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var abs = Math.abs(n);
    var sign = n < 0 ? '-' : '';
    if (abs >= 1e9) return sign + '$' + (abs / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return sign + '$' + Math.round(abs / 1e3) + 'K';
    return usdInt.format(n);
  }

  function fmtUsdFull(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return usdInt.format(Math.round(n));
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var sign = n > 0 ? '+' : '';
    if (Math.abs(n) >= 100) return sign + Math.round(n).toLocaleString('en-US') + '%';
    return sign + n.toFixed(2) + '%';
  }

  function fmtMult(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (n < 0.1) return n.toFixed(3) + 'x';
    if (n < 10) return n.toFixed(2) + 'x';
    return n.toFixed(1) + 'x';
  }

  function fmtFactor(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return n.toFixed(3) + 'x';
  }

  function fmtAge(days) {
    if (days === null || days === undefined || !isFinite(days)) return 'Unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }

  function effectiveMult(row) {
    if (!row || !isFinite(row.tvl_usd) || row.tvl_usd <= 0 || !isFinite(row.implied_value_usd)) return null;
    return row.implied_value_usd / row.tvl_usd;
  }

  function liveMult(row) {
    if (!row || !isFinite(row.tvl_usd) || row.tvl_usd <= 0 || row.mcap_usd === null || !isFinite(row.mcap_usd)) return null;
    return row.mcap_usd / row.tvl_usd;
  }

  function isWatchlistRow(row) {
    if (typeof row.in_watchlist === 'boolean') return row.in_watchlist;
    return row.tvl_usd >= DATA.floor_usd;
  }

  function catOf(row) {
    return row.category && row.category.trim() ? row.category : 'Uncategorized';
  }

  function distinctChains(chains) {
    if (!Array.isArray(chains)) return [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < chains.length; i++) {
      var c = typeof chains[i] === 'string' ? chains[i].trim() : '';
      if (c && !seen[c]) {
        seen[c] = true;
        out.push(c);
      }
    }
    return out;
  }

  // --- Safe DOM builder ---
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      var keys = Object.keys(attrs);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        var val = attrs[key];
        if (val === null || val === undefined || val === false) continue;
        if (key === 'class') node.className = val;
        else if (key === 'text') node.textContent = val;
        else if (key.slice(0, 2) === 'on' && typeof val === 'function') node.addEventListener(key.slice(2), val);
        else node.setAttribute(key, val === true ? '' : String(val));
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) {
        for (var j = 0; j < child.length; j++) {
          if (child[j] !== null && child[j] !== undefined && child[j] !== false) {
            node.appendChild(typeof child[j] === 'string' ? document.createTextNode(child[j]) : child[j]);
          }
        }
      } else if (typeof child === 'string') {
        node.appendChild(document.createTextNode(child));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  // --- Deterministic radar-2 farm plan fallback (mirrors lib/model.ts using data.js fields only) ---
  function gasTier(chain) {
    var lower = (chain || '').toLowerCase();
    if (lower.indexOf('ethereum') >= 0) {
      return { label: 'Ethereum mainnet gas', init: '$3-$6 of ETH gas', setup: '$6-$12 of ETH gas', weekly: '$2-$4 of ETH gas a week' };
    }
    var low = ['solana', 'base', 'arbitrum', 'optimism', 'polygon', 'sui', 'stellar', 'algorand', 'avalanche', 'binance', 'monad', 'hyperliquid', 'ink', 'plasma'];
    for (var i = 0; i < low.length; i++) {
      if (lower.indexOf(low[i]) >= 0) {
        return { label: chain + ' low-fee gas', init: 'under $0.50 of gas', setup: 'under $1 of gas', weekly: 'under $0.50 of gas a week' };
      }
    }
    return { label: chain + ' network gas', init: 'under $2 of gas', setup: '$2-$4 of gas', weekly: 'about $1 of gas a week' };
  }

  function capitalFor(p) {
    if (p.tvl_usd >= 1e9) return 250;
    if (p.tvl_usd >= 250e6) return 150;
    if (p.tvl_usd >= 50e6) return 100;
    return 50;
  }

  function holdDaysFor(age) {
    if (age === null || age === undefined) return 45;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }

  function categoryBenchmark(category) {
    switch (category) {
      case 'Risk Curators': return 'Curator TVL can rotate quickly across partner vaults; check vault caps and whether points accrue to depositors.';
      case 'Onchain Capital Allocator': return 'Allocator vaults route across underlying pools; confirm receipt shares remain eligible for protocol points.';
      case 'RWA': return 'Verify issuer disclosures, KYC gates, and redemption liquidity before holding RWA yield tokens.';
      case 'Basis Trading': return 'Check funding-rate history and synthetic dollar redemption queues, since basis yields fluctuate with perp demand.';
      case 'Collateral Markets': return 'Confirm which restaking collateral vaults earn active points and review slashing or unbonding rules.';
      case 'Stablecoin Wrapper': return 'Verify reserve backing and peg liquidity before parking stablecoin capital in wrapper pools.';
      case 'CeDeFi': return 'Review custody disclosures and withdrawal windows before depositing into CeDeFi yield strategies.';
      case 'Governance Incentives': return 'Check epoch lock durations and vote-incentive schedules so capital is not trapped past TGE.';
      default: return 'Verify organic TVL versus short-lived mercenary incentives on the protocol analytics page.';
    }
  }

  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('curator') >= 0) return 'Deposit $' + capital + " of USDC or ETH into " + name + "'s deepest curated vault on " + chain + ' and hold the vault shares.';
    if (c.indexOf('allocator') >= 0) return 'Deposit $' + capital + " into " + name + "'s flagship allocator vault on " + chain + ' and keep the receipt shares open.';
    if (c.indexOf('rwa') >= 0) return 'Mint or buy $' + capital + " of " + name + "'s yield-bearing RWA asset on " + chain + ' and hold it in your farming wallet.';
    if (c.indexOf('basis') >= 0) return 'Mint or stake $' + capital + " into " + name + "'s delta-neutral yield asset on " + chain + ' and hold across funding epochs.';
    if (c.indexOf('collateral') >= 0) return 'Deposit $' + capital + ' of an accepted LST or stablecoin into a ' + name + ' collateral vault on ' + chain + '.';
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep a low-risk position open.';
    if (c.indexOf('dex') >= 0 || c.indexOf('liquidity manager') >= 0) return 'Provide $' + capital + " of liquidity to " + name + "'s main pool on " + chain + ' and execute two organic swaps.';
    if (c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0 || c.indexOf('farm') >= 0) return 'Deposit $' + capital + " into " + name + "'s core yield strategy on " + chain + ' and keep the position compounding.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0 || c.indexOf('option') >= 0) return 'Deposit $' + capital + ' of USDC margin on ' + name + ' (' + chain + ') and open one small delta-hedged trade.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Stake $' + capital + " of " + chain + "'s native staking asset through " + name + ' and keep the staking receipt.';
    if (c.indexOf('stable') >= 0) return 'Mint or wrap $' + capital + " of " + name + "'s stable asset on " + chain + ' and hold or supply it in its native pool.';
    if (c.indexOf('cedefi') >= 0) return 'Deposit $' + capital + " into " + name + "'s CeDeFi yield vault on " + chain + ' and hold the receipt token.';
    if (c.indexOf('governance') >= 0) return 'Deposit $' + capital + " into " + name + "'s incentive vault on " + chain + ' to build epoch voting weight.';
    if (c.indexOf('payment') >= 0) return 'Fund $' + capital + ' in ' + name + ' on ' + chain + ' and run recurring transfers across separate weeks.';
    if (c.indexOf('chain') >= 0) return 'Bridge $' + capital + ' onto ' + name + ' (' + chain + '), keep a native balance, and use two ecosystem apps.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' on ' + name + ' (' + chain + ') and place small positions across three distinct markets.';
    if (c.indexOf('insurance') >= 0) return 'Provide $' + capital + ' to an underwriting pool or buy small cover on ' + name + ' (' + chain + ') and hold to maturity.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in a destination app.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }

  function deriveFarmSteps(p) {
    var chains = distinctChains(p.chains);
    var chain = chains.length > 0 ? chains[0] : 'its main chain';
    var secondary = chains.length > 1 ? chains[1] : null;
    var gas = gasTier(chain);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var weeks = Math.max(4, Math.ceil(hold / 7));
    var tvlStr = fmtUsdFull(p.tvl_usd);
    var cadence = secondary
      ? {
          text: 'Make one qualifying action weekly on ' + chain + ' (top-up, rebalance, or swap) and mirror a $' + Math.round(capital * 0.25) + ' touchpoint on ' + secondary + ' for multi-chain coverage.',
          cost: gas.weekly + ' plus $' + Math.round(capital * 0.25) + ' secondary float',
          time: '10 minutes a week (~' + (weeks * 10) + ' minutes total)'
        }
      : {
          text: 'Make one qualifying on-chain action each week on ' + chain + ' (deposit, borrow, swap, or vote) to build an active multi-week streak.',
          cost: gas.weekly,
          time: '10 minutes a week (~' + (weeks * 10) + ' minutes total)'
        };
    return [
      { text: 'Set up a fresh farming wallet funded on ' + chain + ' (' + gas.label + ') holding only your planned allocation, with the seed phrase stored offline.', cost: gas.init, time: '10 minutes one-time' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital and ' + gas.setup, time: '15 minutes to set up' },
      cadence,
      { text: 'Hold the position for at least ' + hold + ' days across snapshots while verifying ' + p.name + "'s " + tvlStr + ' TVL stays healthy. ' + categoryBenchmark(p.category), cost: 'the $' + capital + ' stays deployed during the hold', time: hold + ' days passive hold' },
      { text: 'Before withdrawing, check ' + p.name + "'s official points or rewards page for snapshot and eligibility notices, and claim only from verified links.", cost: 'no fee to check, and never pay to claim', time: '10 minutes before exit' },
      { text: 'Record the wallet address, deposit tx hashes, chains, and hold dates in a farm log so you can track airdrop eligibility or unwind cleanly.', cost: 'nothing beyond the tracking log', time: '5 minutes setup plus 2 minutes a week' }
    ].map(function (step) {
      return step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    });
  }

  // --- URL hash sync ---
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('tab') === 'live') state.tab = 'live';
    var tier = params.get('tier');
    if (tier === 'watchlist' || tier === 'early') state.tier = tier;
    if (params.get('q')) state.q = params.get('q');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('min')) {
      var mv = Number(params.get('min'));
      if (isFinite(mv) && mv > 0) state.minVal = mv;
    }
    if (params.get('p')) state.selected = params.get('p');
  }

  function writeHash() {
    var params = new URLSearchParams();
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.tier !== 'all') params.set('tier', state.tier);
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.minVal > 0) params.set('min', String(state.minVal));
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    var url = next ? '#' + next : window.location.pathname + window.location.search;
    window.history.replaceState(null, '', url);
  }

  // --- Filtering & sorting ---
  function hasActiveFilters() {
    return Boolean(state.q.trim() || state.category !== 'all' || state.chain !== 'all' || state.minVal > 0 || (state.tab === 'pre-token' && state.tier !== 'all'));
  }

  function filteredPreToken() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.tier === 'watchlist' && !isWatchlistRow(r)) return false;
      if (state.tier === 'early' && isWatchlistRow(r)) return false;
      if (state.category !== 'all' && catOf(r) !== state.category) return false;
      if (state.chain !== 'all' && distinctChains(r.chains).indexOf(state.chain) < 0) return false;
      if (state.minVal > 0 && r.implied_value_usd < state.minVal) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, catOf(r), distinctChains(r.chains).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sortedPreToken(list) {
    var key = state.sort;
    var dir = state.dir;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'rank') { av = a.rank; bv = b.rank; }
      else if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'category') { av = catOf(a).toLowerCase(); bv = catOf(b).toLowerCase(); }
      else if (key === 'chains') { av = distinctChains(a.chains).length; bv = distinctChains(b.chains).length; }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? -1 : a.age_days; bv = b.age_days === null ? -1 : b.age_days; }
      else if (key === 'multiple') { av = effectiveMult(a) || -1; bv = effectiveMult(b) || -1; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function filteredLive() {
    var q = state.q.trim().toLowerCase();
    var live = Array.isArray(DATA.live) ? DATA.live : [];
    return live.filter(function (r) {
      if (state.category !== 'all' && catOf(r) !== state.category) return false;
      if (state.chain !== 'all' && distinctChains(r.chains).indexOf(state.chain) < 0) return false;
      if (state.minVal > 0 && (r.mcap_usd === null || r.mcap_usd < state.minVal)) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, catOf(r), distinctChains(r.chains).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sortedLive(list) {
    var key = state.liveSort;
    var dir = state.liveDir;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'category') { av = catOf(a).toLowerCase(); bv = catOf(b).toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'multiple') { av = liveMult(a) === null ? -1 : liveMult(a); bv = liveMult(b) === null ? -1 : liveMult(b); }
      else { av = a.mcap_usd === null ? -1 : a.mcap_usd; bv = b.mcap_usd === null ? -1 : b.mcap_usd; }
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function optionCounts(list, getter) {
    var counts = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var vals = getter(list[i]);
      for (var j = 0; j < vals.length; j++) {
        var v = vals[j];
        counts[v] = (counts[v] || 0) + 1;
      }
    }
    return Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : 1); })
      .map(function (k) { return { name: k, count: counts[k] }; });
  }

  // --- Static shell sections ---
  function buildHeader() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' },
        el('span', { class: 'mark', 'aria-hidden': 'true' }),
        el('span', { class: 'brand-name', text: 'Token Radar' }),
        el('span', { class: 'version-pill', text: DATA.model_version || 'radar-2' })
      ),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'Watchlist floor ' + fmtUsd(DATA.floor_usd) }),
        el('span', { text: 'Source: DefiLlama frozen index' })
      )
    );
  }

  function buildLede() {
    var totalImplied = DATA.rows.reduce(function (sum, r) { return sum + (r.implied_value_usd || 0); }, 0);
    var totalTvl = DATA.rows.reduce(function (sum, r) { return sum + (r.tvl_usd || 0); }, 0);
    var bt = DATA.backtest;
    var btVal = bt && isFinite(bt.median_abs_log_error) ? bt.median_abs_log_error.toFixed(2) + ' MedALE' : 'n/a';
    var btSub = 'n/a';
    var btPos = false;
    if (bt && isFinite(bt.median_abs_log_error) && isFinite(bt.baseline_median_abs_log_error) && bt.baseline_median_abs_log_error > 0) {
      var diffPct = ((bt.baseline_median_abs_log_error - bt.median_abs_log_error) / bt.baseline_median_abs_log_error) * 100;
      btPos = diffPct > 0;
      btSub = (diffPct >= 0 ? '-' : '+') + Math.abs(diffPct).toFixed(1) + '% vs 0.25x (' + bt.baseline_median_abs_log_error.toFixed(2) + ')';
    }

    return el('section', { class: 'lede' },
      el('div', { class: 'lede-copy' },
        el('h1', { text: 'Pre-token launch radar, ranked by comparable value' }),
        el('p', {
          text: 'Covers all ' + DATA.watchlist_size + ' watchlist protocols (' + fmtUsd(DATA.floor_usd) + '+ TVL, no token on record) plus ' +
            DATA.early_size + ' early pre-token protocols below the floor. Values come from ' + DATA.model_version +
            ' comparables regression on traded peers and bounded momentum, maturity, and breadth adjustments.'
        })
      ),
      el('div', { class: 'kpi-grid' },
        el('div', { class: 'kpi' },
          el('span', { class: 'kpi-label', text: 'Watchlist coverage' }),
          el('b', { class: 'kpi-val', text: DATA.watchlist_size + ' / ' + DATA.watchlist_size }),
          el('span', { class: 'kpi-sub pos', text: '100% of ' + fmtUsd(DATA.floor_usd) + '+ floor' })
        ),
        el('div', { class: 'kpi' },
          el('span', { class: 'kpi-label', text: 'Pre-token board' }),
          el('b', { class: 'kpi-val', text: String(DATA.board_size) }),
          el('span', { class: 'kpi-sub', text: DATA.watchlist_size + ' watchlist + ' + DATA.early_size + ' early' })
        ),
        el('div', { class: 'kpi' },
          el('span', { class: 'kpi-label', text: 'Total implied pipeline' }),
          el('b', { class: 'kpi-val', text: fmtUsd(totalImplied) }),
          el('span', { class: 'kpi-sub', text: 'Across ' + fmtUsd(totalTvl) + ' TVL' })
        ),
        el('div', { class: 'kpi' },
          el('span', { class: 'kpi-label', text: 'LOO backtest error' }),
          el('b', { class: 'kpi-val', text: btVal }),
          el('span', { class: 'kpi-sub ' + (btPos ? 'pos' : ''), text: btSub })
        ),
        el('div', { class: 'kpi' },
          el('span', { class: 'kpi-label', text: 'Live-token peers shown' }),
          el('b', { class: 'kpi-val', text: String(DATA.live_size) }),
          el('span', { class: 'kpi-sub', text: bt ? bt.peer_count + ' peers fit / ' + bt.category_count + ' cats' : 'Market caps set aside' })
        )
      )
    );
  }

  // --- Controls (built once, updated in-place to preserve search input focus) ---
  var ui = {};

  function populateSelect(selectNode, allLabel, items, currentValue) {
    selectNode.textContent = '';
    selectNode.appendChild(el('option', { value: 'all', text: allLabel }));
    var found = currentValue === 'all';
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (item.name === currentValue) found = true;
      selectNode.appendChild(el('option', { value: item.name, text: item.name + ' (' + item.count + ')' }));
    }
    if (!found && currentValue !== 'all') {
      selectNode.appendChild(el('option', { value: currentValue, text: currentValue + ' (0)' }));
    }
    selectNode.value = currentValue;
  }

  function syncControls() {
    ui.tabPre.setAttribute('aria-pressed', state.tab === 'pre-token' ? 'true' : 'false');
    ui.tabLive.setAttribute('aria-pressed', state.tab === 'live' ? 'true' : 'false');
    ui.tierWrap.style.display = state.tab === 'pre-token' ? 'inline-flex' : 'none';
    ui.tierAll.setAttribute('aria-pressed', state.tier === 'all' ? 'true' : 'false');
    ui.tierWatch.setAttribute('aria-pressed', state.tier === 'watchlist' ? 'true' : 'false');
    ui.tierEarly.setAttribute('aria-pressed', state.tier === 'early' ? 'true' : 'false');

    var pool = state.tab === 'pre-token' ? DATA.rows : (DATA.live || []);
    populateSelect(ui.catSelect, 'All categories (' + pool.length + ')', optionCounts(pool, function (r) { return [catOf(r)]; }), state.category);
    populateSelect(ui.chainSelect, 'All chains', optionCounts(pool, function (r) { return distinctChains(r.chains); }), state.chain);

    ui.minLabel.textContent = state.tab === 'pre-token' ? 'Min implied value' : 'Min market cap';
    if (ui.searchInput.value !== state.q) ui.searchInput.value = state.q;

    // Ensure min select supports any custom hash value too
    var hasPreset = MIN_PRESETS.some(function (p) { return p.value === state.minVal; });
    if (!hasPreset && state.minVal > 0 && !ui.minSelect.querySelector('option[value="' + state.minVal + '"]')) {
      ui.minSelect.appendChild(el('option', { value: String(state.minVal), text: fmtUsd(state.minVal) + '+' }));
    }
    ui.minSelect.value = String(state.minVal);
    ui.resetBtn.disabled = !hasActiveFilters();
  }

  function resetFilters() {
    state.q = '';
    state.category = 'all';
    state.chain = 'all';
    state.minVal = 0;
    state.tier = 'all';
    writeHash();
    syncControls();
    renderResults();
  }

  function buildControls() {
    ui.tabPre = el('button', {
      type: 'button',
      text: 'Pre-token radar (' + DATA.board_size + ')',
      onclick: function () {
        if (state.tab === 'pre-token') return;
        state.tab = 'pre-token';
        writeHash();
        syncControls();
        renderResults();
      }
    });
    ui.tabLive = el('button', {
      type: 'button',
      text: 'Live tokens (' + DATA.live_size + ')',
      onclick: function () {
        if (state.tab === 'live') return;
        state.tab = 'live';
        writeHash();
        syncControls();
        renderResults();
      }
    });

    ui.tierAll = el('button', {
      type: 'button', class: 'chip-btn', text: 'All (' + DATA.board_size + ')',
      onclick: function () { state.tier = 'all'; writeHash(); syncControls(); renderResults(); }
    });
    ui.tierWatch = el('button', {
      type: 'button', class: 'chip-btn', text: 'Watchlist ' + fmtUsd(DATA.floor_usd) + '+ (' + DATA.watchlist_size + ')',
      onclick: function () { state.tier = 'watchlist'; writeHash(); syncControls(); renderResults(); }
    });
    ui.tierEarly = el('button', {
      type: 'button', class: 'chip-btn', text: 'Early radar (' + DATA.early_size + ')',
      onclick: function () { state.tier = 'early'; writeHash(); syncControls(); renderResults(); }
    });
    ui.tierWrap = el('div', { class: 'tier-group', role: 'group', 'aria-label': 'Filter by watchlist tier' },
      ui.tierAll, ui.tierWatch, ui.tierEarly
    );

    ui.searchInput = el('input', {
      type: 'search', id: 'q', placeholder: 'Search protocol, slug, category, or chain...',
      value: state.q, 'aria-label': 'Search protocols'
    });
    ui.searchInput.addEventListener('input', function () {
      state.q = ui.searchInput.value;
      writeHash();
      ui.resetBtn.disabled = !hasActiveFilters();
      renderResults();
    });

    ui.catSelect = el('select', { id: 'category', 'aria-label': 'Filter by category' });
    ui.catSelect.addEventListener('change', function () {
      state.category = ui.catSelect.value;
      writeHash();
      ui.resetBtn.disabled = !hasActiveFilters();
      renderResults();
    });

    ui.chainSelect = el('select', { id: 'chain', 'aria-label': 'Filter by chain' });
    ui.chainSelect.addEventListener('change', function () {
      state.chain = ui.chainSelect.value;
      writeHash();
      ui.resetBtn.disabled = !hasActiveFilters();
      renderResults();
    });

    ui.minLabel = el('label', { for: 'min-val', text: 'Min implied value' });
    ui.minSelect = el('select', { id: 'min-val', 'aria-label': 'Minimum value filter' },
      MIN_PRESETS.map(function (p) { return el('option', { value: String(p.value), text: p.label }); })
    );
    ui.minSelect.addEventListener('change', function () {
      state.minVal = Number(ui.minSelect.value) || 0;
      writeHash();
      ui.resetBtn.disabled = !hasActiveFilters();
      renderResults();
    });

    ui.resetBtn = el('button', {
      type: 'button', class: 'reset-btn', text: 'Reset',
      onclick: resetFilters
    });

    return el('section', { class: 'controls-panel', 'aria-label': 'Board filters' },
      el('div', { class: 'controls-top' },
        el('div', { class: 'tabs', role: 'group', 'aria-label': 'Token view' }, ui.tabPre, ui.tabLive),
        ui.tierWrap
      ),
      el('div', { class: 'controls-grid' },
        el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), ui.searchInput),
        el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), ui.catSelect),
        el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), ui.chainSelect),
        el('div', { class: 'field' }, ui.minLabel, ui.minSelect),
        ui.resetBtn
      )
    );
  }

  // --- Tables ---
  function renderChainChips(chains, limit) {
    var list = distinctChains(chains);
    if (list.length === 0) return el('span', { class: 'sub', text: 'Unnamed' });
    var shown = list.slice(0, limit);
    var extra = list.length - shown.length;
    return el('div', { class: 'chains-cell', title: list.join(', ') },
      shown.map(function (c) { return el('span', { class: 'chain-tag', text: c }); }),
      extra > 0 ? el('span', { class: 'chain-tag chain-more', text: '+' + extra }) : null
    );
  }

  function sortTh(key, label, isNumeric, isLive) {
    var curKey = isLive ? state.liveSort : state.sort;
    var curDir = isLive ? state.liveDir : state.dir;
    var active = curKey === key;
    var ariaSort = active ? (curDir < 0 ? 'descending' : 'ascending') : 'none';
    return el('th', { scope: 'col', class: isNumeric ? 'num-col' : '', 'aria-sort': ariaSort },
      el('button', {
        type: 'button',
        onclick: function () {
          if (isLive) {
            if (state.liveSort === key) state.liveDir = -state.liveDir;
            else {
              state.liveSort = key;
              state.liveDir = (key === 'name' || key === 'category') ? 1 : -1;
            }
          } else {
            if (state.sort === key) state.dir = -state.dir;
            else {
              state.sort = key;
              state.dir = (key === 'rank' || key === 'name' || key === 'category') ? 1 : -1;
            }
          }
          renderResults();
        }
      },
        label,
        active ? el('span', { class: 'sort-arrow', 'aria-hidden': 'true', text: curDir < 0 ? '↓' : '↑' }) : null
      )
    );
  }

  function renderPreTokenBoard() {
    var list = sortedPreToken(filteredPreToken());
    var sumTvl = list.reduce(function (s, r) { return s + (r.tvl_usd || 0); }, 0);
    var sumImp = list.reduce(function (s, r) { return s + (r.implied_value_usd || 0); }, 0);
    var watchCount = list.filter(isWatchlistRow).length;

    var summary = el('div', { class: 'filter-summary' },
      el('div', null,
        'Showing ', el('b', { text: String(list.length) }), ' of ', el('b', { text: String(DATA.board_size) }),
        ' pre-token protocols (', el('b', { text: String(watchCount) }), ' watchlist)'
      ),
      el('div', { class: 'summary-metrics' },
        el('span', null, 'TVL ', el('b', { text: fmtUsd(sumTvl) })),
        el('span', null, 'Implied ', el('b', { text: fmtUsd(sumImp) })),
        el('span', null, 'Weighted mult ', el('b', { text: sumTvl > 0 ? fmtMult(sumImp / sumTvl) : 'n/a' }))
      )
    );

    if (list.length === 0) {
      return el('div', null,
        summary,
        el('div', { class: 'panel' },
          el('div', { class: 'empty' },
            el('h2', { text: 'No protocols match these filters' }),
            el('p', { text: 'Broaden the search, chain, category, or minimum implied value threshold to view the board.' }),
            el('button', { type: 'button', class: 'button primary', text: 'Reset all filters', onclick: resetFilters })
          )
        )
      );
    }

    var maxImp = list.reduce(function (m, r) { return Math.max(m, r.implied_value_usd || 0); }, 1);
    var tbody = el('tbody');
    for (var i = 0; i < list.length; i++) {
      (function (r) {
        var mult = effectiveMult(r);
        var growthClass = r.change_7d === null ? 'muted' : r.change_7d >= 0 ? 'pos' : 'neg';
        var watch = isWatchlistRow(r);
        var tr = el('tr', {
          class: 'clickable',
          'data-selected': state.selected === r.slug ? 'true' : 'false',
          tabindex: '0',
          onclick: function () { openDetail(r.slug); },
          onkeydown: function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openDetail(r.slug);
            }
          }
        },
          el('td', { class: 'rank-cell', text: '#' + r.rank }),
          el('td', null,
            el('div', { class: 'proto-cell' },
              el('div', { class: 'proto-title' },
                el('b', { text: r.name }),
                el('span', { class: watch ? 'badge badge-watch' : 'badge badge-early', text: watch ? 'Watchlist' : 'Early' })
              ),
              el('span', { class: 'sub', text: r.slug })
            )
          ),
          el('td', null, el('span', { class: 'badge-cat', text: catOf(r) })),
          el('td', null, renderChainChips(r.chains, 2)),
          el('td', { class: 'num num-col', text: fmtUsd(r.tvl_usd) }),
          el('td', { class: 'num num-col ' + growthClass, text: fmtPct(r.change_7d) }),
          el('td', { class: 'num num-col ' + (r.age_days === null ? 'muted' : ''), text: fmtAge(r.age_days) }),
          el('td', { class: 'num num-col', text: fmtMult(mult) }),
          el('td', { class: 'num-col' },
            el('div', { class: 'implied-cell' },
              el('div', { class: 'bar', 'aria-hidden': 'true' },
                el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / maxImp) * 100)) + '%' })
              ),
              el('span', { class: 'num implied-val', text: fmtUsd(r.implied_value_usd) })
            )
          )
        );
        tbody.appendChild(tr);
      })(list[i]);
    }

    return el('div', null,
      summary,
      el('div', { class: 'panel' },
        el('div', { class: 'table-wrap' },
          el('table', null,
            el('caption', { text: 'Click any row to open its factor breakdown, implied value derivation, and 6-step farm plan.' }),
            el('thead', null,
              el('tr', null,
                sortTh('rank', 'Rank', false, false),
                sortTh('name', 'Protocol', false, false),
                sortTh('category', 'Category', false, false),
                sortTh('chains', 'Chains', false, false),
                sortTh('tvl', 'TVL', true, false),
                sortTh('growth', '7d TVL', true, false),
                sortTh('age', 'Age', true, false),
                sortTh('multiple', 'Implied / TVL', true, false),
                sortTh('implied', 'Implied value', true, false)
              )
            ),
            tbody
          )
        )
      )
    );
  }

  function renderLiveBoard() {
    var list = sortedLive(filteredLive());
    var sumTvl = list.reduce(function (s, r) { return s + (r.tvl_usd || 0); }, 0);
    var sumMcap = list.reduce(function (s, r) { return s + (r.mcap_usd || 0); }, 0);

    var summary = el('div', { class: 'filter-summary' },
      el('div', null,
        'Showing ', el('b', { text: String(list.length) }), ' of ', el('b', { text: String(DATA.live_size) }),
        ' traded reference protocols (set aside from pre-token ranks)'
      ),
      el('div', { class: 'summary-metrics' },
        el('span', null, 'TVL ', el('b', { text: fmtUsd(sumTvl) })),
        el('span', null, 'Market cap ', el('b', { text: fmtUsd(sumMcap) }))
      )
    );

    if (list.length === 0) {
      return el('div', null,
        summary,
        el('div', { class: 'panel' },
          el('div', { class: 'empty' },
            el('h2', { text: 'No live-token protocols match these filters' }),
            el('p', { text: 'Reset filters to view all traded comparables included in data.js.' }),
            el('button', { type: 'button', class: 'button primary', text: 'Reset all filters', onclick: resetFilters })
          )
        )
      );
    }

    var tbody = el('tbody');
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      var mult = liveMult(r);
      var growthClass = r.change_7d === null ? 'muted' : r.change_7d >= 0 ? 'pos' : 'neg';
      tbody.appendChild(el('tr', null,
        el('td', null, el('span', { class: 'badge badge-live', text: 'Live' })),
        el('td', null,
          el('div', { class: 'proto-cell' },
            el('div', { class: 'proto-title' }, el('b', { text: r.name })),
            el('span', { class: 'sub', text: r.slug })
          )
        ),
        el('td', null, el('span', { class: 'badge-cat', text: catOf(r) })),
        el('td', null, renderChainChips(r.chains, 2)),
        el('td', { class: 'num num-col', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num num-col ' + growthClass, text: fmtPct(r.change_7d) }),
        el('td', { class: 'num num-col', text: fmtMult(mult) }),
        el('td', { class: 'num num-col implied-val', text: fmtUsd(r.mcap_usd) })
      ));
    }

    return el('div', null,
      summary,
      el('div', { class: 'panel' },
        el('div', { class: 'table-wrap' },
          el('table', null,
            el('caption', { text: 'Traded protocols shown with market-observed capitalization and MCap / TVL multiples for reference; never mixed into the pre-token ranking.' }),
            el('thead', null,
              el('tr', null,
                el('th', { scope: 'col', text: 'Status' }),
                sortTh('name', 'Protocol', false, true),
                sortTh('category', 'Category', false, true),
                el('th', { scope: 'col', text: 'Chains' }),
                sortTh('tvl', 'TVL', true, true),
                sortTh('growth', '7d TVL', true, true),
                sortTh('multiple', 'MCap / TVL', true, true),
                sortTh('mcap', 'Market cap', true, true)
              )
            ),
            tbody
          )
        )
      )
    );
  }

  // --- Model & Backtest Panel ---
  function buildModelSection() {
    var m = DATA.model || {};
    var bt = DATA.backtest;

    var methodCard = el('article', { class: 'card' },
      el('div', { class: 'card-head' },
        el('h2', { text: 'How ' + (DATA.model_version || 'radar-2') + ' values pre-token protocols' }),
        el('span', { class: 'sub', text: 'No protocol names special-cased' })
      ),
      el('ol', { class: 'model-steps' },
        el('li', null, el('b', { text: 'Sub-linear peer curve: ' }), 'Fits log(MCap) on log(TVL) across non-CEX traded peers using Huber IRLS so extreme outliers do not distort the slope. Larger TVL protocols naturally compress to lower multiples.'),
        el('li', null, el('b', { text: 'Category shrinkage: ' }), 'Estimates per-category deviations with Bayesian ridge shrinkage toward the global curve, preventing thin categories from overfitting to one or two peers.'),
        el('li', null, el('b', { text: 'Pre-token multiple cap: ' }), 'Caps each pre-token base multiple at min(fitted peer multiple, ' + (m.base_multiple || 0.25) + 'x TVL) so unlaunched protocols are sized conservatively.'),
        el('li', null, el('b', { text: 'Bounded factor adjustments: ' }), 'Applies smooth, concave multipliers for 7d TVL momentum (winsorised ' + m.growth_floor + '% to +' + m.growth_cap + '%), listing maturity (' + m.maturity_floor + 'x to ' + (m.maturity_floor + m.maturity_range).toFixed(2) + 'x; unknown age = ' + m.unknown_age_days + 'd), and multi-chain breadth, clamping the combined multiplier to [0.65x, 1.45x].')
      ),
      el('div', { class: 'param-strip' },
        el('span', { class: 'param-pill', text: 'base_cap=' + m.base_multiple + 'x' }),
        el('span', { class: 'param-pill', text: 'growth=[' + m.growth_floor + '%, +' + m.growth_cap + '%]' }),
        el('span', { class: 'param-pill', text: 'maturity=[' + m.maturity_floor + 'x, ' + (m.maturity_floor + m.maturity_range).toFixed(2) + 'x]' }),
        el('span', { class: 'param-pill', text: 'unknown_age=' + m.unknown_age_days + 'd' }),
        el('span', { class: 'param-pill', text: 'composite=[0.65x, 1.45x]' })
      )
    );

    if (!bt || !isFinite(bt.median_abs_log_error)) {
      return el('section', { class: 'model-grid', 'aria-label': 'Model explanation' }, methodCard);
    }

    var med = bt.median_abs_log_error;
    var base = bt.baseline_median_abs_log_error;
    var meanErr = bt.mean_abs_log_error;
    var maxBar = Math.max(med, base, 0.01);
    var medFactor = Math.exp(med);
    var baseFactor = Math.exp(base);
    var impPct = base > 0 ? ((base - med) / base) * 100 : 0;

    var backtestCard = el('article', { class: 'card' },
      el('div', { class: 'card-head' },
        el('h2', { text: 'Leave-one-out backtest' }),
        el('span', { class: 'sub', text: bt.peer_count + ' traded peers · ' + bt.category_count + ' categories' })
      ),
      el('div', { class: 'bt-bars' },
        el('div', { class: 'bt-row' },
          el('div', { class: 'bt-label' },
            el('span', { text: (DATA.model_version || 'radar-2') + ' category-shrunk multiples' }),
            el('b', { class: 'pos', text: med.toFixed(4) + ' MedALE (' + medFactor.toFixed(2) + 'x median error)' })
          ),
          el('div', { class: 'bt-track' },
            el('div', { class: 'bt-fill model-bar', style: 'width:' + Math.round((med / maxBar) * 100) + '%' })
          )
        ),
        el('div', { class: 'bt-row' },
          el('div', { class: 'bt-label' },
            el('span', { text: 'Flat ' + (m.base_multiple || 0.25) + 'x TVL baseline' }),
            el('b', { text: base.toFixed(4) + ' MedALE (' + baseFactor.toFixed(2) + 'x median error)' })
          ),
          el('div', { class: 'bt-track' },
            el('div', { class: 'bt-fill base-bar', style: 'width:' + Math.round((base / maxBar) * 100) + '%' })
          )
        )
      ),
      el('div', { class: 'bt-stats' },
        el('div', { class: 'bt-stat' },
          el('span', { text: 'Error reduction' }),
          el('b', { class: impPct >= 0 ? 'pos' : 'neg', text: (impPct >= 0 ? '-' : '+') + Math.abs(impPct).toFixed(1) + '%' })
        ),
        el('div', { class: 'bt-stat' },
          el('span', { text: 'Mean abs log err' }),
          el('b', { text: isFinite(meanErr) ? meanErr.toFixed(4) : 'n/a' })
        ),
        el('div', { class: 'bt-stat' },
          el('span', { text: 'Held-out folds' }),
          el('b', { text: intFmt.format(bt.n) + ' LOO' })
        )
      ),
      el('p', {
        class: 'honest-read',
        text: 'Honest read: ' + (DATA.model_version || 'radar-2') + ' cuts median absolute log error by ' +
          Math.abs(impPct).toFixed(1) + '% vs the flat 0.25x rule (' + med.toFixed(2) + ' vs ' + base.toFixed(2) +
          '), yet a ' + medFactor.toFixed(2) + 'x typical valuation spread confirms DeFi token caps remain noisy — use these ranks for relative sizing and research triage, not price targets.'
      })
    );

    return el('section', { class: 'model-grid', 'aria-label': 'Model methodology and backtest' }, methodCard, backtestCard);
  }

  // --- Detail Drawer ---
  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () {
    state.selected = null;
    writeHash();
    syncSelectionHighlight();
  });
  dialog.addEventListener('click', function (e) {
    if (e.target === dialog) dialog.close();
  });

  function syncSelectionHighlight() {
    var trs = app.querySelectorAll('tbody tr[data-selected]');
    for (var i = 0; i < trs.length; i++) {
      trs[i].setAttribute('data-selected', 'false');
    }
    if (!state.selected) return;
    // Highlight matching row if visible
    var rowsNow = filteredPreToken();
    var idx = -1;
    var sorted = sortedPreToken(rowsNow);
    for (var j = 0; j < sorted.length; j++) {
      if (sorted[j].slug === state.selected) { idx = j; break; }
    }
    if (idx >= 0 && trs[idx]) trs[idx].setAttribute('data-selected', 'true');
  }

  function meterBar(label, mult, note) {
    // Visual bar centered at 1.00x spanning [0.65x, 1.35x]
    var delta = Math.max(-0.35, Math.min(0.35, (mult || 1) - 1));
    var pct = Math.abs(delta / 0.35) * 50;
    var isPos = delta >= 0;
    var fillStyle = isPos
      ? 'left:50%;width:' + Math.max(pct, 1) + '%'
      : 'left:' + (50 - Math.max(pct, 1)) + '%;width:' + Math.max(pct, 1) + '%';
    return el('div', { class: 'meter-row' },
      el('div', { class: 'meter-head' },
        el('span', null, label, note ? el('span', { class: 'muted', text: ' (' + note + ')' }) : null),
        el('b', { class: 'num ' + (Math.abs(delta) < 0.001 ? '' : isPos ? 'pos' : 'neg'), text: fmtFactor(mult) })
      ),
      el('div', { class: 'meter-track', 'aria-hidden': 'true' },
        el('div', { class: 'meter-mid' }),
        el('div', { class: 'meter-fill ' + (isPos ? 'pos' : 'neg'), style: fillStyle })
      )
    );
  }

  function openDetail(slug) {
    var row = null;
    for (var i = 0; i < DATA.rows.length; i++) {
      if (DATA.rows[i].slug === slug) { row = DATA.rows[i]; break; }
    }
    if (!row) return;

    state.selected = slug;
    writeHash();
    syncSelectionHighlight();

    var chains = distinctChains(row.chains);
    var mult = effectiveMult(row);
    var watch = isWatchlistRow(row);
    var gm = row.growth_multiplier;
    var mm = row.maturity_multiplier;

    // Optional fields supported seamlessly if assembler extends radarRow in lib/model.ts
    var hasBaseMult = typeof row.base_multiple === 'number' && isFinite(row.base_multiple);
    var hasPeerMult = typeof row.peer_multiple === 'number' && isFinite(row.peer_multiple);
    var hasBreadth = typeof row.breadth_multiplier === 'number' && isFinite(row.breadth_multiplier);
    var hasComposite = typeof row.composite_multiplier === 'number' && isFinite(row.composite_multiplier);
    var hasFarmSteps = Array.isArray(row.farm_steps) && row.farm_steps.length > 0;

    var nullFields = Array.isArray(row.null_fields) ? row.null_fields.slice() : [];
    if (!Array.isArray(row.null_fields)) {
      if (row.category === null) nullFields.push('category');
      if (row.change_7d === null) nullFields.push('change_7d');
      if (row.age_days === null) nullFields.push('listed_at');
      if (chains.length === 0) nullFields.push('chains');
    }

    var steps = hasFarmSteps ? row.farm_steps : deriveFarmSteps(row);

    dialog.textContent = '';
    var inner = el('div', { class: 'detail-inner' });

    // Head
    inner.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('div', { class: 'detail-badges' },
          el('span', { class: 'brand-name', text: 'Rank #' + row.rank + ' / ' + DATA.board_size }),
          el('span', { class: watch ? 'badge badge-watch' : 'badge badge-early', text: watch ? 'Watchlist (' + fmtUsd(DATA.floor_usd) + '+)' : 'Early radar' }),
          el('span', { class: 'badge-cat', text: catOf(row) })
        ),
        el('h2', { id: 'detail-title', text: row.name }),
        el('span', { class: 'sub', text: 'Slug: ' + row.slug + ' · Listed: ' + (row.listed_at || 'unknown') })
      ),
      el('button', {
        class: 'close', type: 'button', 'aria-label': 'Close protocol detail', text: 'Close',
        onclick: function () { dialog.close(); }
      })
    ));

    // Top 3 KPIs
    inner.appendChild(el('div', { class: 'detail-kpis' },
      el('div', { class: 'detail-kpi' },
        el('span', { text: 'Implied value' }),
        el('b', { text: fmtUsd(row.implied_value_usd) })
      ),
      el('div', { class: 'detail-kpi' },
        el('span', { text: 'Total Value Locked' }),
        el('b', { text: fmtUsd(row.tvl_usd) })
      ),
      el('div', { class: 'detail-kpi' },
        el('span', { text: 'Effective multiple' }),
        el('b', { text: fmtMult(mult) })
      )
    ));

    // Factor Breakdown & Derivation
    var eqRows = [
      el('div', { class: 'eq-row' }, el('span', { text: 'Exact TVL' }), el('b', { text: fmtUsdFull(row.tvl_usd) })),
      el('div', { class: 'eq-row' }, el('span', { text: 'Implied launch value' }), el('b', { text: fmtUsdFull(row.implied_value_usd) })),
      el('div', { class: 'eq-row' }, el('span', { text: 'Realized multiple (Implied / TVL)' }), el('b', { text: fmtMult(mult) })),
      el('div', { class: 'eq-row' }, el('span', { text: '7-day TVL change' }), el('b', { class: row.change_7d === null ? 'muted' : row.change_7d >= 0 ? 'pos' : 'neg', text: row.change_7d === null ? 'null (neutral 1.000x)' : fmtPct(row.change_7d) })),
      el('div', { class: 'eq-row' }, el('span', { text: 'Protocol age' }), el('b', { text: row.age_days === null ? 'null (fallback ' + DATA.model.unknown_age_days + 'd)' : row.age_days + ' days (' + fmtAge(row.age_days) + ')' })),
      el('div', { class: 'eq-row' }, el('span', { text: 'Active chains' }), el('b', { text: String(chains.length) }))
    ];
    if (hasPeerMult) {
      eqRows.splice(2, 0, el('div', { class: 'eq-row' }, el('span', { text: 'Fitted category peer multiple' }), el('b', { text: fmtMult(row.peer_multiple) })));
    }
    if (hasBaseMult) {
      eqRows.splice(hasPeerMult ? 3 : 2, 0, el('div', { class: 'eq-row' }, el('span', { text: 'Capped pre-token base multiple' }), el('b', { text: fmtMult(row.base_multiple) })));
    }

    var meters = el('div', { class: 'mult-meter' },
      meterBar('Growth multiplier', gm, row.change_7d === null ? 'null -> neutral' : fmtPct(row.change_7d)),
      meterBar('Maturity multiplier', mm, row.age_days === null ? 'fallback ' + DATA.model.unknown_age_days + 'd' : fmtAge(row.age_days)),
      hasBreadth ? meterBar('Chain breadth multiplier', row.breadth_multiplier, chains.length + ' chains') : null,
      hasComposite ? meterBar('Clamped composite', row.composite_multiplier, 'bounds 0.65x–1.45x') : null
    );

    var missingFields = [];
    if (!hasPeerMult) missingFields.push('peer_multiple');
    if (!hasBaseMult) missingFields.push('base_multiple');
    if (!hasBreadth) missingFields.push('breadth_multiplier');
    if (!hasComposite) missingFields.push('composite_multiplier');

    inner.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Valuation derivation (' + (DATA.model_version || 'radar-2') + ')' }),
      el('div', { class: 'equation' }, eqRows),
      meters,
      nullFields.length > 0
        ? el('div', { class: 'null-tags' },
            el('span', { text: 'Imputed nulls:' }),
            nullFields.map(function (f) { return el('span', { class: 'null-tag', text: f }); })
          )
        : null,
      missingFields.length > 0
        ? el('p', {
            class: 'note-box',
            text: 'Compact data.js carries growth_multiplier, maturity_multiplier, TVL, and final implied_value_usd. Full intermediate model fields (' +
              missingFields.join(', ') + ') are stored in board.json; implied value above equals TVL × ' + fmtMult(mult) + '.'
          })
        : null
    ));

    // Chains
    inner.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Deployed chains (' + chains.length + ')' }),
      chains.length > 0
        ? el('div', { class: 'chain-list' }, chains.map(function (c) { return el('span', { class: 'chain-tag', text: c }); }))
        : el('p', { class: 'sub', text: 'No chains recorded in snapshot; chain breadth defaults to neutral 1.000x.' })
    ));

    // Farm Plan
    inner.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Airdrop farm plan (6 steps)' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null,
          el('span', { class: 'step-action', text: action }),
          tail ? el('span', { class: 'step-meta', text: tail }) : null
        );
      })),
      !hasFarmSteps
        ? el('p', { class: 'note-box', text: 'Derived client-side from this row\'s category, primary/secondary chain, TVL, and age in data.js using the same deterministic radar-2 rules written to board.json.' })
        : null
    ));

    dialog.appendChild(inner);
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  // --- Mount & incremental render ---
  var resultsHost = el('section', { 'aria-live': 'polite' });
  var modelHost = el('div');

  function renderResults() {
    resultsHost.textContent = '';
    resultsHost.appendChild(state.tab === 'pre-token' ? renderPreTokenBoard() : renderLiveBoard());
    modelHost.style.display = state.tab === 'pre-token' ? 'block' : 'none';
  }

  function mount() {
    readHash();
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(buildHeader());
    shell.appendChild(buildLede());
    shell.appendChild(buildControls());
    shell.appendChild(resultsHost);
    modelHost.appendChild(buildModelSection());
    shell.appendChild(modelHost);
    app.appendChild(shell);
    app.appendChild(dialog);
    app.setAttribute('aria-busy', 'false');

    syncControls();
    renderResults();
    if (state.selected) openDetail(state.selected);
  }

  mount();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();