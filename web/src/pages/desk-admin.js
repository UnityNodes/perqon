// Desk > Admin: visible only to the wallet that can use it. Before the program is initialized
// that is the upgrade authority in the ProgramData account (InitConfig checks it); after, it is
// Config.admin. Every action first shows exactly what will be signed: the instruction, each
// account with its role, and the decoded arguments. Nothing is sent without that confirmation
// and then the wallet's own approval. Bounds are the program's (program/src/admin.rs).
import * as W from '../lib/wallet.js';
import {
  initConfigIx,
  setConfigIx,
  setMarketIx,
  setDeskPausedIx,
  juniorDepositIx,
  juniorWithdrawRequestIx,
  juniorClaimIx,
  createAtaIdempotentIx,
  sendInstructions,
  ADMIN_BOUNDS,
  SET_CONFIG_FIELDS,
  USDC_MINT,
  PROGRAMS,
} from '../lib/tx.js';
import { $, $$, modal, txToast } from '../lib/ui.js';
import { usdc, tokens, short, dateTimeET, esc, fromRaw, toRaw } from '../lib/format.js';
import { accountUrl } from '../lib/env.js';
import { address as toAddress, AccountRole } from '@solana/kit';

const ACCOUNT_NAMES = {
  InitConfig: ['admin', 'config', 'pool', 'usdc_mint', 'pool_usdc_vault', 'token_program', 'ata_program', 'system_program', 'program_data'],
  SetConfig: ['admin', 'config'],
  SetMarket: ['admin', 'config', 'market', 'mint', 'pool', 'pool_token_vault', 'token_2022_program', 'ata_program', 'system_program'],
  SetDeskPaused: ['admin', 'config'],
  JuniorDeposit: ['admin', 'config', 'pool', 'admin_usdc', 'pool_usdc_vault', 'usdc_mint', 'token_program'],
  JuniorWithdrawRequest: ['admin', 'config', 'pool'],
  JuniorClaim: ['admin', 'config', 'pool', 'admin_usdc', 'pool_usdc_vault', 'usdc_mint', 'token_program'],
};
const TAGS = { InitConfig: 0, SetConfig: 1, SetMarket: 2, SetDeskPaused: 3, JuniorDeposit: 14, JuniorWithdrawRequest: 15, JuniorClaim: 16 };
/** The five option markets (docs: options on NVDAx, AAPLx, TSLAx, SPYx, QQQx). */
const OPTION_MARKETS = ['NVDAx', 'AAPLx', 'TSLAx', 'SPYx', 'QQQx'];
const DEFAULT_MIN = '0.01';
const DEFAULT_MAX = '0.10';

const roleText = (r) =>
  r === AccountRole.WRITABLE_SIGNER ? 'signer, writable' : r === AccountRole.READONLY_SIGNER ? 'signer' : r === AccountRole.WRITABLE ? 'writable' : 'read only';

const SECONDS = new Set(['exerciseWindowS', 'minTenorS', 'closeCutoffS', 'pauseGraceS']);
const USDC_FIELDS = new Set(['strikeCapMin', 'seniorCapTotal', 'seniorCapWallet', 'rebalanceCap']);
const LABEL = {
  newAdmin: 'Admin',
  quoter: 'Quoter',
  operator: 'Operator',
  feeBps: 'Fee, bps of premium',
  lockedBps: 'Collateral the pool can lock, bps of NAV',
  premiumBudgetBps: 'Premium budget per epoch, bps of NAV',
  strikeCapBps: 'Notional per position, bps of NAV',
  seniorRatio: 'Senior deposits, times the junior tranche',
  strikeCapMin: 'Notional per position, floor (USDC)',
  seniorCapTotal: 'Senior deposits, all wallets (USDC)',
  seniorCapWallet: 'Senior deposits, one wallet (USDC)',
  rebalanceCap: 'Rebalance cap (USDC)',
  exerciseWindowS: 'Exercise window (seconds)',
  minTenorS: 'Shortest time to expiry (seconds)',
  closeCutoffS: 'Close cutoff before expiry (seconds)',
  pauseGraceS: 'Extra window after an issuer pause (seconds)',
};

/** Human text of one decoded argument. */
function argText(k, v) {
  if (USDC_FIELDS.has(k) || k === 'amount') return `${usdc(fromRaw(BigInt(v), 6))} USDC (${String(v)} raw)`;
  if (k === 'minSizeRaw' || k === 'maxSizeRaw') return `${tokens(fromRaw(BigInt(v), 8))} tokens (${String(v)} raw)`;
  if (SECONDS.has(k)) return `${String(v)} s`;
  if (k === 'epochEndTs') return `${dateTimeET(Number(v))} (${String(v)})`;
  if (k === 'enabled' || k === 'paused') return v ? 'true' : 'false';
  return String(v);
}

const isKey = (s) => {
  try {
    toAddress(String(s).trim());
    return String(s).trim() !== PROGRAMS.system;
  } catch {
    return false;
  }
};
const intIn = (s, [lo, hi]) => /^\d+$/.test(String(s).trim()) && Number(s) >= lo && Number(s) <= hi;

/**
 * Shows the review dialog. `args` is an ordered list of [name, value]. Resolves true only when
 * the person presses the sign button.
 */
function review({ name, ix, args, note }) {
  const names = ACCOUNT_NAMES[name] || [];
  const dataHex = [...ix.data].map((b) => b.toString(16).padStart(2, '0')).join('');
  return new Promise((resolve) => {
    let ok = false;
    modal({
      label: `Review ${name}`,
      onClose: () => resolve(ok),
      render(box, close) {
        box.classList.add('admin-review');
        box.innerHTML = `<h2>Sign ${esc(name)}</h2>
          <p class="muted">Instruction ${TAGS[name]} of the Perqon program <a class="addr" href="${accountUrl(PROGRAMS.vita)}" target="_blank" rel="noopener">${esc(short(PROGRAMS.vita, 4))}</a>. Check every line before you sign.</p>
          ${note ? `<p class="field-note">${esc(note)}</p>` : ''}
          <h3>Arguments</h3>
          <dl class="kv">${args.length ? args.map(([k, v]) => `<div><dt>${esc(LABEL[k] || k)}</dt><dd class="num">${esc(argText(k, v))}</dd></div>`).join('') : '<div><dt>None</dt><dd>This instruction takes no arguments.</dd></div>'}</dl>
          <h3>Accounts</h3>
          <ol class="admin-accounts">${ix.accounts
            .map((a, i) => `<li><span class="id">${esc(names[i] || `account ${i}`)}</span> <span class="meta">${roleText(a.role)}</span><br><a class="addr mono" href="${accountUrl(a.address)}" target="_blank" rel="noopener">${esc(a.address)}</a></li>`)
            .join('')}</ol>
          <p class="meta mono admin-data">Data, ${ix.data.length} bytes: ${dataHex}</p>
          <div class="actions">
            <button type="button" class="btn btn-quiet" data-x>Cancel</button>
            <button type="button" class="btn btn-primary" data-ok>Sign with ${esc(W.walletName())}</button>
          </div>`;
        box.querySelector('[data-x]').onclick = () => close();
        box.querySelector('[data-ok]').onclick = () => {
          ok = true;
          close();
        };
      },
    });
  });
}

/** Review, then sign and send. `pre` are helper instructions (idempotent ATA creates) placed before. */
async function run({ name, ix, args, note, pre = [], done }) {
  const a = W.address();
  if (!(await review({ name, ix, args, note }))) return;
  const t = txToast(W.walletName(), name);
  try {
    const instructions = [...pre, ix];
    await sendInstructions({ payer: a, instructions, sign: W.signTransaction, onStep: (s, x) => t.step(s, x), layout: { vitaIndex: instructions.length - 1 } });
    done?.();
  } catch (e) {
    t.fail(e);
  }
}

const field = (id, label, value = '', hint = '', attrs = '') =>
  `<div class="admin-field"><label class="lbl" for="${id}">${esc(label)}</label><div class="field"><input id="${id}" value="${esc(value)}" autocomplete="off" spellcheck="false" ${attrs}></div>${hint ? `<p class="field-note">${esc(hint)}</p>` : ''}</div>`;
const err = (el, text) => {
  el.textContent = text || '';
  el.hidden = !text;
};

/**
 * Renders the block into #admin (the section stays hidden for anyone else).
 * ctx: { core, upgrade, markets (on-chain Market accounts), desk (/api/desk), shellMarkets, reload }
 */
export function renderAdmin(ctx) {
  const sec = $('#adminSection');
  const el = $('#admin');
  if (!sec || !el) return;
  const me = W.address();
  const c = ctx.core;
  const cfg = c?.config;
  const authority = ctx.upgrade?.authority || null;
  const who = !me || !c ? null : cfg ? (me === cfg.admin ? 'admin' : null) : me === authority ? 'upgrade' : null;
  if (!who) {
    sec.hidden = true;
    el.dataset.for = '';
    return;
  }
  sec.hidden = false;
  // keep typed values while the page refreshes its data in the background
  const sig = `${me}|${cfg ? 'cfg' : 'init'}|${cfg ? [cfg.deskPaused, cfg.feeBps, cfg.marketCount].join() : ''}|${(ctx.markets || []).map((m) => `${m.mint}${m.enabled}${m.minSizeRaw}${m.maxSizeRaw}`).join()}|${c.pool?.juniorClaimable ?? ''}`;
  if (el.dataset.for === sig) return;
  el.dataset.for = sig;
  if (!cfg) renderInit(el, ctx);
  else renderManage(el, ctx);
}

/* ---------------- before InitConfig ---------------- */

function renderInit(el, ctx) {
  const k = ctx.desk?.keys || {};
  el.innerHTML = `<p class="lead">This wallet is the program's upgrade authority and the Config account does not exist yet. InitConfig creates Config, the pool and the pool's USDC vault, and makes this wallet the admin.</p>
    <div class="panel admin-form" id="initForm">
      ${field('iQuoter', 'Quoter', k.quoter?.server || '', k.quoter?.server ? 'Prefilled with the key the desk server signs quotes with.' : 'The desk server did not report its quoter key.')}
      ${field('iOperator', 'Operator', k.operator?.server || '', k.operator?.server ? 'Prefilled with the key the desk server runs the keeper with.' : 'The desk server did not report its operator key.')}
      ${field('iFee', 'Fee, bps of premium', '', '0 to 1000. The fee is charged when a user sells an option.', 'inputmode="numeric" placeholder="500"')}
      <div class="admin-field"><label class="lbl" for="iEnd">End of epoch 0 (your local time)</label><div class="field"><input id="iEnd" type="datetime-local"></div><p class="field-note">Must be in the future. The first roll can happen after it.</p></div>
      <p class="field-error" id="iErr" hidden></p>
      <button type="button" class="btn btn-primary" id="iGo">Review InitConfig</button>
    </div>`;
  $('#iGo').onclick = async () => {
    const e = $('#iErr');
    const quoter = $('#iQuoter').value.trim(), operator = $('#iOperator').value.trim(), fee = $('#iFee').value.trim();
    const endMs = $('#iEnd').value ? new Date($('#iEnd').value).getTime() : NaN;
    if (!isKey(quoter)) return err(e, 'Quoter must be a Solana address.');
    if (!isKey(operator)) return err(e, 'Operator must be a Solana address.');
    if (!intIn(fee, ADMIN_BOUNDS.feeBps)) return err(e, 'Fee must be a whole number from 0 to 1000 bps.');
    if (!Number.isFinite(endMs) || endMs <= Date.now() + 60_000) return err(e, 'Pick an epoch end at least a minute from now.');
    err(e, '');
    const epochEndTs = BigInt(Math.floor(endMs / 1000));
    const admin = W.address();
    const ix = await initConfigIx({ admin, quoter, operator, feeBps: Number(fee), epochEndTs });
    await run({
      name: 'InitConfig',
      ix,
      args: [['quoter', quoter], ['operator', operator], ['feeBps', Number(fee)], ['epochEndTs', epochEndTs]],
      note: 'The program checks that the admin signer is the upgrade authority stored in the ProgramData account (account 9).',
      done: ctx.reload,
    });
  };
}

/* ---------------- after InitConfig ---------------- */

function renderManage(el, ctx) {
  const cfg = ctx.core.config;
  const pool = ctx.core.pool;
  const onChain = new Map((ctx.markets || []).map((m) => [m.mint, m]));
  const mk = OPTION_MARKETS.map((s) => (ctx.shellMarkets || []).find((m) => m.symbol === s)).filter(Boolean);
  const missing = OPTION_MARKETS.filter((s) => !mk.some((m) => m.symbol === s));
  const vals = Object.fromEntries(SET_CONFIG_FIELDS.map(([k]) => [k, k === 'newAdmin' ? cfg.admin : cfg[k]]));
  const show = (k) => (USDC_FIELDS.has(k) ? String(fromRaw(vals[k], 6)) : String(vals[k]));
  const hint = (k) => {
    const b = ADMIN_BOUNDS[k];
    if (b) return `${b[0]} to ${b[1]}`;
    if (USDC_FIELDS.has(k)) return 'USDC, up to 6 decimals';
    return 'Solana address';
  };
  el.innerHTML = `<p class="lead">This wallet is the admin in the Config account.</p>
    <div class="admin-grid">
      <div class="panel admin-form">
        <h3>New trades</h3>
        <p>${cfg.deskPaused ? 'Paused. Exercise, close and collect still work.' : 'Open.'}</p>
        <button type="button" class="btn btn-secondary" id="aPause">${cfg.deskPaused ? 'Review: resume new trades' : 'Review: pause new trades'}</button>
      </div>
      <div class="panel admin-form">
        <h3>Junior tranche (team first loss)</h3>
        <dl class="kv"><div><dt>Junior NAV</dt><dd class="num">${usdc(fromRaw(pool?.juniorNav ?? 0n, 6))} USDC</dd></div>
          <div><dt>Withdraw requested</dt><dd class="num">${usdc(fromRaw(pool?.juniorWithdrawPending ?? 0n, 6))} USDC</dd></div>
          <div><dt>Claimable now</dt><dd class="num">${usdc(fromRaw(pool?.juniorClaimable ?? 0n, 6))} USDC</dd></div></dl>
        ${field('jAmt', 'Amount (USDC)', '', 'For a deposit or a withdraw request.', 'inputmode="decimal" placeholder="0.00"')}
        <p class="field-error" id="jErr" hidden></p>
        <div class="row"><button type="button" class="btn btn-secondary" id="jDep">Review deposit</button><button type="button" class="btn btn-secondary" id="jWd">Review withdraw request</button><button type="button" class="btn btn-secondary" id="jClaim" ${pool?.juniorClaimable > 0n ? '' : 'disabled title="Nothing to claim yet"'}>Review claim</button></div>
      </div>
    </div>
    <div class="panel admin-form">
      <h3>Markets</h3>
      <p class="field-note">SetMarket lists a market on first use (it creates the Market account and the pool's token vault) and updates it after. Sizes are in token units.</p>
      ${missing.length ? `<p class="field-note">Not in the desk's market list, so not shown: ${esc(missing.join(', '))}.</p>` : ''}
      <div class="table-wrap"><table class="t"><thead><tr><th scope="col">Market</th><th scope="col">On chain</th><th scope="col">Enabled</th><th scope="col">Min size</th><th scope="col">Max size</th><th scope="col"><span class="visually-hidden">Action</span></th></tr></thead><tbody>${mk
        .map((m) => {
          const a = onChain.get(m.mint);
          const min = a ? String(fromRaw(a.minSizeRaw, 8)) : DEFAULT_MIN;
          const max = a ? String(fromRaw(a.maxSizeRaw, 8)) : DEFAULT_MAX;
          return `<tr data-mint="${esc(m.mint)}" data-sym="${esc(m.symbol)}"><td class="id">${esc(m.symbol)}</td><td>${a ? (a.enabled ? 'Listed, enabled' : 'Listed, disabled') : 'Not listed'}</td>
            <td><input type="checkbox" data-f="en" ${a ? (a.enabled ? 'checked' : '') : 'checked'} aria-label="${esc(m.symbol)} enabled"></td>
            <td><input class="admin-num" data-f="min" value="${esc(min)}" inputmode="decimal" aria-label="${esc(m.symbol)} min size"></td>
            <td><input class="admin-num" data-f="max" value="${esc(max)}" inputmode="decimal" aria-label="${esc(m.symbol)} max size"></td>
            <td><button type="button" class="btn btn-secondary btn-sm" data-f="go">Review</button></td></tr>`;
        })
        .join('')}</tbody></table></div>
      <p class="field-error" id="mErr" hidden></p>
    </div>
    <div class="panel admin-form">
      <h3>Config</h3>
      <p class="field-note">SetConfig writes every field at once. Fields start at their current on-chain values; the program rejects values outside the ranges shown.</p>
      <div class="admin-cfg">${SET_CONFIG_FIELDS.map(([k]) => field(`c_${k}`, LABEL[k], show(k), hint(k))).join('')}</div>
      <p class="field-error" id="cErr" hidden></p>
      <button type="button" class="btn btn-primary" id="cGo">Review SetConfig</button>
    </div>`;

  const admin = () => W.address();

  $('#aPause').onclick = async () => {
    const paused = !cfg.deskPaused;
    const ix = await setDeskPausedIx({ admin: admin(), paused });
    await run({ name: 'SetDeskPaused', ix, args: [['paused', paused]], done: ctx.reload });
  };

  const jAmount = () => {
    const raw = toRaw($('#jAmt').value, 6);
    if (raw == null || raw <= 0n) {
      err($('#jErr'), 'Enter an amount in USDC, more than zero.');
      return null;
    }
    err($('#jErr'), '');
    return raw;
  };
  const adminUsdcAta = () => createAtaIdempotentIx({ payer: admin(), owner: admin(), mint: USDC_MINT, tokenProgram: PROGRAMS.token });
  $('#jDep').onclick = async () => {
    const amount = jAmount();
    if (amount == null) return;
    const ix = await juniorDepositIx({ admin: admin(), amount });
    await run({ name: 'JuniorDeposit', ix, args: [['amount', amount]], note: 'Moves USDC from this wallet into the pool as the junior tranche.', done: ctx.reload });
  };
  $('#jWd').onclick = async () => {
    const amount = jAmount();
    if (amount == null) return;
    const ix = await juniorWithdrawRequestIx({ admin: admin(), amount });
    await run({ name: 'JuniorWithdrawRequest', ix, args: [['amount', amount]], note: 'Replaces any earlier request. It becomes claimable at the next roll.', done: ctx.reload });
  };
  $('#jClaim').onclick = async () => {
    const ix = await juniorClaimIx({ admin: admin() });
    await run({ name: 'JuniorClaim', ix, args: [], pre: [await adminUsdcAta()], note: "Pays the junior tranche's claimable USDC to this wallet. A no-op create of this wallet's USDC account goes first.", done: ctx.reload });
  };

  $$('tr[data-mint] [data-f="go"]', el).forEach((b) => {
    b.onclick = async () => {
      const tr = b.closest('tr');
      const e = $('#mErr');
      const min = toRaw(tr.querySelector('[data-f="min"]').value, 8);
      const max = toRaw(tr.querySelector('[data-f="max"]').value, 8);
      if (min == null || max == null) return err(e, `${tr.dataset.sym}: sizes must be numbers with up to 8 decimals.`);
      if (min <= 0n || min > max) return err(e, `${tr.dataset.sym}: min must be more than zero and not above max.`);
      err(e, '');
      const enabled = tr.querySelector('[data-f="en"]').checked;
      const ix = await setMarketIx({ admin: admin(), mint: tr.dataset.mint, enabled, minSizeRaw: min, maxSizeRaw: max });
      await run({
        name: 'SetMarket',
        ix,
        args: [['mint', tr.dataset.mint], ['enabled', enabled], ['minSizeRaw', min], ['maxSizeRaw', max]],
        note: onChain.has(tr.dataset.mint) ? `Updates ${tr.dataset.sym}.` : `Lists ${tr.dataset.sym}: creates its Market account and the pool's token vault, paid by this wallet.`,
        done: ctx.reload,
      });
    };
  });

  $('#cGo').onclick = async () => {
    const e = $('#cErr');
    const out = {};
    for (const [k, t] of SET_CONFIG_FIELDS) {
      const v = $(`#c_${k}`).value.trim();
      if (t === 'pubkey') {
        if (!isKey(v)) return err(e, `${LABEL[k]} must be a Solana address, not the zero key.`);
        out[k] = v;
      } else if (USDC_FIELDS.has(k)) {
        const raw = toRaw(v, 6);
        if (raw == null) return err(e, `${LABEL[k]} must be a USDC amount with up to 6 decimals.`);
        out[k] = raw;
      } else {
        const b = ADMIN_BOUNDS[k];
        if (!intIn(v, b)) return err(e, `${LABEL[k]} must be a whole number from ${b[0]} to ${b[1]}.`);
        out[k] = t === 'i64' ? BigInt(v) : Number(v);
      }
    }
    err(e, '');
    const changed = SET_CONFIG_FIELDS.filter(([k]) => String(out[k]) !== String(vals[k])).map(([k]) => LABEL[k]);
    const ix = await setConfigIx({ admin: admin(), ...out });
    await run({
      name: 'SetConfig',
      ix,
      args: SET_CONFIG_FIELDS.map(([k]) => [k, out[k]]),
      note: changed.length ? `Changes: ${changed.join('; ')}. Everything else is written back unchanged.` : 'No field differs from the current config.',
      done: ctx.reload,
    });
  };
}
